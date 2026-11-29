import assert from 'node:assert/strict';
import test from 'node:test';
import { MentionMatcher, normalizeMentionText } from '../src/core/MentionMatcher';
import { findMentions } from '../src/core/MentionScanner';

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);

function matcher(patterns: { targetId: string; alias: string }[]) {
	return new MentionMatcher(patterns);
}

test('normalises case, width and whitespace', () => {
	assert.equal(normalizeMentionText('  Ｈｅｌｌｏ   World '), 'hello world');
});

test('matches CJK titles as substrings', () => {
	const m = matcher([{ targetId: A, alias: '目标笔记' }]);
	assert.deepEqual(m.match('请参考目标笔记了解详情').map(hit => hit.targetId), [A]);
});

test('requires word boundaries for latin titles', () => {
	const m = matcher([{ targetId: A, alias: 'TOC' }]);
	assert.equal(m.match('TOCTOU is a race').length, 0);
	assert.equal(m.match('the TOC is here').length, 1);
	assert.equal(m.match('TOC说明').length, 1, 'latin title followed by CJK is a boundary');
	assert.equal(m.match('see (TOC)').length, 1);
});

test('skips ambiguous titles shared by several notes', () => {
	const m = matcher([
		{ targetId: A, alias: 'Notes' },
		{ targetId: B, alias: 'Notes' },
	]);
	assert.equal(m.match('Notes here').length, 0);
	assert.deepEqual(m.duplicates, ['notes']);
});

test('matches overlapping patterns', () => {
	const m = matcher([
		{ targetId: A, alias: '笔记' },
		{ targetId: B, alias: '笔记一' },
	]);
	const hits = m.match('看笔记一');
	assert.deepEqual(hits.map(hit => hit.targetId).sort(), [A, B].sort());
});

test('finds plain text mentions and ignores links', () => {
	const m = matcher([{ targetId: B, alias: '目标笔记' }]);
	const body = [
		'这里提到目标笔记。',
		`但也有链接 [目标笔记](:/${B})。`,
		`裸链接 :/${B}`,
		'还有 `目标笔记` 代码。',
	].join('\n');

	const mentions = findMentions(body, m, A, 2);
	assert.deepEqual(mentions.map(mention => [mention.line, mention.matchedText]), [[0, '目标笔记']]);
});

test('ignores fenced code, front matter and comments', () => {
	const m = matcher([{ targetId: B, alias: '目标笔记' }]);
	const body = [
		'---',
		'meta: 目标笔记',
		'---',
		'```',
		'目标笔记',
		'```',
		'<!-- 目标笔记 -->',
		'<!--',
		'目标笔记',
		'-->',
	].join('\n');

	assert.equal(findMentions(body, m, A, 2).length, 0);
});

test('ignores self mentions', () => {
	const m = matcher([{ targetId: A, alias: '临时笔记' }]);
	assert.equal(findMentions('临时笔记 提到自己', m, A, 2).length, 0);
});

test('deduplicates repeated mentions on the same line', () => {
	const m = matcher([{ targetId: B, alias: '目标笔记' }]);
	const mentions = findMentions('目标笔记 和 目标笔记 都在这一行', m, A, 2);
	assert.equal(mentions.length, 1);
});

test('respects the minimum title length', () => {
	const m = matcher([{ targetId: B, alias: 'ab' }]);
	const short = findMentions('ab 出现了', m, A, 4);
	assert.equal(short.length, 0, 'matcher has the pattern but the scanner filters by length');
});

test('reports line numbers, raw matched text and snippet', () => {
	const m = matcher([{ targetId: B, alias: '目标笔记' }]);
	const body = ['# 标题', '', '这里说到 目标笔记 很重要。', '第二行也提到目标笔记。', '', '另一段'].join('\n');
	const mentions = findMentions(body, m, A, 2);

	assert.deepEqual(mentions.map(mention => mention.line), [2, 3]);
	assert.equal(mentions[0].matchedText, '目标笔记');
	assert.ok(mentions[0].snippet.includes('这里说到'));
});
