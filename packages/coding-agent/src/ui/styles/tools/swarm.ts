/**
 * `swarm`: the board tools' compact card. A status line (`✔ Swarm read: main
 * 2 posts · read #12 · head #14`), then the body rows word-wrapped in dim (an
 * error's in the error color). Collapsed, the card keeps its first
 * {@link SWARM_COLLAPSED_LINES} rows, head included, and counts the rest as
 * `N more lines`; expanded, everything shows.
 *
 * A pending, running (parked) or cancelled call draws the still pending glyph:
 * the look is not animated, so the transcript never ticks it.
 *
 * Reads: `title`, `target`, `meta`, `note`, `status`, `tone`, `collapsed`,
 * `term.swarm` ({@link SwarmTerm}).
 */
import type { UiNode } from "@oh-my-pi/pi-tui";
import type { Block, PaintContext } from "@oh-my-pi/pi-tui/term/paint";
import { styledText } from "@oh-my-pi/pi-tui/term/painters/layout";
import { truncate, wrap } from "@oh-my-pi/pi-tui/text/width";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { SWARM_COLLAPSED_LINES, type SwarmTerm } from "../../tools/swarm";
import { statusIcon, statusLine } from "./frame";
import { defineToolLook, isExpanded, toolProps } from "./look";

/** What a board card draws (plain strings; the card styles them). */
export interface SwarmCardRows {
	/** Styled head glyph. */
	readonly glyph: string;
	readonly title: string;
	readonly target?: string;
	/** Head facts, the note last. */
	readonly meta: readonly string[];
	readonly rows: readonly string[];
	readonly error: boolean;
	readonly expanded: boolean;
}

/** A board card's rows at `width`, clamped to {@link SWARM_COLLAPSED_LINES} rows while collapsed. */
export function swarmCardRows(theme: Theme, width: number, card: SwarmCardRows): string[] {
	const columns = Math.max(1, width);
	const head = wrap(
		statusLine(theme, { glyph: card.glyph, title: card.title, description: card.target, meta: card.meta }),
		columns,
	);
	const color = card.error ? "error" : "dim";
	const body = card.rows.flatMap(row => row.split("\n").flatMap(line => wrap(theme.fg(color, line), columns)));
	const rows = [...head, ...body];
	if (card.expanded || rows.length <= SWARM_COLLAPSED_LINES) return rows;
	const shown = rows.slice(0, SWARM_COLLAPSED_LINES);
	shown.push(truncate(theme.fg("dim", `${rows.length - shown.length} more lines`), columns));
	return shown;
}

function paintSwarm(node: UiNode, cx: PaintContext): Block {
	const props = toolProps(node);
	const term = props.term?.swarm as SwarmTerm | undefined;
	const error = props.tone === "error" || props.status === "error";
	const glyph = statusIcon(cx, error ? "error" : props.status === "done" ? "success" : "pending");
	const note = styledText(cx.theme, props.note);
	return {
		rows: swarmCardRows(cx.theme, cx.width, {
			glyph,
			title: styledText(cx.theme, props.title),
			target: props.target === undefined ? undefined : styledText(cx.theme, props.target) || undefined,
			meta: [...(props.meta ?? []).map(part => styledText(cx.theme, part)), ...(note ? [note] : [])],
			rows: term?.rows ?? [],
			error: term?.error === true,
			expanded: isExpanded(props),
		}),
	};
}

defineToolLook("swarm", { paint: paintSwarm });
