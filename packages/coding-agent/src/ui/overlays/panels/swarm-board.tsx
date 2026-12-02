/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * The swarm board sheet: Board, Members and Overview tabs over a read-only
 * board projection ({@link buildSwarmBoardRows}). Rows are selectable; Enter
 * (or a row's action button in Tern) runs the chosen action: a `#seq`
 * citation of a post the board has jumps to it on the Board tab, any other
 * action goes to the host. The sheet re-reads its source on every
 * notification and unsubscribes when it unmounts.
 *
 * Tern receives a card with the tab strip, the keyed feed (each row's text
 * and action buttons) and the footer buttons. The terminal draws its own
 * framed sheet from the same model (`styles/panels/swarm-board.ts`).
 */
import { type JSXNode, type KeyEvent, onCleanup, untrack } from "@oh-my-pi/pi-tui";
import type { SwarmBoardState, SwarmBoardTab } from "../../../modes/view-model/overlays/swarm-board-types";
import type { NarratorAction } from "../../../modes/view-model/overlays/swarm-view-model";
import "../../styles/panels/swarm-board";
import { SWARM_BOARD_ROLE } from "../../styles/panels/swarm-board";
import { rowsRole } from "../sheet";
import { ActionButton, Hints } from "./common";
import { navigateAct, SWARM_TAB_LABELS, SWARM_TABS, SwarmBoardModel } from "./swarm-board-model";

export interface SwarmBoardProps {
	readonly getState: () => SwarmBoardState;
	/** Returns the unsubscribe; the component unsubscribes when it unmounts. */
	readonly subscribe: (listener: () => void) => () => void;
	readonly refresh: () => void;
	readonly onClose: () => void;
	readonly onNavigate: (action: NarratorAction) => void;
	readonly onCustomPage?: () => void;
	readonly initialTab?: SwarmBoardTab;
	readonly since?: number;
	/** Terminal rows (`shell.size().rows`). */
	readonly rows: () => number;
	readonly ref?: (handle: SwarmBoardHandle) => void;
}

export interface SwarmBoardHandle {
	readonly tab: () => SwarmBoardTab;
	showTab(tab: SwarmBoardTab, seq?: number): void;
	showSince(tab: SwarmBoardTab, since: number): void;
	/** Keys offered on the layer (the controller mounts with `{ onKey: key => handle.onKey(key) }`). */
	onKey(key: KeyEvent): boolean;
}

const TAB_ITEMS = SWARM_TABS.map(tab => ({ id: tab, label: SWARM_TAB_LABELS[tab] }));
const NAV_HINTS = [
	{ keys: ["tab"], label: "View" },
	{ keys: ["up", "down"], label: "Move" },
] as const;

function Feed(props: { readonly model: SwarmBoardModel }): JSXNode {
	const { model } = props;
	return (
		<list
			key="feed"
			selected={model.selectedKey ?? null}
			actions={{ click: "select", dblclick: "activate" }}
			grow={1}
			onSelect={item => void model.selectKey(item)}
			onActivate={item => model.activateKey(item)}
		>
			{model.rows.map(row => (
				<item key={row.key} label={row.title} value={row.meta} tone={row.tone}>
					{row.text && <text key="text" text={row.text} wrap="word" />}
					{row.actions?.length && (
						<row key="actions" gap="sm" wrap>
							{row.actions.map(action => {
								const act = navigateAct(row.key, action);
								return <ActionButton id={act} nodeKey={act} label={action.label} />;
							})}
						</row>
					)}
				</item>
			))}
		</list>
	);
}

export function SwarmBoard(props: SwarmBoardProps): JSXNode {
	const model = new SwarmBoardModel(props);
	const unsubscribe = props.subscribe(() => model.reload());
	onCleanup(() => {
		model.dispose();
		unsubscribe();
	});
	props.ref?.({
		tab: () => model.tab,
		showTab: (tab, seq) => model.showTab(tab, seq),
		showSince: (tab, since) => model.showSince(tab, since),
		onKey: key => model.onKey(key),
	});
	return () => {
		model.rev();
		return untrack(() => (
			<col
				key="swarm"
				role={rowsRole(SWARM_BOARD_ROLE)}
				term={() => ({ model, rev: model.rev() })}
				grow={1}
				onAction={act => model.onAction(act)}
			>
				<card key="sheet" role="omp.overlay.swarm" head={`${model.title} · #${model.state.head}`} grow={1}>
					<tabs key="tabs" items={TAB_ITEMS} active={model.tab} onSelect={item => model.onTabSelect(item)} />
					<Feed model={model} />
					<row key="footer" gap="md" wrap align="center">
						<Hints hints={NAV_HINTS} />
						{model.customPageAvailable() && <ActionButton id="custom-page" label="Custom page" keys={["o"]} />}
						<ActionButton id="refresh" label="Refresh" keys={["r"]} />
						<ActionButton id="close" label="Close" keys={["escape"]} />
					</row>
				</card>
			</col>
		));
	};
}
