#!/usr/bin/env node
/**
 * Rewrites the plugin identity (id / author / repository URLs) everywhere.
 *
 * Usage:
 *   node scripts/set-identity.mjs --user <github-user> [--author "Display Name"] [--repo <repo-name>]
 *
 * Defaults: repo = joplin-notes-explorer, author = github user.
 * The default in this repository is the placeholder `io.github.example.notes-explorer`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => {
	const index = args.indexOf(name);
	if (index < 0) return undefined;
	const value = args[index + 1];
	return value && !value.startsWith('--') ? value : undefined;
};

const user = flag('--user');
if (!user || !/^[a-z0-9][a-z0-9-]*$/i.test(user)) {
	console.error('用法: node scripts/set-identity.mjs --user <github-user> [--author "显示名"] [--repo <repo-name>]');
	process.exit(1);
}

const author = flag('--author') || user;
const repo = flag('--repo') || 'joplin-notes-explorer';
const newId = `io.github.${user}.notes-explorer`;
const newUrl = `https://github.com/${user}/${repo}`;

const manifestPath = path.join(root, 'src/manifest.json');
const packagePath = path.join(root, 'package.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));

const oldId = manifest.id;
const oldUrl = manifest.repository_url;

const textFiles = [
	'README.md',
	'DESIGN.md',
	'docs/PUBLISHING.md',
];

manifest.id = newId;
manifest.author = author;
manifest.homepage_url = newUrl;
manifest.repository_url = newUrl;
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, '\t')}\n`);

pkg.author = author;
pkg.repository = { type: 'git', url: `git+${newUrl}.git` };
pkg.homepage = newUrl;
pkg.bugs = { url: `${newUrl}/issues` };
fs.writeFileSync(packagePath, `${JSON.stringify(pkg, null, '\t')}\n`);

for (const relative of textFiles) {
	const filePath = path.join(root, relative);
	if (!fs.existsSync(filePath)) continue;
	let content = fs.readFileSync(filePath, 'utf8');
	if (oldId) content = content.split(oldId).join(newId);
	if (oldUrl) content = content.split(oldUrl).join(newUrl);
	fs.writeFileSync(filePath, content);
}

console.log(`plugin id:  ${oldId} -> ${newId}`);
console.log(`repository: ${oldUrl} -> ${newUrl}`);
console.log(`author:     ${author}`);
console.log('下一步: npm run build && npm test');
