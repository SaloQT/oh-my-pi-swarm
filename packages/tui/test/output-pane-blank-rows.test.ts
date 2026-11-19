import { beforeAll, describe, expect, it } from "bun:test";
import { condenseBlankRows, formatOutputPaneLines } from "@oh-my-pi/pi-tui/render/output-pane";
import { initTheme, theme } from "@oh-my-pi/pi-tui/theme";

beforeAll(async () => {
	await initTheme(false);
});

const pane = (text: string) =>
	formatOutputPaneLines({ lines: text.split("\n"), expanded: false, collapsedMaxLines: 100 }, theme).lines.map(row =>
		row.trimEnd(),
	);

describe("condenseBlankRows", () => {
	it("collapses a run of blank rows to one and drops edges", () => {
		expect(condenseBlankRows(["", "", "a", "", "", "", "b", "", ""])).toEqual(["a", "", "b"]);
	});

	it("treats ANSI-only and whitespace-only rows as blank", () => {
		expect(condenseBlankRows(["\x1b[32m\x1b[0m", "   ", "a", "\t", "b"])).toEqual(["a", "", "b"]);
	});

	it("returns the same array when nothing needs collapsing", () => {
		const lines = ["a", "", "b"];
		expect(condenseBlankRows(lines)).toBe(lines);
	});

	it("honours a larger cap", () => {
		expect(condenseBlankRows(["a", "", "", "", "b"], 2)).toEqual(["a", "", "", "b"]);
	});
});

describe("formatOutputPaneLines", () => {
	it("renders one blank row where the command printed a run of them", () => {
		expect(pane("test result: ok. 131 passed\n\n\n\nWall: 35.03s")).toEqual([
			"test result: ok. 131 passed",
			"",
			"Wall: 35.03s",
		]);
	});

	it("keeps blank rows that carry content, and single blank rows", () => {
		expect(pane("a\n\nb")).toEqual(["a", "", "b"]);
	});
});
