export interface BoardMentions {
	mentions: string[];
	all: boolean;
}

/**
 * Markdown code: a fence of three or more backticks, or an inline span within one paragraph. An opening run without
 * its closing run is ordinary text, so a stray backtick never hides the mentions after it.
 */
const CODE = /(?<!`)(?:(`{3,})(?!`)[\s\S]*?(?<!`)\1(?!`)|(`{1,2})(?!`)(?:(?!\n[^\S\n]*\n)[\s\S])*?(?<!`)\2(?!`))/g;

/**
 * Parse whole, word-start mentions; channel mentions retain their # prefix. Names match ASCII letters of either case
 * exactly, so only ASCII text addresses a member, and combining marks continue the surrounding word. Names inside
 * Markdown code are quoted text, such as the message a member is told to post later, and address nobody.
 */
export function parseMentions(text: string): BoardMentions {
	const mentions = new Set<string>();
	let all = false;
	const prose = text.replace(CODE, "``");
	for (const match of prose.matchAll(
		/(?<![\p{L}\p{M}\p{N}_@-])@(#?[A-Za-z][A-Za-z0-9_-]*)(?![\p{L}\p{M}\p{N}_-])/gu,
	)) {
		const name = match[1].toLowerCase();
		if (name === "all") all = true;
		else mentions.add(name);
	}
	return { mentions: [...mentions], all };
}
