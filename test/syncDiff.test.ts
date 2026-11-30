import assert from 'node:assert/strict';
import test from 'node:test';
import { diffNoteSnapshots, NoteSnapshotEntry } from '../src/core/syncDiff';

function note(id: string, overrides: Partial<NoteSnapshotEntry> = {}): NoteSnapshotEntry {
	return {
		id,
		title: id,
		parentId: 'folder',
		updatedTime: 1,
		deletedTime: 0,
		...overrides,
	};
}

test('reports no changes when the baseline is missing', () => {
	const result = diffNoteSnapshots(null, [note('a'), note('b')]);

	assert.equal(result.baselineMissing, true);
	assert.deepEqual(result.counts, { created: 0, updated: 0, trashed: 0, restored: 0, deleted: 0 });
	assert.deepEqual(result.changes, []);
});

test('classifies created, updated, trashed, restored and deleted notes', () => {
	const previous = [
		note('same'),
		note('updated', { updatedTime: 1 }),
		note('trashed'),
		note('restored', { deletedTime: 10 }),
		note('deleted'),
	];
	const current = [
		note('same'),
		note('updated', { updatedTime: 2 }),
		note('trashed', { deletedTime: 20 }),
		note('restored', { deletedTime: 0 }),
		note('created'),
	];

	const result = diffNoteSnapshots(previous, current);

	assert.equal(result.baselineMissing, false);
	assert.deepEqual(result.counts, { created: 1, updated: 1, trashed: 1, restored: 1, deleted: 1 });
	assert.deepEqual(
		new Map(result.changes.map(change => [change.id, change.kind])),
		new Map([
			['updated', 'updated'],
			['trashed', 'trashed'],
			['restored', 'restored'],
			['created', 'created'],
			['deleted', 'deleted'],
		]),
	);
});

test('does not report unchanged notes', () => {
	const result = diffNoteSnapshots([note('a')], [note('a')]);

	assert.deepEqual(result.changes, []);
	assert.deepEqual(result.counts, { created: 0, updated: 0, trashed: 0, restored: 0, deleted: 0 });
});

test('sorts changes newest first and caps the stored list without losing counts', () => {
	const previous = [note('old'), note('middle'), note('new')];
	const current = [
		note('old', { updatedTime: 1, title: 'old changed' }),
		note('middle', { updatedTime: 2, title: 'middle changed' }),
		note('new', { updatedTime: 3, title: 'new changed' }),
	];

	const result = diffNoteSnapshots(previous, current, 2);

	assert.equal(result.counts.updated, 3);
	assert.equal(result.changes.length, 2);
	assert.deepEqual(result.changes.map(change => change.id), ['new', 'middle']);
	assert.equal(result.truncated, true);
});
