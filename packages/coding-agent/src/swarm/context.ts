import { type } from "@oh-my-pi/omptype";
import { memberNameSchema } from "./types";

/** Bundled agent every shared-board member runs; `swarm{action:"add"}` starts it. */
export const SWARM_MEMBER_AGENT = "swarm-member";

let modelRefusalLookup: ((swarmId: string, identity: string) => string | undefined) | undefined;

/** Installed by the swarm runtime module so revival code can ask it without importing it. */
export function setSwarmModelRefusalLookup(lookup: (swarmId: string, identity: string) => string | undefined): void {
	modelRefusalLookup = lookup;
}

/**
 * Why swarm `swarmId` refuses the exact model identity, because a provider refused this account on it earlier
 * in the process; undefined when it does not, or when no swarm runtime is loaded in this thread.
 */
export function swarmModelRefusalFor(swarmId: string, identity: string): string | undefined {
	return modelRefusalLookup?.(swarmId, identity);
}

export const swarmMemberContextSchema = type({
	kind: "'swarm'",
	id: memberNameSchema,
	name: memberNameSchema,
	agentId: "string",
	dir: "string",
});
export type SwarmMemberContext = typeof swarmMemberContextSchema.infer;

const entrySchema = type({
	type: "'custom'",
	customType: "'swarm.member'",
	data: swarmMemberContextSchema,
});

/** The latest binding belongs to this session; a fork appends its own binding after inherited history. */
export function getSwarmMemberContext(entries: readonly unknown[]): SwarmMemberContext | undefined {
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index];
		if (entrySchema.allows(entry)) return structuredClone(entry.data);
	}
	return undefined;
}

export interface SwarmLaunchPlan {
	name: string;
	brief: string;
	model: string;
	coordinatorModel: string;
	/** Exact identities the user confirmed in this board's model picker; each may run a member. */
	approvedModels?: readonly string[];
	/** Why this board refuses an exact identity a provider refused the account on; checked before every request. */
	refusedModel?: (identity: string) => string | undefined;
	cwd: string;
	forkFrom?: string;
	context: Omit<SwarmMemberContext, "agentId">;
}

export interface SwarmMemberOutcome {
	error?: string;
	model?: string;
	/** Exact identity (`provider/id@upstream`) the settled run last requested, when known. */
	modelIdentity?: string;
}

export interface PreparedSwarmMember {
	agentId: string;
	model: string;
	start(brief: string, onSettled: (outcome: SwarmMemberOutcome) => void | Promise<void>): Promise<void>;
}
