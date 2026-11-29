import { MentionMatcher } from './MentionMatcher';

export interface MentionNote {
	id: string;
	title: string;
}

/**
 * Builds the mention automaton from all note titles plus user-defined aliases.
 * Duplicate (ambiguous) titles are skipped by the matcher itself.
 */
export function buildMentionMatcher(
	notes: MentionNote[],
	aliases: Record<string, string[]>,
	minTitleLength: number,
): MentionMatcher {
	const patterns: { targetId: string; alias: string }[] = [];
	const ids = new Set(notes.map(note => note.id));

	for (const note of notes) {
		const title = note.title.trim();
		if (title.length >= minTitleLength) patterns.push({ targetId: note.id, alias: title });
	}

	for (const [noteId, list] of Object.entries(aliases)) {
		if (!ids.has(noteId) || !Array.isArray(list)) continue;
		for (const alias of list) {
			if (typeof alias !== 'string') continue;
			const value = alias.trim();
			if (value.length >= minTitleLength) patterns.push({ targetId: noteId, alias: value });
		}
	}

	return new MentionMatcher(patterns);
}
