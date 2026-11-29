import assert from 'node:assert/strict';
import test from 'node:test';
import { sortResourceItems } from '../src/core/resourceSort';
import { ResourceItem } from '../src/shared/types';

function item(id: string, overrides: Partial<ResourceItem> = {}): ResourceItem {
	return {
		id,
		title: id,
		mime: '',
		size: 1,
		updatedTime: 0,
		usedCount: 0,
		unused: true,
		usedBy: [],
		trashUsedBy: [],
		risk: 'unused',
		cleanupSafe: true,
		earliestCleanupAt: null,
		duplicateCount: 0,
		...overrides,
	};
}

test('default cleanup sorting puts the soonest cleanup first and never-cleaned items last', () => {
	const items = [
		item('later', { earliestCleanupAt: 200 }),
		item('used', { risk: 'used', cleanupSafe: false }),
		item('sooner', { earliestCleanupAt: 100 }),
	];

	assert.deepEqual(sortResourceItems(items, 'cleanup-asc').map(entry => entry.id), ['sooner', 'later', 'used']);
});

test('reverse cleanup sorting keeps never-cleaned items last', () => {
	const items = [
		item('later', { earliestCleanupAt: 200 }),
		item('never', { risk: 'used', cleanupSafe: false }),
		item('sooner', { earliestCleanupAt: 100 }),
	];

	assert.deepEqual(sortResourceItems(items, 'cleanup-desc').map(entry => entry.id), ['later', 'sooner', 'never']);
});

test('risk sorting follows unused, trash-only, used', () => {
	const items = [
		item('used', { risk: 'used', cleanupSafe: false }),
		item('trash', { risk: 'trash', cleanupSafe: false }),
		item('unused', { risk: 'unused' }),
	];

	assert.deepEqual(sortResourceItems(items, 'risk').map(entry => entry.id), ['unused', 'trash', 'used']);
});

test('supports size, update time, duplicate count and title sorting', () => {
	const items = [
		item('b', { size: 10, updatedTime: 1, duplicateCount: 1 }),
		item('a', { size: 20, updatedTime: 3, duplicateCount: 3 }),
		item('c', { size: 10, updatedTime: 2, duplicateCount: 2 }),
	];

	assert.deepEqual(sortResourceItems(items, 'size-desc').map(entry => entry.id), ['a', 'b', 'c']);
	assert.deepEqual(sortResourceItems(items, 'size-asc').map(entry => entry.id), ['b', 'c', 'a']);
	assert.deepEqual(sortResourceItems(items, 'updated-desc').map(entry => entry.id), ['a', 'c', 'b']);
	assert.deepEqual(sortResourceItems(items, 'updated-asc').map(entry => entry.id), ['b', 'c', 'a']);
	assert.deepEqual(sortResourceItems(items, 'duplicates').map(entry => entry.id), ['a', 'c', 'b']);
	assert.deepEqual(sortResourceItems(items, 'title').map(entry => entry.id), ['a', 'b', 'c']);
});
