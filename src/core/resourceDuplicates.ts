import { DuplicateGroup, DuplicateScan } from '../shared/types';

export interface DuplicateCandidate {
	id: string;
	title: string;
	size: number;
	usedCount: number;
	updatedTime: number;
	hash: string | null;
}

/**
 * Groups attachments by exact content hash.
 *
 * Only candidates with the same size are hashed by the caller, so a `null`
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

	for (const [key, items] of buckets) {
		if (items.length < 2) continue;

		const size = items[0].size;
		groups.push({
			key,
			size,
			wasted: size * (items.length - 1),
			items: items
				.slice()
				.sort((a, b) => {
					if ((a.usedCount > 0) !== (b.usedCount > 0)) return a.usedCount > 0 ? -1 : 1;
					return b.updatedTime - a.updatedTime;
				})
				.map(item => ({
					id: item.id,
					title: item.title,
					size: item.size,
					usedCount: item.usedCount,
					unused: item.usedCount === 0,
					updatedTime: item.updatedTime,
				})),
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
