import { ResourceItem } from '../shared/types';

export type ResourceSort =
	| 'cleanup-asc'
	| 'cleanup-desc'
	| 'risk'
	| 'size-desc'
	| 'size-asc'
	| 'updated-desc'
	| 'updated-asc'
	| 'duplicates'
	| 'title';

const riskRank = (item: ResourceItem): number => {
	if (item.risk === 'unused') return 0;
	if (item.risk === 'trash') return 1;
	return 2;
};

const cleanupValue = (item: ResourceItem): number => item.earliestCleanupAt ?? Number.POSITIVE_INFINITY;
const byTitle = (a: ResourceItem, b: ResourceItem): number => a.title.localeCompare(b.title);

const byCleanupAsc = (a: ResourceItem, b: ResourceItem): number => (
	cleanupValue(a) - cleanupValue(b)
	|| riskRank(a) - riskRank(b)
	|| b.size - a.size
	|| byTitle(a, b)
);

const byCleanupDesc = (a: ResourceItem, b: ResourceItem): number => {
	if (a.earliestCleanupAt === null && b.earliestCleanupAt === null) {
		return riskRank(a) - riskRank(b) || b.size - a.size || byTitle(a, b);
	}
	if (a.earliestCleanupAt === null) return 1;
	if (b.earliestCleanupAt === null) return -1;
	return b.earliestCleanupAt - a.earliestCleanupAt
		|| riskRank(a) - riskRank(b)
		|| b.size - a.size
		|| byTitle(a, b);
};

/**
 * Sorts attachments for manual review.
 *
 * The default order surfaces the item that will be auto-cleaned soonest, so the
 * user can confirm whether it still needs handling. Items that are never cleaned
 * automatically (used attachments, trash without auto-deletion) always come last
 * when sorting by cleanup time.
 */
export function sortResourceItems(items: ResourceItem[], sort: ResourceSort): ResourceItem[] {
	const sorted = items.slice();

	switch (sort) {
		case 'cleanup-desc':
			return sorted.sort(byCleanupDesc);
		case 'risk':
			return sorted.sort((a, b) => riskRank(a) - riskRank(b) || byCleanupAsc(a, b));
		case 'size-desc':
			return sorted.sort((a, b) => b.size - a.size || byTitle(a, b));
		case 'size-asc':
			return sorted.sort((a, b) => a.size - b.size || byTitle(a, b));
		case 'updated-desc':
			return sorted.sort((a, b) => b.updatedTime - a.updatedTime || byTitle(a, b));
		case 'updated-asc':
			return sorted.sort((a, b) => a.updatedTime - b.updatedTime || byTitle(a, b));
		case 'duplicates':
			return sorted.sort((a, b) => b.duplicateCount - a.duplicateCount || b.size - a.size || byTitle(a, b));
		case 'title':
			return sorted.sort(byTitle);
		default:
			return sorted.sort(byCleanupAsc);
	}
}
