/**
 * CLI handler for `omp edit-stats`: shows how each model's edits fared in each edit mode, and can seed that
 * record from finished session logs so adaptive edit-mode selection (`edit/adaptive.ts`) has history on day one.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { type EditMode } from "../tools/details/edit";
import { getEditStatsDbPath, getSessionsDir, isRecord, readLines } from "@oh-my-pi/pi-utils";
import chalk from "@oh-my-pi/pi-utils/chalk";
import {
	type EditOutcomeRow,
	EditOutcomeStore,
	type EditOutcomeSummary,
	isModeFailureKind,
	selectEditMode,
} from "../edit/adaptive";
import { prefersReplace } from "../utils/edit-mode";

export interface EditStatsOptions {
	json: boolean;
	/** Backfill the record from session logs before reporting. */
	importSessions: boolean;
	/** Only import sessions modified within this many days. */
	days: number;
	/** Agent directory whose `sessions/` is imported and whose `edit-stats.db` is read. */
	agentDir?: string;
}

const DAY_MS = 86_400_000;

/** The edit mode a recorded call's arguments belong to, or undefined when the shape is ambiguous. */
export function inferEditMode(args: unknown): EditMode | undefined {
	if (!isRecord(args)) return undefined;
	if (typeof args.old_string === "string") return "replace";
	if (Array.isArray(args.edits)) return "patch";
	const input = typeof args.input === "string" ? args.input : undefined;
	if (input === undefined) return undefined;
	if (input.includes("*** Begin Patch")) return "apply_patch";
	if (/^\s*(?:PUT|CUT) /m.test(input) || /\[[^\]\n]*#[0-9A-Za-z]{4}\]/.test(input)) return "hashline";
	return undefined;
}

interface PendingCall {
	model: string;
	mode: EditMode;
}

/** Edit outcomes recorded in one session file; calls whose mode or model cannot be determined are skipped. */
export async function readSessionEditOutcomes(file: string, relative: string): Promise<EditOutcomeRow[]> {
	const rows: EditOutcomeRow[] = [];
	const calls = new Map<string, PendingCall>();
	const stream = Bun.file(file).stream();
	for await (const bytes of readLines(stream)) {
		const line = new TextDecoder().decode(bytes);
		if (!line.startsWith('{"type":"message"')) continue;
		let entry: unknown;
		try {
			entry = JSON.parse(line);
		} catch {
			continue;
		}
		if (!isRecord(entry) || !isRecord(entry.message)) continue;
		const message = entry.message;
		if (message.role === "assistant" && Array.isArray(message.content)) {
			const model =
				typeof message.provider === "string" && typeof message.model === "string"
					? `${message.provider}/${message.model}`
					: undefined;
			if (!model) continue;
			for (const block of message.content) {
				if (
					!isRecord(block) ||
					block.type !== "toolCall" ||
					block.name !== "edit" ||
					typeof block.id !== "string"
				) {
					continue;
				}
				const mode = inferEditMode(block.arguments);
				if (mode) calls.set(block.id, { model, mode });
			}
		} else if (
			message.role === "toolResult" &&
			message.toolName === "edit" &&
			typeof message.toolCallId === "string"
		) {
			const call = calls.get(message.toolCallId);
			if (!call) continue;
			const failed = message.isError === true;
			const kind =
				isRecord(message.details) && typeof message.details.errorKind === "string"
					? message.details.errorKind
					: undefined;
			if (failed && !isModeFailureKind(kind)) continue;
			const stamp = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
			rows.push({
				model: call.model,
				mode: call.mode,
				failed,
				kind: failed ? kind : undefined,
				ts: Number.isFinite(stamp) ? stamp : undefined,
				source: `${relative}#${message.toolCallId}`,
			});
		}
	}
	return rows;
}

/** Session files under `sessionsDir` modified within the last `days` days. */
function recentSessionFiles(sessionsDir: string, days: number): string[] {
	const cutoff = Date.now() - days * DAY_MS;
	const files: string[] = [];
	if (!fs.existsSync(sessionsDir)) return files;
	for (const group of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
		if (!group.isDirectory()) continue;
		const dir = path.join(sessionsDir, group.name);
		for (const name of fs.readdirSync(dir)) {
			if (!name.endsWith(".jsonl")) continue;
			const file = path.join(dir, name);
			if (fs.statSync(file).mtimeMs >= cutoff) files.push(file);
		}
	}
	return files;
}

async function importSessions(
	store: EditOutcomeStore,
	options: EditStatsOptions,
): Promise<{ files: number; added: number }> {
	const sessionsDir = getSessionsDir(options.agentDir);
	const files = recentSessionFiles(sessionsDir, options.days);
	let added = 0;
	for (const file of files) {
		const rows = await readSessionEditOutcomes(file, path.relative(sessionsDir, file).replaceAll("\\", "/"));
		added += store.recordAll(rows);
	}
	return { files: files.length, added };
}

function percent(failures: number, calls: number): string {
	return calls === 0 ? "-" : `${((failures / calls) * 100).toFixed(1)}%`;
}

function describeKinds(kinds: Record<string, number>): string {
	return Object.entries(kinds)
		.sort((a, b) => b[1] - a[1])
		.slice(0, 3)
		.map(([kind, count]) => `${kind}:${count}`)
		.join(" ");
}

/** Mode `omp` would choose for each model from the record alone (a fresh process, no other overrides). */
function chosenModes(store: EditOutcomeStore, summaries: readonly EditOutcomeSummary[]): Map<string, EditMode> {
	const chosen = new Map<string, EditMode>();
	for (const model of new Set(summaries.map(summary => summary.model))) {
		const start: EditMode = prefersReplace(model) ? "replace" : "hashline";
		chosen.set(model, selectEditMode(start, store.evidence(model)));
	}
	return chosen;
}

export async function runEditStatsCommand(options: EditStatsOptions): Promise<void> {
	const store = EditOutcomeStore.open(getEditStatsDbPath(options.agentDir));
	try {
		let imported: { files: number; added: number } | undefined;
		if (options.importSessions) imported = await importSessions(store, options);
		const summaries = store.summary();
		const chosen = chosenModes(store, summaries);
		if (options.json) {
			process.stdout.write(
				`${JSON.stringify({ imported, models: summaries.map(row => ({ ...row, chosen: chosen.get(row.model) })) }, null, 2)}\n`,
			);
			return;
		}
		if (imported) {
			process.stdout.write(`Imported ${imported.added} edit outcome(s) from ${imported.files} session file(s).\n\n`);
		}
		if (summaries.length === 0) {
			process.stdout.write(
				"No edit outcomes recorded yet. Run `omp edit-stats --import` to seed from session logs.\n",
			);
			return;
		}
		const modelWidth = Math.min(48, Math.max(5, ...summaries.map(row => row.model.length)));
		const header = `${"model".padEnd(modelWidth)}  ${"mode".padEnd(11)} ${"calls".padStart(6)} ${"fail%".padStart(7)}  ${"adaptive".padEnd(9)}  top failures`;
		process.stdout.write(`${chalk.bold(header)}\n`);
		const listed = new Set<string>();
		for (const row of summaries) {
			const first = !listed.has(row.model);
			listed.add(row.model);
			const uses = first ? (chosen.get(row.model) ?? "").padEnd(9) : " ".repeat(9);
			const switched = first && chosen.get(row.model) !== (prefersReplace(row.model) ? "replace" : "hashline");
			process.stdout.write(
				`${row.model.slice(0, modelWidth).padEnd(modelWidth)}  ${row.mode.padEnd(11)} ${String(row.calls).padStart(6)} ${percent(row.failures, row.calls).padStart(7)}  ${switched ? chalk.green(uses) : uses}  ${describeKinds(row.kinds)}\n`,
			);
		}
		process.stdout.write(
			`\n${chalk.green("green")} = chosen from the recorded failure rates instead of the family default. Models with fewer than a dozen edits on file use the default; edit.modelVariants and edit.mode settings still win.\n`,
		);
	} finally {
		store.close();
	}
}
