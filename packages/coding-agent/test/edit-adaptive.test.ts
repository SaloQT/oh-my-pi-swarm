import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { readSessionEditOutcomes } from "@oh-my-pi/pi-coding-agent/cli/edit-stats-cli";
import {
	EditOutcomeStore,
	type EditModeEvidence,
	recordEditOutcome,
	resetAdaptiveEditModes,
	selectEditMode,
} from "@oh-my-pi/pi-coding-agent/edit/adaptive";
import { cfgEditAdaptive, cfgEditMode, cfgEditModelVariants } from "@oh-my-pi/pi-coding-agent/edit/settings";
import { resolveEditMode } from "@oh-my-pi/pi-coding-agent/utils/edit-mode";
import { type EditMode } from "@oh-my-pi/pi-coding-agent/tools/details/edit";
import { TempDir } from "@oh-my-pi/pi-utils";

function evidence(
	parts: Partial<Record<"own" | "pooled", Partial<Record<"hashline" | "replace", [number, number]>>>>,
): EditModeEvidence {
	const toStats = (modes: Partial<Record<"hashline" | "replace", [number, number]>> = {}) => ({
		...(modes.hashline ? { hashline: { calls: modes.hashline[0], failures: modes.hashline[1] } } : {}),
		...(modes.replace ? { replace: { calls: modes.replace[0], failures: modes.replace[1] } } : {}),
	});
	return { model: toStats(parts.own), pooled: toStats(parts.pooled) };
}

describe("selectEditMode", () => {
	test("keeps the default for a model with no record, whatever the rest of the fleet sees", () => {
		const fleet: { hashline: [number, number]; replace: [number, number] } = {
			hashline: [100, 40],
			replace: [100, 1],
		};
		expect(selectEditMode("hashline", evidence({ pooled: fleet }))).toBe("hashline");
		// A handful of calls is not a record either.
		expect(selectEditMode("hashline", evidence({ own: { hashline: [5, 5] }, pooled: fleet }))).toBe("hashline");
	});

	test("moves a model off hashline once its own failures are high and replace works for the fleet", () => {
		const picked = selectEditMode(
			"hashline",
			evidence({ own: { hashline: [40, 12] }, pooled: { hashline: [100, 15], replace: [100, 3] } }),
		);
		expect(picked).toBe("replace");
	});

	test("a couple of failures do not send a model to a mode it has never run", () => {
		const fleet = { hashline: [100, 17], replace: [100, 3] } satisfies Record<string, [number, number]>;
		expect(selectEditMode("hashline", evidence({ own: { hashline: [30, 2] }, pooled: fleet }))).toBe("hashline");
		expect(selectEditMode("hashline", evidence({ own: { hashline: [30, 3] }, pooled: fleet }))).toBe("replace");
	});

	test("a mode the model has proven stays chosen after the default's own record is gone", () => {
		const picked = selectEditMode(
			"hashline",
			evidence({ own: { replace: [60, 2] }, pooled: { hashline: [100, 17], replace: [100, 3] } }),
		);
		expect(picked).toBe("replace");
	});

	test("never abandons a default that rarely fails", () => {
		const picked = selectEditMode(
			"hashline",
			evidence({ own: { hashline: [100, 3], replace: [100, 0] }, pooled: { hashline: [100, 15] } }),
		);
		expect(picked).toBe("hashline");
	});

	test("needs a clear win, not a marginal one, to switch", () => {
		const picked = selectEditMode("hashline", evidence({ own: { hashline: [100, 10], replace: [100, 8] } }));
		expect(picked).toBe("hashline");
	});

	test("moves a replace-by-family model back to hashline when replace keeps failing for it", () => {
		const picked = selectEditMode("replace", evidence({ own: { replace: [100, 30], hashline: [100, 5] } }));
		expect(picked).toBe("hashline");
	});

	test("leaves modes it does not choose between alone", () => {
		const bad = evidence({ own: { hashline: [100, 50], replace: [100, 0] } });
		for (const mode of ["patch", "apply_patch", "sloppy"] as const satisfies readonly EditMode[]) {
			expect(selectEditMode(mode, bad)).toBe(mode);
		}
	});
});

describe("edit outcome store and resolveEditMode", () => {
	let dir: TempDir;
	let dbPath: string;
	const originalDb = Bun.env.OMP_EDIT_STATS_DB;
	const originalStrict = Bun.env.PI_STRICT_EDIT_MODE;
	const originalVariant = Bun.env.PI_EDIT_VARIANT;

	beforeEach(() => {
		dir = TempDir.createSync("@omp-edit-adaptive-");
		dbPath = dir.join("edit-stats.db");
		Bun.env.OMP_EDIT_STATS_DB = dbPath;
		delete Bun.env.PI_STRICT_EDIT_MODE;
		delete Bun.env.PI_EDIT_VARIANT;
		resetAdaptiveEditModes();
	});

	afterEach(() => {
		resetAdaptiveEditModes();
		if (originalDb === undefined) delete Bun.env.OMP_EDIT_STATS_DB;
		else Bun.env.OMP_EDIT_STATS_DB = originalDb;
		if (originalStrict === undefined) delete Bun.env.PI_STRICT_EDIT_MODE;
		else Bun.env.PI_STRICT_EDIT_MODE = originalStrict;
		if (originalVariant === undefined) delete Bun.env.PI_EDIT_VARIANT;
		else Bun.env.PI_EDIT_VARIANT = originalVariant;
		dir.removeSync();
	});

	function seed(model: string, mode: EditMode, calls: number, failures: number): void {
		const store = EditOutcomeStore.open(dbPath);
		try {
			const now = Date.now();
			store.recordAll(
				Array.from({ length: calls }, (_, i) => ({
					model,
					mode,
					failed: i < failures,
					kind: i < failures ? "unseen_lines" : undefined,
					ts: now - i,
				})),
			);
		} finally {
			store.close();
		}
	}

	function session(activeModel: string, configure?: (settings: Settings) => void) {
		const settings = Settings.isolated();
		cfgEditMode.set(settings, "hashline");
		configure?.(settings);
		return { settings, getActiveModelString: () => activeModel };
	}

	function seedFleet(): void {
		seed("acme/steady", "hashline", 40, 6);
		seed("acme/steady", "replace", 40, 1);
	}

	test("a model whose hashline edits keep failing is served replace; others keep hashline", () => {
		seedFleet();
		seed("acme/weak", "hashline", 30, 10);

		expect(resolveEditMode(session("acme/weak"))).toBe("replace");
		expect(resolveEditMode(session("acme/unseen"))).toBe("hashline");
	});

	test("explicit configuration still outranks the record", () => {
		seedFleet();
		seed("acme/weak", "hashline", 30, 10);

		const pinned = session("acme/weak", settings => cfgEditModelVariants.set(settings, { "acme/weak": "hashline" }));
		expect(resolveEditMode(pinned)).toBe("hashline");
		expect(resolveEditMode(session("acme/weak", settings => cfgEditAdaptive.set(settings, false)))).toBe("hashline");
		expect(resolveEditMode(session("acme/weak", settings => cfgEditMode.set(settings, "apply_patch")))).toBe(
			"apply_patch",
		);

		Bun.env.PI_STRICT_EDIT_MODE = "1";
		expect(resolveEditMode(session("acme/weak"))).toBe("hashline");
		delete Bun.env.PI_STRICT_EDIT_MODE;

		Bun.env.PI_EDIT_VARIANT = "hashline";
		expect(resolveEditMode(session("acme/weak"))).toBe("hashline");
	});

	test("a model keeps its mode for the life of the process even as new outcomes arrive", () => {
		seedFleet();
		expect(resolveEditMode(session("acme/late"))).toBe("hashline");

		seed("acme/late", "hashline", 30, 12);
		expect(resolveEditMode(session("acme/late"))).toBe("hashline");

		resetAdaptiveEditModes();
		expect(resolveEditMode(session("acme/late"))).toBe("replace");
	});

	test("recordEditOutcome counts the mode's own failures and ignores environment errors", () => {
		recordEditOutcome("acme/rec", "hashline", { isError: false });
		recordEditOutcome("acme/rec", "hashline", { isError: true, errorKind: "unseen_lines" });
		recordEditOutcome("acme/rec", "hashline", { isError: true, errorKind: "io" });
		recordEditOutcome("acme/rec", "hashline", { isError: true, errorKind: "file_not_found" });
		recordEditOutcome("acme/rec", "hashline", { isError: true, errorKind: "no_change" });
		recordEditOutcome(undefined, "hashline", { isError: true, errorKind: "parse" });
		resetAdaptiveEditModes();

		const store = EditOutcomeStore.open(dbPath);
		try {
			expect(store.summary()).toEqual([
				{ model: "acme/rec", mode: "hashline", calls: 2, failures: 1, kinds: { unseen_lines: 1 } },
			]);
		} finally {
			store.close();
		}
	});

	test("importing session logs reads the mode from the call arguments and is idempotent", async () => {
		const stamp = new Date(Date.now() - 60_000).toISOString();
		const message = (body: unknown) => JSON.stringify({ type: "message", timestamp: stamp, message: body });
		const call = (id: string, args: unknown) =>
			message({
				role: "assistant",
				provider: "acme",
				model: "weak",
				content: [{ type: "toolCall", id, name: "edit", arguments: args }],
			});
		const result = (id: string, isError: boolean, errorKind?: string) =>
			message({
				role: "toolResult",
				toolCallId: id,
				toolName: "edit",
				isError,
				details: { errorKind },
				content: [],
			});
		const lines = [
			call("a", { input: "[src/a.ts#AB12]\nPUT 3.=3:\n x" }),
			result("a", true, "unseen_lines"),
			call("b", { path: "src/a.ts", old_string: "x", new_string: "y" }),
			result("b", false),
			call("c", { input: "[src/a.ts#AB12]\nCUT 1" }),
			result("c", true, "io"),
			call("d", { input: "not an edit payload we can classify" }),
			result("d", false),
			JSON.stringify({ type: "custom", customType: "tool_execution_start" }),
		];
		const file = dir.join("session.jsonl");
		await Bun.write(file, `${lines.join("\n")}\n`);

		const rows = await readSessionEditOutcomes(file, "group/session.jsonl");
		expect(rows.map(row => [row.model, row.mode, row.failed, row.kind])).toEqual([
			["acme/weak", "hashline", true, "unseen_lines"],
			["acme/weak", "replace", false, undefined],
		]);

		const store = EditOutcomeStore.open(dbPath);
		try {
			expect(store.recordAll(rows)).toBe(2);
			expect(store.recordAll(rows)).toBe(0);
			expect(store.summary().map(row => [row.mode, row.calls, row.failures])).toEqual([
				["hashline", 1, 1],
				["replace", 1, 0],
			]);
		} finally {
			store.close();
		}
	});
});
