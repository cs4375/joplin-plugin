import assert from 'node:assert/strict';
import test from 'node:test';
import { groupRevisionsByNote } from '../src/core/revisionHistory';
import { DAY_MS } from '../src/core/retention';

const policy = { revisionsEnabled: true, revisionTtlDays: 30 };

test('groups revisions by note, newest group first and newest revision first', () => {
	const groups = groupRevisionsByNote([
		{ id: 'r1', noteId: 'a', updatedTime: 100 },
		{ id: 'r2', noteId: 'a', updatedTime: 300 },
		{ id: 'r3', noteId: 'b', updatedTime: 200 },
	], new Map([
		['a', { title: 'Note A', parentId: 'f1', deleted: false }],
		['b', { title: 'Note B', parentId: 'f1', deleted: false }],
	]), new Map([
		['f1', { title: 'Folder', deleted: false }],
	]), policy);

	assert.deepEqual(groups.map(group => group.noteId), ['a', 'b']);
	assert.deepEqual(groups[0].revisions.map(revision => revision.id), ['r2', 'r1']);
	assert.equal(groups[0].revisions[0].expiresAt, 300 + 30 * DAY_MS);
	assert.equal(groups[0].folderTitle, 'Folder');
});

test('marks deleted notes and deleted parent notebooks', () => {
	const groups = groupRevisionsByNote([
		{ id: 'r1', noteId: 'a', updatedTime: 100 },
	], new Map([
		['a', { title: 'Trashed note', parentId: 'f1', deleted: true }],
	]), new Map([
		['f1', { title: 'Trashed folder', deleted: true }],
	]), policy);

	assert.equal(groups[0].noteTitle, 'Trashed note');
	assert.equal(groups[0].noteDeleted, true);
	assert.equal(groups[0].folderTitle, 'Trashed folder（已删除）');
});

test('falls back for notes and folders that no longer exist', () => {
	const groups = groupRevisionsByNote([
		{ id: 'r1', noteId: 'missing', updatedTime: 100 },
	], new Map(), new Map(), policy);

	assert.equal(groups[0].noteTitle, '（已删除笔记）');
	assert.equal(groups[0].noteDeleted, false);
	assert.equal(groups[0].folderTitle, '（笔记本已删除）');
});

test('uses zero expiry when the revision service is disabled', () => {
	const groups = groupRevisionsByNote([
		{ id: 'r1', noteId: 'a', updatedTime: 100 },
	], new Map([['a', { title: 'Note', parentId: '', deleted: false }]]), new Map(), {
		revisionsEnabled: false,
		revisionTtlDays: 30,
	});

	assert.equal(groups[0].revisions[0].expiresAt, 0);
});
