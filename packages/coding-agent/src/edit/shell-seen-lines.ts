/**
 * Lines a bash run printed in full count as displayed for the hashline
 * seen-line guard, once each is checked against the file.
 *
 * Two output shapes give the model a line's number together with its content:
 * numbered rows (`grep -n` / `rg -n`: `N:text`, `path:N:text`, context rows
 * with `-`; `cat -n` / `nl`: `N<TAB>text`), and `sed -n 'A,Bp' FILE`, whose
 * output is lines A..B in order. A row counts for a file only when the file's
 * line N is exactly the printed text, so a coincidental number, a column-cut
 * row or a stale view records nothing.
 *
 * Rows are merged only into the version the model's tag names: the store's
 * current version of the file, when it still matches the file on disk and
 * already restricts which lines may be anchored. A version with no provenance,
 * or one authored by `write`, accepts every anchor already and stays that way.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { EditStore } from "@oh-my-pi/pi-natives";
import { resolveShellDirectory } from "../tools/path-utils";
import { tokenizeShellSegments } from "../tools/shell-tokenize";
import { normalizeToLF, stripBom } from "./normalize";

/** Files larger than the store's snapshot cap keep no text to check against. */
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 16;
const MAX_WORDS = 256;
const MAX_PATH_PREFIXES = 32;

/** `N:text` / `N-text` (grep -n on one file, with context rows). */
const BARE_ROW = /^(\d+)[:-](.*)$/;
/** `   N<TAB>text` (cat -n, nl). */
const TAB_ROW = /^ *(\d+)\t(.*)$/;
/** The `:N:` / `-N-` between a path and its row text (grep -n on several files, rg -n). */
const PATH_ROW_SEPARATOR = /[:-](\d+)[:-]/g;
/** A `sed -n` script printing one line or one range. */
const SED_PRINT = /^(\d+)(?:,(\d+))?p$/;

interface Row {
	line: number;
	text: string;
}

export interface ShellRun {
	command: string;
	cwd: string;
	/** The text the model was shown. */
	output: string;
}

/** Record the lines of named files that `run` printed in full (see the module comment). */
export async function recordShellSeenLines(store: EditStore, run: ShellRun): Promise<void> {
	const segments = tokenizeShellSegments(run.command);
	const bases = baseDirectories(segments, run.cwd);
	const outputRows = run.output.split("\n").map(row => (row.endsWith("\r") ? row.slice(0, -1) : row));

	const bareRows: Row[] = [];
	const pathRows = new Map<string, Row[]>();
	for (const row of outputRows) {
		const bare = BARE_ROW.exec(row) ?? TAB_ROW.exec(row);
		if (bare) bareRows.push({ line: Number(bare[1]), text: bare[2]! });
		for (const match of row.matchAll(PATH_ROW_SEPARATOR)) {
			if (match.index === 0) continue;
			const prefix = row.slice(0, match.index);
			let rows = pathRows.get(prefix);
			if (!rows) {
				if (pathRows.size >= MAX_PATH_PREFIXES) continue;
				rows = [];
				pathRows.set(prefix, rows);
			}
			rows.push({ line: Number(match[1]), text: row.slice(match.index + match[0].length) });
		}
	}

	const ranges = sedRanges(segments);
	if (bareRows.length === 0 && pathRows.size === 0 && ranges.length === 0) return;
	const named =
		bareRows.length > 0 || ranges.length > 0
			? await existingFiles(
					segments.flatMap(words => words.slice(1)).filter(word => !word.startsWith("-")),
					bases,
				)
			: new Map<string, string>();
	const rowsByFile = new Map<string, Row[]>();
	const sedByFile = new Map<string, Array<[number, number]>>();
	if (bareRows.length > 0) for (const file of named.values()) rowsByFile.set(file, [...bareRows]);
	for (const [word, range] of ranges) {
		const file = named.get(word);
		if (file) sedByFile.set(file, [...(sedByFile.get(file) ?? []), range]);
	}
	if (pathRows.size > 0) {
		const prefixed = await existingFiles([...pathRows.keys()], bases);
		for (const [prefix, file] of prefixed) {
			rowsByFile.set(file, [...(rowsByFile.get(file) ?? []), ...pathRows.get(prefix)!]);
		}
	}

	for (const file of new Set([...rowsByFile.keys(), ...sedByFile.keys()])) {
		const tag = store.headHash(file);
		if (!tag) continue;
		const seen = store.seenLines(file, tag);
		if (!seen || seen.length === 0) continue;
		const head = store.headText(file);
		if (head === null || (await currentText(file)) !== head) continue;
		const lines = head.split("\n");
		const shown = new Set<number>();
		for (const row of rowsByFile.get(file) ?? []) {
			if (row.line >= 1 && lines[row.line - 1] === row.text) shown.add(row.line);
		}
		for (const [first, last] of sedByFile.get(file) ?? []) {
			const end = Math.min(last, lines.length);
			if (first <= end && containsRun(outputRows, lines.slice(first - 1, end))) {
				for (let line = first; line <= end; line++) shown.add(line);
			}
		}
		for (const line of seen) shown.delete(line);
		if (shown.size > 0)
			store.recordSeenLines(
				file,
				tag,
				[...shown].sort((a, b) => a - b),
			);
	}
}

/** The run's cwd plus every directory a segment `cd`s into. */
function baseDirectories(segments: string[][], cwd: string): string[] {
	const bases = [cwd];
	for (const words of segments) {
		if (words[0] === "cd" && words[1] && words.length === 2) bases.push(resolveShellDirectory(words[1], cwd));
	}
	return bases;
}

/** `sed -n 'A,Bp' FILE` / `sed -n 'Ap' FILE` segments, keyed by the file word. */
function sedRanges(segments: string[][]): Array<[string, [number, number]]> {
	const ranges: Array<[string, [number, number]]> = [];
	for (const words of segments) {
		if (words[0] !== "sed" || !words.includes("-n")) continue;
		const operands = words.slice(1).filter(word => word !== "-n");
		if (operands.length !== 2 || operands.some(word => word.startsWith("-"))) continue;
		const print = SED_PRINT.exec(operands[0]!);
		if (!print) continue;
		const first = Number(print[1]);
		ranges.push([operands[1]!, [first, print[2] === undefined ? first : Number(print[2])]]);
	}
	return ranges;
}

/** `words` that name a regular file under one of `bases`, mapped to its absolute path. */
async function existingFiles(words: readonly string[], bases: readonly string[]): Promise<Map<string, string>> {
	const files = new Map<string, string>();
	for (const word of new Set(words.slice(0, MAX_WORDS))) {
		if (files.size >= MAX_FILES) break;
		if (word.length === 0 || word.length > 4096 || /[\n*?[\]{}$`]/.test(word)) continue;
		for (const base of bases) {
			const candidate = path.resolve(resolveShellDirectory(word, base));
			const stat = await fs.stat(candidate).catch(() => undefined);
			if (stat?.isFile() && stat.size <= MAX_FILE_BYTES) {
				files.set(word, candidate);
				break;
			}
		}
	}
	return files;
}

/** The file's text as the store normalizes it, or undefined when unreadable. */
async function currentText(file: string): Promise<string | undefined> {
	const raw = await fs.readFile(file, "utf8").catch(() => undefined);
	return raw === undefined ? undefined : normalizeToLF(stripBom(raw).text);
}

/** Whether `rows` holds `block` as consecutive rows. */
function containsRun(rows: readonly string[], block: readonly string[]): boolean {
	if (block.length === 0) return false;
	for (let start = 0; start + block.length <= rows.length; start++) {
		if (rows[start] === block[0] && block.every((line, offset) => rows[start + offset] === line)) return true;
	}
	return false;
}
