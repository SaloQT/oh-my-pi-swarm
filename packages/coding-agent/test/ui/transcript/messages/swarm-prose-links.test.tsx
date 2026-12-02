/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * Board links in assistant prose: while the host routes the `swarm` scheme, a `swarm://` link draws
 * its label alone as a click target carrying the live board URI (never a resolved snapshot file);
 * without the scheme it is ordinary link text.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { AssistantMessage } from "@oh-my-pi/pi-ai";
import { paintNode, staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { setLinkSchemes } from "@oh-my-pi/pi-tui/term/painters/md";
import { stripEscapes } from "@oh-my-pi/pi-tui/text/ansi";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import { Transcript } from "../../../../src/ui/shell/transcript";
import { AssistantMessageBlock } from "../../../../src/ui/transcript/messages/assistant-message";
import "../../../../src/ui/styles/messages";

const URL = "swarm://test-swarm?tab=overview&since=2";

function reply(text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-responses",
		provider: "openai",
		model: "test-model",
		stopReason: "stop",
		timestamp: 0,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
	};
}

/** The reply painted at 80 columns: its plain rows and the hrefs of its link hits. */
function paint(text: string): { rows: string[]; hrefs: string[] } {
	const transcript = new Transcript();
	const linkTargets = new Map([[URL, "file:///tmp/board.snapshot.md"]]);
	const block = transcript.append(() => (
		<AssistantMessageBlock model={{ message: reply(text), finalized: true, linkTargets }} />
	));
	const painted = paintNode(staticEnvironment(loadThemeSync("dark")), block.node, 80);
	return {
		rows: painted.rows.map(row => stripEscapes(row)),
		hrefs: (painted.hits ?? []).flatMap(hit => (hit.item === undefined ? [] : [hit.item])),
	};
}

afterEach(() => setLinkSchemes([]));

describe("board links in assistant prose", () => {
	test.each([`Ready.\n[Board](${URL})\nNext step.`, `[**Board**](${URL})`, `[Board][board]\n\n[board]: ${URL}`])(
		"draw the label as a click target for the live board URI: %s",
		source => {
			setLinkSchemes(["swarm"]);
			const { rows, hrefs } = paint(source);
			expect(rows.join("\n")).toContain("Board");
			expect(rows.join("\n")).not.toContain("swarm://");
			expect(hrefs).toEqual([URL]);
		},
	);

	test.each([`Open it: <${URL}>`, URL, `Open it:\n${URL}.`, `Open it (${URL}), then wait.`])(
		"route a bare or angle-bracket address with the live URI, not the resolved snapshot: %s",
		source => {
			setLinkSchemes(["swarm"]);
			const { rows, hrefs } = paint(source);
			expect(hrefs).toEqual([URL]);
			expect(rows.join("\n")).not.toContain("snapshot");
		},
	);

	test("leave an address glued to a word or path as text", () => {
		setLinkSchemes(["swarm"]);
		for (const source of [`path/${URL}`, `word${URL}`]) expect(paint(source).hrefs).toEqual([]);
	});

	test("are no click targets while the scheme is not routed", () => {
		const { hrefs } = paint(`[Board](${URL})`);
		expect(hrefs).toEqual([]);
	});

	test("leave code and images alone", () => {
		setLinkSchemes(["swarm"]);
		for (const source of [`\`[Board](${URL})\``, `\`\`\`md\n[Board](${URL})\n\`\`\``, `![Board](${URL})`])
			expect(paint(source).hrefs).toEqual([]);
	});
});
