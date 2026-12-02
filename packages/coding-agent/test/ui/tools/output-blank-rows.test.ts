/**
 * Tool output shows one blank row where a command printed a run of them, and none before the
 * first or after the last content row; the result text itself keeps every row.
 */
import { describe, expect, it } from "bun:test";
import { staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import "../../../src/ui/styles/tools";
import { bashPresenter } from "../../../src/ui/tools/bash";
import { defaultPresenter } from "../../../src/ui/tools/default";
import { condenseBlankRows } from "../../../src/ui/tools/run";
import { ToolCall } from "../../../src/ui/transcript/tool-block";
import { plainToolRows } from "./screens";

describe("condenseBlankRows", () => {
	it("collapses a run of blank rows to one and drops the blank edges", () => {
		expect(condenseBlankRows(["", "", "a", "", "", "", "b", "", ""])).toEqual(["a", "", "b"]);
	});

	it("treats rows holding only color codes or whitespace as blank", () => {
		expect(condenseBlankRows(["\x1b[32m\x1b[0m", "   ", "a", "\t", "b"])).toEqual(["a", "", "b"]);
	});

	it("hands back the same rows when nothing needs collapsing", () => {
		const lines = ["a", "", "b"];
		expect(condenseBlankRows(lines)).toBe(lines);
	});

	it("honours a larger cap", () => {
		expect(condenseBlankRows(["a", "", "", "", "b"], 2)).toEqual(["a", "", "", "b"]);
	});
});

/** The painted rows from the first row containing `from` through the first containing `to`. */
function between(rows: readonly string[], from: string, to: string): string[] {
	const start = rows.findIndex(row => row.includes(from));
	const end = rows.findIndex(row => row.includes(to));
	expect(start).toBeGreaterThanOrEqual(0);
	expect(end).toBeGreaterThan(start);
	return rows.slice(start, end + 1);
}

describe("tool cards", () => {
	const env = staticEnvironment(loadThemeSync("dark"));
	const output = "\n\ntest result: ok. 131 passed\n\n\n\nWall: 35.03s\n\n";

	it("draw one blank row in a bash run where the command printed several", () => {
		const call = new ToolCall({ id: "bash-1", name: "bash", presenter: bashPresenter, args: { command: "cargo t" } });
		call.setExecutionStarted();
		call.updateResult({ content: [{ type: "text", text: output }] }, false);
		call.setExpanded(true);
		const rows = between(plainToolRows(call, env), "test result", "Wall:");
		expect(rows.length).toBe(3);
		expect(rows[1]!.replace(/[│|]/g, "").trim()).toBe("");
	});

	it("draw one blank row in the generic card and keep the result text intact", () => {
		const result = { content: [{ type: "text", text: output }] };
		const call = new ToolCall({ id: "x-1", name: "custom_tool", presenter: defaultPresenter, args: {} });
		call.updateResult(result, false);
		call.setExpanded(true);
		const rows = between(plainToolRows(call, env), "test result", "Wall:");
		expect(rows.length).toBe(3);
		expect(result.content[0]!.text).toBe(output);
	});
});
