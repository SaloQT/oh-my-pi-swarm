/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * The swarm board sheet: Board, Members and Overview tabs over a read-only state projection.
 * Covers bounded terminal painting, keyboard, pointer and Tern navigation, #seq citations, live
 * updates, the evidence markers of the narrator Overview, text hygiene, unmounting and the custom
 * page entry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
	type Accessor,
	createRoot,
	resolveChildren,
	type Signal,
	setNativeRenderingForTest,
	signal,
	type UiEvent,
	type UiNode,
} from "@oh-my-pi/pi-tui";
import { bubbleEvent, pathTo } from "@oh-my-pi/pi-tui/dispatch";
import { decodeKey } from "@oh-my-pi/pi-tui/driver/input/keys";
import { paintNode, staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { widgetFor, type WidgetContext } from "@oh-my-pi/pi-tui/term/widgets";
import { describeTree } from "@oh-my-pi/pi-tui/testing/corpus";
import { visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import {
	buildSwarmBoardRows,
	type SwarmBoardRow,
} from "../../../../src/modes/view-model/overlays/swarm-board-projection";
import type {
	SwarmBoardMember,
	SwarmBoardPost,
	SwarmBoardState,
	SwarmBoardTab,
} from "../../../../src/modes/view-model/overlays/swarm-board-types";
import type {
	NarratorAction,
	NarratorView,
	SwarmPlan,
} from "../../../../src/modes/view-model/overlays/swarm-view-model";
import {
	SwarmBoard,
	type SwarmBoardHandle,
	type SwarmBoardProps,
} from "../../../../src/ui/overlays/panels/swarm-board";

const ENTER = "\r";
const TAB = "\t";
const SHIFT_TAB = "\x1b[Z";
const ESCAPE = "\x1b";
const UP = "\x1b[A";
const DOWN = "\x1b[B";
const RIGHT = "\x1b[C";
const LEFT = "\x1b[D";
const TABS: readonly SwarmBoardTab[] = ["board", "members", "overview"];

const THEME = loadThemeSync("dark");
const env = staticEnvironment(THEME);

const REEL_PATH = "/brain/conversation-1/shots/board.png";

/** Every part of the narrator contract the Overview shows. */
const VIEW: NarratorView = {
	version: 1,
	as_of_seq: 3,
	updated_at: "2026-10-06T04:20:00Z",
	headline: "Building the board; review pending.",
	phase: { label: "Review", index: 2, total: 3 },
	goal: { title: "Ship the board", line: "Board lands after review." },
	running_summary: "The reviewer checks the overlay.",
	attention: [
		{
			id: "att-scope",
			kind: "decision",
			severity: "high",
			title: "Decide the scope",
			why: "Blocks the release",
			refs: [{ seq: 2 }, { member: "alice" }],
			actions: [{ type: "open_conv", target: "coordinator", label: "Open coordinator" }],
			short: { title: "Decide scope", line: "Blocks release" },
		},
		{ id: "att-fyi", kind: "fyi", severity: "low", title: "Docs reorganised", refs: [{ member: "bob" }] },
	],
	workstreams: [
		{
			id: "ws-board",
			title: "Board overlay",
			owners: ["alice"],
			state: "active",
			note: "Rows land",
			refs: [{ seq: 3 }],
			progress: { done: 1, total: 2 },
		},
	],
	milestones: [{ id: "m-1", text: "Contract settled", refs: [{ seq: 1 }] }],
	risks: [],
	threads: [
		{
			id: "t-board",
			title: "Board",
			goal: "Show the swarm",
			now: "Reviewing",
			workstreams: ["ws-board"],
			attention: ["att-scope"],
		},
	],
	now: { alice: "Drafting the parser", coordinator: "Waiting on review" },
	reel: { frames: [{ path: REEL_PATH, seq: 2, caption: "Board layout draft" }] },
	feedback_ack: { through_seq: 3, text: "Switched to a board view." },
};

const PLAN: SwarmPlan = {
	goal: { title: "Ship the board", line: "Audit, build, review." },
	tasks: { alice: "Draft the parser", bob: "Review the overlay" },
	threads: [{ id: "t-main", title: "Board work", goal: "Deliver the board.", tasks: ["alice", "bob"] }],
};

function post(seq: number, agent: string, text: string, channel?: string): SwarmBoardPost {
	const time = `2026-10-06T04:${String(10 + (seq % 50)).padStart(2, "0")}:00Z`;
	return channel === undefined ? { seq, agent, text, time } : { seq, agent, text, time, channel };
}

function member(name: string, overrides: Partial<SwarmBoardMember> = {}): SwarmBoardMember {
	return {
		name,
		agentId: `${name}-agent`,
		role: "worker",
		state: "waiting",
		model: "test/model",
		unread: 0,
		lastReadSeq: 0,
		lastPostSeq: 0,
		lastPostTime: null,
		wakeMode: "mentions",
		waitSince: null,
		channels: [],
		...overrides,
	};
}

const COORDINATOR = member("coordinator", { role: "coordinator", state: "working", wakeMode: null, lastReadSeq: 3 });
const ALICE = member("alice", { state: "working", lastPostSeq: 2, lastPostTime: "2026-10-06T04:12:00Z" });
const BOB = member("bob", { unread: 2, waitSince: 2, lastPostSeq: 3, lastPostTime: "2026-10-06T04:13:00Z" });

/** Three posts, all read by the coordinator, so the board opens on its newest post. */
function boardState(overrides: Partial<SwarmBoardState> = {}): SwarmBoardState {
	return {
		id: "swarm-1",
		title: "Native swarm",
		head: 3,
		members: [COORDINATOR, ALICE, BOB],
		posts: [
			post(1, "coordinator", "Kickoff: build the board."),
			post(2, "alice", "Parser draft is ready."),
			post(3, "bob", "Review pending on the overlay."),
		],
		...overrides,
	};
}

function overviewState(overrides: Partial<SwarmBoardState> = {}): SwarmBoardState {
	return boardState({ view: VIEW, ...overrides });
}

function withPost(state: SwarmBoardState, added: SwarmBoardPost): SwarmBoardState {
	return { ...state, head: added.seq, posts: [...state.posts, added] };
}

function manyPosts(count: number): SwarmBoardPost[] {
	const agents = ["coordinator", "alice", "bob"];
	return Array.from({ length: count }, (_, index) =>
		post(index + 1, agents[index % agents.length]!, `Progress note ${index + 1}: ${"word ".repeat(40)}`),
	);
}

function plain(line: string): string {
	return Bun.stripANSI(line);
}

function visible(lines: readonly string[]): string {
	return lines.map(plain).join("\n");
}

function findNode(root: UiNode, test: (node: UiNode) => boolean): UiNode | undefined {
	if (test(root)) return root;
	for (const child of root.children()) {
		const hit = findNode(child, test);
		if (hit) return hit;
	}
	return undefined;
}

function allNodes(root: UiNode): UiNode[] {
	return [root, ...root.children().flatMap(allNodes)];
}

function propOf(node: UiNode, name: string): unknown {
	return Reflect.get(node.props(), name);
}

function clickAct(node: UiNode): string | undefined {
	const actions = propOf(node, "actions");
	const click: unknown = typeof actions === "object" && actions !== null ? Reflect.get(actions, "click") : undefined;
	return typeof click === "string" ? click : undefined;
}

function navigateAct(rowKey: string, action: Pick<NarratorAction, "type" | "target">): string {
	return `navigate:${encodeURIComponent(rowKey)}:${encodeURIComponent(`${action.type}:${action.target}`)}`;
}

function rowOf(rows: readonly SwarmBoardRow[], key: string): SwarmBoardRow {
	const found = rows.find(candidate => candidate.key === key);
	if (found === undefined) throw new Error(`missing row ${key} among ${rows.map(item => item.key).join(", ")}`);
	return found;
}

function overviewRows(state: SwarmBoardState): SwarmBoardRow[] {
	return buildSwarmBoardRows(state, "overview", 0);
}

/** One mounted sheet, driven the way its host drives it. */
class Board {
	readonly handle: SwarmBoardHandle;
	readonly #nodes: Accessor<readonly UiNode[]>;
	readonly #dispose: () => void;
	#disposed = false;

	constructor(props: SwarmBoardProps) {
		let handle: SwarmBoardHandle | undefined;
		let disposeRoot: () => void = () => {};
		this.#nodes = createRoot(dispose => {
			disposeRoot = dispose;
			return resolveChildren(SwarmBoard({ ...props, ref: instance => (handle = instance) }));
		});
		this.#dispose = disposeRoot;
		if (!handle) throw new Error("the sheet gave no handle");
		this.handle = handle;
	}

	get root(): UiNode {
		const [root] = this.#nodes();
		if (!root) throw new Error("the sheet built nothing");
		return root;
	}

	get tab(): SwarmBoardTab {
		return this.handle.tab();
	}

	/** The selected row key, as the feed tells Tern. */
	get selectedKey(): string | undefined {
		const selected = propOf(this.node("feed"), "selected");
		return typeof selected === "string" ? selected : undefined;
	}

	node(key: string): UiNode {
		const found = findNode(this.root, candidate => candidate.key() === key);
		if (!found) throw new Error(`missing node ${key}`);
		return found;
	}

	/** Keys of the feed's rows. */
	feedKeys(): string[] {
		return this.node("feed")
			.children()
			.map(item => item.key() ?? "");
	}

	/** The navigation action strings of one row's buttons, in order. */
	actsOf(rowKey: string): string[] {
		const item = findNode(this.node("feed"), candidate => candidate.kind === "item" && candidate.key() === rowKey);
		if (!item) return [];
		return allNodes(item).flatMap(candidate => {
			const act = clickAct(candidate);
			return act?.startsWith("navigate:") ? [act] : [];
		});
	}

	press(raw: string): boolean {
		const key = decodeKey(raw, { kitty: false, backspaceIsCtrl: false });
		if (!key) throw new Error(`undecodable key ${JSON.stringify(raw)}`);
		return this.handle.onKey(key);
	}

	/** A UI event from Tern, delivered to the node keyed `key` (the root for ""). */
	emit(key: string, event: UiEvent): void {
		const target = key === "" ? this.root : this.node(key);
		bubbleEvent(pathTo([this.root], target), event);
	}

	select(item: string): void {
		this.emit("feed", { type: "select", key: "feed", item });
	}

	action(act: string): void {
		this.emit("", { type: "action", key: "", act, mods: [] });
	}

	paint(width: number, height?: number): string[] {
		return [...paintNode(env, this.root, width, height).rows];
	}

	/** A terminal pointer event at a cell of the sheet painted at `width`. */
	pointer(row: number, col: number, button: "left" | "wheel-down" | "wheel-up", width = 80): boolean {
		const hits = paintNode(env, this.root, width).hits ?? [];
		for (let index = hits.length - 1; index >= 0; index--) {
			const hit = hits[index]!;
			if (row < hit.row || col < hit.col || row >= hit.row + hit.height || col >= hit.col + hit.width) continue;
			const widget = widgetFor(hit.node);
			const cx: WidgetContext = {
				emit: event => void bubbleEvent(pathTo([this.root], hit.node), event),
				state: <T,>(_name: string, init: () => T): Signal<T> => signal(init()),
				keypath: "",
				focus: () => {},
				pageRows: 20,
			};
			const mouse = { row, col, button, action: "press", mods: [] } as const;
			if (widget?.mouse?.(hit.node, mouse, { row: row - hit.row, col: col - hit.col }, cx, hit)) return true;
		}
		return false;
	}

	/** Row of the painted line containing `text`. */
	lineOf(text: string, width = 80): number {
		return this.paint(width).findIndex(line => plain(line).includes(text));
	}

	dispose(): void {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#dispose();
	}
}

/** Stand-in for the controller: owns the state, the listeners and every callback the sheet calls. */
class Harness {
	state: SwarmBoardState;
	readonly rows: Signal<number> = signal(24);
	readonly listeners = new Set<() => void>();
	readonly navigations: NarratorAction[] = [];
	unsubscribed = 0;
	closes = 0;
	refreshes = 0;
	reads = 0;

	constructor(state: SwarmBoardState = boardState()) {
		this.state = state;
	}

	props(overrides: Partial<SwarmBoardProps> = {}): SwarmBoardProps {
		return {
			rows: this.rows,
			getState: () => {
				this.reads++;
				return this.state;
			},
			subscribe: listener => {
				this.listeners.add(listener);
				return () => {
					this.listeners.delete(listener);
					this.unsubscribed++;
				};
			},
			onClose: () => {
				this.closes++;
			},
			onNavigate: action => {
				this.navigations.push(action);
			},
			refresh: () => {
				this.refreshes++;
			},
			...overrides,
		};
	}

	open(overrides: Partial<SwarmBoardProps> = {}): Board {
		const board = new Board(this.props(overrides));
		opened.push(board);
		return board;
	}

	/** The source changed: store the new state and notify every subscriber. */
	publish(next: SwarmBoardState): void {
		this.state = next;
		for (const listener of this.listeners) listener();
	}
}

const opened: Board[] = [];

beforeEach(() => {
	setNativeRenderingForTest(false);
});

afterEach(() => {
	for (const board of opened.splice(0)) board.dispose();
	setNativeRenderingForTest(false);
});

describe("viewports", () => {
	const VIEWPORTS: readonly (readonly [columns: number, rows: number])[] = [
		[80, 24],
		[80, 6],
		[40, 12],
		[8, 6],
		[7, 24],
		[7, 5],
		[3, 1],
		[0, 0],
		[0, 10],
		[120, 50],
	];

	for (const tab of TABS) {
		for (const [columns, rows] of VIEWPORTS) {
			it(`${tab} stays inside ${columns}x${rows}`, () => {
				const harness = new Harness(overviewState({ posts: manyPosts(12), head: 12 }));
				harness.rows.set(rows);
				const lines = harness.open({ initialTab: tab }).paint(columns);

				expect(lines.length).toBeLessThanOrEqual(rows);
				for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(columns);
				if (columns >= 8 && rows >= 6) expect(lines.length).toBe(rows);
			});
		}
	}

	it("fills 80x24 with the title, the tabs, the selected post and the footer", () => {
		const lines = new Harness().open().paint(80);
		const text = visible(lines);

		expect(lines).toHaveLength(24);
		expect(plain(lines[0]!)).toContain("Swarm · Native swarm · #3");
		expect(plain(lines[1]!)).toContain("Board");
		expect(plain(lines[1]!)).toContain("Members");
		expect(plain(lines[1]!)).toContain("Overview");
		expect(text).toContain("Review pending on the overlay.");
		expect(plain(lines[22]!)).toContain("j/k Move · Tab View · Enter Open · r Refresh · Esc Close");
		expect(plain(lines[23]!).startsWith(THEME.symbols.box.bottomLeft)).toBe(true);
	});

	it("shows the compact summary in a tiny viewport", () => {
		const harness = new Harness();
		harness.rows.set(5);
		const text = visible(harness.open().paint(20));

		expect(text).toContain("Swarm · #3");
		expect(text).toContain("Board");
		expect(text.split("\n")).toHaveLength(5);
	});

	it("keeps 200 long posts inside 80x24 and scrolls the selection into view", () => {
		const board = new Harness(boardState({ head: 200, posts: manyPosts(200) })).open();

		board.press("G");
		const last = board.paint(80);
		expect(last).toHaveLength(24);
		expect(visible(last)).toMatch(/#200\s+alice/);

		board.press("g");
		const first = board.paint(80);
		expect(first).toHaveLength(24);
		expect(visible(first)).toMatch(/#1\s+coordinator/);
		expect(visible(first)).not.toMatch(/#200\s+alice/);
	});

	it("scrolls the body with Page Down and the wheel without moving the selection", () => {
		const board = new Harness(boardState({ head: 40, posts: manyPosts(40) })).open();
		board.press("g");
		expect(visible(board.paint(80))).toMatch(/#1\s+coordinator/);

		board.press("\x1b[6~");
		expect(board.selectedKey).toBe("post-1");
		expect(visible(board.paint(80))).not.toMatch(/#1\s+coordinator/);

		board.press("\x1b[5~");
		expect(visible(board.paint(80))).toMatch(/#1\s+coordinator/);
		expect(board.pointer(5, 10, "wheel-down")).toBe(true);
		expect(visible(board.paint(80))).not.toMatch(/#1\s+coordinator/);
		expect(board.selectedKey).toBe("post-1");
	});

	it("bounds unbroken and double-width text", () => {
		const hostile = boardState({
			posts: [
				post(1, "coordinator", "x".repeat(400)),
				post(2, "alice", "界".repeat(100)),
				post(3, "bob", "ünï".repeat(60)),
			],
		});
		for (const columns of [80, 20, 8]) {
			const board = new Harness(hostile).open();
			for (const key of ["", "k", "k"]) {
				if (key) board.press(key);
				const lines = board.paint(columns);
				expect(lines.length).toBeLessThanOrEqual(24);
				for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(columns);
			}
		}
	});

	it("follows the terminal's row count between paints", () => {
		const harness = new Harness();
		const board = harness.open();

		expect(board.paint(80)).toHaveLength(24);
		harness.rows.set(10);
		expect(board.paint(80)).toHaveLength(10);
		harness.rows.set(5);
		expect(board.paint(80).length).toBeLessThanOrEqual(5);
		harness.rows.set(40);
		expect(board.paint(80)).toHaveLength(40);
	});

	it("renders an empty roster and an empty board", () => {
		const harness = new Harness(boardState({ members: [], posts: [], head: 0 }));
		const board = harness.open();

		expect(visible(board.paint(80))).toContain("Board is empty");
		board.press(TAB);
		expect(board.selectedKey).toBeUndefined();
		expect(board.paint(80)).toHaveLength(24);
		board.press("j");
		board.press(ENTER);
		expect(harness.navigations).toEqual([]);
	});

	it("shows a source error above the board", () => {
		const text = visible(new Harness(boardState({ error: "Board directory unreadable" })).open().paint(80));

		expect(text).toContain("Board unavailable");
		expect(text).toContain("Board directory unreadable");
	});
});

describe("keyboard", () => {
	it("moves the selection with j and k and clamps at both ends", () => {
		const board = new Harness().open();
		expect(board.selectedKey).toBe("post-3");

		board.press("k");
		expect(board.selectedKey).toBe("post-2");
		board.press("k");
		expect(board.selectedKey).toBe("post-1");
		board.press("k");
		expect(board.selectedKey).toBe("post-1");
		board.press("j");
		expect(board.selectedKey).toBe("post-2");
		board.press("j");
		board.press("j");
		expect(board.selectedKey).toBe("post-3");
	});

	it("mirrors j and k on the arrow keys and jumps with g, G, Home and End", () => {
		const board = new Harness().open();

		board.press(UP);
		expect(board.selectedKey).toBe("post-2");
		board.press(DOWN);
		expect(board.selectedKey).toBe("post-3");
		board.press("g");
		expect(board.selectedKey).toBe("post-1");
		board.press("G");
		expect(board.selectedKey).toBe("post-3");
		board.press("\x1b[H");
		expect(board.selectedKey).toBe("post-1");
		board.press("\x1b[F");
		expect(board.selectedKey).toBe("post-3");
	});

	it("cycles the tabs with Tab and Shift+Tab", () => {
		const board = new Harness().open();
		expect(board.tab).toBe("board");

		board.press(TAB);
		expect(board.tab).toBe("members");
		expect(board.selectedKey).toBe("member-coordinator");
		board.press(TAB);
		expect(board.tab).toBe("overview");
		board.press(TAB);
		expect(board.tab).toBe("board");
		board.press(SHIFT_TAB);
		expect(board.tab).toBe("overview");
		board.press(SHIFT_TAB);
		expect(board.tab).toBe("members");
		board.press(SHIFT_TAB);
		expect(board.tab).toBe("board");
	});

	it("closes on Esc, refreshes on r and leaves other keys to the host", () => {
		const harness = new Harness();
		const board = harness.open();

		expect(board.press(ESCAPE)).toBe(true);
		expect(harness.closes).toBe(1);
		expect(board.press("r")).toBe(true);
		expect(harness.refreshes).toBe(1);
		expect(harness.closes).toBe(1);
		expect(board.press("x")).toBe(false);
	});

	it("opens the author's conversation on Enter and skips rows that carry zero actions", () => {
		const harness = new Harness(
			boardState({ members: [member("coordinator", { role: "coordinator", lastReadSeq: 1 })] }),
		);
		const board = harness.open();
		expect(board.selectedKey).toBe("unread");

		board.press(ENTER);
		expect(harness.navigations).toEqual([]);

		board.press("j");
		board.press("j");
		expect(board.selectedKey).toBe("post-3");
		board.press(ENTER);
		expect(harness.navigations).toEqual([{ type: "open_conv", target: "bob", label: "bob" }]);
	});

	it("opens a member's conversation from the Members tab", () => {
		const harness = new Harness();
		const board = harness.open({ initialTab: "members" });
		board.press("j");
		expect(board.selectedKey).toBe("member-alice");

		board.press(ENTER);
		expect(harness.navigations).toEqual([{ type: "open_conv", target: "alice", label: "Conversation" }]);
	});

	it("cycles through a row's actions with the arrows and shows the chosen one", () => {
		const harness = new Harness(overviewState());
		const board = harness.open({ initialTab: "overview" });
		board.select("attention-att-scope");
		expect(visible(board.paint(80))).toContain("[Open coordinator]");
		expect(visible(board.paint(80))).toContain("←/→ Action");

		board.press(RIGHT);
		expect(visible(board.paint(80))).toContain("[#2]");
		board.press(RIGHT);
		expect(visible(board.paint(80))).toContain("[alice]");
		board.press(RIGHT);
		expect(visible(board.paint(80))).toContain("[Open coordinator]");
		board.press(LEFT);
		expect(visible(board.paint(80))).toContain("[alice]");

		board.press(ENTER);
		expect(harness.navigations).toEqual([{ type: "open_conv", target: "alice", label: "alice" }]);
	});

	it("lists every row's actions on Overview and only the selected row's elsewhere", () => {
		// Tall enough that every Overview row, the reel frame last, is on screen.
		const tall = new Harness(overviewState());
		tall.rows.set(80);
		const overview = visible(tall.open({ initialTab: "overview" }).paint(80));
		expect(overview).toContain("Open frame");
		expect(overview).toContain("Open coordinator");

		const board = new Harness().open();
		board.press("g");
		const text = visible(board.paint(80));
		expect(text).toContain("[coordinator]");
		expect(text).not.toMatch(/^\W*bob\W*$/m);
	});

	it("starts on the Unread divider and honors an explicit since", () => {
		const unread = new Harness(
			boardState({ members: [member("coordinator", { role: "coordinator", lastReadSeq: 1 })] }),
		).open();
		expect(unread.selectedKey).toBe("unread");
		expect(visible(unread.paint(80))).toContain("Unread");

		const since = new Harness().open({ since: 2 });
		expect(since.selectedKey).toBe("unread");
		since.press("j");
		expect(since.selectedKey).toBe("post-3");
	});

	it("showSince reopens the board at the first post after the cursor", () => {
		const board = new Harness().open({ initialTab: "members" });

		board.handle.showSince("board", 1);
		expect(board.tab).toBe("board");
		expect(board.selectedKey).toBe("post-2");
		expect(visible(board.paint(80))).toContain("Unread");
	});

	it("showTab opens a tab at a post", () => {
		const board = new Harness().open({ initialTab: "overview" });

		board.handle.showTab("board", 1);
		expect(board.tab).toBe("board");
		expect(board.selectedKey).toBe("post-1");
	});
});

describe("terminal pointer", () => {
	it("selects a clicked row, opens it on a second click and switches tabs from the strip", () => {
		const harness = new Harness();
		const board = harness.open();
		const row = board.lineOf("#1  coordinator");

		expect(board.pointer(row, 6, "left")).toBe(true);
		expect(board.selectedKey).toBe("post-1");
		expect(harness.navigations).toEqual([]);
		expect(board.pointer(board.lineOf("#1  coordinator"), 6, "left")).toBe(true);
		expect(harness.navigations).toEqual([{ type: "open_conv", target: "coordinator", label: "coordinator" }]);

		const tabs = plain(board.paint(80)[1]!);
		board.pointer(1, tabs.indexOf("Overview") + 1, "left");
		expect(board.tab).toBe("overview");
	});
});

describe("overview citations", () => {
	it("jumps from a #seq citation to that post on the Board", () => {
		const harness = new Harness(overviewState());
		const board = harness.open({ initialTab: "overview" });
		board.select("attention-att-scope");
		board.press(RIGHT);

		board.press(ENTER);
		expect(board.tab).toBe("board");
		expect(board.selectedKey).toBe("post-2");
		expect(harness.navigations).toEqual([]);
		expect(visible(board.paint(80))).toContain("Parser draft is ready.");
	});

	it("jumps from the as-of citation to the newest post it covers", () => {
		const harness = new Harness(overviewState());
		const board = harness.open({ initialTab: "overview" });
		board.select("as-of");

		board.press(ENTER);
		expect(board.tab).toBe("board");
		expect(board.selectedKey).toBe("post-3");
		expect(harness.navigations).toEqual([]);
	});

	it("keeps both the file action and the #seq citation of a reel frame", () => {
		const harness = new Harness(overviewState());
		const board = harness.open({ initialTab: "overview" });
		board.select("reel-0");

		board.press(ENTER);
		expect(harness.navigations).toEqual([{ type: "file", target: REEL_PATH, label: "Open frame" }]);
		expect(board.tab).toBe("overview");

		board.press(RIGHT);
		board.press(ENTER);
		expect(board.tab).toBe("board");
		expect(board.selectedKey).toBe("post-2");
		expect(harness.navigations).toHaveLength(1);
	});

	it("hands a citation of a post the board lacks to the controller", () => {
		const view: NarratorView = {
			...VIEW,
			threads: undefined,
			attention: [{ id: "att-far", kind: "review", severity: "med", title: "Check #9", refs: [{ seq: 9 }] }],
		};
		const harness = new Harness(boardState({ view }));
		const board = harness.open({ initialTab: "overview" });
		board.select("attention-att-far");

		board.press(ENTER);
		expect(board.tab).toBe("overview");
		expect(harness.navigations).toEqual([{ type: "board_post", target: 9, label: "#9" }]);
	});

	it("jumps from a native action button the same way", () => {
		const harness = new Harness(overviewState());
		const board = harness.open({ initialTab: "overview" });
		const act = navigateAct("attention-att-scope", { type: "board_post", target: 2 });
		expect(board.actsOf("attention-att-scope")).toContain(act);

		board.action(act);
		expect(board.tab).toBe("board");
		expect(board.selectedKey).toBe("post-2");
		expect(harness.navigations).toEqual([]);
	});
});

describe("live updates", () => {
	it("shows a new post in the next paint and keeps an older selection", () => {
		const harness = new Harness();
		harness.rows.set(60);
		const board = harness.open();
		board.press("k");
		expect(board.selectedKey).toBe("post-2");

		harness.publish(withPost(harness.state, post(4, "alice", "Fresh evidence from alice.")));
		expect(board.selectedKey).toBe("post-2");
		const text = visible(board.paint(80));
		expect(text).toContain("Fresh evidence from alice.");
		expect(text).toContain("Unread");
	});

	it("follows the newest post while the selection sits at the end", () => {
		const harness = new Harness();
		const board = harness.open();
		expect(board.selectedKey).toBe("post-3");

		harness.publish(withPost(harness.state, post(4, "bob", "Second look at the overlay.")));
		expect(board.selectedKey).toBe("post-4");
		harness.publish(withPost(harness.state, post(5, "alice", "Merged.")));
		expect(board.selectedKey).toBe("post-5");
		expect(visible(board.paint(80))).toContain("Merged.");
	});

	it("keeps the Unread divider selected while posts arrive", () => {
		const harness = new Harness(
			boardState({ members: [member("coordinator", { role: "coordinator", lastReadSeq: 1 })] }),
		);
		const board = harness.open();
		expect(board.selectedKey).toBe("unread");

		harness.publish(withPost(harness.state, post(4, "alice", "More news.")));
		expect(board.selectedKey).toBe("unread");
	});

	it("rebuilds the Members and Overview rows from the new state", () => {
		const harness = new Harness(overviewState());
		harness.rows.set(60);
		const members = harness.open({ initialTab: "members" });
		const overview = harness.open({ initialTab: "overview" });

		harness.publish({ ...harness.state, members: [COORDINATOR, ALICE, member("carol", { state: "working" })] });
		expect(visible(members.paint(80))).toContain("carol · working");
		harness.publish({
			...harness.state,
			view: { ...VIEW, headline: "Rebuilt.", goal: { title: "Ship it", line: "Now." } },
		});
		expect(visible(overview.paint(80))).toContain("Ship it");
	});
});

describe("overview evidence", () => {
	it.each([true, false])("keeps the headline and running summary visible with goal=%s", includeGoal => {
		setNativeRenderingForTest(false);
		const view = { ...VIEW, goal: includeGoal ? VIEW.goal : undefined };
		const board = new Harness(overviewState({ view })).open({ initialTab: "overview" });
		const text = visible(board.paint(80));
		expect(text.split(VIEW.headline)).toHaveLength(2);
		expect(text).toContain(VIEW.running_summary ?? "");
		if (includeGoal) expect(text).toContain("Board lands after review.");
		expect(JSON.stringify(describeTree(board.root, env))).toContain(VIEW.headline);
	});

	it("shows the rejected update next to the last good view", () => {
		const harness = new Harness(
			overviewState({
				viewError: "view.json: invalid narrator view: headline must be non-blank",
				planError: "plan.json is not valid JSON: Unexpected end",
			}),
		);
		const board = harness.open({ initialTab: "overview" });
		const rows = overviewRows(harness.state);

		expect(rows.slice(0, 3).map(item => item.key)).toEqual(["view-error", "plan-error", "goal"]);
		expect(rowOf(rows, "view-error")).toMatchObject({ title: "Overview update rejected", tone: "warning" });
		expect(rowOf(rows, "plan-error")).toMatchObject({ title: "Plan update rejected", tone: "warning" });
		const text = visible(board.paint(80));
		expect(text).toContain("Overview update rejected");
		expect(text).toContain("headline must be non-blank");
		expect(text).toContain("Plan update rejected");
		expect(text).toContain("Ship the board");
		expect(text).toContain("As of #3");
	});

	it("lists the last good rows in Tern's feed too", () => {
		const board = new Harness(overviewState({ viewError: "view.json is not valid JSON: Unexpected end" })).open({
			initialTab: "overview",
		});
		const keys = board.feedKeys();

		expect(keys.slice(0, 3)).toEqual(["view-error", "goal", "as-of"]);
		expect(keys).toContain("attention-att-scope");
	});

	it("falls back to the plan and the roster when the first view is rejected", () => {
		const posts = [
			post(1, "coordinator", "Kickoff."),
			post(2, "alice", "Parser draft is ready."),
			post(3, "bob", "Overlay reviewed [done]"),
		];
		const state = boardState({ posts, plan: PLAN, viewError: "view.json: invalid narrator view: version must be 1" });
		const rows = overviewRows(state);

		expect(rows.map(item => item.key)).toEqual(["view-error", "goal", "group-t-main", "task-alice", "task-bob"]);
		expect(rowOf(rows, "goal")).toMatchObject({ title: "Ship the board", text: "Audit, build, review." });
		expect(rowOf(rows, "task-alice")).toMatchObject({
			title: "Draft the parser",
			meta: "alice · working",
			actions: [{ type: "board_post", target: 2, label: "#2" }],
		});
		expect(rowOf(rows, "task-bob").meta).toBe("bob · waiting · reported done");
	});

	it("builds the default work group from the roster when neither view nor plan exists", () => {
		const rows = overviewRows(boardState());

		expect(rows.map(item => item.key)).toEqual(["goal", "group-work", "task-alice", "task-bob"]);
		expect(rowOf(rows, "goal").title).toBe("Native swarm");
	});

	it("marks a current view and leaves its verified citations unflagged", () => {
		const rows = overviewRows(overviewState());

		expect(rowOf(rows, "as-of")).toMatchObject({ title: "As of #3 · Current", tone: "muted" });
		expect(rowOf(rows, "attention-att-scope").meta).toBe("Awaiting coordinator · high");
		expect(rowOf(rows, "stream-ws-board").meta).toBe("active · alice · 1/2");
		for (const item of rows) expect(`${item.title} ${item.meta ?? ""}`).not.toContain("Unverified");
	});

	it("marks a view that trails the board as stale", () => {
		const posts = [...boardState().posts, post(4, "alice", "More."), post(5, "bob", "Even more.")];
		const state = overviewState({ posts, head: 5 });
		const rows = overviewRows(state);

		expect(rowOf(rows, "as-of")).toMatchObject({ title: "As of #3 · Stale · board #5", tone: "warning" });
		expect(rowOf(rows, "attention-att-scope").meta).toBe("Awaiting coordinator · high");
		expect(visible(new Harness(state).open({ initialTab: "overview" }).paint(80))).toContain("Stale · board #5");
	});

	it("marks a view from the future as unverified, with every citation", () => {
		const state = overviewState({ view: { ...VIEW, as_of_seq: 7 } });
		const rows = overviewRows(state);

		expect(rowOf(rows, "as-of")).toMatchObject({
			title: "As of #7 · Unverified",
			tone: "warning",
			actions: [{ type: "board_post", target: 7, label: "#7" }],
		});
		expect(rowOf(rows, "attention-att-scope").meta).toBe("Awaiting coordinator · high · Unverified");
		expect(rowOf(rows, "stream-ws-board").meta).toBe("active · alice · 1/2 · Unverified");
		expect(rowOf(rows, "milestone-m-1").meta).toBe("Milestone · Unverified");
		expect(visible(new Harness(state).open({ initialTab: "overview" }).paint(80))).toContain("Unverified");
	});

	describe("citations that cannot be verified", () => {
		function citing(refs: NarratorView["attention"][number]["refs"], asOf: number, posts: SwarmBoardPost[]): string {
			const view: NarratorView = {
				...VIEW,
				as_of_seq: asOf,
				threads: undefined,
				attention: [{ id: "att-cite", kind: "stuck", severity: "med", title: "Cited", refs }],
				workstreams: [],
				milestones: [],
				risks: [],
				reel: undefined,
			};
			const head = Math.max(0, ...posts.map(item => item.seq));
			return rowOf(overviewRows(boardState({ view, posts, head })), "attention-att-cite").meta ?? "";
		}
		const all = [post(1, "coordinator", "One."), post(2, "alice", "Two."), post(3, "bob", "Three.")];

		it("accepts known posts and members at the board's head", () => {
			expect(citing([{ seq: 2 }, { member: "alice" }], 3, all)).toBe("stuck · med");
		});

		it("flags a post that the board lacks", () => {
			expect(citing([{ seq: 9 }], 3, all)).toBe("stuck · med · Unverified");
			expect(citing([{ seq: 2 }], 3, [all[0]!, all[2]!])).toBe("stuck · med · Unverified");
		});

		it("flags a post newer than the view's own as-of", () => {
			expect(citing([{ seq: 3 }], 2, all)).toBe("stuck · med · Unverified");
		});

		it("flags a member the roster lacks", () => {
			expect(citing([{ member: "ghost" }], 3, all)).toBe("stuck · med · Unverified");
		});

		it("flags a citation list when any single citation fails", () => {
			expect(citing([{ seq: 1 }, { member: "alice" }, { seq: 8 }], 3, all)).toBe("stuck · med · Unverified");
		});
	});

	it("keeps an fyi item visible when threads leave it out", () => {
		const harness = new Harness(overviewState());
		const rows = overviewRows(harness.state);

		expect(rowOf(rows, "attention-att-fyi")).toMatchObject({ title: "Docs reorganised", meta: "fyi · low" });
		const board = harness.open({ initialTab: "overview" });
		board.select("attention-att-fyi");
		expect(visible(board.paint(80))).toContain("Docs reorganised");
		expect(board.feedKeys()).toContain("attention-att-fyi");
	});

	it("places attention and workstreams under their thread, in the order the thread lists them", () => {
		expect(overviewRows(overviewState()).map(item => item.key)).toEqual([
			"goal",
			"as-of",
			"phase",
			"thread-t-board",
			"attention-att-scope",
			"stream-ws-board",
			"attention-att-fyi",
			"milestone-m-1",
			"reel-0",
			"feedback",
		]);
	});

	it("labels worker-facing asks as waiting on the coordinator", () => {
		expect(rowOf(overviewRows(overviewState()), "attention-att-scope")).toMatchObject({
			title: "Decide scope",
			text: "Blocks release",
			meta: "Awaiting coordinator · high",
		});
	});
});

describe("members", () => {
	it("shows the narrator's per-member status, the wake rule and the member error", () => {
		const bob = member("bob", {
			unread: 2,
			waitSince: 2,
			error: "quota exhausted",
			lastPostSeq: 3,
			lastPostTime: "t",
		});
		const state = overviewState({ members: [COORDINATOR, ALICE, bob] });
		const rows = buildSwarmBoardRows(state, "members", 0);

		expect(rowOf(rows, "member-alice").text).toContain("Drafting the parser");
		expect(rowOf(rows, "member-alice").meta).toBe("worker · 0 unread");
		expect(rowOf(rows, "member-bob")).toMatchObject({ tone: "error", meta: "worker · 2 unread" });
		expect(rowOf(rows, "member-bob").text).toContain("mentions after #2");
		expect(rowOf(rows, "member-bob").text).toContain("Error: quota exhausted");
		expect(rowOf(rows, "member-coordinator").text).toContain("Waiting on review");

		const harness = new Harness(state);
		harness.rows.set(60);
		const text = visible(harness.open({ initialTab: "members" }).paint(80));
		expect(text).toContain("bob · waiting");
		expect(text).toContain("Error: quota exhausted");
	});
});

describe("Tern", () => {
	beforeEach(() => setNativeRenderingForTest(true));

	it("sends one card with tabs, a keyed feed and the footer actions", () => {
		const board = new Harness().open();
		const sheet = board.node("sheet");

		expect(sheet.kind).toBe("card");
		expect(propOf(sheet, "role")).toBe("omp.overlay.swarm");
		expect(propOf(sheet, "head")).toBe("Native swarm · #3");
		const tabs = board.node("tabs");
		expect(propOf(tabs, "active")).toBe("board");
		expect(propOf(tabs, "items")).toEqual([
			{ id: "board", label: "Board" },
			{ id: "members", label: "Members" },
			{ id: "overview", label: "Overview" },
		]);
		expect(board.selectedKey).toBe("post-3");
		expect(board.feedKeys()).toEqual(["post-1", "post-2", "post-3"]);
		expect(allNodes(board.root).map(clickAct)).toEqual(expect.arrayContaining(["refresh", "close"]));
	});

	it("switches tabs from the tab strip and ignores unknown ids", () => {
		const board = new Harness().open();

		board.emit("tabs", { type: "select", key: "tabs", item: "members" });
		expect(board.tab).toBe("members");
		expect(propOf(board.node("tabs"), "active")).toBe("members");
		board.emit("tabs", { type: "select", key: "tabs", item: "elsewhere" });
		expect(board.tab).toBe("members");
	});

	it("selects rows on select and opens them on activate", () => {
		const harness = new Harness();
		const board = harness.open();

		board.select("post-1");
		expect(board.selectedKey).toBe("post-1");
		expect(harness.navigations).toEqual([]);

		board.emit("feed", { type: "activate", key: "feed", item: "post-2" });
		expect(board.selectedKey).toBe("post-2");
		expect(harness.navigations).toEqual([{ type: "open_conv", target: "alice", label: "alice" }]);

		board.select("post-404");
		expect(board.selectedKey).toBe("post-2");
	});

	it("routes the close and refresh buttons", () => {
		const harness = new Harness();
		const board = harness.open();

		board.action("close");
		board.action("refresh");
		expect(harness.closes).toBe(1);
		expect(harness.refreshes).toBe(1);
	});

	it("navigates from the action buttons of a board row", () => {
		const harness = new Harness();
		const board = harness.open();
		const acts = board.actsOf("post-2");
		expect(acts).toEqual([navigateAct("post-2", { type: "open_conv", target: "alice" })]);

		board.action(acts[0]!);
		expect(board.selectedKey).toBe("post-2");
		expect(harness.navigations).toEqual([{ type: "open_conv", target: "alice", label: "alice" }]);
	});

	describe("action identity", () => {
		const INSERTED: NarratorView = {
			...VIEW,
			attention: [
				{
					id: "att-new",
					kind: "review",
					severity: "med",
					title: "Review the draft",
					refs: [{ member: "bob" }, { member: "alice" }],
					actions: [{ type: "open_conv", target: "bob", label: "Open bob" }],
				},
				...VIEW.attention,
			],
			threads: [{ ...VIEW.threads![0]!, attention: ["att-new", "att-scope"] }],
		};

		it("builds the action string from row key, type and target", () => {
			const board = new Harness(overviewState()).open({ initialTab: "overview" });

			expect(board.actsOf("attention-att-scope")).toEqual([
				navigateAct("attention-att-scope", { type: "open_conv", target: "coordinator" }),
				navigateAct("attention-att-scope", { type: "board_post", target: 2 }),
				navigateAct("attention-att-scope", { type: "open_conv", target: "alice" }),
			]);
			expect(board.actsOf("attention-att-scope")[1]).toBe("navigate:attention-att-scope:board_post%3A2");
		});

		it("routes an action string captured before rows were inserted above it", () => {
			const harness = new Harness(overviewState());
			const board = harness.open({ initialTab: "overview" });
			const before = board.actsOf("attention-att-scope");

			harness.publish(overviewState({ view: INSERTED }));
			expect(board.feedKeys().indexOf("attention-att-new")).toBeLessThan(
				board.feedKeys().indexOf("attention-att-scope"),
			);
			expect(board.actsOf("attention-att-scope")).toEqual(before);
			board.action(before[2]!);
			expect(board.selectedKey).toBe("attention-att-scope");
			expect(harness.navigations).toEqual([{ type: "open_conv", target: "alice", label: "alice" }]);
		});

		it("gives rows that cite the same target different action strings", () => {
			const harness = new Harness(overviewState({ view: INSERTED }));
			const board = harness.open({ initialTab: "overview" });
			const alice = (rowKey: string) => navigateAct(rowKey, { type: "open_conv", target: "alice" });

			expect(board.actsOf("attention-att-new")).toContain(alice("attention-att-new"));
			expect(board.actsOf("attention-att-scope")).toContain(alice("attention-att-scope"));
			const all = allNodes(board.root)
				.flatMap(candidate => clickAct(candidate) ?? [])
				.filter(act => act.startsWith("navigate:"));
			expect(new Set(all).size).toBe(all.length);

			board.action(alice("attention-att-new"));
			expect(board.selectedKey).toBe("attention-att-new");
			board.action(alice("attention-att-scope"));
			expect(board.selectedKey).toBe("attention-att-scope");
			expect(harness.navigations).toHaveLength(2);
		});

		it("ignores the action string of a row that has since disappeared", () => {
			const harness = new Harness(overviewState());
			const board = harness.open({ initialTab: "overview" });
			const [stale] = board.actsOf("attention-att-scope");

			harness.publish(
				overviewState({
					view: {
						...VIEW,
						attention: VIEW.attention.slice(1),
						threads: [{ ...VIEW.threads![0]!, attention: [] }],
					},
				}),
			);
			const selected = board.selectedKey;
			board.action(stale!);
			expect(harness.navigations).toEqual([]);
			expect(board.selectedKey).toBe(selected);
		});

		it("still routes an action string after the tab round trip", () => {
			const harness = new Harness(overviewState());
			const board = harness.open({ initialTab: "overview" });
			const [toCoordinator] = board.actsOf("attention-att-scope");

			board.press(TAB);
			board.press(TAB);
			board.press(TAB);
			expect(board.tab).toBe("overview");
			board.action(toCoordinator!);
			expect(harness.navigations).toEqual([{ type: "open_conv", target: "coordinator", label: "Open coordinator" }]);
		});
	});
});

describe("text hygiene", () => {
	const OSC_LINK = "\x1b]8;;http://evil.example\x07link\x1b]8;;\x07";
	const HOSTILE_TEXT = `hello ${OSC_LINK} \x1b[2Jclear\x00\x08 end`;
	const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;
	const INJECTED = /\x1b\]|\x1b\[2J|[\x00\x07\x08\x7f]/;

	function hostileState(): SwarmBoardState {
		const view: NarratorView = {
			...VIEW,
			goal: { title: "Goal\x1b[2J", line: "Line\x07 here" },
			now: { alice: "Typing\x1b[2J fast" },
			attention: [
				{
					id: "att-scope",
					kind: "decision",
					severity: "high",
					title: "Decide\x1b]0;owned\x07 scope",
					refs: [{ seq: 2 }],
					actions: [{ type: "open_conv", target: "coordinator", label: "Open\x1b[2J coordinator" }],
				},
			],
			threads: undefined,
		};
		return boardState({
			title: "Swarm\x1b[2J\x07 title",
			members: [
				COORDINATOR,
				member("alice", { state: "working", error: "quota\x1b[2J\x07 hit", model: "m\x00odel" }),
			],
			posts: [post(1, "coordinator", HOSTILE_TEXT, "ch\x1b[2Jan"), post(2, "alice", "Plain.")],
			head: 2,
			view,
			viewError: "bad\x1b[2J view\x07",
			planError: "bad\x00 plan",
		});
	}

	it("strips escapes and control characters from every projected row and action label", () => {
		for (const tab of TABS) {
			for (const item of buildSwarmBoardRows(hostileState(), tab, 0)) {
				for (const value of [item.title, item.text, item.meta, ...(item.actions ?? []).map(a => a.label)]) {
					if (value !== undefined) expect(CONTROL.test(value)).toBe(false);
				}
			}
		}
	});

	it("keeps the visible words of a hostile post", () => {
		const post1 = buildSwarmBoardRows(hostileState(), "board", 0).find(item => item.key === "post-1");

		expect(post1?.text).toBe("hello link clear end");
		expect(post1?.meta).toBe("chan · 2026-10-06T04:11:00Z");
	});

	it("paints only clean text in every tab and size", () => {
		for (const tab of TABS) {
			for (const [columns, rows] of [
				[80, 24],
				[80, 60],
				[20, 8],
				[7, 24],
			] as const) {
				const harness = new Harness(hostileState());
				harness.rows.set(rows);
				for (const line of harness.open({ initialTab: tab }).paint(columns))
					expect(INJECTED.test(line)).toBe(false);
			}
		}
	});

	it("paints the cleaned words", () => {
		const harness = new Harness(hostileState());
		harness.rows.set(60);
		const text = visible(harness.open().paint(80));

		expect(text).toContain("hello link clear end");
		expect(text).toContain("Swarm title");
		const overview = visible(harness.open({ initialTab: "overview" }).paint(80));
		expect(overview).toContain("Overview update rejected");
		expect(overview).toContain("bad view");
		expect(overview).toContain("Decide scope");
		expect(overview).toContain("Open coordinator");
	});

	it("sends Tern only clean strings", () => {
		setNativeRenderingForTest(true);
		for (const tab of TABS) {
			const board = new Harness(hostileState()).open({ initialTab: tab });
			expect(JSON.stringify(describeTree(board.root, env))).not.toMatch(/\\u001b|\\u0007|\\u0000|\\u0008|\\u007f/i);
		}
	});
});

describe("unmount", () => {
	it("unsubscribes once and ignores late source events", () => {
		const harness = new Harness();
		const board = harness.open();
		const [listener] = [...harness.listeners];
		const reads = harness.reads;

		board.dispose();
		expect(harness.unsubscribed).toBe(1);
		expect(harness.listeners.size).toBe(0);

		listener!();
		expect(harness.reads).toBe(reads);
		board.dispose();
		expect(harness.unsubscribed).toBe(1);
	});

	it("stops a source update from reaching an unmounted sheet while others keep listening", () => {
		const harness = new Harness();
		const gone = harness.open();
		const kept = harness.open();

		gone.dispose();
		harness.publish(withPost(harness.state, post(4, "alice", "After unmount.")));
		expect(kept.selectedKey).toBe("post-4");
		expect(harness.listeners.size).toBe(1);
	});
});

describe("custom narrator page entry", () => {
	it("opens the page only from Overview with an available revision", () => {
		const requested = vi.fn();
		const harness = new Harness(overviewState({ customPageRevision: "page-v1" }));
		const board = harness.open({ onCustomPage: requested });
		const hasButton = () => allNodes(board.root).some(item => clickAct(item) === "custom-page");

		board.press("o");
		expect(requested).toHaveBeenCalledTimes(0);
		expect(hasButton()).toBe(false);
		board.handle.showTab("overview");
		expect(visible(board.paint(80))).toContain("o Page");
		board.press("o");
		board.action("custom-page");
		expect(requested).toHaveBeenCalledTimes(2);
		expect(hasButton()).toBe(true);

		harness.publish(overviewState({ customPageError: "view.html is empty" }));
		expect(visible(board.paint(80))).toContain("Custom page update rejected");
		expect(visible(board.paint(80))).not.toContain("o Page");
		board.press("o");
		board.action("custom-page");
		expect(requested).toHaveBeenCalledTimes(2);
		expect(hasButton()).toBe(false);
	});

	it("offers no page without a host to open it", () => {
		const board = new Harness(overviewState({ customPageRevision: "page-v1" })).open({ initialTab: "overview" });

		expect(visible(board.paint(80))).not.toContain("o Page");
		expect(board.press("o")).toBe(true);
	});
});
