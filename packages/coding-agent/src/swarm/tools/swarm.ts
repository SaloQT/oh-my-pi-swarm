import type { AgentTool, AgentToolContext, AgentToolResult, AgentToolUpdateCallback } from "@oh-my-pi/pi-agent-core";
import { prompt } from "@oh-my-pi/pi-utils";
import { ToolError } from "../../tools/tool-errors";
import { formatModelStringWithRouting, resolveModelOverride } from "../../config/model-resolver";
import description from "../../prompts/tools/swarm.md" with { type: "text" };
import { AgentRegistry } from "../../registry/agent-registry";
import { TaskTool } from "../../task";
import { getBundledAgent } from "../../task/agents";
import { SWARM_MEMBER_AGENT } from "../context";
import {
	assertPerCallModelApproved,
	parentModelGrantPattern,
	PerCallModelError,
	swarmPickerAdmits,
	type PerCallModelGrants,
} from "../../task/model-approval";
import { invalidModelSelectorReason, StructuredSubagentError } from "../../task/structured-subagent";
import type { ToolSession } from "../../tools";
import { ToolAbortError, throwIfAborted } from "../../tools/tool-errors";
import {
	controlSchema,
	type ControlParams,
	type SwarmActor,
	type SwarmApi,
	type SwarmCaller,
	type SwarmControlResult,
} from "../api";
import { readSwarmModels, saveSwarmModels, type SwarmModelChoices } from "../model-choices";
import { chooseSwarmModels } from "../model-picker";
import { SwarmRuntime, swarmModelRefusal } from "../runtime";
import { SwarmRefusal } from "../types";
import { getSwarmCaller } from "./session";

export interface SwarmToolDetails {
	action: ControlParams["action"];
	result?: SwarmControlResult & { models?: Array<{ model: string; name: string }>; modelChoices?: SwarmModelChoices };
	error?: string;
}

export class SwarmTool implements AgentTool<typeof controlSchema, SwarmToolDetails> {
	readonly name = "swarm";
	readonly label = "Swarm";
	readonly summary = "Manage a persistent shared-board team";
	readonly description = prompt.render(description);
	readonly parameters = controlSchema;
	readonly loadMode = "essential" as const;
	readonly strict = true;
	readonly approval = "exec" as const;
	readonly concurrency = "exclusive" as const;
	#pending = new Map<string, Promise<SwarmModelChoices>>();

	constructor(private readonly session: ToolSession) {}

	async #pickModels(
		runtime: SwarmApi,
		caller: SwarmCaller,
		actor: SwarmActor,
		ui: NonNullable<AgentToolContext["ui"]>,
		signal?: AbortSignal,
	): Promise<SwarmModelChoices> {
		const pending = this.#pending.get(actor.id);
		if (pending) return pending;
		const pick = async () => {
			const registry = this.session.modelRegistry;
			if (!registry) throw new SwarmRefusal("The session's model registry is unavailable");
			await registry.refreshIfStale();
			throwIfAborted(signal);
			const chat = registry.getAvailable("chat");
			const members = chat.filter(model => swarmPickerAdmits(model, this.session.settings));
			const choices = await chooseSwarmModels(chat, members, (title, options) =>
				ui.select(title, options, { signal }),
			);
			throwIfAborted(signal);
			if (!choices) throw new ToolAbortError("Swarm model selection cancelled");
			const available = registry.getAvailable("chat");
			const lead = available.find(model => formatModelStringWithRouting(model) === choices.lead);
			if (
				!lead ||
				![choices.worker, choices.reviewer].every(id =>
					available.some(
						model =>
							formatModelStringWithRouting(model) === id && swarmPickerAdmits(model, this.session.settings),
					),
				)
			) {
				throw new SwarmRefusal("The available models changed. Open swarm setup to choose again.");
			}
			const active = (this.session.agentRegistry ?? AgentRegistry.global()).get(actor.agentId)?.session?.model;
			if (!active || formatModelStringWithRouting(active) !== choices.lead)
				await runtime.switchModel(actor, undefined, lead);
			// The lead was offered from the whole catalog, so it grants members only when its exact route is representable.
			const confirmed = [choices.worker, choices.reviewer];
			if (parentModelGrantPattern(lead) === choices.lead) confirmed.push(choices.lead);
			saveSwarmModels(caller.agentDir, caller.sessionFile, actor.id, choices, confirmed);
			return choices;
		};
		const next = pick();
		this.#pending.set(actor.id, next);
		try {
			return await next;
		} finally {
			this.#pending.delete(actor.id);
		}
	}

	async execute(
		_toolCallId: string,
		params: ControlParams,
		signal?: AbortSignal,
		_onUpdate?: AgentToolUpdateCallback<SwarmToolDetails>,
		context?: AgentToolContext,
	): Promise<AgentToolResult<SwarmToolDetails>> {
		let boardUri = "";
		try {
			context ??= this.session.getToolContext?.();
			throwIfAborted(signal);
			let caller = await getSwarmCaller(this.session);
			const runtime = SwarmRuntime.global();
			const actor = await runtime.ensure(caller);
			const initial = await runtime.status(actor);
			boardUri = initial.boardUri;
			let result: SwarmToolDetails["result"];
			switch (params.action) {
				case "setup": {
					if (caller.context || !context?.hasUI || !context.ui)
						throw new SwarmRefusal("Model setup requires the interactive swarm coordinator.");
					const modelChoices = await this.#pickModels(runtime, caller, actor, context.ui, signal);
					result = { ...(await runtime.status(actor)), modelChoices };
					break;
				}
				case "status":
					result = initial;
					break;
				case "add": {
					let request = params;
					if (!caller.context && context?.hasUI && context.ui) {
						const saved = readSwarmModels(caller.agentDir, caller.sessionFile, actor.id)?.choices;
						const chat = this.session.modelRegistry?.getAvailable("chat");
						if (
							!saved ||
							![saved.worker, saved.reviewer].every(id =>
								chat?.some(
									model =>
										formatModelStringWithRouting(model) === id &&
										swarmPickerAdmits(model, this.session.settings),
								),
							)
						) {
							await this.#pickModels(runtime, caller, actor, context.ui, signal);
							caller = await getSwarmCaller(this.session);
							// The human just picked the lineup after this add's arguments were generated.
							request = { ...params, model: undefined };
						}
					}
					const task = await TaskTool.create(this.session);
					result = await runtime.add(caller, request, plan => task.prepareSwarmMember(plan), signal);
					break;
				}
				case "kill":
					result = await runtime.kill(actor, params.name);
					break;
				case "title":
					result = await runtime.title(actor, params.title);
					break;
				case "channel":
					result = await runtime.channel(actor, params);
					break;
				case "models":
				case "model": {
					const registry = this.session.modelRegistry;
					if (!registry) throw new SwarmRefusal("The session's model registry is unavailable");
					const coordinator = initial.members.find(member => member.role === "coordinator")!;
					const parent = (this.session.agentRegistry ?? AgentRegistry.global()).get(coordinator.agentId)?.session
						?.model;
					const agent = getBundledAgent(SWARM_MEMBER_AGENT)!;
					const grants: PerCallModelGrants = {
						settings: this.session.settings,
						agentName: agent.name,
						agentSource: agent.source,
						agentModel: agent.model,
						parentModelPattern: parent ? parentModelGrantPattern(parent) : coordinator.model,
						swarmModels: coordinator.sessionFile
							? readSwarmModels(caller.agentDir, coordinator.sessionFile, actor.id)?.approved
							: undefined,
						// `models` leaves out what the provider refused; `model` refuses it with the same text the runtime gives.
						refusedModel: identity => {
							const refused = initial.refusedModels?.find(entry => entry.model === identity);
							return refused && swarmModelRefusal(refused);
						},
					};
					if (params.action === "models") {
						const models: Array<{ model: string; name: string }> = [];
						for (const model of registry.getAvailable("chat")) {
							try {
								assertPerCallModelApproved(model, grants, registry);
							} catch (error) {
								if (error instanceof PerCallModelError) continue;
								throw error;
							}
							models.push({ model: formatModelStringWithRouting(model), name: model.name });
						}
						result = { ...initial, models };
					} else {
						const problem = invalidModelSelectorReason(params.model, "swarm model", {
							settings: this.session.settings,
							invocationKind: "swarm",
						});
						if (problem) throw new SwarmRefusal(problem);
						const selection = resolveModelOverride([params.model], registry, this.session.settings, {
							exactOnly: true,
						});
						if (!selection.model) throw new SwarmRefusal(`Requested model ${params.model} is unavailable`);
						assertPerCallModelApproved(selection.model, grants, registry);
						result = await runtime.switchModel(actor, params.name, selection.model, selection.thinkingLevel);
					}
					break;
				}
			}
			return {
				content: [{ type: "text", text: JSON.stringify(result) }],
				details: { action: params.action, result },
			};
		} catch (error) {
			if (error instanceof ToolAbortError || (error instanceof Error && error.name === "AbortError")) throw error;
			if (
				error instanceof SwarmRefusal ||
				error instanceof PerCallModelError ||
				(error instanceof StructuredSubagentError && error.kind === "preflight")
			) {
				return {
					content: [{ type: "text", text: JSON.stringify({ error: error.message, boardUri }) }],
					details: { action: params.action, error: error.message },
					isError: true,
				};
			}
			throw new ToolError(error instanceof Error ? error.message : String(error));
		}
	}
}
