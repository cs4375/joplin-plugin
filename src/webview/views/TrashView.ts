import { RevisionGroup, RevisionInfo, TrashFolder, TrashNote, TrashState } from '../../shared/types';
import { daysLeft, formatDateTime } from '../../core/retention';
import { h } from '../render';
import { View, ViewContext, ViewMeta } from './registry';

const EMPTY_STATE: TrashState = {
	notes: [],
	folders: [],
	policy: { autoDeletionEnabled: true, ttlDays: 90, revisionsEnabled: true, revisionTtlDays: 90 },
	history: [],
};

type TrashEntry =
	| { kind: 'folder'; folder: TrashFolder }
	| { kind: 'note'; note: TrashNote };

export class TrashView implements View {
	private ctx!: ViewContext;
	private state: TrashState = EMPTY_STATE;
	private meta: ViewMeta | null = null;
	private listEl!: HTMLElement;
	private emptyEl!: HTMLElement;
	private previews = new Map<string, { body: string; truncated: boolean }>();
	private previewLoading = new Set<string>();
	private openPreviewId: string | null = null;
	private footerEl!: HTMLElement;
	private statsEl!: HTMLElement;
	// Default: the item that will be deleted soonest comes first.
	private trashSort = 'purge-asc';
	private historySort = 'expiry-asc';
	private collapsedSections = new Set<string>();
	private collapsedLoaded = false;
	private saveTimer: number | null = null;

	attach(container: HTMLElement, ctx: ViewContext): void {
		this.ctx = ctx;

		const refreshButton = h('button', {
			class: 'ne-icon-btn',
			type: 'button',
			title: '刷新',
			'aria-label': '刷新回收站',
			text: '↻',
			onClick: () => { void this.reload(); },
		});

		const trashSortSelect = h('select', { class: 'ne-select ne-select-small', 'aria-label': '回收站排序' },
			h('option', { value: 'purge-asc', text: '最快删除优先' }),
			h('option', { value: 'purge-desc', text: '最晚删除优先' }),
			h('option', { value: 'deleted-desc', text: '最近删除优先' }),
			h('option', { value: 'deleted-asc', text: '最早删除优先' }),
			h('option', { value: 'title', text: '标题 A→Z' }),
		) as HTMLSelectElement;
		trashSortSelect.value = this.trashSort;

		const historySortSelect = h('select', {
			class: 'ne-select ne-select-small',
			'aria-label': '历史自动整理排序',
			title: '按自动整理时间排序，优先显示最快被删除的版本',
		},
			h('option', { value: 'expiry-asc', text: '最快删除优先' }),
			h('option', { value: 'expiry-desc', text: '最晚删除优先' }),
		) as HTMLSelectElement;
		historySortSelect.value = this.historySort;

		const emptyButton = h('button', {
			class: 'ne-btn ne-btn-danger',
			type: 'button',
			title: '清空回收站（Joplin 会再次确认）',
			text: '清空回收站',
			onClick: () => { void this.emptyTrash(); },
		});

		this.statsEl = h('span', { class: 'ne-count' });
		this.listEl = h('div', { class: 'ne-list ne-trash-list' });
		this.emptyEl = h('div', { class: 'ne-empty' });
		this.footerEl = h('div', { class: 'ne-footer ne-policy' });

		container.append(
			h('div', { class: 'ne-view ne-trash' },
				h('div', { class: 'ne-toolbar' }, this.statsEl, refreshButton, emptyButton),
				h('div', { class: 'ne-toolbar ne-toolbar-secondary' },
					h('span', { class: 'ne-row-meta', text: '回收站' }),
					trashSortSelect,
					h('span', { class: 'ne-row-meta', text: '历史' }),
					historySortSelect,
				),
				this.listEl,
				this.emptyEl,
				this.footerEl,
			),
		);

		trashSortSelect.addEventListener('change', () => {
			this.trashSort = trashSortSelect.value;
			this.render();
		});
		historySortSelect.addEventListener('change', () => {
			this.historySort = historySortSelect.value;
			this.render();
		});
	}

	destroy(): void {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = null;
	}

	update(state: unknown, meta: ViewMeta): void {
		this.state = (state as TrashState) ?? EMPTY_STATE;
		this.meta = meta;

		if (!this.collapsedLoaded) {
			this.collapsedSections = new Set(meta.settings.ui.trashCollapsed ?? []);
			this.collapsedLoaded = true;
		}

		this.render();
	}

	private toggleSection(key: string): void {
		if (this.collapsedSections.has(key)) this.collapsedSections.delete(key);
		else this.collapsedSections.add(key);
		this.persistCollapsed();
		this.render();
	}

	private persistCollapsed(): void {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			this.ctx.saveUiState('ui.trash.collapsed', Array.from(this.collapsedSections));
		}, 400);
	}

	private sortedTrashEntries(): TrashEntry[] {
		const entries: TrashEntry[] = [
			...this.state.folders.map(folder => ({ kind: 'folder' as const, folder })),
			...this.state.notes.map(note => ({ kind: 'note' as const, note })),
		];
		const deletedTime = (entry: TrashEntry): number => entry.kind === 'folder' ? entry.folder.deletedTime : entry.note.deletedTime;
		const purgeAt = (entry: TrashEntry): number | null => entry.kind === 'folder' ? entry.folder.purgeAt : entry.note.purgeAt;
		const title = (entry: TrashEntry): string => entry.kind === 'folder' ? entry.folder.title : entry.note.title;

		switch (this.trashSort) {
			case 'deleted-asc': return entries.sort((a, b) => deletedTime(a) - deletedTime(b));
			case 'purge-asc': return entries.sort((a, b) => (purgeAt(a) ?? Infinity) - (purgeAt(b) ?? Infinity));
			case 'purge-desc': return entries.sort((a, b) => (purgeAt(b) ?? -Infinity) - (purgeAt(a) ?? -Infinity));
			case 'title': return entries.sort((a, b) => title(a).localeCompare(title(b)));
			default: return entries.sort((a, b) => deletedTime(b) - deletedTime(a));
		}
	}

	private sortedHistoryGroups(): RevisionGroup[] {
		const expiry = (revision: RevisionInfo): number => revision.expiresAt > 0 ? revision.expiresAt : revision.updatedTime;
		const groups = this.state.history.slice();
		if (this.historySort === 'expiry-desc') {
			const latest = (group: RevisionGroup): number => group.revisions.reduce((max, revision) => Math.max(max, expiry(revision)), 0);
			return groups.sort((a, b) => latest(b) - latest(a));
		}

		const earliest = (group: RevisionGroup): number => group.revisions.reduce((min, revision) => Math.min(min, expiry(revision)), Infinity);
		return groups.sort((a, b) => earliest(a) - earliest(b));
	}

	private sortedGroupRevisions(group: RevisionGroup): { revision: RevisionInfo; reverseIndex: number }[] {
		const expiry = (revision: RevisionInfo): number => revision.expiresAt > 0 ? revision.expiresAt : revision.updatedTime;
		// The backend keeps each group newest-first; `reverseIndex` must refer to that order.
		const entries = group.revisions.map((revision, reverseIndex) => ({ revision, reverseIndex }));
		return this.historySort === 'expiry-desc'
			? entries.sort((a, b) => expiry(b.revision) - expiry(a.revision))
			: entries.sort((a, b) => expiry(a.revision) - expiry(b.revision));
	}

	private async reload(): Promise<void> {
		try {
			const state = await this.ctx.request<TrashState>('trash.get');
			this.state = state;
			this.render();
		} catch (error) {
			this.footerEl.textContent = `刷新失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async emptyTrash(): Promise<void> {
		try {
			await this.ctx.request('trash.empty');
			await this.reload();
		} catch (error) {
			this.footerEl.textContent = `清空失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async openInJoplin(noteId: string): Promise<void> {
		try {
			await this.ctx.request('trash.open', { noteId });
		} catch (error) {
			this.footerEl.textContent = `打开失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private togglePreview(noteId: string): void {
		if (this.openPreviewId === noteId) {
			this.openPreviewId = null;
			this.render();
			return;
		}

		this.openPreviewId = noteId;
		void this.ensurePreview(noteId);
		this.render();
	}

	private async ensurePreview(noteId: string): Promise<void> {
		if (this.previews.has(noteId) || this.previewLoading.has(noteId)) return;

		this.previewLoading.add(noteId);
		try {
			const data = await this.ctx.request<{ body: string; truncated: boolean }>('trash.preview', { noteId });
			this.previews.set(noteId, { body: data.body, truncated: data.truncated });
		} catch (error) {
			this.footerEl.textContent = `无法预览：${error instanceof Error ? error.message : String(error)}`;
		} finally {
			this.previewLoading.delete(noteId);
			this.render();
		}
	}

	private renderPreview(noteId: string): HTMLElement | null {
		if (this.openPreviewId !== noteId) return null;

		const preview = this.previews.get(noteId);
		if (!preview) {
			return h('div', { class: 'ne-preview ne-preview-loading', text: this.previewLoading.has(noteId) ? '正在读取…' : '预览不可用' });
		}

		return h('div', { class: 'ne-preview-wrap' },
			h('pre', { class: 'ne-preview', text: preview.body || '（空笔记）' }),
			h('div', { class: 'ne-row-meta-row' },
				preview.truncated ? h('span', { class: 'ne-row-meta', text: '仅显示前 4000 字符' }) : null,
				h('button', {
					class: 'ne-btn ne-btn-small',
					type: 'button',
					text: '在 Joplin 中打开',
					onClick: () => { void this.openInJoplin(noteId); },
				}),
			),
		);
	}

	private async restore(noteId: string): Promise<void> {
		try {
			await this.ctx.request('trash.restore', { noteId });
			await this.reload();
		} catch (error) {
			this.footerEl.textContent = `恢复失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async restoreFolder(folderId: string): Promise<void> {
		try {
			await this.ctx.request('trash.restoreFolder', { folderId });
			await this.reload();
		} catch (error) {
			this.footerEl.textContent = `恢复失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async remove(noteId: string): Promise<void> {
		try {
			await this.ctx.request('trash.delete', { noteId });
			await this.reload();
		} catch (error) {
			this.footerEl.textContent = `删除失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async removeFolder(folderId: string): Promise<void> {
		try {
			await this.ctx.request('trash.deleteFolder', { folderId });
			await this.reload();
		} catch (error) {
			this.footerEl.textContent = `删除失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async restoreRevision(noteId: string, reverseIndex: number, noteTitle: string): Promise<void> {
		try {
			await this.ctx.request('trash.restoreRevision', { noteId, reverseIndex, noteTitle });
			await this.reload();
		} catch (error) {
			this.footerEl.textContent = `恢复历史失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async deleteRevision(revisionId: string, noteTitle: string): Promise<void> {
		try {
			await this.ctx.request('trash.deleteRevision', { revisionId, noteTitle });
			await this.reload();
		} catch (error) {
			this.footerEl.textContent = `删除历史失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async deleteHistory(noteId: string, noteTitle: string): Promise<void> {
		try {
			await this.ctx.request('trash.deleteHistory', { noteId, noteTitle });
			await this.reload();
		} catch (error) {
			this.footerEl.textContent = `删除历史失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private render(): void {
		const state = this.state;
		const fragment = document.createDocumentFragment();

		const trashEntries = this.sortedTrashEntries();
		fragment.append(this.renderSection(
			'trash',
			`回收站`,
			state.notes.length + state.folders.length,
			trashEntries.map(entry => entry.kind === 'folder'
				? this.renderTrashFolderRow(entry.folder)
				: this.renderTrashRow(entry.note)),
			'回收站是空的',
		));

		const historyCount = state.history.reduce((sum, group) => sum + group.revisions.length, 0);
		fragment.append(this.renderSection(
			'history',
			'历史 · 全部笔记',
			historyCount,
			this.sortedHistoryGroups().map(group => this.renderHistoryGroup(group)),
			'还没有任何笔记的历史版本',
		));

		this.listEl.replaceChildren(fragment);

		this.statsEl.textContent = this.renderStats();
		this.emptyEl.textContent = state.notes.length === 0 && state.folders.length === 0 && state.history.length === 0 ? '' : '';
		this.emptyEl.classList.add('ne-hidden');

		this.renderFooter();
	}

	private renderStats(): string {
		const trashParts: string[] = [];
		if (this.state.folders.length > 0) trashParts.push(`${this.state.folders.length} 个笔记本`);
		if (this.state.notes.length > 0) trashParts.push(`${this.state.notes.length} 篇笔记`);

		const revisionCount = this.state.history.reduce((sum, group) => sum + group.revisions.length, 0);
		const parts: string[] = [];
		if (trashParts.length > 0) parts.push(`${trashParts.join(' · ')}在回收站`);
		if (revisionCount > 0) parts.push(`${this.state.history.length} 篇笔记有历史（${revisionCount} 个版本）`);
		return parts.join(' · ');
	}

	private renderSection(key: string, title: string, count: number, rows: HTMLElement[], emptyHint: string, extra?: HTMLElement): HTMLElement {
		const collapsed = this.collapsedSections.has(key);

		const header = h('button', {
			class: 'ne-section-header',
			type: 'button',
			'aria-expanded': String(!collapsed),
			onClick: () => this.toggleSection(key),
		},
			h('span', { class: 'ne-chevron', text: collapsed ? '▸' : '▾', 'aria-hidden': 'true' }),
			h('span', { class: 'ne-section-title', text: title }),
			h('span', { class: 'ne-count', text: String(count) }),
		);

		if (extra) {
			extra.addEventListener('click', event => event.stopPropagation());
			header.append(extra);
		}

		return h('section', { class: 'ne-section' },
			header,
			h('div', { class: `ne-section-body${collapsed ? ' ne-hidden' : ''}` },
				rows.length > 0 ? rows : h('div', { class: 'ne-section-empty', text: emptyHint }),
			),
		);
	}

	private renderTrashRow(note: TrashState['notes'][number]): HTMLElement {
		const restoreButton = h('button', {
			class: 'ne-icon-btn',
			type: 'button',
			title: '恢复笔记',
			text: '↩',
			onClick: () => { void this.restore(note.id); },
		});

		const openButton = h('button', {
			class: 'ne-icon-btn',
			type: 'button',
			title: '在 Joplin 中打开（只读查看）',
			text: '👁',
			onClick: () => { void this.openInJoplin(note.id); },
		});

		const deleteButton = h('button', {
			class: 'ne-icon-btn ne-icon-btn-danger',
			type: 'button',
			title: '永久删除',
			text: '✕',
			onClick: () => { void this.remove(note.id); },
		});

		return h('div', { class: 'ne-row ne-row-block ne-trash-row' },
			h('div', { class: 'ne-row-title-row' },
				h('button', {
					class: 'ne-link-btn ne-trash-title',
					type: 'button',
					title: '点击预览内容',
					text: note.title || '(无标题)',
					onClick: () => this.togglePreview(note.id),
				}),
				openButton,
				restoreButton,
				deleteButton,
			),
			h('div', { class: 'ne-row-meta-row' },
				h('span', { class: 'ne-row-meta', text: `${note.folderTitle} · 删除于 ${formatDateTime(note.deletedTime)}` }),
			),
			h('div', { class: 'ne-row-meta-row' }, this.renderPurgeBadge(note.purgeAt, note.expired)),
			this.renderPreview(note.id),
		);
	}

	private renderTrashFolderRow(folder: TrashFolder): HTMLElement {
		const restoreButton = h('button', {
			class: 'ne-icon-btn',
			type: 'button',
			title: '恢复笔记本（含子笔记本与其中笔记）',
			text: '↩',
			onClick: () => { void this.restoreFolder(folder.id); },
		});

		const deleteButton = h('button', {
			class: 'ne-icon-btn ne-icon-btn-danger',
			type: 'button',
			title: '永久删除笔记本及其内容',
			text: '✕',
			onClick: () => { void this.removeFolder(folder.id); },
		});

		return h('div', { class: 'ne-row ne-row-block ne-trash-row' },
			h('div', { class: 'ne-row-title-row' },
				h('span', { class: 'ne-tree-icon', text: '📁', 'aria-hidden': 'true' }),
				h('span', { class: 'ne-row-title', text: folder.title || '(未命名笔记本)' }),
				restoreButton,
				deleteButton,
			),
			h('div', { class: 'ne-row-meta-row' },
				h('span', { class: 'ne-row-meta', text: `笔记本 · ${folder.parentTitle} · 删除于 ${formatDateTime(folder.deletedTime)}` }),
			),
			h('div', { class: 'ne-row-meta-row' }, this.renderPurgeBadge(folder.purgeAt, folder.expired)),
		);
	}

	private renderPurgeBadge(purgeAt: number | null, expired: boolean): HTMLElement {
		const left = daysLeft(purgeAt);
		const purgeText = purgeAt === null
			? '不会自动删除'
			: expired
				? '已过期 · 下次清理时删除'
				: `约 ${left} 天后自动删除（${formatDateTime(purgeAt)}）`;
		return h('span', {
			class: `ne-badge${expired ? ' ne-badge-danger' : ''}`,
			text: purgeText,
		});
	}

	private renderHistoryGroup(group: RevisionGroup): HTMLElement {
		const key = `history:${group.noteId}`;
		const collapsed = this.collapsedSections.has(key);

		const toggle = h('button', {
			class: 'ne-history-group-toggle',
			type: 'button',
			'aria-expanded': String(!collapsed),
			onClick: () => this.toggleSection(key),
		},
			h('span', { class: 'ne-chevron', text: collapsed ? '▸' : '▾', 'aria-hidden': 'true' }),
			h('span', { class: 'ne-history-group-title', text: group.noteTitle }),
			group.noteDeleted ? h('span', { class: 'ne-badge ne-badge-warn', text: '回收站' }) : null,
			h('span', { class: 'ne-row-meta', text: group.folderTitle }),
			h('span', { class: 'ne-count', text: String(group.revisions.length) }),
		);

		const openButton = h('button', {
			class: 'ne-icon-btn',
			type: 'button',
			title: group.noteDeleted ? '在 Joplin 中打开（回收站笔记）' : '在 Joplin 中打开该笔记',
			text: '👁',
			onClick: () => { void this.openInJoplin(group.noteId); },
		});

		const deleteButton = h('button', {
			class: 'ne-icon-btn ne-icon-btn-danger',
			type: 'button',
			title: '删除该笔记的全部历史',
			text: '🗑',
			onClick: () => { void this.deleteHistory(group.noteId, group.noteTitle); },
		});

		return h('div', { class: 'ne-history-group' },
			h('div', { class: 'ne-history-group-header' }, toggle, openButton, deleteButton),
			h('div', { class: `ne-history-group-body${collapsed ? ' ne-hidden' : ''}` },
				this.sortedGroupRevisions(group).map(entry => this.renderRevisionRow(
					entry.revision,
					entry.reverseIndex,
					group.noteId,
					group.noteTitle,
					!group.noteDeleted,
				)),
			),
		);
	}

	private renderRevisionRow(revision: RevisionInfo, index: number, noteId: string, noteTitle: string, restorable: boolean): HTMLElement {
		return h('div', { class: 'ne-row ne-row-block' },
			h('div', { class: 'ne-row-title-row' },
				h('span', { class: 'ne-row-title', text: formatDateTime(revision.updatedTime) }),
				h('button', {
					class: 'ne-icon-btn',
					type: 'button',
					title: restorable ? '恢复这个版本' : '回收站中的笔记无法恢复历史版本，请先恢复笔记',
					text: '↩',
					disabled: !restorable,
					onClick: () => { void this.restoreRevision(noteId, index, noteTitle); },
				}),
				h('button', {
					class: 'ne-icon-btn ne-icon-btn-danger',
					type: 'button',
					title: '删除这个版本',
					text: '✕',
					onClick: () => { void this.deleteRevision(revision.id, noteTitle); },
				}),
			),
			h('div', { class: 'ne-row-meta-row' }, this.renderRevisionExpiryBadge(revision)),
		);
	}

	private renderRevisionExpiryBadge(revision: RevisionInfo): HTMLElement {
		const policy = this.state.policy;
		if (!policy.revisionsEnabled) {
			return h('span', { class: 'ne-badge', text: '历史记录已关闭（不会自动整理）' });
		}

		if (revision.expiresAt <= Date.now()) {
			return h('span', { class: 'ne-badge ne-badge-danger', text: '已超出保留期 · 下次整理时删除' });
		}

		return h('span', {
			class: 'ne-badge',
			text: `约 ${daysLeft(revision.expiresAt)} 天后可能被整理（${formatDateTime(revision.expiresAt)}）`,
		});
	}

	private renderFooter(): void {
		const policy = this.state.policy;
		const parts: string[] = [];

		parts.push(policy.autoDeletionEnabled
			? `回收站：保留 ${policy.ttlDays} 天；超过保留期的条目会在 Joplin 启动时被永久删除，之后每 18 小时再清理一次`
			: '回收站：自动清理已关闭（不会自动删除）');

		parts.push(policy.revisionsEnabled
			? `历史：保留约 ${policy.revisionTtlDays} 天，每 10 分钟整理（旧版本会先合并再删除）`
			: '历史：已关闭');

		this.footerEl.textContent = parts.join('\n');
		this.footerEl.title = '以上为 Joplin 自身的清理策略，本插件只读取并在列表中标注';
	}
}
