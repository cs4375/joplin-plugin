import uslug from '@joplin/fork-uslug';

/**
 * Joplin renders heading anchors with `markdown-it-anchor@5.3.0` and
 * `slugify: uslug`. The duplicate-suffix logic in that version is:
 *
 *   first  "My Title" -> "my-title"
 *   second             -> "my-title-2"
 *   third              -> "my-title-3"
 *
 * Keeping exactly the same rule is what makes `scrollToHash` work.
 * (See markdown-it-anchor 5.3.0 `uniqueSlug`, `let i = n + "-" + u++` with `u = 2`.)
 */
export interface SlugAllocator {
	next(text: string): { slug: string; deduped: boolean };
}

export function createSlugAllocator(): SlugAllocator {
	const seen = new Map<string, number>();

	return {
		next(text: string) {
			const base = uslug(text.trim()) || '';
			const count = seen.get(base) ?? 0;
			seen.set(base, count + 1);
			if (count === 0) return { slug: base, deduped: false };
			return { slug: `${base}-${count + 1}`, deduped: true };
		},
	};
}
