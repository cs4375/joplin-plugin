import assert from 'node:assert/strict';
import test from 'node:test';
import { parseNoteLinks } from '../src/core/LinkParser';

const NOTE_A = 'a'.repeat(32);
const NOTE_B = 'b'.repeat(32);

test('parses markdown note links with label and anchor', () => {
	const links = parseNoteLinks('See [my note](:/' + NOTE_A + '#section-2) for details.');

	assert.equal(links.length, 1);
	assert.deepEqual(
		{ ...links[0], snippet: undefined, lineText: undefined },
		{ targetId: NOTE_A, hash: 'section-2', label: 'my note', line: 0, kind: 'markdown', snippet: undefined, lineText: undefined },
	);
});

test('parses joplin:// links and bare links', () => {
	const body = ['A [link](joplin://' + NOTE_A + ')', 'Bare :/' + NOTE_B, 'Inline ' + NOTE_B].join('\n');
	const links = parseNoteLinks(body);

	assert.deepEqual(links.map(link => [link.line, link.kind, link.targetId]), [
		[0, 'markdown', NOTE_A],
		[1, 'auto', NOTE_B],
	]);
});

test('deduplicates the same target on the same line', () => {
	const links = parseNoteLinks(`[x](:/${NOTE_A}) and :/${NOTE_A}`);
	assert.equal(links.length, 1);
});

test('ignores links in fenced code, inline code, front matter and comments', () => {
	const body = [
		'---',
		`ref: :/${NOTE_A}`,
		'---',
		'```md',
		`[code](:/${NOTE_A})`,
		'```',
		`inline \`:/${NOTE_A}\` code`,
		`<!-- :/${NOTE_A} -->`,
		'<!--',
		`:/${NOTE_A}`,
		'-->',
		`real [link](:/${NOTE_B})`,
	].join('\n');

	assert.deepEqual(parseNoteLinks(body).map(link => link.targetId), [NOTE_B]);
});

test('resolves reference-style links', () => {
	const body = ['Use [this][ref] please.', '', `[ref]: :/${NOTE_A}#part`].join('\n');
	const links = parseNoteLinks(body);

	assert.equal(links.length, 1);
	assert.equal(links[0].targetId, NOTE_A);
	assert.equal(links[0].hash, 'part');
	assert.equal(links[0].kind, 'reference');
	assert.equal(links[0].label, 'this');
});

test('does not report the reference definition itself as a link', () => {
	const links = parseNoteLinks(`[ref]: :/${NOTE_A}`);
	assert.equal(links.length, 0);
});

test('builds a cleaned paragraph snippet capped at 300 chars', () => {
	const body = ['# Title', '', `Some **bold** text with [a link](:/${NOTE_A}) in it.`, 'Second line.', '', 'Other paragraph.'].join('\n');
	const [link] = parseNoteLinks(body);

	assert.equal(link.snippet, 'Some bold text with a link in it. Second line.');
	assert.equal(link.lineText, `Some **bold** text with [a link](:/${NOTE_A}) in it.`);
});

test('stops the snippet at the nearest heading', () => {
	const body = ['# Title', `text [link](:/${NOTE_A}) here`, '## Next', 'other'].join('\n');
	const [link] = parseNoteLinks(body);
	assert.equal(link.snippet, 'text link here');
});

test('truncates long snippets', () => {
	const body = `[link](:/${NOTE_A}) ${'x'.repeat(400)}`;
	const [link] = parseNoteLinks(body);
	assert.ok(link.snippet.length <= 301, `snippet too long: ${link.snippet.length}`);
	assert.ok(link.snippet.endsWith('…'));
});

test('normalises upper-case ids', () => {
	const [link] = parseNoteLinks(`[x](:/${NOTE_A.toUpperCase()})`);
	assert.equal(link.targetId, NOTE_A);
});

test('handles several links across lines', () => {
	const body = [`[a](:/${NOTE_A})`, '', `[b](:/${NOTE_B})`].join('\n');
	assert.deepEqual(parseNoteLinks(body).map(link => [link.line, link.targetId]), [[0, NOTE_A], [2, NOTE_B]]);
});
