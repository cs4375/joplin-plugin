import assert from 'node:assert/strict';
import test from 'node:test';
import { DAY_MS, daysLeft, formatBytes, formatDateTime, isExpired, purgeTime } from '../src/core/retention';
import { summarizeResources } from '../src/core/resourceSummary';

test('computes the exact purge time from the deletion time and TTL', () => {
	const deleted = Date.UTC(2026, 0, 1);
	assert.equal(purgeTime(deleted, 90), deleted + 90 * DAY_MS);
	assert.equal(purgeTime(0, 90), null);
});

test('detects expired trash items', () => {
	const now = Date.UTC(2026, 0, 1);
	assert.equal(isExpired(now - 1, now), true);
	assert.equal(isExpired(now + 1, now), false);
});

test('reports remaining days rounded up and clamped at zero', () => {
	const now = Date.UTC(2026, 0, 1);
	assert.equal(daysLeft(now + 10.2 * DAY_MS, now), 11);
	assert.equal(daysLeft(now - 5 * DAY_MS, now), 0);
});

test('formats byte sizes', () => {
	assert.equal(formatBytes(0), '0 B');
	assert.equal(formatBytes(512), '512 B');
	assert.equal(formatBytes(1024), '1.0 KB');
	assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
});

test('formats dates with minutes precision', () => {
	assert.match(formatDateTime(Date.UTC(2026, 0, 2, 3, 4)), /^2026-01-0[23] \d\d:04$/);
	assert.equal(formatDateTime(0), '—');
});

test('summarizes resources, unused first and sorted by size', () => {
	const resources = [
		{ id: 'used-small', title: 'a.png', mime: 'image/png', size: 10, updatedTime: 1 },
		{ id: 'unused-small', title: 'b.png', mime: 'image/png', size: 5, updatedTime: 2 },
		{ id: 'unused-big', title: 'c.pdf', mime: 'application/pdf', size: 500, updatedTime: 3 },
	];
	const usage = new Map([['used-small', 2]]);

	const { items, stats } = summarizeResources(resources, usage);
	assert.deepEqual(items.map(item => item.id), ['unused-big', 'unused-small', 'used-small']);
	assert.deepEqual(stats, { count: 3, totalSize: 515, unusedCount: 2, unusedSize: 505 });
	assert.equal(items[2].unused, false);
	assert.equal(items[2].usedCount, 2);
});
