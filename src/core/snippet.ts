import { scanMarkdown, stripInlineMarkdown, stripInlineHtmlComments } from './markdownScan';

const LOOKAROUND = 4;
const MAX_SNIPPET = 300;

/**
 * Returns the cleaned text of the paragraph around `lineNumber`, stopping at
 * blank lines and headings. Results are cached per line by the caller.
 */
export function paragraphSnippet(
	scanned: ReturnType<typeof scanMarkdown>,
	lineNumber: number,
	cache: Map<number, string>,
): string {
	const cached = cache.get(lineNumber);
	if (cached !== undefined) return cached;

	const isBoundary = (index: number): boolean => {
		const entry = scanned[index];
		if (!entry || entry.text.trim().length === 0) return true;
		return /^ {0,3}#{1,6}(?:[ \t]|$)/.test(entry.text);
	};

	let start = lineNumber;
	let end = lineNumber;

	for (let i = 0; i < LOOKAROUND && start > 0 && !isBoundary(start - 1); i++) start--;
	for (let i = 0; i < LOOKAROUND && end < scanned.length - 1 && !isBoundary(end + 1); i++) end++;

	const text = scanned
		.slice(start, end + 1)
		.filter(entry => !entry.inCode && !entry.inComment)
		.map(entry => entry.text)
		.join(' ');

	const cleaned = stripInlineMarkdown(stripInlineHtmlComments(text)).replace(/\s+/g, ' ').trim();
	const snippet = cleaned.length > MAX_SNIPPET ? `${cleaned.slice(0, MAX_SNIPPET)}…` : cleaned;

	cache.set(lineNumber, snippet);
	return snippet;
}
