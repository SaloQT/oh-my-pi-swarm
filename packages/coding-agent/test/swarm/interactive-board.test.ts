/**
 * The swarm board inside the real interactive mode on an in-memory terminal: opening it (Alt+B,
 * `/swarm`, a painted `swarm://` link), live updates, Escape back to the composer, the
 * `swarm.enabled` gate, the custom page and its navigation back into the board, and the swarm
 * status row above the composer.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { Agent } from "@oh-my-pi/pi-agent-core";
import type { UiNode } from "@oh-my-pi/pi-tui";
import { bubbleEvent, pathTo } from "@oh-my-pi/pi-tui/dispatch";
import { routedLinkSchemes } from "@oh-my-pi/pi-tui/term/painters/md";
import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import { TempDir } from "@oh-my-pi/pi-utils";
import { ModelRegistry } from "../../src/config/model-registry";
import { resetSettingsForTest, Settings } from "../../src/config/settings";
import { InteractiveMode } from "../../src/modes/interactive-mode";
import { cfgTuiMouse } from "../../src/modes/settings";
import { AgentRegistry } from "../../src/registry/agent-registry";
import { AgentSession } from "../../src/session/agent-session";
import { AuthStorage } from "../../src/session/auth-storage";
import { SessionManager } from "../../src/session/session-manager";
import { executeBuiltinSlashCommand } from "../../src/slash-commands/builtin-registry";
import { BoardStore } from "../../src/swarm/board-store";
import { SwarmRuntime } from "../../src/swarm/runtime";
import { cfgSwarmBoardTab, cfgSwarmEnabled } from "../../src/swarm/settings";
import { initTheme } from "../../src/ui/theme/service";
import { EventBus } from "../../src/utils/event-bus";
import * as externalOpener from "../../src/utils/open";
import { createModeTerminal, type ModeTerminal, pressKey, renderRows } from "../helpers/mode-terminal";
import { addWorker, makeMember, SWARM_CAPABILITIES } from "./fixtures";

let directory: TempDir;
let auth: AuthStorage;
let session: AgentSession;
let mode: InteractiveMode;
let term: ModeTerminal;
let runtime: SwarmRuntime;
let store: BoardStore;

const actor = { id: "test-swarm", name: "coordinator", agentId: "coordinator-agent" };

beforeAll(() => {
	initTheme();
});
beforeEach(async () => {
	resetSettingsForTest();
	directory = TempDir.createSync("@omp-swarm-ui-");
	await Settings.init({ inMemory: true, cwd: directory.path() });
	auth = await AuthStorage.create(path.join(directory.path(), "auth.db"));
	const models = new ModelRegistry(auth);
	const model = models.find("anthropic", "claude-sonnet-4-5");
	if (!model) throw new Error("The test model must be registered");
	const sessions = SessionManager.create(directory.path(), directory.path());
	session = new AgentSession({
		agent: new Agent({ initialState: { model, systemPrompt: ["UI test"], tools: [], messages: [] } }),
		sessionManager: sessions,
		settings: Settings.isolated(),
		modelRegistry: models,
	});
	const artifacts = sessions.getArtifactsDir();
	if (!artifacts) throw new Error("The test session must have an artifacts directory");
	store = BoardStore.create(path.join(artifacts, "swarm"), {
		id: "test-swarm",
		title: "UI proof",
		coordinator: makeMember("coordinator-agent", { role: "coordinator", wakeMode: null }),
		capabilities: { ...SWARM_CAPABILITIES, customPage: true },
	});
	runtime = SwarmRuntime.local();
	runtime.open(store.dir);
	term = createModeTerminal({ columns: 80, rows: 24 });
	mode = new InteractiveMode(session, "test", () => {}, undefined, undefined, new EventBus(), term.frame);
	await mode.init({ suppressWelcomeIntro: true });
	void mode.getUserInput();
	await term.settle();
});
afterEach(async () => {
	vi.useRealTimers();
	mode?.stop();
	await mode?.shell.stop();
	term?.dispose();
	await session?.dispose();
	SwarmRuntime.resetGlobalForTests();
	AgentRegistry.resetGlobalForTests();
	auth?.close();
	vi.restoreAllMocks();
	directory?.removeSync();
	resetSettingsForTest();
});

/** Poll `ready` in real time; throws with the screen after `timeoutMs`. */
async function until(ready: () => boolean, timeoutMs = 5000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!ready()) {
		if (Date.now() > deadline) throw new Error(`condition never held; viewport:\n${term.screen().join("\n")}`);
		await Bun.sleep(5);
	}
}

function findNode(root: UiNode, test: (node: UiNode) => boolean): UiNode | undefined {
	if (test(root)) return root;
	for (const child of root.children()) {
		const hit = findNode(child, test);
		if (hit) return hit;
	}
	return undefined;
}

/** The mounted board sheet's root (`key="swarm"`) among the open overlays, if any. */
function boardNode(): UiNode | undefined {
	for (const overlay of mode.shell.overlays.nodes().toReversed()) {
		const hit = findNode(overlay, node => node.key() === "swarm");
		if (hit) return hit;
	}
	return undefined;
}

function board(): UiNode {
	const node = boardNode();
	if (!node) throw new Error(`no board on screen; viewport:\n${term.screen().join("\n")}`);
	return node;
}

/**
 * The open overlay holding the board: the same layer while a board is reused. (The sheet's own
 * root is rebuilt on every update, so it is no identity.)
 */
function boardLayer(): UiNode {
	const node = board();
	const layer = mode.shell.overlays.nodes().find(overlay => findNode(overlay, candidate => candidate === node));
	if (!layer) throw new Error("the board is in no overlay");
	return layer;
}

function boardPart(key: string): UiNode {
	const node = findNode(board(), candidate => candidate.key() === key);
	if (!node) throw new Error(`the board has no ${key} node`);
	return node;
}

/** The active tab, as the board's tab strip reports it. */
function boardTab(): unknown {
	return Reflect.get(boardPart("tabs").props(), "active");
}

/** The selected row key, as the board's feed reports it. */
function selectedKey(): unknown {
	return Reflect.get(boardPart("feed").props(), "selected");
}

/** The board's row keys in display order. */
function rowKeys(): (string | undefined)[] {
	return boardPart("feed")
		.children()
		.map(item => item.key());
}

/** A Tern button press on the board (`navigate:…`, `close`, `refresh`, `custom-page`). */
function boardAction(act: string): void {
	const root = board();
	bubbleEvent(pathTo([root], root), { type: "action", key: "", act, mods: [] });
}

const composerFocused = (): boolean => mode.shell.focused() === mode.composer.field;

describe("interactive swarm board", () => {
	it("opens with Alt+B, paints live updates, and restores the composer on Escape", async () => {
		term.press("alt+b");
		await until(() => boardNode() !== undefined);
		expect(composerFocused()).toBe(false);
		await runtime.post(actor, "Live update from the native board");
		await term.waitFor(screen => screen.join("\n").includes("Live update from the native board"));
		// Watching the board does not mark the coordinator's posts read.
		expect(BoardStore.open(store.dir, { readOnly: true }).member("coordinator").lastReadSeq).toBe(0);
		term.press("escape");
		await until(() => boardNode() === undefined);
		expect(composerFocused()).toBe(true);
		expect(mode.shell.overlays.open()).toBe(false);
	});

	it("dispatches /swarm through the real command registry and respects tab preferences", async () => {
		cfgSwarmBoardTab.set(mode.settings, "members");
		expect(await executeBuiltinSlashCommand("/swarm", { ctx: mode })).toBe(true);
		const opened = boardLayer();
		expect(boardTab()).toBe("members");
		mode.showSwarmBoard("swarm://test-swarm?tab=overview");
		expect(boardLayer()).toBe(opened);
		expect(mode.shell.overlays.nodes()).toHaveLength(1);
		expect(boardTab()).toBe("overview");
		await mode.prepareSessionSwitch();
		expect(boardNode()).toBeUndefined();
	});

	it("opens the live board from painted prose links, Markdown and bare", async () => {
		cfgTuiMouse.set(mode.settings, true);
		session.sessionManager.appendMessage({
			role: "assistant",
			content: [
				{
					type: "text",
					text: "[Open board](swarm://test-swarm?tab=overview)\n\nMembers: swarm://test-swarm?tab=members",
				},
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
		});
		await mode.renderInitialMessages();
		await term.waitFor(screen => screen.some(row => row.includes("Open board")));
		const row = (label: string) => term.screen().findIndex(line => line.includes(label));
		const click = (label: string) => {
			const at = row(label);
			const x = term.screen()[at]!.indexOf(label) + 1;
			term.feed(`\x1b[<0;${x + 1};${at + 1}M`);
		};
		// The label alone is drawn; the address never reaches the terminal.
		expect(term.screen()[row("Open board")]).not.toContain("swarm://");

		click("Open board");
		await until(() => boardNode() !== undefined);
		expect(boardTab()).toBe("overview");
		term.press("escape");
		await until(() => boardNode() === undefined);

		await term.waitFor(screen => screen.some(line => line.includes("swarm://test-swarm?tab=members")));
		click("swarm://test-swarm?tab=members");
		await until(() => boardNode() !== undefined);
		expect(boardTab()).toBe("members");
	});

	it("gates commands, keybindings and link routing with swarm.enabled", async () => {
		mode.showSwarmBoard();
		expect(boardNode()).toBeDefined();
		expect(routedLinkSchemes()).toContain("swarm");
		cfgSwarmEnabled.set(mode.settings, false);
		await Promise.resolve();
		expect(boardNode()).toBeUndefined();
		expect(routedLinkSchemes()).not.toContain("swarm");

		// Alt+B falls through to the composer (word left) while swarm is off.
		await until(composerFocused);
		mode.composer.setText("alpha beta");
		term.press("alt+b");
		term.type("|");
		await until(() => mode.composer.text() === "alpha |beta");
		expect(boardNode()).toBeUndefined();
		await executeBuiltinSlashCommand("/swarm", { ctx: mode });
		expect(boardNode()).toBeUndefined();
		mode.showSwarmBoard("swarm://test-swarm");
		expect(boardNode()).toBeUndefined();

		cfgSwarmEnabled.set(mode.settings, true);
		await Promise.resolve();
		expect(routedLinkSchemes()).toContain("swarm");
		term.press("alt+b");
		await until(() => boardNode() !== undefined);
	});
});

describe("interactive custom page", () => {
	it("keeps the page alive after Escape and closes it when swarm is disabled", async () => {
		fs.writeFileSync(path.join(store.dir, "view.html"), "<h2>Native custom page</h2>");
		const opened = vi.spyOn(externalOpener, "openPath").mockImplementation(() => {});
		mode.showSwarmBoard("swarm://test-swarm?tab=overview");
		pressKey(mode.shell, "o");
		const url = opened.mock.calls[0]?.[0];
		expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/page\/[a-f0-9]{48}\/$/);
		if (!url) throw new Error("Expected the custom page URL");
		expect((await fetch(url)).status).toBe(200);
		pressKey(mode.shell, "escape");
		expect(boardNode()).toBeUndefined();
		expect(composerFocused()).toBe(true);
		expect((await fetch(url)).status).toBe(200);
		mode.showSwarmBoard("swarm://test-swarm?tab=overview");
		pressKey(mode.shell, "o");
		expect(opened.mock.calls[1]?.[0]).toBe(url);
		cfgSwarmEnabled.set(mode.settings, false);
		await Promise.resolve();
		await expect(fetch(url)).rejects.toThrow();
	});

	it("opens artifact source in the bounded report viewer", () => {
		const file = path.join(path.dirname(store.dir), "example.html");
		const content = "<h1>Artifact source</h1><script>throw new Error('must remain text')</script>";
		fs.writeFileSync(file, content);
		fs.writeFileSync(
			path.join(store.dir, "view.json"),
			JSON.stringify({
				version: 1,
				as_of_seq: 0,
				updated_at: "2026-10-06T04:20:00Z",
				headline: "Artifact ready",
				phase: { label: "Review", index: 1, total: 1 },
				attention: [
					{
						id: "artifact",
						kind: "review",
						severity: "low",
						title: "Review artifact",
						refs: [{ member: "coordinator" }],
						actions: [{ type: "file", target: file, label: "Read artifact" }],
					},
				],
				workstreams: [],
				milestones: [],
				risks: [],
			}),
		);
		const report = vi.spyOn(mode, "showCommandReport");
		const opened = vi.spyOn(externalOpener, "openPath").mockImplementation(() => {});
		mode.showSwarmBoard("swarm://test-swarm?tab=overview");
		boardAction(`navigate:attention-artifact:${encodeURIComponent(`file:${file}`)}`);
		expect(report).toHaveBeenCalledTimes(1);
		const options = report.mock.calls[0]![0];
		expect(options.title).toBe("example.html");
		expect(renderRows(options.body, 80).join("\n")).toContain("Artifact source");
		expect(opened).toHaveBeenCalledTimes(0);
	});
});

describe("interactive custom page navigation", () => {
	// Four posts and a coordinator cursor at #2: the board puts its Unread divider before #3.
	const ROWS = ["post-1", "post-2", "unread", "post-3", "post-4"];

	/** Open the page from the Overview tab the way the "o" key does; its URL is the one handed to the opener. */
	async function openPage(): Promise<{ sheet: UiNode; url: string }> {
		for (const text of ["First", "Second", "Third", "Fourth"]) await runtime.post(actor, text);
		await runtime.read(actor, { since: 0, limit: 2 });
		fs.writeFileSync(path.join(store.dir, "view.html"), "<h2>Native custom page</h2>");
		const opened = vi.spyOn(externalOpener, "openPath").mockImplementation(() => {});
		mode.showSwarmBoard("swarm://test-swarm?tab=overview");
		const sheet = boardLayer();
		pressKey(mode.shell, "o");
		const url = opened.mock.calls[0]?.[0];
		if (!url) throw new Error("Expected the custom page URL");
		return { sheet, url };
	}

	/** Navigate with the headers the page's Open button sends. */
	function fromPage(url: string, target: number): Promise<Response> {
		return fetch(new URL("navigate", url), {
			method: "POST",
			headers: { Origin: new URL(url).origin, "Content-Type": "application/json", "X-OMP-Swarm": "navigate" },
			body: JSON.stringify({ type: "board_post", target }),
		});
	}

	it("selects the quoted post on the open board and keeps the Unread divider before the same post", async () => {
		const { sheet, url } = await openPage();
		expect(boardTab()).toBe("overview");

		// From Overview the quoted post opens the Board tab on that post.
		expect((await fromPage(url, 1)).status).toBe(204);
		expect(boardLayer()).toBe(sheet);
		expect(boardTab()).toBe("board");
		expect(selectedKey()).toBe("post-1");
		expect(rowKeys()).toEqual(ROWS);

		// From the Board tab the divider holds its place while the selection moves in both directions.
		pressKey(mode.shell, "G");
		expect(selectedKey()).toBe("post-4");
		for (const target of [1, 3, 2]) {
			expect((await fromPage(url, target)).status).toBe(204);
			expect(boardLayer()).toBe(sheet);
			expect(selectedKey()).toBe(`post-${target}`);
			expect(rowKeys()).toEqual(ROWS);
		}

		// A post that arrives while the board is open is quotable, and the divider still precedes #3.
		await runtime.post(actor, "Fifth");
		expect((await fromPage(url, 5)).status).toBe(204);
		expect(selectedKey()).toBe("post-5");
		expect(rowKeys()).toEqual([...ROWS, "post-5"]);
	});

	it("reopens a board closed with Escape on the quoted post, with the Unread divider before the same post", async () => {
		const { sheet, url } = await openPage();
		mode.showSwarmBoard("swarm://test-swarm?tab=board");
		pressKey(mode.shell, "escape");
		expect(boardNode()).toBeUndefined();
		expect(composerFocused()).toBe(true);

		expect((await fromPage(url, 2)).status).toBe(204);
		const reopened = boardLayer();
		expect(reopened).not.toBe(sheet);
		expect(composerFocused()).toBe(false);
		expect(boardTab()).toBe("board");
		expect(selectedKey()).toBe("post-2");
		expect(rowKeys()).toEqual(ROWS);

		// The page stays usable: the next quote moves the selection on the reopened board.
		expect((await fromPage(url, 4)).status).toBe(204);
		expect(boardLayer()).toBe(reopened);
		expect(selectedKey()).toBe("post-4");
		expect(rowKeys()).toEqual(ROWS);
	});
});

describe("interactive swarm status row", () => {
	// The window in which the observer sync coalesces runtime events (SUBAGENT_OBSERVER_UI_COALESCE_MS).
	const COALESCE_MS = 100;

	/** The status rows above the composer, plain text. */
	function statusRows(): string[] {
		const entry = mode.hud.widgets.above().find(candidate => candidate.key === "omp.swarm.status");
		if (!entry) return [];
		if (!Array.isArray(entry.content)) throw new Error("the status row should be plain lines");
		return entry.content.map(line => Bun.stripANSI(String(line)).trim());
	}

	const row = (...parts: string[]): string[] => [parts.join(currentTheme().symbols.symbol("sep.dot"))];

	/** Let startup's own observer sync run out on real time, then take over the clock. */
	async function fakeClock(): Promise<void> {
		await Bun.sleep(COALESCE_MS * 2);
		vi.useFakeTimers();
	}

	it("paints one row with the title and the counts after a post and after a roster change, once per burst of events", async () => {
		await fakeClock();
		const widget = vi.spyOn(mode, "setHookWidget");
		const swarm = runtime.board("test-swarm");
		addWorker(swarm, "alice");
		addWorker(swarm, "bob");
		expect(statusRows()).toEqual([]);

		await runtime.post(actor, "First");
		await runtime.post(actor, "Second");
		vi.advanceTimersByTime(COALESCE_MS - 1);
		expect(widget).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(widget).toHaveBeenCalledTimes(1);
		expect(widget.mock.calls[0]?.[0]).toBe("omp.swarm.status");
		expect(statusRows()).toEqual(row("Swarm UI proof", "2 stopped", "2 unread"));

		// A roster change: alice parks on the board and reads as waiting.
		const park = new AbortController();
		const parked = runtime.wait(
			{ id: "test-swarm", name: "alice", agentId: "alice-agent" },
			{ since: 2 },
			park.signal,
		);
		vi.advanceTimersByTime(COALESCE_MS);
		expect(widget).toHaveBeenCalledTimes(2);
		expect(statusRows()).toEqual(row("Swarm UI proof", "1 waiting", "1 stopped", "2 unread"));
		park.abort();
		await parked;
	});

	it("sets the widget again only when the row changes", async () => {
		await fakeClock();
		const widget = vi.spyOn(mode, "setHookWidget");
		await runtime.post(actor, "First");
		vi.advanceTimersByTime(COALESCE_MS);
		expect(widget).toHaveBeenCalledTimes(1);
		const painted = mode.hud.widgets.above().find(entry => entry.key === "omp.swarm.status");
		expect(painted).toBeDefined();

		// A runtime event that leaves the title, the counts and the unread number as they were.
		runtime.notify({ type: "members", swarmId: "test-swarm" });
		vi.advanceTimersByTime(COALESCE_MS);
		expect(widget).toHaveBeenCalledTimes(1);
		expect(mode.hud.widgets.above().find(entry => entry.key === "omp.swarm.status")).toBe(painted);

		await runtime.post(actor, "Second");
		vi.advanceTimersByTime(COALESCE_MS);
		expect(widget).toHaveBeenCalledTimes(2);
		expect(statusRows()).toEqual(row("Swarm UI proof", "2 unread"));
	});

	it("removes the row when swarm is disabled, keeps it away while disabled, and paints it again when enabled", async () => {
		await fakeClock();
		const widget = vi.spyOn(mode, "setHookWidget");
		await runtime.post(actor, "First");
		vi.advanceTimersByTime(COALESCE_MS);
		expect(statusRows()).toHaveLength(1);

		cfgSwarmEnabled.set(mode.settings, false);
		await Promise.resolve();
		expect(widget).toHaveBeenLastCalledWith("omp.swarm.status", undefined);
		expect(statusRows()).toEqual([]);

		await runtime.post(actor, "Second");
		vi.advanceTimersByTime(COALESCE_MS);
		expect(statusRows()).toEqual([]);

		cfgSwarmEnabled.set(mode.settings, true);
		await Promise.resolve();
		expect(statusRows()).toEqual(row("Swarm UI proof", "2 unread"));
	});
});
