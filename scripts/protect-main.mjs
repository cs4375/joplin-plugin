#!/usr/bin/env node
/**
 * Enables a GitHub ruleset that protects the default branch.
 *
 * Requires a fine-grained PAT with "Administration: Read and write" on the repository.
 *
 * Usage:
 *   GITHUB_TOKEN=github_pat_xxx node scripts/protect-main.mjs
 *   GITHUB_TOKEN=... node scripts/protect-main.mjs --repo owner/name --require-ci --dry-run
 *
 * Rules applied:
 *   - require a pull request before merging (0 approvals, so a solo maintainer can merge)
 *   - block branch deletion
 *   - block force pushes
 *   - optional: require the `build` status check (workflow job name in .github/workflows/ci.yml)
 */
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);

const repoArgIndex = args.indexOf('--repo');
const repo = repoArgIndex >= 0 && args[repoArgIndex + 1]
	? args[repoArgIndex + 1]
	: 'cs4375/joplin-plugin';

const dryRun = flag('--dry-run');
const requireCi = flag('--require-ci');
const allowAdminBypass = flag('--allow-admin-bypass');
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;

if (!token && !dryRun) {
	console.error('缺少 GITHUB_TOKEN（需要该仓库的 Administration: Read and write 权限）');
	process.exit(1);
}

const api = `https://api.github.com/repos/${repo}`;
const headers = {
	Authorization: `Bearer ${token}`,
	Accept: 'application/vnd.github+json',
	'X-GitHub-Api-Version': '2022-11-28',
	'User-Agent': 'notes-explorer-protect-main',
};

const rules = [
	{ type: 'deletion' },
	{ type: 'non_fast_forward' },
	{
		type: 'pull_request',
		parameters: {
			required_approving_review_count: 0,
			dismiss_stale_reviews_on_push: false,
			require_code_owner_review: false,
			require_last_push_approval: false,
			required_review_thread_resolution: false,
		},
	},
];

if (requireCi) {
	rules.push({
		type: 'required_status_checks',
		parameters: {
			strict_required_status_checks_policy: false,
			required_status_checks: [{ context: 'build' }],
		},
	});
}

const payload = {
	name: 'Protect main',
	target: 'branch',
	enforcement: 'active',
	conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
	rules,
	// Repository admins bypass by default unless explicitly disabled.
	bypass_actors: allowAdminBypass
		? [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }]
		: [],
};

const request = async (method, url, body) => {
	const response = await fetch(url, {
		method,
		headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
		body: body ? JSON.stringify(body) : undefined,
	});
	const text = await response.text();
	let data = null;
	try { data = text ? JSON.parse(text) : null; } catch { /* keep raw */ }
	if (!response.ok) {
		const message = data?.message || text || response.statusText;
		throw new Error(`${method} ${url} -> ${response.status} ${message}`);
	}
	return data;
};

const main = async () => {
	if (dryRun) {
		console.log(JSON.stringify(payload, null, 2));
		return;
	}

	const existing = await request('GET', `${api}/rulesets?includes_parents=false`);
	const match = Array.isArray(existing) ? existing.find(ruleset => ruleset.name === payload.name) : null;

	if (match) {
		await request('PUT', `${api}/rulesets/${match.id}`, payload);
		console.log(`已更新规则集 #${match.id}（${payload.name}）`);
	} else {
		const created = await request('POST', `${api}/rulesets`, payload);
		console.log(`已创建规则集 #${created?.id}（${payload.name}）`);
	}

	console.log(`仓库: ${repo}`);
	console.log(`规则: 必须 PR、禁止删除分支、禁止 force push${requireCi ? '、必须通过 build 检查' : ''}`);
	console.log(`管理员绕过: ${allowAdminBypass ? '允许' : '不允许'}`);
};

main().catch(error => {
	console.error(`失败: ${error.message}`);
	console.error('请确认 token 具备该仓库的 Administration 读写权限，且你是仓库管理员。');
	process.exit(1);
});
