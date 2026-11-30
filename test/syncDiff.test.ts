import assert from 'node:assert/strict';
import test from 'node:test';
import { diffEntitySnapshots, SyncEntitySnapshotEntry } from '../src/core/syncDiff';

function entry(id: string, overrides: Partial<SyncEntitySnapshotEntry> = {}): SyncEntitySnapshotEntry {
	return {
		id,
		title: id,
		parentId: 'folder',
		updatedTime: 1,
		deletedTime: 0,
		detail: '',
		...overrides,
	};
}

test('reports no changes when the baseline is missing', () => {
	const result = diffEntitySnapshots(null, [entry('a'), entry('b')]);

	assert.equal(result.baselineMissing, true);
	assert.deepEqual(result.counts, { created: 0, updated: 0, trashed: 0, restored: 0, deleted: 0 });
	assert.deepEqual(result.changes, []);
});

test('classifies created, updated, trashed, restored and deleted entities', () => {
	const previous = [
		entry('same'),
		entry('updated', { updatedTime: 1 }),
		entry('trashed'),
		entry('restored', { deletedTime: 10 }),
		entry('deleted'),
	];
	const current = [
		entry('same'),
		entry('updated', { updatedTime: 2 }),
		entry('trashed', { deletedTime: 20 }),
		entry('restored', { deletedTime: 0 }),
		entry('created'),
	];

	const result = diffEntitySnapshots(previous, current);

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

test('detects metadata detail changes', () => {
	const result = diffEntitySnapshots(
		[entry('a', { detail: 'image/png · 1.0 KB' })],
		[entry('a', { detail: 'image/png · 2.0 KB' })],
	);

	assert.equal(result.counts.updated, 1);
	assert.equal(result.changes[0].detail, 'image/png · 2.0 KB');
});

test('does not report unchanged entities', () => {
	const result = diffEntitySnapshots([entry('a')], [entry('a')]);

	assert.deepEqual(result.changes, []);
	assert.deepEqual(result.counts, { created: 0, updated: 0, trashed: 0, restored: 0, deleted: 0 });
});

test('sorts changes newest first and caps the stored list without losing counts', () => {
	const previous = [entry('old'), entry('middle'), entry('new')];
	const current = [
		entry('old', { updatedTime: 1, title: 'old changed' }),
		entry('middle', { updatedTime: 2, title: 'middle changed' }),
		entry('new', { updatedTime: 3, title: 'new changed' }),
	];

	const result = diffEntitySnapshots(previous, current, 2);

	assert.equal(result.counts.updated, 3);
	assert.equal(result.changes.length, 2);
	assert.deepEqual(result.changes.map(change => change.id), ['new', 'middle']);
	assert.equal(result.truncated, true);
});
