import { beforeAll, describe, expect, it } from "bun:test";
import type { AssistantMessage } from "@oh-my-pi/pi-ai";
import { AssistantMessageComponent } from "@oh-my-pi/pi-tui/chat/assistant-message";
import { setNativeRendering } from "@oh-my-pi/pi-tui/native/state";
import { initTheme } from "@oh-my-pi/pi-tui/theme";

beforeAll(async () => {
	await initTheme(false);
	setNativeRendering(false);
});

function thinkingMessage(thinking: string, text?: string): AssistantMessage {
	const content: AssistantMessage["content"] = [{ type: "thinking", thinking }];
	if (text !== undefined) content.push({ type: "text", text });
	return {
		role: "assistant",
		content,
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

const drawn = (message: AssistantMessage) =>
	Bun.stripANSI(new AssistantMessageComponent(message).render(80).join("\n"));

describe("classic transcript thinking block", () => {
	it("labels the block and indents its body so reasoning cannot read as the answer", () => {
		const rendered = drawn(thinkingMessage("deliberating about the shape", "the answer"));
		const lines = rendered.split("\n");

		expect(rendered).toContain("▸ thinking");
		expect(rendered).toContain("deliberating about the shape");
		expect(rendered).toContain("the answer");

		// The label owns its own line, above the reasoning, which is indented under it.
		const labelIndex = lines.findIndex(line => line.includes("▸ thinking"));
		expect(labelIndex).toBeGreaterThanOrEqual(0);
		const bodyLine = lines.findIndex(line => line.includes("deliberating about the shape"));
		expect(bodyLine).toBeGreaterThan(labelIndex);
		expect(lines[bodyLine]).toMatch(/^ {3}/);
	});

	it("draws nothing for a hidden thinking block", () => {
		// Second ctor arg is hideThinkingBlock, not "streaming".
		const component = new AssistantMessageComponent(thinkingMessage("hidden reasoning", "only the answer"), true);
		component.setHideThinkingBlock(true);
		const rendered = Bun.stripANSI(component.render(80).join("\n"));
		expect(rendered).not.toContain("hidden reasoning");
		expect(rendered).not.toContain("▸ thinking");
		expect(rendered).toContain("only the answer");
	});
});
