import * as fs from "node:fs";
import * as path from "node:path";
import { type } from "@oh-my-pi/omptype";
import { getAgentDir, isEnoent } from "@oh-my-pi/pi-utils";
import { writeFileAtomicallySync } from "../utils/atomic-file";

const choicesSchema = type({ lead: "string > 0", worker: "string > 0", reviewer: "string > 0" });
export type SwarmModelChoices = typeof choicesSchema.infer;
const recordSchema = type({ choices: choicesSchema, approved: "string[]" });

// User consent lives in the operator profile. A project, tool argument or edited board cannot grant a model.
function selectionFile(agentDir: string | undefined, rootSessionFile: string, swarmId: string): string {
	const key = new Bun.SHA256().update(JSON.stringify([path.resolve(rootSessionFile), swarmId])).digest("hex");
	return path.join(agentDir ?? getAgentDir(), "swarm-models", `${key}.json`);
}

export function readSwarmModels(agentDir: string | undefined, rootSessionFile: string, swarmId: string) {
	try {
		const record: unknown = JSON.parse(fs.readFileSync(selectionFile(agentDir, rootSessionFile, swarmId), "utf8"));
		return recordSchema.allows(record) ? record : undefined;
	} catch (error) {
		if (!isEnoent(error) && !(error instanceof SyntaxError)) throw error;
		return undefined;
	}
}

/** `confirmed` lists the identities from this pick that members may run; earlier confirmations are kept. */
export function saveSwarmModels(
	agentDir: string | undefined,
	rootSessionFile: string,
	swarmId: string,
	choices: SwarmModelChoices,
	confirmed: readonly string[],
): void {
	const file = selectionFile(agentDir, rootSessionFile, swarmId);
	const previous = readSwarmModels(agentDir, rootSessionFile, swarmId);
	// Already launched members keep their approved identity when parked and later revived.
	const approved = [...new Set([...(previous?.approved ?? []), ...confirmed])];
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	writeFileAtomicallySync(file, JSON.stringify(recordSchema.assert({ choices, approved })));
}
