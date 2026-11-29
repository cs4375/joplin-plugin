/** Replaces every reference to one resource id with another inside a Markdown body. */
export function replaceResourceLinks(body: string, oldId: string, newId: string): { body: string; count: number } {
	if (!body || !oldId || !newId || oldId === newId) return { body, count: 0 };

	let output = body;
	let count = 0;

	for (const prefix of [':/', 'joplin://']) {
		const source = `${prefix}${oldId}`;
		const target = `${prefix}${newId}`;
		let index = output.indexOf(source);
		while (index >= 0) {
			output = output.slice(0, index) + target + output.slice(index + source.length);
			count++;
			index = output.indexOf(source, index + target.length);
		}
	}

	return { body: output, count };
}


export interface RelinkLineChange {
	/** 1-based line number. */
	line: number;
	before: string;
	after: string;
}

export interface RelinkPlan {
	body: string;
	count: number;
	changes: RelinkLineChange[];
}

/** Plans a relink and records what each affected line looked like before/after. */
export function planRelink(body: string, oldId: string, newId: string): RelinkPlan {
	if (!body || !oldId || !newId || oldId === newId) return { body, count: 0, changes: [] };

	const occurrences: number[] = [];
	for (const prefix of [':/', 'joplin://']) {
		const source = `${prefix}${oldId}`;
		let index = body.indexOf(source);
		while (index >= 0) {
			occurrences.push(index);
			index = body.indexOf(source, index + source.length);
		}
	}

	if (occurrences.length === 0) return { body, count: 0, changes: [] };

	occurrences.sort((a, b) => a - b);

	const beforeLines = body.split('\n');
	const replaced = replaceResourceLinks(body, oldId, newId);
	const afterLines = replaced.body.split('\n');

	const seen = new Set<number>();
	const changes: RelinkLineChange[] = [];

	for (const index of occurrences) {
		const line = 1 + (body.slice(0, index).match(/\n/g)?.length ?? 0);
		if (seen.has(line)) continue;
		seen.add(line);
		changes.push({
			line,
			before: (beforeLines[line - 1] ?? '').trim(),
			after: (afterLines[line - 1] ?? '').trim(),
		});
	}

	return { body: replaced.body, count: replaced.count, changes };
}
