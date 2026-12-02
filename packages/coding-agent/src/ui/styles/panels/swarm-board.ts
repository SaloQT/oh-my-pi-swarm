/**
 * The swarm board in the terminal: a box titled `Swarm · <title> · #<head>`,
 * the tab strip, a rule, the rows of the active tab (the selected one marked
 * by the cursor glyph, its actions under it with the chosen one bracketed;
 * on Overview every row lists its actions), the key hints and the bottom
 * edge. The body scrolls to keep the selected row in view, with a scrollbar
 * in its last column when it overflows. Under 8 columns or 6 rows the sheet
 * is a bare summary of the tab and the selected row.
 */
import { type Block, defineRolePainter, EMPTY_BLOCK, type Hit } from "@oh-my-pi/pi-tui/term/paint";
import { defineRoleWidget } from "@oh-my-pi/pi-tui/term/widgets";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { padTo, truncate, visibleWidth, wrap } from "@oh-my-pi/pi-tui/text/width";
import type { SwarmBoardRow } from "../../../modes/view-model/overlays/swarm-board-projection";
import { SWARM_TAB_LABELS, SWARM_TABS, type SwarmBoardModel } from "../../overlays/panels/swarm-board-model";
import { termOf } from "./common";

/** Role of the sheet's root column in the terminal. */
export const SWARM_BOARD_ROLE = "omp.swarm.board";
/** Hit item prefix of a tab on the strip (the rest is the tab id). */
const TAB_HIT = "tab:";
/** Lines the wheel scrolls. */
const WHEEL_LINES = 3;
const TAB_GAP = "   ";

function titleColor(row: SwarmBoardRow, selected: boolean): string {
	if (selected) return "accent";
	if (row.tone === "muted") return "dim";
	return row.tone ?? "text";
}

/** The body document at `width`: every row's lines and where each row starts and ends. */
function bodyLines(
	theme: Theme,
	model: SwarmBoardModel,
	width: number,
): { lines: string[]; starts: number[]; ends: number[]; owners: string[] } {
	const lines: string[] = [];
	const starts: number[] = [];
	const ends: number[] = [];
	const owners: string[] = [];
	const room = Math.max(1, width - 3);
	const push = (key: string, line: string) => {
		lines.push(line);
		owners.push(key);
	};
	for (const [index, row] of model.rows.entries()) {
		starts.push(lines.length);
		const selected = index === model.selectedIndex;
		const prefix = selected ? `${theme.fg("accent", theme.symbols.symbol("nav.cursor"))} ` : "  ";
		for (const [line, value] of wrap(theme.fg(titleColor(row, selected), row.title), room).entries())
			push(row.key, `${line === 0 ? prefix : "  "}${value}`);
		for (const value of row.text ? wrap(row.text, room) : []) push(row.key, `  ${value}`);
		for (const value of row.meta ? wrap(theme.fg("dim", row.meta), room) : []) push(row.key, `  ${value}`);
		if (row.actions?.length && (selected || model.tab === "overview")) {
			const actions = row.actions
				.map((action, actionIndex) =>
					selected && actionIndex === model.action ? theme.fg("accent", `[${action.label}]`) : action.label,
				)
				.join("  ");
			for (const value of wrap(actions, room)) push(row.key, `  ${value}`);
		}
		ends.push(lines.length);
		push(row.key, "");
	}
	return { lines, starts, ends, owners };
}

/** The scroll offset nearest `offset` that shows rows `start … end - 1` (their start when taller than the window). */
function revealed(offset: number, start: number, end: number, visible: number): number {
	if (end - start > visible || start < offset) return start;
	if (end > offset + visible) return end - visible;
	return offset;
}

/** The tiny-viewport summary: the board, the tab and the selected row, wrapped to `width`. */
function compact(model: SwarmBoardModel, width: number, height: number): Block {
	const selected = model.rows[model.selectedIndex];
	const lines = [
		`Swarm · #${model.state.head}`,
		SWARM_TAB_LABELS[model.tab],
		...(selected ? [selected.title, ...(selected.text ? [selected.text] : [])] : []),
		"Esc Close",
	].flatMap(value => (width > 0 ? wrap(value, width) : []));
	return { rows: lines.slice(0, height).map(line => truncate(line, width, "")) };
}

defineRolePainter("col", SWARM_BOARD_ROLE, (node, cx): Block => {
	const { model } = termOf<{ model: SwarmBoardModel }>(node);
	if (!model) return EMPTY_BLOCK;
	const theme = cx.theme;
	const columns = Math.max(0, Math.floor(cx.width));
	const height = Math.max(0, Math.floor(model.terminalRows()));
	if (columns < 8 || height < 6) return compact(model, columns, height);

	const inner = columns - 4;
	const bodyHeight = height - 5;
	model.bodyHeight = bodyHeight;
	let body = bodyLines(theme, model, inner);
	const overflow = body.lines.length > bodyHeight;
	// A scrollbar takes the body's last column.
	if (overflow) body = bodyLines(theme, model, inner - 1);
	const total = body.lines.length;
	const selected = model.selectedIndex;
	if ((model.reveal || columns !== model.paintedWidth) && body.starts[selected] !== undefined)
		model.scroll = revealed(model.scroll, body.starts[selected]!, body.ends[selected]!, bodyHeight);
	model.reveal = false;
	model.paintedWidth = columns;
	model.scroll = Math.max(0, Math.min(model.scroll, Math.max(0, total - bodyHeight)));

	const box = theme.symbols.box;
	const border = (text: string) => theme.fg("border", text);
	const frameRow = (line: string) =>
		`${border(box.vertical)} ${padTo(truncate(line, inner, ""), inner)} ${border(box.vertical)}`;
	const title = truncate(` Swarm · ${model.title} · #${model.state.head} `, inner, theme.symbols.ellipsis);
	const rows: string[] = [
		`${border(`${box.topLeft}${box.horizontal}`)}${theme.style("strong", theme.fg("accent", title))}${border(`${box.horizontal.repeat(Math.max(0, columns - 3 - visibleWidth(title)))}${box.topRight}`)}`,
	];
	const hits: Hit[] = [];
	let tabCol = 2;
	const tabs = SWARM_TABS.map(tab => {
		const label = SWARM_TAB_LABELS[tab];
		hits.push({ row: 1, col: tabCol, width: visibleWidth(label), height: 1, node, item: `${TAB_HIT}${tab}` });
		tabCol += visibleWidth(label) + TAB_GAP.length;
		return tab === model.tab ? theme.style("strong", theme.fg("accent", label)) : theme.fg("muted", label);
	}).join(TAB_GAP);
	rows.push(frameRow(tabs));
	rows.push(border(`${box.teeRight}${box.horizontal.repeat(Math.max(0, columns - 2))}${box.teeLeft}`));

	const thumb = Math.max(1, Math.min(Math.floor((bodyHeight * bodyHeight) / Math.max(1, total)), bodyHeight));
	const maxScroll = Math.max(0, total - bodyHeight);
	const thumbStart = maxScroll === 0 ? 0 : Math.round((model.scroll / maxScroll) * (bodyHeight - thumb));
	for (let line = 0; line < bodyHeight; line++) {
		const at = model.scroll + line;
		const content = body.lines[at] ?? "";
		const owner = body.owners[at];
		if (owner !== undefined) hits.push({ row: 3 + line, col: 2, width: inner, height: 1, node, item: owner });
		if (!overflow) {
			rows.push(frameRow(content));
			continue;
		}
		const bar =
			line >= thumbStart && line < thumbStart + thumb ? theme.fg("accent", "█") : theme.fg("muted", box.vertical);
		rows.push(frameRow(`${padTo(truncate(content, inner - 1, ""), inner - 1)}${bar}`));
	}
	rows.push(frameRow(theme.fg("muted", model.hints().join(" · "))));
	rows.push(border(`${box.bottomLeft}${box.horizontal.repeat(Math.max(0, columns - 2))}${box.bottomRight}`));
	return { rows: rows.map(line => truncate(line, columns, "")), hits };
});

defineRoleWidget("col", SWARM_BOARD_ROLE, {
	mouse(node, mouse, _at, _cx, hit) {
		const { model } = termOf<{ model: SwarmBoardModel }>(node);
		if (!model || mouse.action !== "press" || hit.item === undefined) return false;
		if (mouse.button === "wheel-up" || mouse.button === "wheel-down") {
			model.scrollBy(mouse.button === "wheel-up" ? -WHEEL_LINES : WHEEL_LINES);
			return true;
		}
		if (mouse.button !== "left") return false;
		if (hit.item.startsWith(TAB_HIT)) model.onTabSelect(hit.item.slice(TAB_HIT.length));
		// A click selects a row; a click on the selected row opens it, as pickers do.
		else if (hit.item === model.selectedKey) model.activateKey(hit.item);
		else model.selectKey(hit.item);
		return true;
	},
});
