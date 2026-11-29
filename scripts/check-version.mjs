#!/usr/bin/env node
/**
 * Verifies that the version is consistent everywhere.
 *
 * Usage:
 *   node scripts/check-version.mjs            # manifest == package == PLUGIN_VERSION
 *   node scripts/check-version.mjs v0.6.0     # ... and matches the tag (v prefix optional)
 */
import fs from 'node:fs';

const tag = process.argv[2] ? process.argv[2].replace(/^v/, '') : null;

const manifest = JSON.parse(fs.readFileSync('src/manifest.json', 'utf8'));
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const indexSource = fs.readFileSync('src/index.ts', 'utf8');
const indexVersion = /PLUGIN_VERSION = '([^']+)'/.exec(indexSource)?.[1];

const versions = {
	'src/manifest.json': manifest.version,
	'package.json': pkg.version,
	'src/index.ts (PLUGIN_VERSION)': indexVersion,
};

const unique = new Set(Object.values(versions));
const problems = [];

if (unique.size !== 1) {
	problems.push(`版本不一致: ${JSON.stringify(versions, null, 2)}`);
}
if (tag && manifest.version !== tag) {
	problems.push(`tag v${tag} 与 manifest 版本 ${manifest.version} 不一致`);
}
if (!pkg.name || !pkg.name.startsWith('joplin-plugin-')) {
	problems.push(`package.json name 必须以 "joplin-plugin-" 开头（当前: ${pkg.name}）`);
}
if (!Array.isArray(pkg.keywords) || !pkg.keywords.includes('joplin-plugin')) {
	problems.push('package.json keywords 必须包含 "joplin-plugin"');
}

if (problems.length > 0) {
	for (const problem of problems) console.error(`- ${problem}`);
	process.exit(1);
}

console.log(`version ok: ${manifest.version}${tag ? ` (tag v${tag})` : ''}`);
