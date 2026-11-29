import { FolderInfo } from '../shared/types';

export interface FolderNode extends FolderInfo {
	children: FolderNode[];
	depth: number;
}

/**
 * Builds a folder forest from a flat list.
 *
 * Orphans (parent missing, e.g. a folder whose parent is not returned by the
 * API) are promoted to roots, and cycles are broken so the UI can never
 * recurse forever.
 */
export function buildFolderTree(folders: FolderInfo[]): FolderNode[] {
	const nodes = new Map<string, FolderNode>();
	for (const folder of folders) {
		nodes.set(folder.id, { ...folder, children: [], depth: 0 });
	}

	const roots: FolderNode[] = [];
	for (const folder of folders) {
		const node = nodes.get(folder.id);
		if (!node) continue;
		const parent = folder.parentId ? nodes.get(folder.parentId) : undefined;
		if (parent && parent.id !== node.id) parent.children.push(node);
		else roots.push(node);
	}

	// Nodes involved in a parent cycle are unreachable from any root: detach them
	// and promote them to roots. The `visited` guard also stops child traversal.
	const visited = new Set<string>();
	const visit = (node: FolderNode): void => {
		if (visited.has(node.id)) return;
		visited.add(node.id);
		for (const child of node.children) visit(child);
	};
	for (const root of roots) visit(root);

	for (const folder of folders) {
		if (visited.has(folder.id)) continue;
		const node = nodes.get(folder.id);
		if (!node) continue;

		const parent = folder.parentId ? nodes.get(folder.parentId) : undefined;
		if (parent) {
			const index = parent.children.indexOf(node);
			if (index >= 0) parent.children.splice(index, 1);
		}
		node.parentId = '';
		roots.push(node);
		visit(node);
	}

	const assignDepth = (entries: FolderNode[], depth: number): void => {
		for (const entry of entries) {
			entry.depth = depth;
			assignDepth(entry.children, depth + 1);
		}
	};

	const sortByTitle = (entries: FolderNode[]): void => {
		entries.sort((a, b) => a.title.localeCompare(b.title));
		for (const entry of entries) sortByTitle(entry.children);
	};

	sortByTitle(roots);
	assignDepth(roots, 0);
	return roots;
}

/** Returns the folder id chain from the root down to (and including) `folderId`. */
export function ancestorFolderIds(folders: FolderInfo[], folderId: string): string[] {
	const byId = new Map(folders.map(folder => [folder.id, folder]));
	const chain: string[] = [];
	let current = byId.get(folderId);
	let guard = 0;

	while (current && guard++ <= folders.length) {
		chain.unshift(current.id);
		current = current.parentId ? byId.get(current.parentId) : undefined;
	}

	return chain;
}

/**
 * Returns `folderId` and every descendant id, parents before children.
 *
 * Used when restoring a trashed notebook: the notebook and its full subtree
 * (including nested notebooks) must be restored together.
 */
export function folderSubtreeIds(folders: FolderInfo[], folderId: string): string[] {
	const children = new Map<string, string[]>();
	for (const folder of folders) {
		if (!folder.parentId || folder.parentId === folder.id) continue;
		const list = children.get(folder.parentId) ?? [];
		list.push(folder.id);
		children.set(folder.parentId, list);
	}

	const output: string[] = [];
	const seen = new Set<string>();
	const visit = (id: string): void => {
		if (seen.has(id)) return;
		seen.add(id);
		output.push(id);
		for (const child of children.get(id) ?? []) visit(child);
	};

	visit(folderId);
	return output;
}

/** Human readable path such as `Projects / Archive / 2023`. */
export function folderPath(folders: FolderInfo[], folderId: string): string {
	const byId = new Map(folders.map(folder => [folder.id, folder]));
	const parts: string[] = [];
	let current = folderId ? byId.get(folderId) : undefined;
	let guard = 0;

	while (current && guard++ <= folders.length) {
		parts.unshift(current.title);
		current = current.parentId ? byId.get(current.parentId) : undefined;
	}

	return parts.join(' / ');
}
