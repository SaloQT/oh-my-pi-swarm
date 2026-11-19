import type { Model } from "@oh-my-pi/pi-ai";
import { formatModelStringWithRouting } from "../config/model-resolver";
import type { SwarmModelChoices } from "./model-choices";
import { SwarmRefusal } from "./types";

/** The host supplies catalog objects and a real user dialog. Only exact displayed identities are accepted. */
export async function chooseSwarmModels(
	chat: Model[],
	members: Model[],
	select: (title: string, options: string[]) => Promise<string | undefined>,
): Promise<SwarmModelChoices | undefined> {
	const ids = (models: Model[]) => [...new Set(models.map(model => formatModelStringWithRouting(model)))].sort();
	const leads = ids(chat);
	const team = ids(members);
	if (!leads.length) throw new SwarmRefusal("No chat models are available. Connect a provider and try again.");
	if (!team.length) throw new SwarmRefusal("No available member models match the per-call model allowlist.");
	const lead = await select("Choose the swarm lead", leads);
	if (!lead || !leads.includes(lead)) return;
	const worker = await select("Choose the worker model", team);
	if (!worker || !team.includes(worker)) return;
	const reviewer = await select("Choose the reviewer model", team);
	if (!reviewer || !team.includes(reviewer)) return;
	return { lead, worker, reviewer };
}
