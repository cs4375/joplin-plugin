import assert from 'node:assert/strict';
import test from 'node:test';
import { LinkIndex } from '../src/core/LinkIndex';
import { ParsedLink } from '../src/core/LinkParser';

let counter = 0;

function note(id: string, title = id, updatedTime = 0, parentId = 'folder') {
	return { id, title, parentId, updatedTime: updatedTime || ++counter };
}

function link(targetId: string, line = 0): ParsedLink {
	return {
		targetId,
		label: '',
		line,
		kind: 'markdown',
		snippet: `snippet ${line}`,
		lineText: `line ${line}`,
	};
}

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const C = 'c'.repeat(32);

test('builds reverse links when a note is indexed', () => {
	const index = new LinkIndex();
	index.setNote(note(A), [link(B)]);
	index.setNote(note(B), []);

	assert.deepEqual(index.getIncoming(B).map(ref => ref.sourceId), [A]);
	assert.deepEqual(index.getOutgoing(A).map(entry => [entry.link.targetId, entry.target?.id]), [[B, B]]);
});

test('replacing a note removes its old backlinks', () => {
	const index = new LinkIndex();
	index.setNote(note(A), [link(B), link(C)]);
	index.setNote(note(B), []);
	index.setNote(note(C), []);
	assert.equal(index.getIncoming(B).length, 1);

	index.setNote(note(A), [link(C)]);
	assert.equal(index.getIncoming(B).length, 0);
	assert.equal(index.getIncoming(C).length, 1);
});

test('removing a note removes its refs and its own backlinks', () => {
	const index = new LinkIndex();
	index.setNote(note(A), [link(B)]);
	index.setNote(note(B), [link(A)]);

	index.removeNote(B);
	assert.equal(index.hasNote(B), false);
	assert.equal(index.getIncoming(A).length, 0, 'refs from the removed note are gone');
	assert.equal(index.getIncoming(B).length, 1, 'refs to the removed note are kept as unresolved');
	assert.deepEqual(index.getUnresolvedTargets(), [B]);
});

test('new notes resolve previously unresolved targets', () => {
	const index = new LinkIndex();
	index.setNote(note(A), [link(B)]);

	assert.equal(index.hasNote(B), false);
	assert.deepEqual(index.getUnresolvedTargets(), [B]);
	assert.equal(index.summary().unresolved, 1);

	const affected = index.setNote(note(B), []);
	assert.ok(affected.includes(B));
	assert.deepEqual(index.getUnresolvedTargets(), []);
	assert.equal(index.getIncoming(B).length, 1);
});

test('outgoing links report whether the target exists', () => {
	const index = new LinkIndex();
	index.setNote(note(A), [link(B), link(C)]);
	index.setNote(note(C), []);

	const outgoing = index.getOutgoing(A);
	assert.deepEqual(outgoing.map(entry => [entry.link.targetId, !!entry.target]), [[B, false], [C, true]]);
});

test('ignores duplicate refs to the same target from the same source line', () => {
	const index = new LinkIndex();
	index.setNote(note(A), [link(B, 3), link(B, 3)]);
	index.setNote(note(B), []);

	assert.equal(index.getIncoming(B).length, 2);
	assert.equal(index.summary().links, 2);
});

test('sorts backlinks by source update time (newest first)', () => {
	const index = new LinkIndex();
	index.setNote(note(A, 'A', 100), [link(C)]);
	index.setNote(note(B, 'B', 200), [link(C)]);
	index.setNote(note(C), []);

	assert.deepEqual(index.getIncoming(C).map(ref => ref.sourceId), [B, A]);
});

test('supports self links', () => {
	const index = new LinkIndex();
	index.setNote(note(A), [link(A)]);
	assert.equal(index.getIncoming(A).length, 1);
});

test('serialises and restores the index', () => {
	const index = new LinkIndex();
	index.setNote(note(A, 'Note A', 10), [link(B, 2)]);
	index.setNote(note(B, 'Note B', 20), []);

	const json = JSON.parse(JSON.stringify(index.toJSON()));
	const restored = LinkIndex.fromJSON(json);

	assert.ok(restored);
	assert.equal(restored.size, 2);
	assert.equal(restored.getIncoming(B).length, 1);
	assert.equal(restored.getIncoming(B)[0].snippet, 'snippet 2');
	assert.equal(restored.getOutgoing(A)[0].target?.title, 'Note B');
	assert.equal(restored.builtAt, index.builtAt);
});

test('serialises tags and resources', () => {
	const index = new LinkIndex();
	const T = 't'.repeat(32);
	const R = 'r'.repeat(32);

	index.setTags([{ id: T, title: 'project' }]);
	index.setResources([{ id: R, title: 'photo.png' }]);
	index.setNote(note(A, 'A'), []);
	index.setNoteTags(A, [T]);

	const restored = LinkIndex.fromJSON(JSON.parse(JSON.stringify(index.toJSON())));
	assert.ok(restored);
	assert.deepEqual(restored.getTag(T), { id: T, title: 'project' });
	assert.deepEqual(restored.getResource(R), { id: R, title: 'photo.png' });
	assert.deepEqual(Array.from(restored.tagIdsOf(A)), [T]);
});

test('rejects incompatible serialised data', () => {
	assert.equal(LinkIndex.fromJSON(null), null);
	assert.equal(LinkIndex.fromJSON({ schemaVersion: 4, notes: [], links: {} }), null);
	assert.equal(LinkIndex.fromJSON({ schemaVersion: 3, notes: [{ id: 1 }], links: {} }), null);
});
