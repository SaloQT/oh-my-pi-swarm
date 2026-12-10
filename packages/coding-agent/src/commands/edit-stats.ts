/**
 * Show per-model edit failure rates and the edit mode adaptive selection picks for each.
 */

import { Command, Flags } from "@oh-my-pi/pi-utils/cli";
import { editStatsHelp as commandHelp } from "../cli/command-help";
import { runEditStatsCommand } from "../cli/edit-stats-cli";

export default class EditStats extends Command {
	static description = commandHelp.description;
	static flags = {
		json: Flags.boolean({ description: "Output JSON" }),
		import: Flags.boolean({ description: "Seed the record from existing session logs first (idempotent)" }),
		days: Flags.integer({
			description: "With --import, only read sessions modified in the last N days",
			default: 90,
		}),
		"agent-dir": Flags.string({ description: "Agent directory to read" }),
	};

	async run(): Promise<void> {
		const { flags } = await this.parse(EditStats);
		await runEditStatsCommand({
			json: flags.json ?? false,
			importSessions: flags.import ?? false,
			days: flags.days,
			agentDir: flags["agent-dir"],
		});
	}
}
