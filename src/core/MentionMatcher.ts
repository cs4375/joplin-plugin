export interface MentionPattern {
	/** Normalised text that will be searched for. */
	key: string;
	targetId: string;
	needsStartBoundary: boolean;
	needsEndBoundary: boolean;
}

export interface MentionMatch {
	targetId: string;
	start: number;
	end: number;
	text: string;
}

interface Node {
	next: Map<string, Node>;
	fail: Node | null;
	outputs: MentionPattern[];
}

// Only Latin letters/digits count as "word" characters: CJK titles are matched
// as plain substrings, so "TOC说明" must still match the title "TOC".
const WORD_CHAR = /[\p{Script=Latin}\p{N}_]/u;
const LATIN_EDGE = /^[\p{Script=Latin}\p{N}_]/u;

/** Case/width/whitespace normalisation used for matching (not for display). */
export function normalizeMentionText(text: string): string {
	return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function newNode(): Node {
	return { next: new Map(), fail: null, outputs: [] };
}

function needsBoundaryAtStart(key: string): boolean {
	return LATIN_EDGE.test(key);
}

function needsBoundaryAtEnd(key: string): boolean {
	return LATIN_EDGE.test(key[key.length - 1] ?? '');
}

/**
 * Minimal Aho-Corasick matcher used for "unlinked mentions".
 *
 * - all patterns are matched in a single O(text) pass;
 * - patterns made of Latin letters/numbers require word boundaries, so
 *   "TOC" does not match inside "TOCTOU";
 * - CJK patterns are matched as plain substrings (no word boundaries in CJK).
 */
export class MentionMatcher {
	private root = newNode();
	private patternCount = 0;

	constructor(patterns: { targetId: string; alias: string }[]) {
		const seen = new Set<string>();
		const duplicates = new Set<string>();
		const keys = new Map<string, string[]>();

		for (const { targetId, alias } of patterns) {
			const key = normalizeMentionText(alias);
			if (!key) continue;

			const ids = keys.get(key) ?? [];
			if (!ids.includes(targetId)) ids.push(targetId);
			keys.set(key, ids);
			seen.add(key);
		}

		for (const [key, ids] of keys) {
			// Ambiguous titles are skipped entirely: attributing a mention to the
			// wrong note is worse than not reporting it.
			if (ids.length > 1) {
				duplicates.add(key);
				continue;
			}
			this.insert({
				key,
				targetId: ids[0],
				needsStartBoundary: needsBoundaryAtStart(key),
				needsEndBoundary: needsBoundaryAtEnd(key),
			});
		}

		this.buildFailureLinks();
		this.duplicateKeys = duplicates;
	}

	private duplicateKeys: Set<string> = new Set();

	/** Keys that were skipped because several notes share the same title. */
	get duplicates(): string[] {
		return Array.from(this.duplicateKeys);
	}

	get size(): number {
		return this.patternCount;
	}

	match(text: string): MentionMatch[] {
		const input = normalizeMentionText(text);
		if (!input || this.patternCount === 0) return [];

		const output: MentionMatch[] = [];
		let state: Node = this.root;

		for (let i = 0; i < input.length; i++) {
			const char = input[i];

			while (state !== this.root && !state.next.has(char)) state = state.fail ?? this.root;
			state = state.next.get(char) ?? this.root;

			for (const pattern of state.outputs) {
				const end = i + 1;
				const start = end - pattern.key.length;

				if (pattern.needsStartBoundary && start > 0 && WORD_CHAR.test(input[start - 1])) continue;
				if (pattern.needsEndBoundary && end < input.length && WORD_CHAR.test(input[end])) continue;

				output.push({ targetId: pattern.targetId, start, end, text: input.slice(start, end) });
			}
		}

		return output;
	}

	private insert(pattern: MentionPattern): void {
		let node = this.root;
		for (const char of pattern.key) {
			let next = node.next.get(char);
			if (!next) {
				next = newNode();
				node.next.set(char, next);
			}
			node = next;
		}
		node.outputs.push(pattern);
		this.patternCount++;
	}

	private buildFailureLinks(): void {
		const queue: Node[] = [];

		for (const child of this.root.next.values()) {
			child.fail = this.root;
			queue.push(child);
		}

		while (queue.length > 0) {
			const current = queue.shift() as Node;

			for (const [char, child] of current.next) {
				let fail = current.fail ?? this.root;
				while (fail !== this.root && !fail.next.has(char)) fail = fail.fail ?? this.root;

				const target = fail.next.get(char);
				child.fail = target && target !== child ? target : this.root;
				child.outputs = child.outputs.concat(child.fail.outputs);
				queue.push(child);
			}
		}
	}
}
