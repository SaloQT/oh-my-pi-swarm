import { describe, expect, test } from "bun:test";
import { streamSimple } from "@oh-my-pi/pi-ai/stream";
import type { Context, Model, TSchema } from "@oh-my-pi/pi-ai/types";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";

// Shape of the `swarm` tool: a discriminated union keyed on `action`, with no root `type`.
const actionUnion = {
	anyOf: [
		{
			type: "object",
			properties: { i: { type: "string" }, action: { const: "status" } },
			required: ["action", "i"],
			additionalProperties: false,
		},
		{
			type: "object",
			properties: { i: { type: "string" }, action: { const: "kill" }, name: { type: "string" } },
			required: ["action", "i", "name"],
			additionalProperties: false,
		},
	],
} as unknown as TSchema;

const context: Context = {
	systemPrompt: ["be terse"],
	messages: [{ role: "user", content: "hi", timestamp: 0 }],
	tools: [{ name: "swarm", description: "Manage the team", parameters: actionUnion }],
};

interface ToolSchemaPayload {
	toolConfig: { tools: { toolSpec: { name: string; inputSchema: { json: Record<string, unknown> } } }[] };
}

function isToolSchemaPayload(payload: unknown): payload is ToolSchemaPayload {
	if (typeof payload !== "object" || payload === null || !("toolConfig" in payload)) return false;
	const toolConfig = payload.toolConfig;
	return (
		typeof toolConfig === "object" && toolConfig !== null && "tools" in toolConfig && Array.isArray(toolConfig.tools)
	);
}

async function capture(model: Model<"bedrock-converse-stream">): Promise<ToolSchemaPayload> {
	const controller = new AbortController();
	const { promise, resolve, reject } = Promise.withResolvers<ToolSchemaPayload>();
	void streamSimple(model, context, {
		apiKey: "test-key",
		signal: controller.signal,
		onPayload: payload => {
			if (isToolSchemaPayload(payload)) resolve(payload);
			else reject(new Error("expected a Bedrock request payload with toolConfig.tools"));
			controller.abort();
			return undefined;
		},
	});
	return promise;
}

describe("Bedrock tool input schemas", () => {
	test("merges a union-rooted tool schema into one object root", async () => {
		const model = getBundledModel<"bedrock-converse-stream">("amazon-bedrock", "us.anthropic.claude-opus-5");
		if (!model) throw new Error("missing bundled Bedrock model");
		const payload = await capture(model);
		const json = payload.toolConfig.tools[0].toolSpec.inputSchema.json;
		expect(json.type).toBe("object");
		expect(json.anyOf).toBeUndefined();
		expect(Object.keys(json.properties as object).sort()).toEqual(["action", "i", "name"]);
		expect(json.required).toEqual(["i", "action"]);
	});
});
