import { BacklinkRef, BacklinksState, IndexStatus, MentionRef, OutgoingLink, UnresolvedLink } from '../../shared/types';
import { h } from '../render';
import { View, ViewContext, ViewMeta } from './registry';

const EMPTY_STATE: BacklinksState = {
	noteId: null,
	noteTitle: '',
	inTrash: false,
	noteFolderPath: '',
	backlinks: [],
	backlinksTruncated: false,
	outgoing: [],
	unresolved: [],
	mentions: [],
	mentionsTruncated: false,
	stats: { notes: 0, links: 0, unresolved: 0, state: 'idle', indexed: 0, lastBuiltAt: 0 },
};

type SectionId = 'backlinks' | 'mentions' | 'outgoing' | 'unresolved';

export class BacklinksView implements View {
	private ctx!: ViewContext;
	private filterInput!: HTMLInputElement;
	private listEl!: HTMLElement;
	private emptyEl!: HTMLElement;
	private footerEl!: HTMLElement;
	private rebuildButton!: HTMLButtonElement;
	private countEl!: HTMLElement;

	private state: BacklinksState = EMPTY_STATE;
	private meta: ViewMeta | null = null;
	private filter = '';
	private collapsed = new Set<SectionId>(['mentions']);

	attach(container: HTMLElement, ctx: ViewContext): void {
		this.ctx = ctx;

		this.filterInput = h('input', {
			class: 'ne-input ne-filter',
			type: 'search',
			placeholder: '过滤引用…',
			'aria-label': '过滤反链',
		}) as HTMLInputElement;

		this.rebuildButton = h('button', {
			class: 'ne-icon-btn',
			type: 'button',
			title: '重建链接索引',
			'aria-label': '重建链接索引',
			text: '↻',
			onClick: () => { void this.rebuild(); },
		}) as HTMLButtonElement;

		this.countEl = h('span', { class: 'ne-count' });
		this.listEl = h('div', { class: 'ne-list ne-bl-list' });
		this.emptyEl = h('div', { class: 'ne-empty' });
		this.footerEl = h('div', { class: 'ne-footer ne-index-status' });

		const toolbar = h('div', { class: 'ne-toolbar' }, this.filterInput, this.rebuildButton);
		const metaRow = h('div', { class: 'ne-toolbar ne-toolbar-secondary' }, this.countEl);

		container.append(
			h('div', { class: 'ne-view ne-backlinks' }, toolbar, metaRow, this.listEl, this.emptyEl, this.footerEl),
		);

		this.filterInput.addEventListener('input', () => {
			this.filter = this.filterInput.value.trim().toLowerCase();
			this.renderList();
		});
	}

	update(state: unknown, meta: ViewMeta): void {
		this.state = (state as BacklinksState) ?? EMPTY_STATE;
		this.meta = meta;
		this.renderList();
	}

	private async rebuild(): Promise<void> {
		this.rebuildButton.disabled = true;
		try {
			await this.ctx.request('index.rebuild');
		} catch (error) {
			this.footerEl.textContent = `重建失败：${error instanceof Error ? error.message : String(error)}`;
			this.footerEl.classList.remove('ne-hidden');
		} finally {
			this.rebuildButton.disabled = false;
		}
	}

	private matches(text: string): boolean {
		return !this.filter || text.toLowerCase().includes(this.filter);
	}

	private renderList(): void {
		const scrollTop = this.listEl.scrollTop;
		const state = this.state;

		const backlinks = state.backlinks.filter(ref => this.matches(`${ref.sourceTitle} ${ref.snippet} ${ref.label}`));
		const mentions = state.mentions.filter(ref => this.matches(`${ref.sourceTitle} ${ref.snippet} ${ref.matchedText}`));
		const outgoing = state.outgoing.filter(link => this.matches(link.title));
		const unresolved = state.unresolved.filter(link => this.matches(`${link.label} ${link.targetId}`));

		const fragment = document.createDocumentFragment();

		if (state.noteId) {
			fragment.append(this.renderSection(
				'backlinks', '引用方', backlinks.length,
				backlinks.map(ref => this.renderBacklink(ref)),
				state.backlinks.length === 0 ? '没有笔记链接到此处。使用 [标题](:/笔记ID) 建立链接。' : '没有匹配的引用',
			));

			fragment.append(this.renderSection(
				'mentions', '未链接提及', mentions.length,
				mentions.map(ref => this.renderMention(ref)),
				state.mentions.length === 0 ? '正文中没有出现此笔记的标题' : '没有匹配的提及',
			));

			fragment.append(this.renderSection(
				'outgoing', '出链', outgoing.length,
				outgoing.map(link => this.renderOutgoing(link)),
				state.outgoing.length === 0 ? '此笔记没有指向其它笔记的链接' : '没有匹配的出链',
			));

			if (state.unresolved.length > 0) {
				fragment.append(this.renderSection(
					'unresolved', '未解析', unresolved.length,
					unresolved.map(link => this.renderUnresolved(link)),
					'',
				));
			}
		}

		this.listEl.replaceChildren(fragment);
		this.listEl.scrollTop = scrollTop;

		this.renderEmptyState();
		this.renderCount();
		this.renderFooter();
	}

	private renderSection(id: SectionId, title: string, count: number, rows: HTMLElement[], emptyHint: string): HTMLElement {
		const collapsed = this.collapsed.has(id);

		const header = h('button', {
			class: 'ne-section-header',
			type: 'button',
			'aria-expanded': String(!collapsed),
			onClick: () => {
				if (collapsed) this.collapsed.delete(id);
				else this.collapsed.add(id);
				this.renderList();
			},
		},
			h('span', { class: 'ne-chevron', text: collapsed ? '▸' : '▾', 'aria-hidden': 'true' }),
			h('span', { class: 'ne-section-title', text: title }),
			h('span', { class: 'ne-count', text: String(count) }),
		);

		const body = h('div', { class: `ne-section-body${collapsed ? ' ne-hidden' : ''}` },
			rows.length > 0 ? rows : h('div', { class: 'ne-section-empty', text: emptyHint }),
		);

		return h('section', { class: 'ne-section', dataset: { section: id } }, header, body);
	}

	private renderBacklink(ref: BacklinkRef): HTMLElement {
		const button = h('button', {
			class: 'ne-row ne-row-block',
			type: 'button',
			title: '打开来源笔记并定位',
			dataset: { kind: 'backlink' },
		},
			h('span', { class: 'ne-row-title', text: ref.sourceTitle }),
			h('span', { class: 'ne-row-context', text: ref.snippet || ref.label || '(无上下文)' }),
			h('span', { class: 'ne-row-meta', text: [ref.sourceFolderPath, `第 ${ref.line + 1} 行`].filter(Boolean).join(' · ') }),
		);

		button.addEventListener('click', () => { void this.jumpTo(ref.sourceId, ref.lineText); });
		return button;
	}

	private renderMention(ref: MentionRef): HTMLElement {
		const button = h('button', {
			class: 'ne-row ne-row-block',
			type: 'button',
			title: '打开来源笔记并定位',
			dataset: { kind: 'mention' },
		},
			h('span', { class: 'ne-row-title', text: ref.sourceTitle }),
			h('span', { class: 'ne-row-context', text: ref.snippet || ref.matchedText }),
			h('span', {
				class: 'ne-row-meta',
				text: [`提及「${ref.matchedText}」`, ref.sourceFolderPath, `第 ${ref.line + 1} 行`].filter(Boolean).join(' · '),
			}),
		);

		button.addEventListener('click', () => { void this.jumpTo(ref.sourceId, ref.lineText); });
		return button;
	}

	private renderOutgoing(link: OutgoingLink): HTMLElement {
		const button = h('button', {
			class: 'ne-row ne-row-block',
			type: 'button',
			title: '打开链接目标',
			dataset: { kind: 'outgoing' },
		},
			h('span', { class: 'ne-row-title', text: link.title }),
			h('span', { class: 'ne-row-meta', text: link.count > 1 ? `引用 ${link.count} 次` : '链接' }),
		);

		button.addEventListener('click', () => { void this.open(link.targetId); });
		return button;
	}

	private renderUnresolved(link: UnresolvedLink): HTMLElement {
		return h('div', { class: 'ne-row ne-row-block ne-row-muted', dataset: { kind: 'unresolved' } },
			h('span', { class: 'ne-row-title', text: link.label || link.targetId.slice(0, 12) }),
			h('span', { class: 'ne-row-meta', text: '目标不存在（可能是资源或已删除的笔记）' }),
		);
	}

	private async jumpTo(sourceId: string, lineText: string): Promise<void> {
		try {
			await this.ctx.request('backlinks.jump', { sourceId, lineText });
		} catch (error) {
			this.showFooterError(error);
		}
	}

	private async open(noteId: string): Promise<void> {
		try {
			await this.ctx.request('backlinks.open', { noteId });
		} catch (error) {
			this.showFooterError(error);
		}
	}

	private showFooterError(error: unknown): void {
		this.footerEl.textContent = `操作失败：${error instanceof Error ? error.message : String(error)}`;
		this.footerEl.classList.remove('ne-hidden');
	}

	private renderEmptyState(): void {
		const state = this.state;
		const status = this.indexStatus();

		let message = '';
		if (!state.noteId) message = '未选择笔记';
		else if (state.inTrash) message = '该笔记在回收站，未参与链接索引（恢复后重新索引即可）';
		else if (status?.state === 'indexing' && state.backlinks.length === 0 && state.outgoing.length === 0) {
			message = `正在建立链接索引…（已处理 ${status.indexed} 篇）`;
		} else if (status?.state === 'error') {
			message = `索引失败：${status.error ?? '未知错误'}`;
		} else if (state.backlinks.length === 0 && state.outgoing.length === 0) {
			message = '此笔记没有链接关系';
		}

		this.emptyEl.textContent = message;
		this.emptyEl.classList.toggle('ne-hidden', !message);
		this.listEl.classList.toggle('ne-hidden', !!message);
	}

	private renderCount(): void {
		const state = this.state;
		if (!state.noteId) {
			this.countEl.textContent = '';
			return;
		}
		const parts = [
			`入链 ${state.backlinks.length}`,
			`提及 ${state.mentions.length}`,
			`出链 ${state.outgoing.length}`,
		];
		if (state.backlinksTruncated) parts.push('仅显示前 500 条入链');
		this.countEl.textContent = parts.join(' · ');
	}

	private renderFooter(): void {
		this.footerEl.classList.remove('ne-hidden');

		const status = this.indexStatus();
		if (!status) {
			this.footerEl.textContent = '索引尚未建立';
			return;
		}

		if (status.state === 'indexing') {
			this.footerEl.textContent = `索引中… 已处理 ${status.indexed} 篇`;
			return;
		}

		if (status.state === 'error') {
			this.footerEl.textContent = `索引失败：${status.error ?? '未知错误'}`;
			return;
		}

		const built = status.lastBuiltAt ? new Date(status.lastBuiltAt).toLocaleTimeString() : '—';
		this.footerEl.textContent = `索引：${status.notes} 篇笔记 · ${status.links} 条链接 · ${status.unresolved} 个未解析 · ${built}`;
	}

	private indexStatus(): IndexStatus | null {
		return this.meta?.indexStatus ?? null;
	}
}
