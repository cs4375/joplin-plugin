export interface ResourceLike {
	id: string;
	title: string;
	mime: string;
	size: number;
	updatedTime: number;
}

export interface ResourceUsage {
	usedCount: number;
}

export interface ResourceRow extends ResourceLike {
	usedCount: number;
	unused: boolean;
}

export interface ResourceSummary {
	count: number;
	totalSize: number;
	unusedCount: number;
	unusedSize: number;
}

/** Merges resources with their usage counts and sorts unused/large items first. */
export function summarizeResources(resources: ResourceLike[], usage: Map<string, number>): { items: ResourceRow[]; stats: ResourceSummary } {
	const items: ResourceRow[] = resources.map(resource => {
		const usedCount = usage.get(resource.id) ?? 0;
		return { ...resource, usedCount, unused: usedCount === 0 };
	});

	items.sort((a, b) => {
		if (a.unused !== b.unused) return a.unused ? -1 : 1;
		if (a.size !== b.size) return b.size - a.size;
		return a.title.localeCompare(b.title);
	});

	let totalSize = 0;
	let unusedCount = 0;
	let unusedSize = 0;

	for (const item of items) {
		totalSize += item.size;
		if (item.unused) {
			unusedCount++;
			unusedSize += item.size;
		}
	}

	return {
		items,
		stats: { count: items.length, totalSize, unusedCount, unusedSize },
	};
}
