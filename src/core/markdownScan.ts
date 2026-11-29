/**
 * Shared Markdown line scanner.
 *
 * Both the outline parser and the link parser must ignore the same regions:
 * YAML front matter, fenced code blocks and HTML comments. Keeping that logic
 * in one place means the two features can never disagree about what is content.
 */

export interface ScannedLine {
	/** 0-based line number. */
	line: number;
	text: string;
	/** Inside a fenced code block or the YAML front matter. */
	inCode: boolean;
	/** Inside a multi-line HTML comment. */
	inComment: boolean;
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

export function scanMarkdown(body: string): ScannedLine[] {
	const lines = body.split(/\r?\n/);
	const frontMatterEnd = findFrontMatterEnd(lines);
	const output: ScannedLine[] = [];

	let fenceChar = '';
	let fenceLength = 0;
	let inComment = false;

	for (let i = 0; i < lines.length; i++) {
		const text = lines[i];

		if (i <= frontMatterEnd) {
			output.push({ line: i, text, inCode: true, inComment: false });
			continue;
		}

		if (fenceChar) {
			const close = text.match(FENCE_CLOSE_RE);
			if (close && close[1][0] === fenceChar && close[1].length >= fenceLength) {
				fenceChar = '';
				fenceLength = 0;
			}
			output.push({ line: i, text, inCode: true, inComment: false });
			continue;
		}

		if (inComment) {
			if (text.includes('-->')) inComment = false;
			output.push({ line: i, text, inCode: false, inComment: true });
			continue;
		}

		const fence = text.match(FENCE_RE);
		if (fence) {
			fenceChar = fence[1][0];
			fenceLength = fence[1].length;
			output.push({ line: i, text, inCode: true, inComment: false });
			continue;
		}

		const commentStart = text.indexOf('<!--');
		if (commentStart >= 0 && text.indexOf('-->', commentStart + 4) < 0) {
			inComment = true;
			output.push({ line: i, text, inCode: false, inComment: true });
			continue;
		}

		output.push({ line: i, text, inCode: false, inComment: false });
	}

	return output;
}

/** Returns the index of the closing `---` line, or -1 when the note has no front matter. */
export function findFrontMatterEnd(lines: string[]): number {
	if (!lines.length || !/^---[ \t]*$/.test(lines[0])) return -1;
	const limit = Math.min(lines.length, 500);
	for (let i = 1; i < limit; i++) {
		if (/^(---|\.\.\.)[ \t]*$/.test(lines[i])) return i;
	}
	return -1;
}

/** Removes `<!-- ... -->` comments that are fully contained in one line. */
export function stripInlineHtmlComments(text: string): string {
	return text.replace(/<!--.*?-->/g, match => ' '.repeat(match.length));
}

/** Replaces inline code spans with spaces, keeping string indices intact. */
export function maskInlineCode(text: string): string {
	return text.replace(/(`+)([^`]*?)\1/g, match => ' '.repeat(match.length));
}

/** Removes inline markdown syntax so the text can be shown in the UI. */
export function stripInlineMarkdown(input: string): string {
	let output = input;
	output = output.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
	output = output.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
	output = output.replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1');
	output = output.replace(/`+([^`]*)`+/g, '$1');
	output = output.replace(/~~(.*?)~~/g, '$1');
	output = output.replace(/(\*\*|__)(.*?)\1/g, '$2');
	output = output.replace(/(\*|_)(.*?)\1/g, '$2');
	output = output.replace(/<[^>]+>/g, '');
	output = output.replace(/\\([\\`*_{}[\]()#+\-.!])/g, '$1');
	return output.trim();
}
