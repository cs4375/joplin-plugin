import { maskInlineCode, scanMarkdown, stripInlineHtmlComments } from './markdownScan';
import { paragraphSnippet } from './snippet';

export type LinkKind = 'markdown' | 'auto' | 'reference';

export interface ParsedLink {
	/** Target note/resource id (32 hex characters). */
	targetId: string;
	/** Optional `#anchor` part of the link. */
	hash?: string;
	/** Link label as written by the user (may be empty for bare links). */
	label: string;
	/** 0-based line number. */
	line: number;
	kind: LinkKind;
	/** Cleaned paragraph around the link, for display. Capped at MAX_SNIPPET. */
	snippet: string;
	/** Raw line text, used for `editor.scrollToText` when jumping. */
	lineText: string;
}

const ID_PATTERN = '[0-9a-fA-F]{32}';

/** `[label](:/id)` / `[label](joplin://id)` / with optional `#hash`. */
const MD_LINK_SOURCE = `\\[([^\\]]*)\\]\\(\\s*(?:joplin://|:/)(${ID_PATTERN})(?:#([^)\\s]+))?\\s*\\)`;

/** `[label][ref]` or `[label][]`. */
const REF_USE_SOURCE = '\\[([^\\]]*)\\]\\[([^\\]]*)\\]';

/** Bare `:/id` / `joplin://id` (optionally followed by `#hash`). */
const AUTO_LINK_SOURCE = `(?:joplin://|:/)(${ID_PATTERN})(?:#([^\\s)\\]"'<>]+))?`;

/** Reference definition: `[ref]: :/id` */
const REF_DEF_RE = new RegExp(`^\\s{0,3}\\[([^\\]]+)\\]:\\s*(?:joplin://|:/)(${ID_PATTERN})(?:#(\\S+))?\\s*$`);

const MAX_LINKS_PER_NOTE = 5000;

interface ReferenceDefinition {
	targetId: string;
	hash?: string;
}

/**
 * Extracts note/resource links from a Markdown body.
 *
 * Ignored regions (shared with the outline parser): front matter, fenced code
 * blocks, inline code spans and HTML comments.
 */
export function parseNoteLinks(body: string): ParsedLink[] {
	const scanned = scanMarkdown(body);
	const references = collectReferenceDefinitions(scanned);
	const paragraphCache = new Map<number, string>();

	const links: ParsedLink[] = [];
	const seen = new Set<string>();

	for (const line of scanned) {
		if (line.inCode || line.inComment) continue;

		const original = line.text;
		let masked = maskInlineCode(stripInlineHtmlComments(original));

		// Reference definitions are not usages.
		if (REF_DEF_RE.test(original)) {
			masked = ' '.repeat(masked.length);
		}

		const push = (targetId: string, hash: string | undefined, label: string, kind: LinkKind): void => {
			const key = `${targetId}\u0000${hash ?? ''}\u0000${line.line}`;
			if (seen.has(key)) return;
			seen.add(key);
			if (links.length >= MAX_LINKS_PER_NOTE) return;

			links.push({
				targetId: targetId.toLowerCase(),
				hash: hash || undefined,
				label: label.trim(),
				line: line.line,
				kind,
				snippet: paragraphSnippet(scanned, line.line, paragraphCache),
				lineText: original.trim(),
			});
		};

		masked = extractMatches(masked, MD_LINK_SOURCE, (match) => {
			push(match[2], match[3], match[1], 'markdown');
		});

		masked = extractMatches(masked, REF_USE_SOURCE, (match) => {
			const referenceKey = (match[2] || match[1]).trim().toLowerCase();
			const definition = references.get(referenceKey);
			if (definition) push(definition.targetId, definition.hash, match[1], 'reference');
		});

		extractMatches(masked, AUTO_LINK_SOURCE, (match) => {
			push(match[1], match[2], '', 'auto');
		});
	}

	return links;
}

/** Runs a global regex over `text`, masking each match and invoking the callback with its groups. */
function extractMatches(text: string, source: string, onMatch: (match: RegExpExecArray) => void): string {
	const regex = new RegExp(source, 'g');
	let result = text;
	let match: RegExpExecArray | null;

	while ((match = regex.exec(result))) {
		onMatch(match);
		result = result.slice(0, match.index) + ' '.repeat(match[0].length) + result.slice(match.index + match[0].length);
		regex.lastIndex = match.index + match[0].length;
	}

	return result;
}

function collectReferenceDefinitions(scanned: ReturnType<typeof scanMarkdown>): Map<string, ReferenceDefinition> {
	const definitions = new Map<string, ReferenceDefinition>();

	for (const line of scanned) {
		if (line.inCode || line.inComment) continue;
		const match = line.text.match(REF_DEF_RE);
		if (!match) continue;
		definitions.set(match[1].trim().toLowerCase(), {
			targetId: match[2].toLowerCase(),
			hash: match[3] || undefined,
		});
	}

	return definitions;
}
