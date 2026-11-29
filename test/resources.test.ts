import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { groupDuplicates } from '../src/core/resourceDuplicates';
import { hashFile } from '../src/core/resourceFingerprint';

function candidate(id: string, size: number, hash: string | null, usedCount = 0, updatedTime = 1) {
	return {
		id,
		title: `${id}.png`,
		size,
		hash,
		usedCount,
		updatedTime,
		usedBy: usedCount > 0 ? [{ id: `note-${id}`, title: 'note', line: 0, snippet: '' }] : [],
		trashUsedBy: [],
	};
}

test('groups files with identical size and hash', () => {
	const scan = groupDuplicates([
		candidate('a', 100, 'h1', 2, 10),
		candidate('b', 100, 'h1', 0, 20),
		candidate('c', 100, 'h2', 0, 30),
		candidate('d', 50, 'h3', 0, 40),
		candidate('e', 50, 'h3', 0, 50),
	]);

	assert.equal(scan.groupCount, 2);
	assert.equal(scan.itemCount, 4);
	assert.equal(scan.wasted, 150);
	assert.deepEqual(scan.groups.map(group => group.size), [100, 50]);
	assert.deepEqual(scan.groups[0].items.map(item => item.id), ['a', 'b']);
});

test('places used copies first when sorting a group', () => {
	const scan = groupDuplicates([
		candidate('unused', 10, 'h', 0, 999),
		candidate('used', 10, 'h', 3, 1),
	]);
	assert.deepEqual(scan.groups[0].items.map(item => item.id), ['used', 'unused']);
});

test('marks safe-to-delete copies and keeps a referenced copy', () => {
	const scan = groupDuplicates([
		candidate('used', 10, 'h', 1, 1),
		{ ...candidate('trash', 10, 'h', 0, 2), trashUsedBy: [{ id: 't1', title: 'trashed note', purgeAt: null }] },
		candidate('unused', 10, 'h', 0, 3),
	]);

	const group = scan.groups[0];
	assert.equal(group.keepId, 'used');
	assert.equal(group.safeDeleteCount, 1);
	assert.equal(group.wastedSafe, 10);
	assert.deepEqual(group.items.map(item => item.id), ['used', 'trash', 'unused']);
	assert.equal(group.items.find(item => item.id === 'trash')?.safeToDelete, false);
	assert.match(group.items.find(item => item.id === 'trash')?.reason ?? '', /回收站/);
	assert.equal(group.items.find(item => item.id === 'unused')?.safeToDelete, true);
});

test('keeps trash-only copies when nothing is actively referenced', () => {
	const scan = groupDuplicates([
		{ ...candidate('trash', 10, 'h', 0, 1), trashUsedBy: [{ id: 't1', title: 'trashed note', purgeAt: null }] },
		candidate('unused', 10, 'h', 0, 2),
	]);
	const group = scan.groups[0];
	assert.equal(group.keepId, 'trash');
	assert.equal(group.safeDeleteCount, 1);
});

test('ignores unverifiable hashes and reports them as skipped', () => {
	const scan = groupDuplicates([
		candidate('a', 10, null),
		candidate('b', 10, null),
		candidate('c', 10, 'h'),
	]);
	assert.equal(scan.groupCount, 0);
	assert.equal(scan.skipped, 2);
	assert.equal(scan.wasted, 0);
});

test('hashes identical files to the same value', async () => {
	const dir = await mkdtemp(path.join(tmpdir(), 'ne-hash-'));
	try {
		const a = path.join(dir, 'a.bin');
		const b = path.join(dir, 'b.bin');
		const c = path.join(dir, 'c.bin');
		await writeFile(a, 'same content');
		await writeFile(b, 'same content');
		await writeFile(c, 'other content');

		assert.equal(await hashFile(a), await hashFile(b));
		assert.notEqual(await hashFile(a), await hashFile(c));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('skips missing, empty and oversized files', async () => {
	const dir = await mkdtemp(path.join(tmpdir(), 'ne-hash-'));
	try {
		const empty = path.join(dir, 'empty');
		const big = path.join(dir, 'big');
		await writeFile(empty, '');
		await writeFile(big, 'x');
		await truncate(big, 2048);

		assert.equal(await hashFile(path.join(dir, 'missing')), null);
		assert.equal(await hashFile(empty), null);
		assert.equal(await hashFile(big, 1024), null);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('reports real file sizes and null for missing files', async () => {
	const { fileSize } = await import('../src/core/resourceFingerprint');
	const dir = await mkdtemp(path.join(tmpdir(), 'ne-size-'));
	try {
		const file = path.join(dir, 'a.bin');
		await writeFile(file, 'hello');
		assert.equal(await fileSize(file), 5);
		assert.equal(await fileSize(path.join(dir, 'missing.bin')), null);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});


test('replaces resource links in note bodies', async () => {
	const { replaceResourceLinks } = await import('../src/core/relink');
	const oldId = 'a'.repeat(32);
	const newId = 'b'.repeat(32);

	const result = replaceResourceLinks(
		`[x](:/${oldId}) and :/${oldId} and [y](joplin://${oldId})`,
		oldId,
		newId,
	);

	assert.equal(result.count, 3);
	assert.equal(result.body.includes(oldId), false);
	assert.equal(result.body.match(new RegExp(newId, 'g'))?.length, 3);
	assert.deepEqual(replaceResourceLinks('no links', oldId, newId), { body: 'no links', count: 0 });
});

test('plans a relink with line numbers and before/after snippets', async () => {
	const { planRelink } = await import('../src/core/relink');
	const oldId = 'a'.repeat(32);
	const newId = 'b'.repeat(32);
	const body = ['# Title', '', `line with :/${oldId} once`, `twice :/${oldId} and :/${oldId}`, '', `joplin link (joplin://${oldId})`].join('\n');

	const plan = planRelink(body, oldId, newId);
	assert.equal(plan.count, 4);
	assert.deepEqual(plan.changes.map(change => change.line), [3, 4, 6]);
	assert.match(plan.changes[0].before, /line with/);
	assert.match(plan.changes[0].after, new RegExp(newId));
	assert.equal(plan.changes[1].before.includes(oldId), true);
	assert.equal(plan.changes[1].after.includes(oldId), false);
	assert.equal(plan.body.includes(oldId), false);
});

test('planRelink returns no changes when there is no reference', async () => {
	const { planRelink } = await import('../src/core/relink');
	assert.deepEqual(planRelink('text', 'a'.repeat(32), 'b'.repeat(32)), { body: 'text', count: 0, changes: [] });
});
