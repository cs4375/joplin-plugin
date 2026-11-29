import { ResourceItem, ResourcesState } from '../../shared/types';
import { formatBytes, formatDateTime } from '../../core/retention';
import { h } from '../render';
import { View, ViewContext, ViewMeta } from './registry';

const EMPTY_STATE: ResourcesState = {
	items: [],
	policy: { orphanTtlDays: 90 },
	stats: { count: 0, totalSize: 0, unusedCount: 0, unusedSize: 0 },
	truncated: false,
};

type Filter = 'all' | 'unused' | 'used';

export class ResourcesView implements View {
	private ctx!: ViewContext;
	private state: ResourcesState = EMPTY_STATE;
	private meta: ViewMeta | null = null;
	private listEl!: HTMLElement;
	private statsEl!: HTMLElement;
	private footerEl!: HTMLElement;
	private searchInput!: HTMLInputElement;
	private filterSelect!: HTMLSelectElement;
	private search = '';
	private filter: Filter = 'all';

	attach(container: HTMLElement, ctx: ViewContext): void {
		this.ctx = ctx;

		this.searchInput = h('input', {
			class: 'ne-input ne-filter',
			type: 'search',
			placeholder: '过滤附件…',
			'aria-label': '过滤附件',
		}) as HTMLInputElement;

		this.filterSelect = h('select', { class: 'ne-select ne-select-small', 'aria-label': '附件筛选' },
			h('option', { value: 'all', text: '全部' }),
			h('option', { value: 'unused', text: '未引用' }),
			h('option', { value: 'used', text: '已引用' }),
		) as HTMLSelectElement;

		const refreshButton = h('button', {
			class: 'ne-icon-btn',
			type: 'button',
			title: '刷新',
			'aria-label': '刷新附件列表',
			text: '↻',
			onClick: () => { void this.reload(); },
		});

		const cleanupButton = h('button', {
			class: 'ne-btn ne-btn-danger',
			type: 'button',
			title: '删除所有未引用的附件',
			text: '清理未引用',
			onClick: () => { void this.deleteUnused(); },
		});

		this.statsEl = h('span', { class: 'ne-count' });
		this.listEl = h('div', { class: 'ne-list' });
		this.footerEl = h('div', { class: 'ne-footer ne-policy' });

		container.append(
			h('div', { class: 'ne-view ne-resources' },
				h('div', { class: 'ne-toolbar' }, this.searchInput, this.filterSelect, refreshButton),
				h('div', { class: 'ne-toolbar ne-toolbar-secondary' }, this.statsEl, cleanupButton),
				this.listEl,
				this.footerEl,
			),
		);

		this.searchInput.addEventListener('input', () => {
			this.search = this.searchInput.value.trim().toLowerCase();
			this.render();
		});

		this.filterSelect.addEventListener('change', () => {
			this.filter = this.filterSelect.value as Filter;
			this.render();
		});
	}

	update(state: unknown, meta: ViewMeta): void {
		this.state = (state as ResourcesState) ?? EMPTY_STATE;
		this.meta = meta;
		this.render();
	}

	private async reload(): Promise<void> {
		try {
			const state = await this.ctx.request<ResourcesState>('resources.get', { force: true });
			this.state = state;
			this.render();
		} catch (error) {
			this.footerEl.textContent = `刷新失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async deleteUnused(): Promise<void> {
		try {
			const result = await this.ctx.request<{ deleted: number }>('resources.deleteUnused');
			if (result?.deleted) await this.reload();
		} catch (error) {
			this.footerEl.textContent = `清理失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async deleteItem(item: ResourceItem): Promise<void> {
		try {
			await this.ctx.request('resources.delete', { resourceId: item.id });
			await this.reload();
		} catch (error) {
			this.footerEl.textContent = `删除失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async openNote(noteId: string): Promise<void> {
		try {
			await this.ctx.request('resources.openNote', { noteId });
		} catch (error) {
			this.footerEl.textContent = `打开失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private visibleItems(): ResourceItem[] {
		return this.state.items.filter(item => {
			if (this.filter === 'unused' && !item.unused) return false;
			if (this.filter === 'used' && item.unused) return false;
			if (this.search && !`${item.title} ${item.mime}`.toLowerCase().includes(this.search)) return false;
			return true;
		});
	}

	private render(): void {
		const items = this.visibleItems();
		const fragment = document.createDocumentFragment();

		if (items.length === 0) {
			const message = this.state.stats.count === 0 ? '还没有附件' : '没有匹配的附件';
			fragment.append(h('div', { class: 'ne-section-empty', text: message }));
		} else {
			for (const item of items) fragment.append(this.renderRow(item));
		}

		this.listEl.replaceChildren(fragment);
		this.renderStats(items.length);
		this.renderFooter();
	}

	private renderRow(item: ResourceItem): HTMLElement {
		const badge = h('span', {
			class: `ne-badge${item.unused ? ' ne-badge-danger' : ''}`,
			text: item.unused ? '未引用' : `被 ${item.usedCount} 处引用`,
		});

		const usedBy = item.usedBy.length > 0
			? h('div', { class: 'ne-row-meta-row ne-wrap' },
				...item.usedBy.map(note => h('button', {
					class: 'ne-link-btn',
					type: 'button',
					title: `打开「${note.title}」`,
					text: note.title,
					onClick: () => { void this.openNote(note.id); },
				})),
			)
			: null;

		return h('div', { class: 'ne-row ne-row-block' },
			h('div', { class: 'ne-row-title-row' },
				h('span', { class: 'ne-row-title', text: item.title || '(未命名附件)' }),
				h('button', {
					class: 'ne-icon-btn ne-icon-btn-danger',
					type: 'button',
					title: '删除附件',
					text: '✕',
					onClick: () => { void this.deleteItem(item); },
				}),
			),
			h('div', { class: 'ne-row-meta-row' }, badge,
				h('span', { class: 'ne-row-meta', text: `${formatBytes(item.size)} · ${item.mime || '未知类型'} · ${formatDateTime(item.updatedTime)}` }),
			),
			usedBy,
		);
	}

	private renderStats(visible: number): void {
		const stats = this.state.stats;
		const parts = [
			`${stats.count} 个附件 · 共 ${formatBytes(stats.totalSize)}`,
		];
		if (stats.unusedCount > 0) {
			parts.push(`未引用 ${stats.unusedCount} 个 · ${formatBytes(stats.unusedSize)}`);
		}
		if (visible !== stats.count) parts.push(`当前显示 ${visible} 个`);
		if (this.state.truncated) parts.push('仅显示前 2000 个');
		this.statsEl.textContent = parts.join(' · ');
	}

	private renderFooter(): void {
		const ttl = this.state.policy.orphanTtlDays;
		this.footerEl.textContent = `未引用附件通常会在 ${ttl} 天后被 Joplin 自动清理（启动时 + 每 4 小时检查一次）。判断依据为链接索引，删除前请确认。`;
	}
}
