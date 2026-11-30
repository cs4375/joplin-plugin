import { SyncChangeKind, SyncEntityCounts } from '../shared/types';

export interface SyncEntitySnapshotEntry {
	id: string;
	title: string;
	parentId: string;
	updatedTime: number;
	deletedTime: number;
	/** Free-form detail captured at snapshot time (resource mime/size, etc.). */
	detail: string;
}

export interface SyncEntityDiffChange extends SyncEntitySnapshotEntry {
	kind: SyncChangeKind;
}

export interface SyncEntityDiffResult {
	counts: SyncEntityCounts;
	changes: SyncEntityDiffChange[];
	truncated: boolean;
	baselineMissing: boolean;
}

export const emptyEntityCounts = (): SyncEntityCounts => ({
	created: 0,
	updated: 0,
	trashed: 0,
	restored: 0,
	deleted: 0,
});

/**
 * Compares one entity type before and after a sync.
 *
 * `previous === null` means no usable baseline for that entity type: the result
 * is intentionally empty instead of reporting every entity as created.
 * Changes are sorted newest-first and capped so persisted history stays small.
 */
export function diffEntitySnapshots(
	previous: SyncEntitySnapshotEntry[] | null,
	current: SyncEntitySnapshotEntry[],
	maxChanges = 200,
): SyncEntityDiffResult {
	const counts = emptyEntityCounts();
	if (previous === null) {
		return { counts, changes: [], truncated: false, baselineMissing: true };
	}

	const previousById = new Map(previous.map(entry => [entry.id, entry]));
	const currentById = new Map(current.map(entry => [entry.id, entry]));
	const changes: SyncEntityDiffChange[] = [];

	const add = (entry: SyncEntitySnapshotEntry, kind: SyncChangeKind): void => {
		counts[kind] += 1;
		changes.push({ ...entry, kind });
	};

	for (const entry of current) {
		const before = previousById.get(entry.id);
		if (!before) {
			add(entry, 'created');
			continue;
		}

		if (before.deletedTime <= 0 && entry.deletedTime > 0) {
			add(entry, 'trashed');
			continue;
		}

		if (before.deletedTime > 0 && entry.deletedTime <= 0) {
			add(entry, 'restored');
			continue;
		}

		if (
			before.updatedTime !== entry.updatedTime
			|| before.title !== entry.title
			|| before.parentId !== entry.parentId
			|| before.detail !== entry.detail
		) {
			add(entry, 'updated');
		}
	}

	for (const entry of previous) {
		if (!currentById.has(entry.id)) add(entry, 'deleted');
	}

	changes.sort((a, b) => b.updatedTime - a.updatedTime);

	return {
		counts,
		changes: changes.slice(0, Math.max(0, maxChanges)),
		truncated: changes.length > maxChanges,
		baselineMissing: false,
	};
}
