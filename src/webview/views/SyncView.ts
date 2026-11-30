import {
	SyncChangeKind,
	SyncEntityCounts,
	SyncEntityType,
	SyncSession,
	SyncState,
} from '../../shared/types';
import { formatDateTime } from '../../core/retention';
import { h } from '../render';
import { View, ViewContext, ViewMeta } from './registry';

const EMPTY_STATE: SyncState = {
	sessions: [],
	runningSince: null,
	lastSnapshotAt: null,
	limits: { maxSessions: 50, maxChanges: 200 },
};

type SyncFilter = 'all' | 'errors' | 'changes' | 'empty';
type SyncSort = 'newest' | 'oldest' | 'changes' | 'errors';

const TYPE_LABEL: Record<SyncEntityType, string> = {
	note: '笔记',
	folder: '笔记本',
	tag: '标签',
	resource: '附件',
	revision: '历史版本',
};

const KIND_LABEL: Record<SyncChangeKind, string> = {
	created: '新增',
	updated: '更新',
	trashed: '回收站',
	restored: '已恢复',
	deleted: '已删除',
};

const KIND_CLASS: Record<SyncChangeKind, string> = {
	created: 'ne-badge ne-badge-keep',
	updated: 'ne-badge',
	trashed: 'ne-badge ne-badge-warn',
	restored: 'ne-badge ne-badge-keep',
	deleted: 'ne-badge ne-badge-danger',
};

function typeTotal(counts: SyncEntityCounts): number {
	return counts.created + counts.updated + counts.trashed + counts.restored + counts.deleted;
}

function totalChanges(session: SyncSession): number {
	return Object.values(session.counts).reduce((sum, counts) => sum + typeTotal(counts), 0);
}

function countsText(counts: SyncEntityCounts): string {
	const parts: string[] = [];
	if (counts.created) parts.push(`+${counts.created}`);
	if (counts.updated) parts.push(`~${counts.updated}`);
	if (counts.trashed) parts.push(`回收 ${counts.trashed}`);
	if (counts.restored) parts.push(`恢复 ${counts.restored}`);
	if (counts.deleted) parts.push(`-${counts.deleted}`);
	return parts.join(' ');
}

function countsClass(counts: SyncEntityCounts): string {
	if (counts.deleted) return 'ne-badge ne-badge-danger';
	if (counts.trashed) return 'ne-badge ne-badge-warn';
	if (counts.created || counts.restored) return 'ne-badge ne-badge-keep';
	return 'ne-badge';
}

function formatDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return '—';
	if (ms < 1000) return `${Math.round(ms)} ms`;
	const seconds = ms / 1000;
	return seconds < 60 ? `${seconds.toFixed(1)} 秒` : `${Math.floor(seconds / 60)} 分 ${Math.round(seconds % 60)} 秒`;
}

export class SyncView implements View {
	private ctx!: ViewContext;
	private state: SyncState = EMPTY_STATE;
	private meta: ViewMeta | null = null;
	private listEl!: HTMLElement;
	private statsEl!: HTMLElement;
	private footerEl!: HTMLElement;
	private filter: SyncFilter = 'all';
	private sort: SyncSort = 'newest';
	private collapsed = new Set<string>();

	attach(container: HTMLElement, ctx: ViewContext): void {
		this.ctx = ctx;

		const refreshButton = h('button', {
			class: 'ne-icon-btn',
			type: 'button',
			title: '刷新同步历史',
			'aria-label': '刷新同步历史',
			text: '↻',
			onClick: () => { void this.reload(); },
		});

		const filterSelect = h('select', { class: 'ne-select ne-select-small', 'aria-label': '同步历史筛选' },
			h('option', { value: 'all', text: '全部' }),
			h('option', { value: 'changes', text: '有变化' }),
			h('option', { value: 'errors', text: '有错误' }),
			h('option', { value: 'empty', text: '无变化' }),
		) as HTMLSelectElement;

		const sortSelect = h('select', { class: 'ne-select ne-select-small', 'aria-label': '同步历史排序' },
			h('option', { value: 'newest', text: '最新优先' }),
			h('option', { value: 'oldest', text: '最早优先' }),
			h('option', { value: 'changes', text: '变化最多优先' }),
			h('option', { value: 'errors', text: '有错误优先' }),
		) as HTMLSelectElement;

		const clearButton = h('button', {
			class: 'ne-btn ne-btn-danger',
			type: 'button',
			title: '清空插件记录的同步历史（不影响笔记与 Joplin 同步数据）',
			text: '清空历史',
			onClick: () => { void this.clearHistory(); },
		});

		this.statsEl = h('span', { class: 'ne-count' });
		this.listEl = h('div', { class: 'ne-list ne-sync-list' });
		this.footerEl = h('div', { class: 'ne-footer ne-policy' });

		container.append(
			h('div', { class: 'ne-view ne-sync' },
				h('div', { class: 'ne-toolbar ne-wrap' }, filterSelect, sortSelect, refreshButton, clearButton),
				h('div', { class: 'ne-toolbar ne-toolbar-secondary ne-wrap' }, this.statsEl),
				this.listEl,
				this.footerEl,
			),
		);

		filterSelect.addEventListener('change', () => {
			this.filter = filterSelect.value as SyncFilter;
			this.render();
		});
		sortSelect.addEventListener('change', () => {
			this.sort = sortSelect.value as SyncSort;
			this.render();
		});
	}

	update(state: unknown, meta: ViewMeta): void {
		this.state = (state as SyncState) ?? EMPTY_STATE;
		this.meta = meta;
		this.render();
	}

	private async reload(): Promise<void> {
		try {
			const state = await this.ctx.request<SyncState>('sync.get');
			this.state = state;
			this.render();
		} catch (error) {
			this.footerEl.textContent = `刷新失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async clearHistory(): Promise<void> {
		try {
			const result = await this.ctx.request<{ cleared: boolean }>('sync.clear');
			if (result?.cleared) await this.reload();
		} catch (error) {
			this.footerEl.textContent = `清空失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async openNote(noteId: string): Promise<void> {
		try {
			await this.ctx.request('sync.openNote', { noteId });
		} catch (error) {
			this.footerEl.textContent = `打开失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private visibleSessions(): SyncSession[] {
		const sessions = this.state.sessions.filter(session => {
			const errors = session.withErrors;
			const changes = totalChanges(session);
			if (this.filter === 'errors' && !errors) return false;
			if (this.filter === 'changes' && changes === 0) return false;
			if (this.filter === 'empty' && changes > 0) return false;
			return true;
		});

		switch (this.sort) {
			case 'oldest':
				return sessions.sort((a, b) => a.finishedAt - b.finishedAt);
			case 'changes':
				return sessions.sort((a, b) => totalChanges(b) - totalChanges(a) || b.finishedAt - a.finishedAt);
			case 'errors':
				return sessions.sort((a, b) => Number(b.withErrors) - Number(a.withErrors) || b.finishedAt - a.finishedAt);
			default:
				return sessions.sort((a, b) => b.finishedAt - a.finishedAt);
		}
	}

	private render(): void {
		const fragment = document.createDocumentFragment();
		const sessions = this.visibleSessions();

		if (this.state.runningSince) {
			fragment.append(h('div', { class: 'ne-sync-running' },
				h('span', { class: 'ne-badge ne-badge-warn', text: '同步中' }),
				h('span', { class: 'ne-row-meta', text: `开始于 ${formatDateTime(this.state.runningSince)}` }),
			));
		}

		if (sessions.length === 0) {
			const message = this.state.sessions.length === 0
				? '还没有同步记录（只记录插件运行期间的同步）'
				: '没有匹配的同步记录';
			fragment.append(h('div', { class: 'ne-section-empty', text: message }));
		} else {
			for (const session of sessions) fragment.append(this.renderSession(session));
		}

		this.listEl.replaceChildren(fragment);
		this.renderStats();
		this.renderFooter();
	}

	private renderSession(session: SyncSession): HTMLElement {
		const collapsed = this.collapsed.has(session.id);
		const badges: HTMLElement[] = [
			h('span', {
				class: `ne-badge${session.withErrors ? ' ne-badge-danger' : ' ne-badge-keep'}`,
				text: session.withErrors ? '有错误' : '成功',
			}),
		];

		for (const type of Object.keys(session.counts) as SyncEntityType[]) {
			const counts = session.counts[type];
			if (typeTotal(counts) === 0) continue;
			badges.push(h('span', {
				class: countsClass(counts),
				text: `${TYPE_LABEL[type]} ${countsText(counts)}`,
			}));
		}

		if (session.baselineMissingTypes.length > 0) {
			badges.push(h('span', {
				class: 'ne-badge ne-badge-warn',
				title: session.baselineMissingTypes.map(type => TYPE_LABEL[type]).join('、'),
				text: `基线缺失 ${session.baselineMissingTypes.length} 类`,
			}));
		}

		const toggle = h('button', {
			class: 'ne-sync-session-toggle',
			type: 'button',
			'aria-expanded': String(!collapsed),
			onClick: () => this.toggleSession(session.id),
		},
			h('span', { class: 'ne-chevron', text: collapsed ? '▸' : '▾', 'aria-hidden': 'true' }),
			h('span', { class: 'ne-sync-session-title', text: formatDateTime(session.finishedAt) }),
			h('span', { class: 'ne-row-meta', text: formatDuration(session.durationMs) }),
			...badges,
		);

		const allBaselinesMissing = session.baselineMissingTypes.length === Object.keys(session.counts).length;
		const body = h('div', { class: `ne-sync-session-body${collapsed ? ' ne-hidden' : ''}` },
			session.changes.length > 0
				? session.changes.map(change => this.renderChange(change))
				: h('div', {
					class: 'ne-section-empty',
					text: allBaselinesMissing
						? '首次同步没有基线快照，未比较变化（下次同步开始生效）'
						: '自上次同步后未检测到变化',
				}),
			session.changesTruncated
				? h('div', { class: 'ne-section-empty', text: `仅显示前 ${this.state.limits.maxChanges} 条变化` })
				: null,
		);

		return h('div', { class: 'ne-sync-session' },
			h('div', { class: 'ne-sync-session-header' }, toggle),
			body,
		);
	}

	private renderChange(change: SyncSession['changes'][number]): HTMLElement {
		const typeBadge = h('span', { class: 'ne-badge ne-sync-type', text: TYPE_LABEL[change.type] });
		const title = change.type === 'note' && change.kind !== 'deleted'
			? h('button', {
				class: 'ne-link-btn ne-sync-note-title',
				type: 'button',
				title: '打开该笔记',
				text: change.title || change.id.slice(0, 8),
				onClick: () => { void this.openNote(change.id); },
			})
			: h('span', { class: 'ne-row-title ne-sync-note-title', text: change.title || change.id.slice(0, 8) });

		return h('div', { class: 'ne-row ne-row-block ne-sync-change' },
			h('div', { class: 'ne-row-title-row' },
				typeBadge,
				h('span', { class: KIND_CLASS[change.kind], text: KIND_LABEL[change.kind] }),
				title,
			),
			h('div', { class: 'ne-row-meta-row' },
				h('span', { class: 'ne-row-meta', text: `${change.detail} · ${formatDateTime(change.updatedTime)}` }),
			),
		);
	}

	private toggleSession(id: string): void {
		if (this.collapsed.has(id)) this.collapsed.delete(id);
		else this.collapsed.add(id);
		this.render();
	}

	private renderStats(): void {
		const parts: string[] = [];
		if (this.state.runningSince) parts.push('正在同步');
		parts.push(`${this.state.sessions.length} 次同步记录`);
		if (this.state.lastSnapshotAt) parts.push(`基线 ${formatDateTime(this.state.lastSnapshotAt)}`);
		this.statsEl.textContent = parts.join(' · ');
	}

	private renderFooter(): void {
		const lines = [
			`只记录 Notes Explorer 运行期间的同步；Joplin 插件 API 无法读取历史同步日志。`,
			'检测范围：笔记、笔记本、标签、附件、历史版本；变化通过上一次同步后与本次同步后的快照推断，无法区分本地修改与远端修改。',
			'Joplin 内部同步项（设置、master key、sync info）不通过插件数据 API 暴露，无法列出。',
			`最多保留 ${this.state.limits.maxSessions} 次同步，每次最多 ${this.state.limits.maxChanges} 条变化；只写插件数据目录。`,
		];
		this.footerEl.textContent = lines.join('\n');
	}
}
