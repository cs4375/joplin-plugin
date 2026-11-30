import { SyncChangeKind, SyncSessionCounts } from '../shared/types';

export interface NoteSnapshotEntry {
	id: string;
	title: string;
	parentId: string;
	updatedTime: number;
	deletedTime: number;
}

export interface SyncDiffChange extends NoteSnapshotEntry {
	kind: SyncChangeKind;
}

export interface SyncDiffResult {
	counts: SyncSessionCounts;
	changes: SyncDiffChange[];
	truncated: boolean;
	baselineMissing: boolean;
}

const emptyCounts = (): SyncSessionCounts => ({
	created: 0,
	updated: 0,
	trashed: 0,
	restored: 0,
	deleted: 0,
});

/**
 * Compares the note metadata before and after a sync.
 *
 * `previous === null` means no usable baseline (first run / snapshot missing):
 * the result is intentionally empty instead of reporting every note as created.
 * Changes are sorted newest-first and capped so the persisted history stays small.
 */
export function diffNoteSnapshots(
	previous: NoteSnapshotEntry[] | null,
	current: NoteSnapshotEntry[],
	maxChanges = 200,
): SyncDiffResult {
	const counts = emptyCounts();
	if (previous === null) {
		return { counts, changes: [], truncated: false, baselineMissing: true };
	}

	const previousById = new Map(previous.map(note => [note.id, note]));
	const currentById = new Map(current.map(note => [note.id, note]));
	const changes: SyncDiffChange[] = [];

	const add = (note: NoteSnapshotEntry, kind: SyncChangeKind): void => {
		counts[kind] += 1;
		changes.push({ ...note, kind });
	};

	for (const note of current) {
		const before = previousById.get(note.id);
		if (!before) {
			add(note, 'created');
			continue;
		}

		if (before.deletedTime <= 0 && note.deletedTime > 0) {
			add(note, 'trashed');
			continue;
		}

		if (before.deletedTime > 0 && note.deletedTime <= 0) {
			add(note, 'restored');
			continue;
		}

		if (
			before.updatedTime !== note.updatedTime
			|| before.title !== note.title
			|| before.parentId !== note.parentId
		) {
			add(note, 'updated');
		}
	}

	for (const note of previous) {
		if (!currentById.has(note.id)) add(note, 'deleted');
	}

	changes.sort((a, b) => b.updatedTime - a.updatedTime);

	return {
		counts,
		changes: changes.slice(0, Math.max(0, maxChanges)),
		truncated: changes.length > maxChanges,
		baselineMissing: false,
	};
}
