/**
 * Adaptive edit-mode selection.
 *
 * Which edit wire contract a model handles best is an empirical property of that model, not something a
 * hard-coded family list can know. Every finished `edit` call records whether the mode's own contract
 * rejected it (parse errors, unseen or stale anchors, search misses). Those outcomes live in a small SQLite
 * store shared by all omp processes, and {@link selectEditMode} turns them into a mode per model.
 *
 * ```text
 * score(model, mode) = (failures + prior(mode) * W) / (calls + W)
 * prior(mode)        = failure rate of `mode` pooled over every OTHER model
 * ```
 *
 * The pooled rate stands in for a mode the model has not run, and its own record takes over after roughly `W`
 * calls. The caller's default mode is kept until the model has a dozen edits on file, is never abandoned
 * while it fails rarely, and is only replaced by a candidate that scores clearly better.
 */
import type { Database, Statement } from "bun:sqlite";
import * as fs from "node:fs";
import * as path from "node:path";
import { type EditMode } from "../tools/details/edit";
import { getEditStatsDbPath, isBunTestRuntime, logger, openSqliteDatabaseSync, postmortem } from "@oh-my-pi/pi-utils";

/** Modes the selector may choose between. Others (`patch`, `apply_patch`, `sloppy`) are only ever configured. */
export const ADAPTIVE_CANDIDATES: readonly EditMode[] = ["hashline", "replace"];

/**
 * `errorKind`s a mode's own wire contract can cause. Environment and no-op outcomes (`io`, `plan_mode`,
 * `file_not_found`, `no_change`, …) say nothing about the mode, so they are neither recorded nor counted.
 */
const MODE_FAILURE_KINDS: ReadonlySet<string> = new Set([
	"parse",
	"apply",
	"no_match",
	"stale_tag",
	"unknown_tag",
	"other_file_tag",
	"missing_tag",
	"header_only",
	"unseen_lines",
	"out_of_range",
	"ambiguous_boundary",
]);

/** Pseudo-calls behind the pooled prior: a model's own record outweighs the fleet's after about this many calls. */
const PRIOR_WEIGHT = 8;
/** Failure rate assumed for a mode nothing is known about, and the pseudo-calls behind it. */
const NEUTRAL_RATE = 0.08;
const NEUTRAL_WEIGHT = 10;
/** Calls a model needs on record (any candidate mode) before its mode can leave the default. */
const MIN_OWN_CALLS = 12;
/** Failures of the default needed before a mode the model has never run is tried in its place. */
const MIN_DEFAULT_FAILURES = 3;
/** A default that fails less often than this is never abandoned. */
const GOOD_ENOUGH_RATE = 0.08;
/** An alternative must score at most this fraction of the default's rate before the selector switches. */
const SWITCH_MARGIN = 0.75;
/** Most recent outcomes counted per (model, mode), so a model or prompt change re-balances the score. */
const WINDOW_CALLS = 200;
/** Outcomes older than this are ignored when scoring and deleted when the store opens. */
const RETENTION_DAYS = 90;
const POOL_DAYS = 45;
const DAY_MS = 86_400_000;

export interface ModeStat {
	calls: number;
	failures: number;
}

export type ModeStats = Partial<Record<EditMode, ModeStat>>;

/** What {@link selectEditMode} needs: one model's record and the pooled record of every other model. */
export interface EditModeEvidence {
	model: ModeStats;
	pooled: ModeStats;
}

function ownCalls(evidence: EditModeEvidence): number {
	let total = 0;
	for (const mode of ADAPTIVE_CANDIDATES) total += evidence.model[mode]?.calls ?? 0;
	return total;
}

function rate(stat: ModeStat | undefined, priorRate: number, priorWeight: number): number {
	const calls = stat?.calls ?? 0;
	const failures = stat?.failures ?? 0;
	return (failures + priorRate * priorWeight) / (calls + priorWeight);
}

/** Smoothed failure rate of `mode` for a model, shrunk towards the rate the rest of the fleet sees. */
export function modeScore(mode: EditMode, evidence: EditModeEvidence): number {
	const prior = rate(evidence.pooled[mode], NEUTRAL_RATE, NEUTRAL_WEIGHT);
	return rate(evidence.model[mode], prior, PRIOR_WEIGHT);
}

/**
 * The mode to use for a model whose configured default is `fallback`: `fallback` unless it fails often
 * enough to matter and another candidate scores clearly better. Defaults outside
 * {@link ADAPTIVE_CANDIDATES} are returned unchanged.
 */
export function selectEditMode(fallback: EditMode, evidence: EditModeEvidence): EditMode {
	if (!ADAPTIVE_CANDIDATES.includes(fallback)) return fallback;
	// A model new to this machine keeps the default until it has a record of its own: fleet averages alone
	// never move it off the mode its provider's family is documented to handle.
	if (ownCalls(evidence) < MIN_OWN_CALLS) return fallback;
	const incumbent = modeScore(fallback, evidence);
	if (incumbent <= GOOD_ENOUGH_RATE) return fallback;
	const incumbentFailures = evidence.model[fallback]?.failures ?? 0;
	let best = fallback;
	let bestScore = incumbent * SWITCH_MARGIN;
	for (const mode of ADAPTIVE_CANDIDATES) {
		if (mode === fallback) continue;
		// An alternative this model never ran is scored from other models' edits alone, which flatters it: only
		// a handful of the default's own failures justify trying it. Once the model has run it, its own record
		// stands against the default's, so a switch holds after the default's old outcomes age out.
		const proven = (evidence.model[mode]?.calls ?? 0) >= MIN_OWN_CALLS;
		if (!proven && incumbentFailures < MIN_DEFAULT_FAILURES) continue;
		const score = modeScore(mode, evidence);
		if (score <= bestScore) {
			best = mode;
			bestScore = score;
		}
	}
	return best;
}

/** One finished `edit` call as the store keeps it. */
export interface EditOutcomeRow {
	model: string;
	mode: EditMode;
	failed: boolean;
	kind?: string;
	/** Epoch milliseconds; defaults to now. */
	ts?: number;
	/** Stable identity of an imported call, so re-importing a session adds nothing. */
	source?: string;
}

/** Failures of one (model, mode) pair, for `omp edit-stats`. */
export interface EditOutcomeSummary {
	model: string;
	mode: string;
	calls: number;
	failures: number;
	kinds: Record<string, number>;
}

const SCHEMA = `
PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;
CREATE TABLE IF NOT EXISTS outcomes (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	ts INTEGER NOT NULL,
	model TEXT NOT NULL,
	mode TEXT NOT NULL,
	failed INTEGER NOT NULL,
	kind TEXT,
	source TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_outcomes_model_mode_ts ON outcomes(model, mode, ts);
CREATE INDEX IF NOT EXISTS idx_outcomes_ts ON outcomes(ts);
`;

interface StatRow {
	mode: string;
	calls: number;
	failures: number;
}

interface KindRow {
	model: string;
	mode: string;
	kind: string | null;
	n: number;
}

function toModeStats(rows: readonly StatRow[]): ModeStats {
	const stats: ModeStats = {};
	for (const row of rows) {
		const mode = ADAPTIVE_CANDIDATES.find(candidate => candidate === row.mode);
		if (mode) stats[mode] = { calls: row.calls, failures: row.failures };
	}
	return stats;
}

/** SQLite record of edit outcomes, shared by every omp process on this machine. */
export class EditOutcomeStore {
	readonly #db: Database;
	readonly #insert: Statement<unknown, [number, string, string, number, string | null, string | null]>;
	readonly #own: Statement<StatRow, [string, number, number]>;
	readonly #pooled: Statement<StatRow, [number, string]>;

	private constructor(db: Database) {
		this.#db = db;
		db.run(SCHEMA);
		this.#insert = db.prepare(
			"INSERT OR IGNORE INTO outcomes (ts, model, mode, failed, kind, source) VALUES (?, ?, ?, ?, ?, ?)",
		);
		// Window functions keep the newest WINDOW_CALLS rows of each mode, not of the model as a whole.
		this.#own = db.prepare(`
SELECT mode, COUNT(*) AS calls, SUM(failed) AS failures FROM (
	SELECT mode, failed, ROW_NUMBER() OVER (PARTITION BY mode ORDER BY ts DESC) AS position
	FROM outcomes WHERE model = ? AND ts >= ? AND mode IN ('hashline', 'replace')
) WHERE position <= ? GROUP BY mode`);
		this.#pooled = db.prepare(
			`SELECT mode, COUNT(*) AS calls, SUM(failed) AS failures FROM outcomes
WHERE ts >= ? AND model <> ? AND mode IN ('hashline', 'replace') GROUP BY mode`,
		);
		db.run("DELETE FROM outcomes WHERE ts < ?", [Date.now() - RETENTION_DAYS * DAY_MS]);
	}

	/** Open (creating if needed) the store at `dbPath`, quarantining a corrupt file once. */
	static open(dbPath: string = getEditStatsDbPath()): EditOutcomeStore {
		fs.mkdirSync(path.dirname(dbPath), { recursive: true });
		return openSqliteDatabaseSync(dbPath, db => new EditOutcomeStore(db), { recoverCorruption: true });
	}

	/** Record one outcome. An outcome with a `source` already stored is ignored. */
	record(row: EditOutcomeRow): void {
		this.#insert.run(
			row.ts ?? Date.now(),
			row.model,
			row.mode,
			row.failed ? 1 : 0,
			row.kind ?? null,
			row.source ?? null,
		);
	}

	/** Record many outcomes in one transaction; returns how many were new. */
	recordAll(rows: readonly EditOutcomeRow[]): number {
		let added = 0;
		const insertAll = this.#db.transaction((batch: readonly EditOutcomeRow[]) => {
			for (const row of batch) {
				const result = this.#insert.run(
					row.ts ?? Date.now(),
					row.model,
					row.mode,
					row.failed ? 1 : 0,
					row.kind ?? null,
					row.source ?? null,
				);
				added += result.changes;
			}
		});
		insertAll(rows);
		return added;
	}

	/** The evidence {@link selectEditMode} scores `model` with. */
	evidence(model: string, now: number = Date.now()): EditModeEvidence {
		const own = this.#own.all(model, now - RETENTION_DAYS * DAY_MS, WINDOW_CALLS);
		const pooled = this.#pooled.all(now - POOL_DAYS * DAY_MS, model);
		return { model: toModeStats(own), pooled: toModeStats(pooled) };
	}

	/** Per (model, mode) totals with a failure-kind breakdown, most-used models first. */
	summary(): EditOutcomeSummary[] {
		const totals = this.#db
			.prepare<{ model: string; mode: string; calls: number; failures: number }, []>(
				"SELECT model, mode, COUNT(*) AS calls, SUM(failed) AS failures FROM outcomes GROUP BY model, mode ORDER BY calls DESC",
			)
			.all();
		const kinds = this.#db
			.prepare<KindRow, []>(
				"SELECT model, mode, kind, COUNT(*) AS n FROM outcomes WHERE failed = 1 GROUP BY model, mode, kind",
			)
			.all();
		const byPair = new Map<string, Record<string, number>>();
		for (const row of kinds) {
			const key = `${row.model}\u0000${row.mode}`;
			const bucket = byPair.get(key) ?? {};
			bucket[row.kind ?? "unknown"] = row.n;
			byPair.set(key, bucket);
		}
		return totals.map(row => ({
			model: row.model,
			mode: row.mode,
			calls: row.calls,
			failures: row.failures,
			kinds: byPair.get(`${row.model}\u0000${row.mode}`) ?? {},
		}));
	}

	close(): void {
		this.#db.close();
	}
}

let shared: EditOutcomeStore | null | undefined;
let unregisterShared: (() => void) | undefined;

/**
 * Process-wide store, opened on first use and closed at exit. `undefined` when it cannot be opened (logged
 * once; selection falls back to the configured default) and under the test runner unless `OMP_EDIT_STATS_DB`
 * points it at a scratch file, so the user's real history is neither read nor written by tests.
 */
export function sharedEditOutcomeStore(): EditOutcomeStore | undefined {
	if (isBunTestRuntime() && !process.env.OMP_EDIT_STATS_DB) return undefined;
	if (shared === undefined) {
		try {
			const store = EditOutcomeStore.open();
			unregisterShared = postmortem.register("edit-stats", () => store.close(), { exitOnly: true });
			shared = store;
		} catch (error) {
			logger.warn("edit stats unavailable; edit mode stays at its configured default", { error: String(error) });
			shared = null;
		}
	}
	return shared ?? undefined;
}

/** Test hook: close the shared store and forget every cached decision. */
export function resetAdaptiveEditModes(): void {
	unregisterShared?.();
	unregisterShared = undefined;
	shared?.close();
	shared = undefined;
	decisions.clear();
}

/**
 * Decisions are made once per process for each (model, default) pair. A mode that changed mid-session would
 * swap the tool schema, the prompt and the hashline anchors on `read` output under the model's feet.
 */
const decisions = new Map<string, EditMode>();

/** The mode to use for `model` given its configured default `fallback`; stable for the life of the process. */
export function adaptiveEditMode(model: string, fallback: EditMode): EditMode {
	if (!ADAPTIVE_CANDIDATES.includes(fallback)) return fallback;
	const key = `${model}\u0000${fallback}`;
	const cached = decisions.get(key);
	if (cached) return cached;
	let chosen = fallback;
	const store = sharedEditOutcomeStore();
	if (store) {
		try {
			const evidence = store.evidence(model);
			chosen = selectEditMode(fallback, evidence);
			if (chosen !== fallback) {
				logger.info("Adaptive edit mode switched", {
					model,
					from: fallback,
					to: chosen,
					scoreFrom: modeScore(fallback, evidence),
					scoreTo: modeScore(chosen, evidence),
				});
			}
		} catch (error) {
			logger.warn("edit mode selection failed; using the configured default", { model, error: String(error) });
		}
	}
	decisions.set(key, chosen);
	return chosen;
}

/** Outcome of a native edit apply, as far as the recorder needs it. */
export interface EditApplyOutcome {
	isError: boolean;
	errorKind?: string | null;
}

/**
 * Record a finished `edit` call. Failures the mode did not cause (I/O, plan mode, no-op, missing file) are
 * skipped, and recording never throws into the edit path.
 */
export function recordEditOutcome(model: string | undefined, mode: EditMode, outcome: EditApplyOutcome): void {
	if (!model) return;
	if (outcome.isError && !isModeFailureKind(outcome.errorKind)) return;
	try {
		sharedEditOutcomeStore()?.record({
			model,
			mode,
			failed: outcome.isError,
			kind: outcome.isError ? (outcome.errorKind ?? undefined) : undefined,
		});
	} catch (error) {
		logger.debug("edit outcome not recorded", { error: String(error) });
	}
}

/** Whether a failed edit's `errorKind` counts against its mode. */
export function isModeFailureKind(kind: string | null | undefined): boolean {
	return kind !== undefined && kind !== null && MODE_FAILURE_KINDS.has(kind);
}
