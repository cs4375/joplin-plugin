import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGraph } from '../src/core/GraphBuilder';
import { LinkIndex } from '../src/core/LinkIndex';
import { ParsedLink } from '../src/core/LinkParser';

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const C = 'c'.repeat(32);
const D = 'd'.repeat(32);
const E = 'e'.repeat(32);
const MISSING = 'f'.repeat(32);

function note(id: string, title = id) {
	return { id, title, parentId: 'folder', updatedTime: 1 };
}

function link(targetId: string): ParsedLink {
	return { targetId, label: '', line: 0, kind: 'markdown', snippet: '', lineText: '' };
}

function sampleIndex(): LinkIndex {
	const index = new LinkIndex();
	index.setNote(note(A, 'A'), [link(B)]);
	index.setNote(note(B, 'B'), [link(C)]);
	index.setNote(note(C, 'C'), [link(A)]);
	index.setNote(note(D, 'D'), []);
	index.setNote(note(E, 'E'), [link(MISSING)]);
	return index;
}

test('collects undirected edges and degrees, ignoring missing targets', () => {
	const data = buildGraph(sampleIndex(), { rootId: A, depth: 1, maxNodes: 100, includeOrphans: false });
	assert.deepEqual(data.nodes.map(node => node.id).sort(), [A, B, C].sort());
	assert.equal(data.edges.length, 3);
	assert.equal(data.totalNodes, 3);
	assert.deepEqual(data.nodes.find(node => node.id === A)?.degree, 2);
});

test('depth 1 returns direct neighbours only', () => {
	const index = sampleIndex();
	index.setNote(note(B, 'B'), [link(C), link(D)]);
	const data = buildGraph(index, { rootId: A, depth: 1, maxNodes: 100, includeOrphans: false });
	assert.deepEqual(data.nodes.map(node => node.id).sort(), [A, B, C].sort(), 'A connects to B and C');
});

test('depth 2 expands two hops', () => {
	const index = new LinkIndex();
	index.setNote(note(A, 'A'), [link(B)]);
	index.setNote(note(B, 'B'), [link(C)]);
	index.setNote(note(C, 'C'), [link(D)]);
	index.setNote(note(D, 'D'), []);

	const data = buildGraph(index, { rootId: A, depth: 2, maxNodes: 100 });
	assert.deepEqual(data.nodes.map(node => node.id).sort(), [A, B, C].sort());
});

test('returns an empty graph when there is no root note', () => {
	const data = buildGraph(sampleIndex(), { rootId: null, depth: 1, maxNodes: 100 });
	assert.equal(data.nodes.length, 0);
	assert.equal(data.edges.length, 0);
});

test('all mode returns connected notes only and honours maxNodes', () => {
	const connectedOnly = buildGraph(sampleIndex(), { rootId: null, depth: 'all', maxNodes: 100, includeOrphans: false });
	assert.deepEqual(connectedOnly.nodes.map(node => node.id).sort(), [A, B, C].sort());
	assert.equal(connectedOnly.truncated, false);

	const withOrphans = buildGraph(sampleIndex(), { rootId: null, depth: 'all', maxNodes: 100, includeOrphans: true });
	assert.deepEqual(withOrphans.nodes.map(node => node.id).sort(), [A, B, C, D, E].sort());
	assert.equal(withOrphans.totalNodes, 5);
	assert.equal(withOrphans.nodes.find(node => node.id === D)?.degree, 0);

	const capped = buildGraph(sampleIndex(), { rootId: null, depth: 'all', maxNodes: 2, includeOrphans: true });
	assert.equal(capped.nodes.length, 2);
	assert.equal(capped.truncated, true);
	assert.equal(capped.totalNodes, 5);
});

test('supports deeper local graphs (up to 5 hops)', () => {
	const index = new LinkIndex();
	index.setNote(note(A, 'A'), [link(B)]);
	index.setNote(note(B, 'B'), [link(C)]);
	index.setNote(note(C, 'C'), [link(D)]);
	index.setNote(note(D, 'D'), [link(E)]);
	index.setNote(note(E, 'E'), []);

	const three = buildGraph(index, { rootId: A, depth: 3, maxNodes: 100 });
	assert.deepEqual(three.nodes.map(node => node.id).sort(), [A, B, C, D].sort());

	const five = buildGraph(index, { rootId: A, depth: 5, maxNodes: 100 });
	assert.deepEqual(five.nodes.map(node => node.id).sort(), [A, B, C, D, E].sort());
});

test('includes tag nodes and note-tag edges', () => {
	const T = 't'.repeat(32);
	const index = sampleIndex();
	index.setTags([{ id: T, title: 'project' }]);
	index.setNoteTags(A, [T]);

	const data = buildGraph(index, { rootId: A, depth: 1, maxNodes: 100 });
	const tag = data.nodes.find(node => node.id === T);
	assert.equal(tag?.type, 'tag');
	assert.equal(tag?.title, '#project');
	assert.ok(data.edges.some(edge => (edge.source === A && edge.target === T) || (edge.target === A && edge.source === T)));

	const withoutTags = buildGraph(index, { rootId: A, depth: 1, maxNodes: 100, includeTags: false });
	assert.equal(withoutTags.nodes.some(node => node.id === T), false);
});

test('includes resource nodes for attachment links', () => {
	const R = 'r'.repeat(32);
	const index = sampleIndex();
	index.setResources([{ id: R, title: 'photo.png' }]);
	index.setNote(note(A, 'A'), [link(R)]);
	index.setNote(note(C, 'C'), []);

	const data = buildGraph(index, { rootId: A, depth: 1, maxNodes: 100 });
	const resource = data.nodes.find(node => node.id === R);
	assert.equal(resource?.type, 'resource');
	assert.equal(resource?.title, 'photo.png');

	const withoutResources = buildGraph(index, { rootId: A, depth: 1, maxNodes: 100, includeResources: false });
	assert.equal(withoutResources.nodes.some(node => node.id === R), false);
});

test('direction filter controls local traversal', () => {
	const index = new LinkIndex();
	index.setNote(note(A, 'A'), [link(B)]);
	index.setNote(note(B, 'B'), [link(C)]);
	index.setNote(note(C, 'C'), []);

	const outgoing = buildGraph(index, { rootId: B, depth: 1, maxNodes: 100, direction: 'outgoing' });
	assert.deepEqual(outgoing.nodes.map(node => node.id).sort(), [B, C].sort());

	const incoming = buildGraph(index, { rootId: B, depth: 1, maxNodes: 100, direction: 'incoming' });
	assert.deepEqual(incoming.nodes.map(node => node.id).sort(), [A, B].sort());
});

test('marks bidirectional edges', () => {
	const index = new LinkIndex();
	index.setNote(note(A, 'A'), [link(B)]);
	index.setNote(note(B, 'B'), [link(A)]);

	const data = buildGraph(index, { rootId: A, depth: 1, maxNodes: 100 });
	assert.equal(data.edges.length, 1);
	assert.equal(data.edges[0].bidirectional, true);
});

test('node metadata carries titles and degrees', () => {
	const data = buildGraph(sampleIndex(), { rootId: A, depth: 1, maxNodes: 100, includeOrphans: false });
	const node = data.nodes.find(entry => entry.id === B);
	assert.equal(node?.title, 'B');
	assert.equal(node?.folderId, 'folder');
});
