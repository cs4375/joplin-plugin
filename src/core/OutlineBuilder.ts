import { findFrontMatterEnd, scanMarkdown, stripInlineMarkdown } from './markdownScan';
import { createSlugAllocator } from './slug';

export { findFrontMatterEnd, stripInlineMarkdown };

export interface Heading {
	level: number;
	/** Heading text with inline markdown removed, for display. */
	text: string;
	/** Heading text as written in the note (without the leading hashes / closing hashes). */
	rawText: string;
	/** 0-based line number. */
	line: number;
	/** Anchor name used by Joplin's rendered view. */
	slug: string;
	/** True when the slug got a `-2` / `-3` ... suffix. */
	deduped: boolean;
	/** How many times `rawText` occurs in the note body (capped at 3). Used to decide safe text-based scrolling. */
	occurrences: number;
}

export interface Outline {
	headings: Heading[];
	maxLevel: number;
	truncated: boolean;
}

/** ATX heading: `#` .. `######` followed by a space (or nothing at all). */
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;

const CLOSING_HASHES_RE = /[ \t]+#+[ \t]*$/;

const MAX_HEADINGS = 2000;
const MAX_OCCURRENCE_COUNT = 3;

/**
 * Parses an ATX outline from a Markdown body.
 *
 * Rules kept intentionally close to what Joplin renders:
 * - fenced code blocks (` ``` ` / `~~~`) are skipped, including their content;
 * - YAML front matter is skipped;
 * - multi-line HTML comments are skipped;
 * - only ATX headings are recognised (setext headings are intentionally ignored);
 * - a line like `#hashtag` is not a heading (CommonMark requires a space).
 */
export function buildOutline(body: string): Outline {
	const allocator = createSlugAllocator();
	const headings: Heading[] = [];
	let truncated = false;

	for (const scanned of scanMarkdown(body)) {
		if (scanned.inCode || scanned.inComment) continue;

		const match = scanned.text.match(HEADING_RE);
		if (!match) continue;

		const level = match[1].length;
		const rawText = (match[2] ?? '').replace(CLOSING_HASHES_RE, '').trim();
		const text = stripInlineMarkdown(rawText);
		const { slug, deduped } = allocator.next(text.length > 0 ? text : rawText);

		headings.push({ level, text, rawText, line: scanned.line, slug, deduped, occurrences: 0 });

		if (headings.length >= MAX_HEADINGS) {
			truncated = true;
			break;
		}
	}

	for (const heading of headings) {
		heading.occurrences = countOccurrences(body, heading.rawText || heading.text);
	}

	return {
		headings,
		maxLevel: headings.reduce((max, heading) => Math.max(max, heading.level), 0),
		truncated,
	};
}

function countOccurrences(body: string, needle: string): number {
	if (!needle) return 0;
	let count = 0;
	let from = 0;
	while (count < MAX_OCCURRENCE_COUNT) {
		const index = body.indexOf(needle, from);
		if (index < 0) break;
		count++;
		from = index + needle.length;
	}
	return count;
}
