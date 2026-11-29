import { OutlineHeading, OutlineState } from '../../shared/types';
import { h } from '../render';
import { View, ViewContext, ViewMeta } from './registry';

interface Node {
	heading: OutlineHeading;
	children: Node[];
	depth: number;
}

interface Row {
	heading: OutlineHeading;
	depth: number;
	hasChildren: boolean;
	collapsed: boolean;
}

const EMPTY_STATE: OutlineState = {
	noteId: null,
	noteTitle: '',
	inTrash: false,
	headings: [],
	maxLevel: 6,
	truncated: false,
	encrypted: false,
};

const LEVEL_CHOICES = [2, 3, 4, 5, 6];

export class OutlineView implements View {
	private ctx!: ViewContext;
	private root!: HTMLElement;
	private filterInput!: HTMLInputElement;
	private levelSelect!: HTMLSelectElement;
	private listEl!: HTMLElement;
	private emptyEl!: HTMLElement;
	private footerEl!: HTMLElement;
	private countEl!: HTMLElement;

	private state: OutlineState = EMPTY_STATE;
	private meta: ViewMeta | null = null;
	private filter = '';
	private levelChoice = 0;
	private collapsed = new Set<string>();
	private collapsedByNote: Record<string, string[]> = {};
	private collapsedLoaded = false;
	private lastNoteId: string | null = null;
	private saveTimer: number | null = null;
	private pollTimer: number | null = null;
	private pollAttempts = 0;

	attach(container: HTMLElement, ctx: ViewContext): void {
		this.ctx = ctx;

		this.filterInput = h('input', {
			class: 'ne-input ne-filter',
			type: 'search',
			placeholder: '过滤标题…',
			'aria-label': '过滤标题',
		}) as HTMLInputElement;

		this.levelSelect = h('select', { class: 'ne-select ne-level', 'aria-label': '标题层级' }) as HTMLSelectElement;

		this.countEl = h('span', { class: 'ne-count' });
		this.listEl = h('div', { class: 'ne-list', role: 'tree', 'aria-label': '笔记大纲' });
		this.emptyEl = h('div', { class: 'ne-empty' });
		this.footerEl = h('div', { class: 'ne-footer ne-hidden' });

		const collapseAllButton = h('button', {
			class: 'ne-icon-btn',
			type: 'button',
			title: '折叠 / 展开全部',
			'aria-label': '折叠或展开全部标题',
			text: '⊟',
			onClick: () => this.toggleCollapseAll(),
		});

		const refreshButton = h('button', {
			class: 'ne-icon-btn',
			type: 'button',
			title: '刷新',
			'aria-label': '刷新大纲',
			text: '↻',
			onClick: () => { void this.refreshNow(); },
		});

		const toolbar = h('div', { class: 'ne-toolbar' },
			this.filterInput,
			this.levelSelect,
			refreshButton,
			collapseAllButton,
		);

		const metaRow = h('div', { class: 'ne-toolbar ne-toolbar-secondary' }, this.countEl);

		this.root = h('div', { class: 'ne-view ne-outline' }, toolbar, metaRow, this.listEl, this.emptyEl, this.footerEl);
		container.append(this.root);

		this.filterInput.addEventListener('input', () => {
			this.filter = this.filterInput.value.trim().toLowerCase();
			this.renderList();
		});

		this.levelSelect.addEventListener('change', () => {
			this.levelChoice = Number(this.levelSelect.value) || 0;
			this.renderList();
		});

		this.listEl.addEventListener('keydown', event => this.onKeyDown(event));
	}

	destroy(): void {
		if (this.pollTimer !== null) window.clearTimeout(this.pollTimer);
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.pollTimer = null;
		this.saveTimer = null;
	}

	update(state: unknown, meta: ViewMeta): void {
		this.state = (state as OutlineState) ?? EMPTY_STATE;
		this.meta = meta;

		if (!this.collapsedLoaded) {
			this.collapsedByNote = { ...(meta.settings.ui.tocCollapsed ?? {}) };
			this.collapsedLoaded = true;
		}

		if (this.state.noteId !== this.lastNoteId) {
			this.lastNoteId = this.state.noteId;
			const stored = this.state.noteId ? this.collapsedByNote[this.state.noteId] ?? [] : [];
			this.collapsed = new Set(stored);
			this.listEl.scrollTop = 0;
		}

		this.rebuildLevelOptions();
		this.renderList();
		this.schedulePollIfNeeded();
	}

	setActive(active: boolean): void {
		if (active) this.filterInput.blur();
	}

	/**
	 * While no note is known (startup race, missed selection event), poll the
	 * backend a limited number of times until a note appears.
	 */
	private schedulePollIfNeeded(): void {
		if (this.state.noteId) {
			this.pollAttempts = 0;
			return;
		}
		if (this.pollTimer !== null || this.pollAttempts >= 20) return;

		this.pollTimer = window.setTimeout(() => {
			this.pollTimer = null;
			this.pollAttempts++;
			void this.pollState();
		}, 1500);
	}

	private async pollState(): Promise<void> {
		if (!this.meta) return;

		try {
			const state = await this.ctx.request<OutlineState>('outline.get');
			if (state) {
				this.update(state, this.meta);
				return;
			}
		} catch (error) {
			console.warn('[NotesExplorer] outline poll failed', error);
		}

		this.schedulePollIfNeeded();
	}

	private async refreshNow(): Promise<void> {
		this.pollAttempts = 0;
		await this.pollState();
	}

	private get maxLevel(): number {
		return Math.max(1, Math.min(6, this.meta?.settings.toc.maxLevel ?? 6));
	}

	private rebuildLevelOptions(): void {
		const max = this.maxLevel;
		const choices = LEVEL_CHOICES.filter(level => level < max).concat([max]);
		const current = this.levelChoice && this.levelChoice <= max ? this.levelChoice : max;

		const options = choices.map(level => h('option', {
			value: String(level),
			text: level >= max ? '全部' : `H1–H${level}`,
		}));
		this.levelSelect.replaceChildren(...options);
		this.levelSelect.value = String(current);
		this.levelChoice = current;
	}

	private effectiveLimit(): number {
		const max = this.maxLevel;
		return Math.min(max, this.levelChoice || max);
	}

	private buildForest(headings: OutlineHeading[]): Node[] {
		const roots: Node[] = [];
		const stack: Node[] = [];

		for (const heading of headings) {
			const node: Node = { heading, children: [], depth: 0 };
			while (stack.length > 0 && stack[stack.length - 1].heading.level >= heading.level) stack.pop();
			if (stack.length > 0) {
				const parent = stack[stack.length - 1];
				node.depth = parent.depth + 1;
				parent.children.push(node);
			} else {
				roots.push(node);
			}
			stack.push(node);
		}

		return roots;
	}

	private matches(node: Node, query: string): boolean {
		if (!query) return true;
		const haystack = `${node.heading.text}\n${node.heading.rawText}`.toLowerCase();
		if (haystack.includes(query)) return true;
		return node.children.some(child => this.matches(child, query));
	}

	private flatten(nodes: Node[], query: string, output: Row[]): void {
		for (const node of nodes) {
			if (!this.matches(node, query)) continue;

			const hasChildren = node.children.length > 0;
			// While filtering, everything is expanded so that matches are visible.
			const collapsed = hasChildren && !query && this.collapsed.has(node.heading.slug);

			output.push({ heading: node.heading, depth: node.depth, hasChildren, collapsed });

			if (hasChildren && !collapsed) this.flatten(node.children, query, output);
		}
	}

	private renderList(): void {
		const listScrollTop = this.listEl.scrollTop;

		const limit = this.effectiveLimit();
		const headings = this.state.headings.filter(heading => heading.level <= limit);
		const forest = this.buildForest(headings);
		const rows: Row[] = [];
		this.flatten(forest, this.filter, rows);

		if (!this.state.noteId) {
			this.listEl.replaceChildren();
			this.updateEmptyState(0);
			return;
		}

		const fragment = document.createDocumentFragment();
		for (const row of rows) fragment.append(this.renderRow(row));

		this.listEl.replaceChildren(fragment);
		this.listEl.scrollTop = listScrollTop;
		this.updateEmptyState(rows.length);
	}

	private renderRow(row: Row): HTMLElement {
		const chevron = h('span', {
			class: `ne-chevron${row.hasChildren ? '' : ' ne-chevron-empty'}`,
			text: row.hasChildren ? (row.collapsed ? '▸' : '▾') : '',
			'aria-hidden': 'true',
		});

		const button = h('button', {
			class: 'ne-row',
			type: 'button',
			role: 'treeitem',
			'aria-expanded': row.hasChildren ? String(!row.collapsed) : undefined,
			title: `第 ${row.heading.line + 1} 行`,
			style: { paddingLeft: `${6 + row.depth * 14}px` },
			dataset: { slug: row.heading.slug, line: String(row.heading.line) },
		},
			chevron,
			h('span', { class: 'ne-row-text', text: row.heading.text || '（空标题）' }),
			row.heading.deduped ? h('span', { class: 'ne-badge', text: '重复' }) : null,
		);

		button.addEventListener('click', event => {
			const target = event.target as HTMLElement;
			if (row.hasChildren && target.closest('.ne-chevron')) {
				this.toggleNode(row.heading.slug);
				return;
			}
			void this.jump(row.heading);
		});

		return button;
	}

	private updateEmptyState(visibleRows: number): void {
		const hideEmpty = this.meta?.settings.toc.hideEmpty ?? false;

		let message = '';
		if (!this.state.noteId) {
			message = '未选择笔记';
		} else if (this.state.encrypted) {
			message = '该笔记已加密，无法解析大纲';
		} else if (this.state.headings.length === 0) {
			message = hideEmpty ? '' : '此笔记没有标题（使用 # 创建标题）';
		} else if (visibleRows === 0) {
			message = '没有匹配的标题';
		}

		this.emptyEl.textContent = message;
		this.emptyEl.classList.toggle('ne-hidden', !message);

		const hasRows = visibleRows > 0;
		this.listEl.classList.toggle('ne-hidden', !hasRows);

		const total = this.state.headings.length;
		const limited = this.effectiveLimit() < this.maxLevel || this.filter.length > 0;
		const prefix = this.state.inTrash ? '回收站 · ' : '';
		this.countEl.textContent = total === 0 ? (this.state.inTrash ? '回收站中的笔记' : '') : `${prefix}${limited ? `${visibleRows} / ${total} 个标题` : `${total} 个标题`}`;

		this.footerEl.textContent = this.state.truncated ? '标题数量过多，仅解析前 2000 个' : '';
		this.footerEl.classList.toggle('ne-hidden', !this.state.truncated);
	}

	private toggleNode(slug: string): void {
		if (this.collapsed.has(slug)) this.collapsed.delete(slug);
		else this.collapsed.add(slug);
		this.persistCollapsed();
		this.renderList();
	}

	private toggleCollapseAll(): void {
		const limit = this.effectiveLimit();
		const forest = this.buildForest(this.state.headings.filter(heading => heading.level <= limit));
		const withChildren: string[] = [];
		const walk = (nodes: Node[]): void => {
			for (const node of nodes) {
				if (node.children.length > 0) withChildren.push(node.heading.slug);
				walk(node.children);
			}
		};
		walk(forest);

		const allCollapsed = withChildren.length > 0 && withChildren.every(slug => this.collapsed.has(slug));
		this.collapsed = allCollapsed ? new Set() : new Set(withChildren);
		this.persistCollapsed();
		this.renderList();
	}

	private persistCollapsed(): void {
		if (!this.state.noteId) return;
		this.collapsedByNote[this.state.noteId] = Array.from(this.collapsed);

		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			this.ctx.saveUiState('ui.toc.collapsed', this.collapsedByNote);
		}, 400);
	}

	private async jump(heading: OutlineHeading): Promise<void> {
		try {
			await this.ctx.request('outline.jump', { slug: heading.slug, line: heading.line });
			this.footerEl.textContent = '';
			this.footerEl.classList.add('ne-hidden');
		} catch (error) {
			this.footerEl.textContent = `跳转失败：${error instanceof Error ? error.message : String(error)}`;
			this.footerEl.classList.remove('ne-hidden');
		}
	}

	private onKeyDown(event: KeyboardEvent): void {
		const rows = Array.from(this.listEl.querySelectorAll<HTMLButtonElement>('.ne-row'));
		if (rows.length === 0) return;

		const currentIndex = rows.indexOf(document.activeElement as HTMLButtonElement);

		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			const delta = event.key === 'ArrowDown' ? 1 : -1;
			const nextIndex = currentIndex < 0
				? (delta > 0 ? 0 : rows.length - 1)
				: Math.min(rows.length - 1, Math.max(0, currentIndex + delta));
			rows[nextIndex].focus();
			event.preventDefault();
			return;
		}

		if (currentIndex < 0) return;
		const row = rows[currentIndex];
		const slug = row.dataset.slug ?? '';

		if (event.key === 'ArrowRight' && row.getAttribute('aria-expanded') === 'false') {
			this.toggleNode(slug);
			event.preventDefault();
		} else if (event.key === 'ArrowLeft' && row.getAttribute('aria-expanded') === 'true') {
			this.toggleNode(slug);
			event.preventDefault();
		}
	}
}
