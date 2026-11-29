import { DuplicateScan, ResourceItem, ResourcesState } from '../../shared/types';
import { daysLeft, formatBytes, formatDateTime } from '../../core/retention';
import { h } from '../render';
import { View, ViewContext, ViewMeta } from './registry';

const EMPTY_STATE: ResourcesState = {
	items: [],
	policy: { orphanTtlDays: 90 },
	stats: {
		count: 0,
		totalSize: 0,
		unusedCount: 0,
		unusedSize: 0,
		duplicateGroups: 0,
		duplicateItems: 0,
		duplicateWasted: 0,
	},
	duplicates: null,
	truncated: false,
};

type Filter = 'all' | 'unused' | 'used' | 'duplicates';

export class ResourcesView implements View {
	private ctx!: ViewContext;
	private state: ResourcesState = EMPTY_STATE;
	private meta: ViewMeta | null = null;
	private listEl!: HTMLElement;
	private statsEl!: HTMLElement;
	private footerEl!: HTMLElement;
	private searchInput!: HTMLInputElement;
	private filterSelect!: HTMLSelectElement;
	private scanButton!: HTMLButtonElement;
	private cleanupDuplicatesButton!: HTMLButtonElement;
	private search = '';
	private filter: Filter = 'all';
	private scanning = false;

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
			h('option', { value: 'duplicates', text: '重复' }),
		) as HTMLSelectElement;

		const refreshButton = h('button', {
			class: 'ne-icon-btn',
			type: 'button',
			title: '刷新',
			'aria-label': '刷新附件列表',
			text: '↻',
			onClick: () => { void this.reload(); },
		});

		this.scanButton = h('button', {
			class: 'ne-btn',
			type: 'button',
			title: '按内容哈希查找重复附件（只读取本地文件）',
			text: '查找重复',
			onClick: () => { void this.scanDuplicates(); },
		}) as HTMLButtonElement;

		this.cleanupDuplicatesButton = h('button', {
			class: 'ne-btn ne-btn-danger',
			type: 'button',
			title: '删除未被引用的重复附件（每组保留一个）',
			text: '清理重复',
			onClick: () => { void this.deleteDuplicateUnused(); },
		}) as HTMLButtonElement;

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
				h('div', { class: 'ne-toolbar ne-toolbar-secondary ne-wrap' },
					this.statsEl,
					this.scanButton,
					this.cleanupDuplicatesButton,
					cleanupButton,
				),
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

	private async scanDuplicates(): Promise<void> {
		if (this.scanning) return;
		this.scanning = true;
		this.scanButton.disabled = true;
		this.scanButton.textContent = '扫描中…';

		try {
			const scan = await this.ctx.request<DuplicateScan>('resources.scanDuplicates');
			this.footerEl.textContent = scan.groupCount > 0
				? `找到 ${scan.groupCount} 组重复（${scan.itemCount} 个文件，可释放 ${formatBytes(scan.wasted)}${scan.skipped ? `，${scan.skipped} 个文件无法校验` : ''}）`
				: `没有发现重复附件${scan.skipped ? `（${scan.skipped} 个文件无法校验）` : ''}`;
		} catch (error) {
			this.footerEl.textContent = `扫描失败：${error instanceof Error ? error.message : String(error)}`;
		} finally {
			this.scanning = false;
			this.scanButton.disabled = false;
			this.scanButton.textContent = '查找重复';
		}
	}

	private async deleteDuplicateUnused(): Promise<void> {
		try {
			const result = await this.ctx.request<{ deleted: number }>('resources.deleteDuplicateUnused');
			if (result?.deleted) await this.reload();
		} catch (error) {
			this.footerEl.textContent = `清理失败：${error instanceof Error ? error.message : String(error)}`;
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
			if (this.filter === 'duplicates' && item.duplicateCount < 2) return false;
			if (this.search && !`${item.title} ${item.mime}`.toLowerCase().includes(this.search)) return false;
			return true;
		});
	}

	private render(): void {
		const items = this.visibleItems();
		const fragment = document.createDocumentFragment();

		if (items.length === 0) {
			const message = this.state.stats.count === 0
				? '还没有附件'
				: (this.filter === 'duplicates' ? '还没有扫描到重复附件（点击「查找重复」）' : '没有匹配的附件');
			fragment.append(h('div', { class: 'ne-section-empty', text: message }));
		} else {
			for (const item of items) fragment.append(this.renderRow(item));
		}

		this.listEl.replaceChildren(fragment);
		this.renderStats(items.length);
		this.renderFooter();
		this.updateButtons();
	}

	private updateButtons(): void {
		const scan = this.state.duplicates;
		this.cleanupDuplicatesButton.disabled = !scan || scan.groupCount === 0;
		this.cleanupDuplicatesButton.textContent = scan && scan.groupCount > 0
			? `清理重复（${scan.groupCount}）`
			: '清理重复';
	}

	private renderRow(item: ResourceItem): HTMLElement {
		const badges: HTMLElement[] = [
			h('span', {
				class: `ne-badge${item.unused ? ' ne-badge-danger' : ''}`,
				text: item.unused ? '未引用' : `被 ${item.usedCount} 处引用`,
			}),
		];

		if (item.duplicateCount > 1) {
			badges.push(h('span', {
				class: 'ne-badge ne-badge-warn',
				title: '与其它附件内容完全相同（SHA-256 相同）',
				text: `重复 ×${item.duplicateCount}`,
			}));
		}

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

		const cleanup = this.cleanupText(item);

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
			h('div', { class: 'ne-row-meta-row' }, ...badges,
				h('span', { class: 'ne-row-meta', text: `${formatBytes(item.size)} · ${item.mime || '未知类型'} · ${formatDateTime(item.updatedTime)}` }),
			),
			h('div', { class: 'ne-row-meta-row' },
				h('span', {
					class: `ne-row-meta${item.unused ? ' ne-cleanup-warn' : ''}`,
					title: item.unused
						? 'Joplin 的清理计时从「最后一次被笔记引用」开始，该时间未通过 API 暴露，因此这里只是最早可能清理时间'
						: '仍被笔记引用的附件不会被 Joplin 自动清理',
					text: cleanup,
				}),
			),
			usedBy,
		);
	}

	private cleanupText(item: ResourceItem): string {
		if (!item.unused) return '自动清理：不会（仍被引用）';

		const ttl = this.state.policy.orphanTtlDays;
		if (!item.earliestCleanupAt) return `自动清理：未引用超过 ${ttl} 天后`;

		const left = daysLeft(item.earliestCleanupAt);
		const date = formatDateTime(item.earliestCleanupAt);
		if (left <= 0) return `自动清理：已超过 ${ttl} 天，可能随时清理`;
		return `自动清理：最早 ${date}（约 ${left} 天后）`;
	}

	private renderStats(visible: number): void {
		const stats = this.state.stats;
		const parts = [`${stats.count} 个附件 · 共 ${formatBytes(stats.totalSize)}`];

		if (stats.unusedCount > 0) {
			parts.push(`未引用 ${stats.unusedCount} 个 · ${formatBytes(stats.unusedSize)}`);
		}
		if (stats.duplicateGroups > 0) {
			parts.push(`重复 ${stats.duplicateGroups} 组 · 可释放 ${formatBytes(stats.duplicateWasted)}`);
		}
		if (visible !== stats.count) parts.push(`当前显示 ${visible} 个`);
		if (this.state.truncated) parts.push('仅显示前 2000 个');

		this.statsEl.textContent = parts.join(' · ');
	}

	private renderFooter(): void {
		const ttl = this.state.policy.orphanTtlDays;
		const scan = this.state.duplicates;
		const lines = [
			`未引用附件：Joplin 在启动时 + 每 4 小时检查，超过 ${ttl} 天未引用会被自动清理（计时从最后一次被引用开始）。`,
			'「查找重复」会读取并哈希本地附件文件（只读，不上传）；大文件（>128MB）会跳过校验。',
		];
		if (scan) {
			lines.push(`上次扫描：${formatDateTime(scan.scannedAt)} · ${scan.groupCount} 组重复 · 可释放 ${formatBytes(scan.wasted)}`);
		}
		this.footerEl.textContent = lines.join('\n');
	}
}
