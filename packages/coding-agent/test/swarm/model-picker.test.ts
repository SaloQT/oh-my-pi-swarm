import { describe, expect, it } from "bun:test";
import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { chooseSwarmModels } from "../../src/swarm/model-picker";
import { TempDir } from "@oh-my-pi/pi-utils";
import { readSwarmModels, saveSwarmModels } from "../../src/swarm/model-choices";

const chat = ["a", "b", "c"].map(id => createMockModel({ id }));
describe("manual swarm model selection", () => {
	it("asks for three exact identities, including when the same model is chosen twice", async () => {
		const roles: string[] = [];
		const answers = ["mock/b", "mock/b", "mock/a"];
		const picks = await chooseSwarmModels(chat, chat.slice(0, 2), async (title, options) => {
			roles.push(title);
			expect(options).toContain("mock/a");
			expect(options.includes("mock/c")).toBe(roles.length === 1);
			return answers.shift();
		});
		expect(roles).toEqual(["Choose the swarm lead", "Choose the worker model", "Choose the reviewer model"]);
		expect(picks).toEqual({ lead: "mock/b", worker: "mock/b", reviewer: "mock/a" });
	});

	it("cancels without accepting a partial lineup or an unknown response", async () => {
		let calls = 0;
		expect(await chooseSwarmModels(chat, chat, async () => (++calls === 1 ? "mock/a" : undefined))).toBeUndefined();
		expect(calls).toBe(2);
		expect(await chooseSwarmModels(chat, chat, async () => "not-in-the-list")).toBeUndefined();
	});

	it("requires a usable catalog and prompts even when there is only one option", async () => {
		let calls = 0;
		const pick = async () => {
			calls++;
			return "mock/a";
		};
		await expect(chooseSwarmModels([], [], pick)).rejects.toThrow("No chat models");
		await expect(chooseSwarmModels(chat, [], pick)).rejects.toThrow("allowlist");
		expect(await chooseSwarmModels([chat[0]!], [chat[0]!], pick)).toEqual({
			lead: "mock/a",
			worker: "mock/a",
			reviewer: "mock/a",
		});
		expect(calls).toBe(3);
	});

	it("scopes saved consent to the board and root conversation when resuming", async () => {
		using dir = TempDir.createSync("swarm-models-");
		const choices = { lead: "mock/c", worker: "mock/a", reviewer: "mock/b" };
		saveSwarmModels(dir.path(), "root-session", "swarm-one", choices, [choices.worker, choices.reviewer]);
		expect(readSwarmModels(dir.path(), "root-session", "swarm-one")?.choices).toEqual(choices);
		expect(readSwarmModels(dir.path(), "other-session", "swarm-one")).toBeUndefined();
		expect(readSwarmModels(dir.path(), "root-session", "swarm-two")).toBeUndefined();
	});
});
