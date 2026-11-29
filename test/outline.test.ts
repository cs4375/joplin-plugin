import assert from 'node:assert/strict';
import test from 'node:test';
import { buildOutline, findFrontMatterEnd, stripInlineMarkdown } from '../src/core/OutlineBuilder';
import { createSlugAllocator } from '../src/core/slug';

test('parses basic ATX headings with levels, lines and text', () => {
	const outline = buildOutline(['# Title', '', '## Section A', 'text', '### Deep', '## Section B'].join('\n'));

	assert.deepEqual(outline.headings.map(h => [h.level, h.text, h.line]), [
		[1, 'Title', 0],
		[2, 'Section A', 2],
		[3, 'Deep', 4],
		[2, 'Section B', 5],
	]);
	assert.equal(outline.maxLevel, 3);
	assert.equal(outline.truncated, false);
});

test('skips fenced code blocks, including their hash lines', () => {
	const body = [
		'# Real',
		'```md',
		'# Not a heading',
		'```',
		'~~~~',
		'## Also not',
		'~~~~',
		'## Real too',
	].join('\n');

	assert.deepEqual(buildOutline(body).headings.map(h => h.text), ['Real', 'Real too']);
});

test('skips YAML front matter', () => {
	const body = ['---', 'title: "# not a heading"', 'tags: [a, b]', '---', '# Body'].join('\n');

	assert.equal(findFrontMatterEnd(body.split('\n')), 3);
	assert.deepEqual(buildOutline(body).headings.map(h => h.text), ['Body']);
});

test('does not treat an unclosed front matter delimiter as front matter', () => {
	const body = ['---', '# Body', '## Sub'].join('\n');
	assert.equal(findFrontMatterEnd(body.split('\n')), -1);
	assert.deepEqual(buildOutline(body).headings.map(h => h.text), ['Body', 'Sub']);
});

test('skips multi-line HTML comments', () => {
	const body = ['<!--', '# hidden', '-->', '# visible', '<!-- hidden too -->', '## visible 2'].join('\n');

	assert.deepEqual(buildOutline(body).headings.map(h => h.text), ['visible', 'visible 2']);
});

test('requires a space after the hashes (hashtags are not headings)', () => {
	const body = ['#hashtag', '# ', '##', '#### Deep', '   ### Indented ok', '    #  indented too far'].join('\n');

	assert.deepEqual(buildOutline(body).headings.map(h => [h.level, h.text]), [
		[1, ''],
		[2, ''],
		[4, 'Deep'],
		[3, 'Indented ok'],
	]);
});

test('strips closing hashes and inline markdown from the display text', () => {
	const body = '## **Bold** and `code` and [link](https://example.com) ##';

	const [heading] = buildOutline(body).headings;
	assert.equal(heading.rawText, '**Bold** and `code` and [link](https://example.com)');
	assert.equal(heading.text, 'Bold and code and link');
});

test('deduplicates slugs the same way Joplin does (base, then -2, -3)', () => {
	const body = ['# Same', '# Same', '# Same'].join('\n');
	const headings = buildOutline(body).headings;

	assert.deepEqual(headings.map(h => h.slug), ['same', 'same-2', 'same-3']);
	assert.deepEqual(headings.map(h => h.deduped), [false, true, true]);
});

test('slug allocator handles unicode and empty input', () => {
	const allocator = createSlugAllocator();
	assert.equal(allocator.next('中文 标题').slug, '中文-标题');
	assert.equal(allocator.next('中文 标题').slug, '中文-标题-2');
	assert.equal(allocator.next('C++ / C#').slug, 'c-c');
});

test('counts occurrences of the raw heading text (capped at 3)', () => {
	const body = ['# Notes', 'Notes here', 'Notes there', 'Notes again'].join('\n');
	const [heading] = buildOutline(body).headings;
	assert.equal(heading.occurrences, 3);
});

test('flags a unique heading text as safe for text-based scrolling', () => {
	const body = ['# Overview', '## Details', 'nothing else'].join('\n');
	const outline = buildOutline(body);
	assert.equal(outline.headings[0].occurrences, 1);
	assert.equal(outline.headings[1].occurrences, 1);
});

test('handles CRLF line endings', () => {
	const outline = buildOutline('# A\r\n## B\r\n');
	assert.deepEqual(outline.headings.map(h => [h.level, h.text, h.line]), [[1, 'A', 0], [2, 'B', 1]]);
});

test('returns an empty outline for notes without headings', () => {
	const outline = buildOutline('just text\n\nmore text');
	assert.deepEqual(outline, { headings: [], maxLevel: 0, truncated: false });
});

test('stripInlineMarkdown keeps plain text unchanged', () => {
	assert.equal(stripInlineMarkdown('Plain heading'), 'Plain heading');
	assert.equal(stripInlineMarkdown('![img](:/abc)'), 'img');
	assert.equal(stripInlineMarkdown('a \\* b'), 'a * b');
});
