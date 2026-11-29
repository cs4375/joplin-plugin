import { maskInlineCode, scanMarkdown, stripInlineHtmlComments } from './markdownScan';
import { MentionMatcher } from './MentionMatcher';
import { paragraphSnippet } from './snippet';

export interface ParsedMention {
	targetId: string;
	line: number;
	matchedText: string;
	snippet: string;
	lineText: string;
}

const ID_PATTERN = '[0-9a-fA-F]{32}';
const LINK_SYNTAX = new RegExp(
	[
		`\\[[^\\]]*\\]\\([^)]*\\)`, // [label](url)
		'\\[[^\\]]*\\]\\[[^\\]]*\\]', // [label][ref]
		`^\\s{0,3}\\[[^\\]]+\\]:\\s*\\S+`, // [ref]: url
		`(?:joplin://|:/)${ID_PATTERN}(?:#[^\\s)\\]"'<>]+)?`, // bare note links
	].join('|'),
	'g',
);

const MAX_MENTIONS_PER_NOTE = 2000;

/**
 * Finds plain-text mentions of note titles that are not links.
 *
 * Link syntax, inline code, fenced code, front matter and HTML comments are
 * masked first, so only "real" prose is searched.
 */
export function findMentions(
	body: string,
	matcher: MentionMatcher,
	noteId: string,
	minTitleLength: number,
): ParsedMention[] {
	const scanned = scanMarkdown(body);
	const snippetCache = new Map<number, string>();
	const mentions: ParsedMention[] = [];
	const seen = new Set<string>();

	for (const line of scanned) {
		if (line.inCode || line.inComment) continue;

		const raw = stripInlineHtmlComments(line.text);
		const masked = maskInlineCode(raw).replace(LINK_SYNTAX, match => ' '.repeat(match.length));

		for (const match of matcher.match(masked)) {
			if (match.targetId === noteId) continue;
			if (match.text.length < minTitleLength) continue;

			const key = `${match.targetId}\u0000${line.line}`;
			if (seen.has(key)) continue;
			seen.add(key);
			if (mentions.length >= MAX_MENTIONS_PER_NOTE) return mentions;

			mentions.push({
				targetId: match.targetId,
				line: line.line,
				matchedText: raw.slice(match.start, match.end) || match.text,
				snippet: paragraphSnippet(scanned, line.line, snippetCache),
				lineText: raw.trim(),
			});
		}
	}

	return mentions;
}
