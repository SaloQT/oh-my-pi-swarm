/**
 * State of the swarm board sheet: the active tab, its rows (from
 * {@link buildSwarmBoardRows}), the selected row and the chosen action of
 * that row, plus the terminal look's scroll offset. The source is read on
 * open and again on every notification; the selection follows its row key
 * across updates (or the end, when it sat there).
 */
import { type KeyEvent, type Signal, signal } from "@oh-my-pi/pi-tui";
import { flattenLine } from "@oh-my-pi/pi-tui/text/sanitize";
import {
	buildSwarmBoardRows,
	plainText,
	type SwarmBoardRow,
} from "../../../modes/view-model/overlays/swarm-board-projection";
import type { SwarmBoardState, SwarmBoardTab } from "../../../modes/view-model/overlays/swarm-board-types";
import type { NarratorAction } from "../../../modes/view-model/overlays/swarm-view-model";

export const SWARM_TABS: readonly SwarmBoardTab[] = ["board", "members", "overview"];
export const SWARM_TAB_LABELS: Readonly<Record<SwarmBoardTab, string>> = {
	board: "Board",
	members: "Members",
	overview: "Overview",
};

/** What the sheet reads from and reports to its host. */
export interface SwarmBoardSourceOptions {
	readonly getState: () => SwarmBoardState;
	readonly refresh: () => void;
	readonly onClose: () => void;
	readonly onNavigate: (action: NarratorAction) => void;
	readonly onCustomPage?: () => void;
	readonly initialTab?: SwarmBoardTab;
	readonly since?: number;
	/** Terminal rows the sheet fills. */
	readonly rows: () => number;
}

/** The native action string of one row action: stable across row insertions and tab round trips. */
export function navigateAct(rowKey: string, action: Pick<NarratorAction, "type" | "target">): string {
	return `navigate:${encodeURIComponent(rowKey)}:${encodeURIComponent(`${action.type}:${action.target}`)}`;
}

function isTab(value: string): value is SwarmBoardTab {
	return SWARM_TABS.some(tab => tab === value);
}

export class SwarmBoardModel {
	/** Bumped on every change the views draw. */
	readonly rev: Signal<number> = signal(0);
	/** Terminal look: first content line shown (the painter clamps it). */
	scroll = 0;
	/** Terminal look: content lines the body shows (recorded by the painter, for paging). */
	bodyHeight = 1;
	/** Terminal look: bring the selected row into view at the next paint. */
	reveal = true;
	/** Terminal look: the width of the last paint (a resize reveals the selection again). */
	paintedWidth = 0;
	readonly #options: SwarmBoardSourceOptions;
	#state: SwarmBoardState;
	#tab: SwarmBoardTab;
	#rows: SwarmBoardRow[];
	#selected = 0;
	#action = 0;
	#unreadSince: number;
	#disposed = false;

	constructor(options: SwarmBoardSourceOptions) {
		this.#options = options;
		this.#state = options.getState();
		this.#tab = options.initialTab ?? "board";
		this.#unreadSince =
			options.since ?? this.#state.members.find(member => member.role === "coordinator")?.lastReadSeq ?? 0;
		this.#rows = buildSwarmBoardRows(this.#state, this.#tab, this.#unreadSince);
		if (this.#tab === "board") {
			const unread = this.#rows.findIndex(item => item.key === "unread");
			this.#selected = unread >= 0 ? unread : Math.max(0, this.#rows.length - 1);
		}
	}

	get state(): SwarmBoardState {
		return this.#state;
	}
	/** The board title, cleaned for display on one row. */
	get title(): string {
		return flattenLine(plainText(this.#state.title));
	}
	get tab(): SwarmBoardTab {
		return this.#tab;
	}
	get rows(): readonly SwarmBoardRow[] {
		return this.#rows;
	}
	get selectedIndex(): number {
		return this.#selected;
	}
	get selectedKey(): string | undefined {
		return this.#rows[this.#selected]?.key;
	}
	/** Index of the chosen action of the selected row. */
	get action(): number {
		return this.#action;
	}
	terminalRows(): number {
		return this.#options.rows();
	}

	/** Overview with a custom page revision and a host that can open it. */
	customPageAvailable(): boolean {
		return (
			this.#tab === "overview" && Boolean(this.#state.customPageRevision) && this.#options.onCustomPage !== undefined
		);
	}

	/** The footer's key hints, as the selection and tab allow. */
	hints(): string[] {
		const actions = this.#rows[this.#selected]?.actions?.length ?? 0;
		return [
			"j/k Move",
			"Tab View",
			...(actions ? ["Enter Open"] : []),
			...(actions > 1 ? ["←/→ Action"] : []),
			...(this.customPageAvailable() ? ["o Page"] : []),
			"r Refresh",
			"Esc Close",
		];
	}

	/** The source changed: re-read it, keep the selected row (or the end) and redraw. */
	reload(): void {
		if (this.#disposed) return;
		const selected = this.selectedKey;
		const atEnd = this.#selected === this.#rows.length - 1;
		this.#state = this.#options.getState();
		this.#rows = buildSwarmBoardRows(this.#state, this.#tab, this.#unreadSince);
		const restored = this.#rows.findIndex(item => item.key === selected);
		this.#selected = atEnd ? Math.max(0, this.#rows.length - 1) : Math.max(0, restored);
		this.#action = 0;
		this.reveal = true;
		this.#bump();
	}

	/** Switch to `tab`, selecting post `seq` (Board) or the first row. */
	showTab(tab: SwarmBoardTab, seq?: number): void {
		if (this.#disposed) return;
		this.#tab = tab;
		this.#rows = buildSwarmBoardRows(this.#state, tab, this.#unreadSince);
		this.#selected =
			seq === undefined
				? 0
				: Math.max(
						0,
						this.#rows.findIndex(item => item.key === `post-${seq}`),
					);
		this.#action = 0;
		this.scroll = 0;
		this.reveal = true;
		this.#bump();
	}

	/** Mark posts after `since` unread and show `tab` at the first of them (else the newest post). */
	showSince(tab: SwarmBoardTab, since: number): void {
		this.#unreadSince = since;
		const first = this.#state.posts.find(post => post.seq > since);
		this.showTab(tab, first?.seq ?? this.#state.posts.at(-1)?.seq);
	}

	/** Select row `index` (clamped). */
	select(index: number): void {
		this.#selected = Math.max(0, Math.min(this.#rows.length - 1, index));
		this.#action = 0;
		this.reveal = true;
		this.#bump();
	}

	/** Select the row keyed `key`; false when no row has it. */
	selectKey(key: string): boolean {
		const index = this.#rows.findIndex(item => item.key === key);
		if (index < 0) return false;
		this.select(index);
		return true;
	}

	/** Select the row keyed `key` and run its first action. */
	activateKey(key: string): void {
		const index = this.#rows.findIndex(item => item.key === key);
		if (index < 0) return;
		this.select(index);
		this.#activate(index, 0);
	}

	/** Move the chosen action of the selected row by `step`, wrapping. */
	cycleAction(step: number): void {
		const count = this.#rows[this.#selected]?.actions?.length ?? 0;
		if (count) this.#action = (this.#action + step + count) % count;
		this.#bump();
	}

	/** Scroll the terminal body by `delta` lines, leaving the selection where it is. */
	scrollBy(delta: number): void {
		this.scroll = Math.max(0, this.scroll + delta);
		this.reveal = false;
		this.#bump();
	}

	/** Open Tern's custom page button or `o`: only where {@link customPageAvailable}. */
	openCustomPage(): void {
		if (this.customPageAvailable()) this.#options.onCustomPage?.();
	}

	/** A key offered on the sheet's layer; true when the sheet used it. */
	onKey(key: KeyEvent): boolean {
		if (this.#disposed || key.kind === "release") return false;
		const text = key.text;
		switch (key.id) {
			case "escape":
				this.#options.onClose();
				return true;
			case "tab":
			case "shift+tab": {
				const step = key.id === "shift+tab" ? -1 : 1;
				this.showTab(SWARM_TABS[(SWARM_TABS.indexOf(this.#tab) + step + SWARM_TABS.length) % SWARM_TABS.length]!);
				return true;
			}
			case "down":
				this.select(this.#selected + 1);
				return true;
			case "up":
				this.select(this.#selected - 1);
				return true;
			case "home":
				this.select(0);
				return true;
			case "end":
				this.select(this.#rows.length - 1);
				return true;
			case "enter":
				this.#activate(this.#selected, this.#action);
				return true;
			case "left":
			case "right":
				this.cycleAction(key.id === "left" ? -1 : 1);
				return true;
			case "pageUp":
				this.scrollBy(-Math.max(1, this.bodyHeight - 1));
				return true;
			case "pageDown":
				this.scrollBy(Math.max(1, this.bodyHeight - 1));
				return true;
		}
		switch (text) {
			case "j":
				this.select(this.#selected + 1);
				return true;
			case "k":
				this.select(this.#selected - 1);
				return true;
			case "g":
				this.select(0);
				return true;
			case "G":
				this.select(this.#rows.length - 1);
				return true;
			case "r":
				this.#options.refresh();
				return true;
			case "o":
				this.openCustomPage();
				return true;
		}
		return false;
	}

	/** A native action: `close`, `refresh`, `custom-page` or a row's `navigate:` string. */
	onAction(act: string): void {
		if (this.#disposed) return;
		if (act === "close") this.#options.onClose();
		else if (act === "refresh") this.#options.refresh();
		else if (act === "custom-page") this.openCustomPage();
		else if (act.startsWith("navigate:")) {
			for (const [index, item] of this.#rows.entries()) {
				const action = item.actions?.findIndex(candidate => act === navigateAct(item.key, candidate)) ?? -1;
				if (action < 0) continue;
				this.select(index);
				this.#activate(index, action);
				return;
			}
		}
	}

	/** A tab picked on Tern's tab strip; unknown ids are ignored. */
	onTabSelect(item: string): void {
		if (isTab(item)) this.showTab(item);
	}

	/** Stop reading the source; later notifications are ignored. */
	dispose(): void {
		this.#disposed = true;
	}

	/** A `board_post` citation of a post the board has jumps there; any other action goes to the host. */
	#activate(index: number, actionIndex: number): void {
		const action = this.#rows[index]?.actions?.[actionIndex];
		if (!action) return;
		if (action.type === "board_post" && this.#state.posts.some(post => post.seq === action.target))
			this.showTab("board", action.target);
		else this.#options.onNavigate(action);
	}

	#bump(): void {
		this.rev.update(value => value + 1);
	}
}
