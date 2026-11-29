import { TrashState } from '../../shared/types';
import { DAY_MS, daysLeft, formatDateTime } from '../../core/retention';
import { h } from '../render';
import { View, ViewContext, ViewMeta } from './registry';

const EMPTY_STATE: TrashState = {
	notes: [],
	policy: { autoDeletionEnabled: true, ttlDays: 90, revisionsEnabled: true, revisionTtlDays: 90 },
	revisionsNoteId: null,
	revisionsNoteTitle: '',
	revisions: [],
};

export class TrashView implements View {
	private ctx!: ViewContext;
	private state: TrashState = EMPTY_STATE;
	private meta: ViewMeta | null = null;
	private listEl!: HTMLElement;
	private emptyEl!: HTMLElement;
	private footerEl!: HTMLElement;
	private statsEl!: HTMLElement;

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
				this.listEl,
				this.emptyEl,
				this.footerEl,
			),
		);
	}

	update(state: unknown, meta: ViewMeta): void {
		this.state = (state as TrashState) ?? EMPTY_STATE;
		this.meta = meta;
		this.render();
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

	private async restore(noteId: string): Promise<void> {
		try {
			await this.ctx.request('trash.restore', { noteId });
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

	private async restoreRevision(noteId: string, reverseIndex: number): Promise<void> {
		try {
			await this.ctx.request('trash.restoreRevision', { noteId, reverseIndex });
			await this.reload();
		} catch (error) {
			this.footerEl.textContent = `恢复历史失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async deleteRevision(revisionId: string): Promise<void> {
		try {
			await this.ctx.request('trash.deleteRevision', { revisionId });
			await this.reload();
		} catch (error) {
			this.footerEl.textContent = `删除历史失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async deleteHistory(noteId: string): Promise<void> {
		try {
			await this.ctx.request('trash.deleteHistory', { noteId });
			await this.reload();
		} catch (error) {
			this.footerEl.textContent = `删除历史失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private render(): void {
		const state = this.state;
		const fragment = document.createDocumentFragment();

		fragment.append(this.renderSection(
			`回收站`,
			state.notes.length,
			state.notes.map(note => this.renderTrashRow(note)),
			'回收站是空的',
		));

		if (state.revisionsNoteId) {
			const headerExtra = h('button', {
				class: 'ne-icon-btn',
				type: 'button',
				title: '删除当前笔记的全部历史',
				text: '🗑',
				onClick: () => { void this.deleteHistory(state.revisionsNoteId as string); },
			});

			fragment.append(this.renderSection(
				`历史 · ${state.revisionsNoteTitle}`,
				state.revisions.length,
				state.revisions.map((revision, index) => this.renderRevisionRow(revision, index, state.revisionsNoteId as string)),
				'当前笔记还没有历史版本',
				headerExtra,
			));
		}

		this.listEl.replaceChildren(fragment);

		this.statsEl.textContent = state.notes.length > 0 ? `${state.notes.length} 篇在回收站` : '';
		this.emptyEl.textContent = state.notes.length === 0 && state.revisions.length === 0 ? '' : '';
		this.emptyEl.classList.add('ne-hidden');

		this.renderFooter();
	}

	private renderSection(title: string, count: number, rows: HTMLElement[], emptyHint: string, extra?: HTMLElement): HTMLElement {
		return h('section', { class: 'ne-section' },
			h('div', { class: 'ne-section-header ne-section-header-static' },
				h('span', { class: 'ne-section-title', text: title }),
				h('span', { class: 'ne-count', text: String(count) }),
				extra ?? null,
			),
			h('div', { class: 'ne-section-body' }, rows.length > 0 ? rows : h('div', { class: 'ne-section-empty', text: emptyHint })),
		);
	}

	private renderTrashRow(note: TrashState['notes'][number]): HTMLElement {
		const left = daysLeft(note.purgeAt);
		const purgeText = note.purgeAt === null
			? '不会自动删除'
			: note.expired
				? '已过期 · 下次清理时删除'
				: `约 ${left} 天后自动删除（${formatDateTime(note.purgeAt)}）`;

		const badge = h('span', {
			class: `ne-badge${note.expired ? ' ne-badge-danger' : ''}`,
			text: purgeText,
		});

		const restoreButton = h('button', {
			class: 'ne-icon-btn',
			type: 'button',
			title: '恢复笔记',
			text: '↩',
			onClick: () => { void this.restore(note.id); },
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
				h('span', { class: 'ne-row-title', text: note.title || '(无标题)' }),
				restoreButton,
				deleteButton,
			),
			h('div', { class: 'ne-row-meta-row' },
				h('span', { class: 'ne-row-meta', text: `${note.folderTitle} · 删除于 ${formatDateTime(note.deletedTime)}` }),
			),
			h('div', { class: 'ne-row-meta-row' }, badge),
		);
	}

	private renderRevisionRow(revision: TrashState['revisions'][number], index: number, noteId: string): HTMLElement {
		const policy = this.state.policy;
		const expiresIn = policy.revisionsEnabled ? Math.max(0, Math.ceil((revision.expiresAt - Date.now()) / DAY_MS)) : null;

		return h('div', { class: 'ne-row ne-row-block' },
			h('div', { class: 'ne-row-title-row' },
				h('span', { class: 'ne-row-title', text: formatDateTime(revision.updatedTime) }),
				h('button', {
					class: 'ne-icon-btn',
					type: 'button',
					title: '恢复这个版本',
					text: '↩',
					onClick: () => { void this.restoreRevision(noteId, index); },
				}),
				h('button', {
					class: 'ne-icon-btn ne-icon-btn-danger',
					type: 'button',
					title: '删除这个版本',
					text: '✕',
					onClick: () => { void this.deleteRevision(revision.id); },
				}),
			),
			h('div', { class: 'ne-row-meta-row' },
				h('span', {
					class: 'ne-row-meta',
					text: policy.revisionsEnabled
						? (expiresIn === null ? '' : (expiresIn > 0 ? `约 ${expiresIn} 天后可能被整理掉` : '已超出保留期，将被整理'))
						: '历史记录已关闭（不再产生新版本）',
				}),
			),
		);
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
