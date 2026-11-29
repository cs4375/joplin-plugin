import { GraphData, GraphDirection, GraphEdge, GraphNode, GraphNodeType } from '../shared/types';
import { LinkIndex } from './LinkIndex';

export interface GraphOptions {
	rootId: string | null;
	depth: number | 'all';
	maxNodes: number;
	/** Include notes without any links when `depth === 'all'` (Obsidian-style global graph). */
	includeOrphans?: boolean;
	includeTags?: boolean;
	includeResources?: boolean;
	/** Which note links are traversed in local (depth) mode. */
	direction?: GraphDirection;
}

const MAX_DEPTH = 5;

interface NodeMeta {
	title: string;
	folderId: string;
	type: GraphNodeType;
}

/**
 * Builds a subgraph of the link index.
 *
 * Nodes can be notes, tags and attachments (resources); this mirrors Obsidian's
 * graph, where tags and files appear as nodes when enabled.
 */
export function buildGraph(index: LinkIndex, options: GraphOptions): GraphData {
	const includeOrphans = options.includeOrphans !== false;
	const includeTags = options.includeTags !== false;
	const includeResources = options.includeResources !== false;
	const direction: GraphDirection = options.direction ?? 'both';

	const meta = new Map<string, NodeMeta>();
	const directed = new Set<string>();

	const addNode = (id: string, title: string, type: GraphNodeType, folderId = ''): void => {
		if (!meta.has(id)) meta.set(id, { title, type, folderId });
	};

	for (const noteId of index.noteIds()) {
		const note = index.getNote(noteId);
		if (!note) continue;
		addNode(noteId, note.title, 'note', note.parentId);
	}

	// Note -> note / note -> resource edges.
	for (const sourceId of index.noteIds()) {
		for (const { link, target } of index.getOutgoing(sourceId)) {
			if (target) {
				directed.add(`${sourceId}\u0000${link.targetId}`);
				continue;
			}
			if (!includeResources) continue;

			const resource = index.getResource(link.targetId);
			if (!resource) continue;
			addNode(resource.id, resource.title, 'resource');
			directed.add(`${sourceId}\u0000${resource.id}`);
		}
	}

	// Note -> tag edges.
	if (includeTags) {
		for (const [noteId, tagIds] of index.noteTagEntries()) {
			if (!index.hasNote(noteId)) continue;
			for (const tagId of tagIds) {
				const tag = index.getTag(tagId);
				if (!tag) continue;
				addNode(tag.id, `#${tag.title}`, 'tag');
				directed.add(`${noteId}\u0000${tag.id}`);
			}
		}
	}

	// Traversal graph (respects the direction filter for local mode).
	const next = new Map<string, Set<string>>();
	const push = (from: string, to: string): void => {
		const set = next.get(from);
		if (set) set.add(to);
		else next.set(from, new Set([to]));
	};

	for (const pair of directed) {
		const [from, to] = pair.split('\u0000');
		if (direction === 'both') {
			push(from, to);
			push(to, from);
		} else if (direction === 'outgoing') {
			push(from, to);
		} else {
			push(to, from);
		}
	}

	const noteIds = Array.from(index.noteIds());

	const incident = new Map<string, number>();
	for (const pair of directed) {
		const [from, to] = pair.split('\u0000');
		incident.set(from, (incident.get(from) ?? 0) + 1);
		incident.set(to, (incident.get(to) ?? 0) + 1);
	}
	const degreeOf = (id: string): number => incident.get(id) ?? 0;

	let selected: string[] = [];
	let considered = 0;

	if (options.depth === 'all') {
		const noteMeta = noteIds
			.map(id => ({ id, edges: degreeOf(id) }))
			.sort((a, b) => b.edges - a.edges);

		const connected = noteMeta.filter(entry => entry.edges > 0).map(entry => entry.id);
		const orphans = noteMeta.filter(entry => entry.edges === 0).map(entry => entry.id);
		const ordered = includeOrphans ? connected.concat(orphans) : connected;

		considered = ordered.length;
		selected = ordered.slice(0, options.maxNodes);
	} else {
		const root = options.rootId && index.hasNote(options.rootId) ? options.rootId : null;
		if (root) {
			const depth = Math.min(MAX_DEPTH, Math.max(1, Math.floor(options.depth) || 1));
			const visited = new Set<string>([root]);
			let frontier = [root];

			for (let level = 0; level < depth; level++) {
				const following: string[] = [];
				for (const node of frontier) {
					for (const neighbour of next.get(node) ?? []) {
						if (visited.has(neighbour)) continue;
						visited.add(neighbour);
						following.push(neighbour);
					}
				}
				frontier = following;
				if (frontier.length === 0) break;
			}

			const noteSelection = Array.from(visited).filter(id => index.hasNote(id));
			considered = noteSelection.length;
			selected = noteSelection.length > options.maxNodes
				? noteSelection.slice().sort((a, b) => degreeOf(b) - degreeOf(a)).slice(0, options.maxNodes)
				: noteSelection;

			// Tags/resources attached to the selected notes are always shown.
			selected = selected.concat(Array.from(visited).filter(id => !index.hasNote(id)));
		}
	}

	const noteSet = new Set(selected.filter(id => index.hasNote(id)));

	// Attach tag/resource nodes that belong to selected notes (keeps the graph meaningful).
	for (const [noteId, tagIds] of index.noteTagEntries()) {
		if (!noteSet.has(noteId) || !includeTags) continue;
		for (const tagId of tagIds) {
			if (!index.getTag(tagId)) continue;
			if (!selected.includes(tagId)) selected.push(tagId);
		}
	}

	if (includeResources) {
		for (const noteId of noteSet) {
			for (const { link, target } of index.getOutgoing(noteId)) {
				if (target || !index.getResource(link.targetId)) continue;
				if (!selected.includes(link.targetId)) selected.push(link.targetId);
			}
		}
	}

	// Cap after attaching the extra node types.
	if (selected.length > options.maxNodes) {
		const notes = selected.filter(id => index.hasNote(id));
		const extras = selected.filter(id => !index.hasNote(id));
		selected = notes.slice(0, options.maxNodes).concat(extras.slice(0, Math.max(0, options.maxNodes - notes.length)));
	}

	const included = new Set(selected);
	const edges: GraphEdge[] = [];
	const degree = new Map<string, number>();
	const seen = new Set<string>();

	for (const pair of directed) {
		const [from, to] = pair.split('\u0000');
		if (!included.has(from) || !included.has(to)) continue;

		const key = from < to ? `${from}\u0000${to}` : `${to}\u0000${from}`;
		if (seen.has(key)) continue;
		seen.add(key);

		const bidirectional = directed.has(`${from}\u0000${to}`) && directed.has(`${to}\u0000${from}`);
		// Keep the actual link direction (used to draw arrows); the layout is undirected.
		edges.push({ source: from, target: to, bidirectional });

		degree.set(from, (degree.get(from) ?? 0) + 1);
		degree.set(to, (degree.get(to) ?? 0) + 1);
	}

	const nodes: GraphNode[] = selected
		.filter(id => meta.has(id))
		.map(id => {
			const node = meta.get(id)!;
			return {
				id,
				title: node.title,
				folderId: node.folderId,
				type: node.type,
				degree: degree.get(id) ?? 0,
			};
		})
		.sort((a, b) => {
			const order: Record<GraphNodeType, number> = { note: 0, tag: 1, resource: 2 };
			return order[a.type] - order[b.type] || b.degree - a.degree;
		});

	const totalNodes = options.depth === 'all' ? considered : noteSet.size;

	return {
		nodes,
		edges,
		truncated: considered > options.maxNodes,
		totalNodes,
	};
}
