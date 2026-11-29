import assert from 'node:assert/strict';
import test from 'node:test';
import { ancestorFolderIds, buildFolderTree, folderPath, folderSubtreeIds } from '../src/core/NotebookTree';

const folders = [
	{ id: 'b', title: 'Work', parentId: '' },
	{ id: 'a', title: 'Archive', parentId: '' },
	{ id: 'b1', title: '2024', parentId: 'b' },
	{ id: 'b1x', title: 'Q1', parentId: 'b1' },
	{ id: 'a1', title: 'Old', parentId: 'a' },
];

test('builds a sorted folder forest with depths', () => {
	const forest = buildFolderTree(folders);

	assert.deepEqual(forest.map(node => node.title), ['Archive', 'Work']);
	assert.equal(forest[1].depth, 0);
	assert.deepEqual(forest[1].children.map(node => node.title), ['2024']);
	assert.equal(forest[1].children[0].depth, 1);
	assert.equal(forest[1].children[0].children[0].depth, 2);
	assert.equal(forest[1].children[0].children[0].title, 'Q1');
});

test('promotes orphan folders to roots', () => {
	const forest = buildFolderTree([
		{ id: 'child', title: 'Child', parentId: 'missing' },
		{ id: 'root', title: 'Root', parentId: '' },
	]);

	assert.deepEqual(forest.map(node => node.title), ['Child', 'Root']);
});

test('breaks parent cycles instead of recursing forever', () => {
	const forest = buildFolderTree([
		{ id: 'x', title: 'X', parentId: 'y' },
		{ id: 'y', title: 'Y', parentId: 'x' },
	]);

	const all = forest.flatMap(node => [node.title, ...node.children.map(child => child.title)]);
	assert.ok(all.includes('X'));
	assert.ok(all.includes('Y'));
	assert.equal(forest.length >= 1, true);
});

test('returns the ancestor chain including the folder itself', () => {
	assert.deepEqual(ancestorFolderIds(folders, 'b1x'), ['b', 'b1', 'b1x']);
	assert.deepEqual(ancestorFolderIds(folders, 'a'), ['a']);
	assert.deepEqual(ancestorFolderIds(folders, 'unknown'), []);
});

test('builds human readable folder paths', () => {
	assert.equal(folderPath(folders, 'b1x'), 'Work / 2024 / Q1');
	assert.equal(folderPath(folders, 'unknown'), '');
});

test('lists a folder subtree parents before children', () => {
	assert.deepEqual(folderSubtreeIds(folders, 'b'), ['b', 'b1', 'b1x']);
	assert.deepEqual(folderSubtreeIds(folders, 'b1x'), ['b1x']);
	assert.deepEqual(folderSubtreeIds(folders, 'unknown'), ['unknown']);
});

test('does not loop forever on a folder cycle', () => {
	const cyclic = [
		{ id: 'x', title: 'X', parentId: 'y' },
		{ id: 'y', title: 'Y', parentId: 'x' },
	];

	assert.deepEqual(folderSubtreeIds(cyclic, 'x'), ['x', 'y']);
});
