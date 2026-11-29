import { DuplicateGroup, DuplicateScan, ResourceRef } from '../shared/types';

export interface DuplicateCandidate {
	id: string;
	title: string;
	size: number;
	usedCount: number;
	updatedTime: number;
	hash: string | null;
	usedBy?: ResourceRef[];
	trashUsedBy?: { id: string; title: string; purgeAt: number | null }[];
}

/**
 * Groups attachments by exact content hash.
 *
 * Only candidates with the same real size are hashed by the caller, so a `null`
 * hash means "could not verify" (missing file / too large) and is skipped.
 */
export function groupDuplicates(candidates: DuplicateCandidate[], scannedAt = Date.now()): DuplicateScan {
	const buckets = new Map<string, DuplicateCandidate[]>();
	let skipped = 0;

	for (const candidate of candidates) {
		if (!candidate.hash) {
			skipped++;
			continue;
		}
		const key = `${candidate.size}:${candidate.hash}`;
		const bucket = buckets.get(key);
		if (bucket) bucket.push(candidate);
		else buckets.set(key, [candidate]);
	}

	const groups: DuplicateGroup[] = [];

	for (const [key, entries] of buckets) {
		if (entries.length < 2) continue;

		const size = entries[0].size;

		const items = entries.map(entry => {
			const usedBy = entry.usedBy ?? [];
			const trashUsedBy = entry.trashUsedBy ?? [];
			const safeToDelete = entry.usedCount === 0 && trashUsedBy.length === 0;
			const purgeTimes = trashUsedBy.map(note => note.purgeAt).filter((time): time is number => typeof time === 'number');
			const earliestTrashPurgeAt = purgeTimes.length > 0 ? Math.min(...purgeTimes) : null;

			let reason = '未被任何笔记引用';
			if (entry.usedCount > 0) reason = `仍被 ${new Set(usedBy.map(ref => ref.id)).size || entry.usedCount} 篇笔记引用`;
			else if (trashUsedBy.length > 0) {
				reason = earliestTrashPurgeAt
					? `仅被 ${trashUsedBy.length} 篇回收站笔记引用（最早随笔记于该时间删除）`
					: `仅被 ${trashUsedBy.length} 篇回收站笔记引用（回收站不会自动删除）`;
			}

			return {
				id: entry.id,
				title: entry.title,
				size: entry.size,
				usedCount: entry.usedCount,
				unused: entry.usedCount === 0,
				updatedTime: entry.updatedTime,
				usedBy,
				trashUsedBy,
				earliestTrashPurgeAt,
				safeToDelete,
				reason,
			};
		}).sort((a, b) => {
			// Referenced first, then trash-only, then unused; newest first within a class.
			const rank = (item: { usedCount: number; trashUsedBy: unknown[] }): number => {
				if (item.usedCount > 0) return 0;
				if (item.trashUsedBy.length > 0) return 1;
				return 2;
			};
			return rank(a) - rank(b) || b.updatedTime - a.updatedTime;
		});

		// Keep a copy that is still referenced if possible, otherwise the newest one.
		const keep = items.find(item => item.usedCount > 0)
			?? items.find(item => item.trashUsedBy.length > 0)
			?? items[0];

		const safeDeleteCount = items.filter(item => item.safeToDelete).length;

		groups.push({
			key,
			size,
			items,
			wasted: size * (items.length - 1),
			keepId: keep ? keep.id : null,
			safeDeleteCount,
			wastedSafe: size * safeDeleteCount,
		});
	}

	groups.sort((a, b) => b.wasted - a.wasted);

	const itemCount = groups.reduce((sum, group) => sum + group.items.length, 0);
	const wasted = groups.reduce((sum, group) => sum + group.wasted, 0);

	return {
		groups,
		scannedAt,
		groupCount: groups.length,
		itemCount,
		wasted,
		skipped,
	};
}
