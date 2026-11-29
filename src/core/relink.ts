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
