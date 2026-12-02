/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * The terminal transcript heads a shown thinking block with a `▸ thinking` label and indents the
 * reasoning under it, so reasoning cannot read as the answer; hidden thinking draws neither.
 */
import { describe, expect, test } from "bun:test";
import type { AssistantMessage } from "@oh-my-pi/pi-ai";
import { paintNode, staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { stripEscapes } from "@oh-my-pi/pi-tui/text/ansi";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import { Transcript } from "../../../../src/ui/shell/transcript";
import { AssistantMessageBlock } from "../../../../src/ui/transcript/messages/assistant-message";
import "../../../../src/ui/styles/messages";

function thinkingReply(thinking: string, text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [
			{ type: "thinking", thinking },
			{ type: "text", text },
		],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4-5",
		stopReason: "stop",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		timestamp: 1,
	};
}

/** The reply's terminal rows at 80 columns, escapes stripped. */
function drawn(message: AssistantMessage, hideThinking: boolean): string[] {
	const transcript = new Transcript();
	const block = transcript.append(() => (
		<AssistantMessageBlock model={{ message, finalized: true, hideThinking, expandThinking: true }} />
	));
	return paintNode(staticEnvironment(loadThemeSync("dark")), block.node, 80).rows.map(row => stripEscapes(row));
}

describe("terminal thinking block", () => {
	test("labels the block and indents its body under the label", () => {
		const rows = drawn(thinkingReply("deliberating about the shape", "the answer"), false);
		const label = rows.findIndex(row => row.trim() === "▸ thinking");
		const body = rows.findIndex(row => row.includes("deliberating about the shape"));
		const answer = rows.findIndex(row => row.includes("the answer"));
		expect(label).toBeGreaterThanOrEqual(0);
		expect(body).toBeGreaterThan(label);
		expect(answer).toBeGreaterThan(body);
		const indent = (row: string): number => row.length - row.trimStart().length;
		expect(indent(rows[body]!)).toBe(indent(rows[label]!) + 2);
		expect(indent(rows[answer]!)).toBe(indent(rows[label]!));
	});

	test("draws neither the label nor the reasoning for hidden thinking", () => {
		const rows = drawn(thinkingReply("hidden reasoning", "only the answer"), true).join("\n");
		expect(rows).not.toContain("hidden reasoning");
		expect(rows).not.toContain("▸ thinking");
		expect(rows).toContain("only the answer");
	});
});
