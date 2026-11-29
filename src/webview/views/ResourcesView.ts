import { DuplicateGroup, DuplicateItem, DuplicateScan, RelinkReport, ResourceItem, ResourcesState } from '../../shared/types';
import { daysLeft, formatBytes, formatDateTime } from '../../core/retention';
import { ResourceSort, sortResourceItems } from '../../core/resourceSort';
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
	lastRelink: null,
	truncated: false,
};

type Filter = 'all' | 'unused' | 'used' | 'trash' | 'duplicates';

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
	private sort: ResourceSort = 'cleanup-asc';
	private scanning = false;
	private sectionCollapsed = new Set<string>();
	private collapsedGroups = new Set<string>();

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
			h('option', { value: 'trash', text: '回收站引用' }),
			h('option', { value: 'duplicates', text: '重复' }),
		) as HTMLSelectElement;

		const sortSelect = h('select', {
			class: 'ne-select ne-select-small',
			'aria-label': '附件排序',
			title: '默认最快清理优先，把最接近自动清理的附件放在最前',
		},
			h('option', { value: 'cleanup-asc', text: '最快清理优先' }),
			h('option', { value: 'cleanup-desc', text: '最晚清理优先' }),
			h('option', { value: 'risk', text: '清理风险优先' }),
			h('option', { value: 'size-desc', text: '体积最大优先' }),
			h('option', { value: 'size-asc', text: '体积最小优先' }),
			h('option', { value: 'updated-desc', text: '最近更新优先' }),
			h('option', { value: 'updated-asc', text: '最早更新优先' }),
			h('option', { value: 'duplicates', text: '重复最多优先' }),
			h('option', { value: 'title', text: '标题 A→Z' }),
		) as HTMLSelectElement;
		sortSelect.value = this.sort;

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
			title: '按磁盘文件内容（SHA-256）查找重复附件',
			text: '查找重复',
			onClick: () => { void this.scanDuplicates(); },
		}) as HTMLButtonElement;

		this.cleanupDuplicatesButton = h('button', {
			class: 'ne-btn ne-btn-danger',
			type: 'button',
			title: '删除未被任何笔记（含回收站）引用的重复副本，每组保留一个',
			text: '清理安全副本',
			onClick: () => { void this.deleteDuplicateUnused(); },
		}) as HTMLButtonElement;

		const cleanupButton = h('button', {
			class: 'ne-btn ne-btn-danger',
			type: 'button',
			title: '删除所有未被任何笔记（含回收站）引用的附件',
			text: '清理未引用',
			onClick: () => { void this.deleteUnused(); },
		});

		this.statsEl = h('span', { class: 'ne-count' });
		this.listEl = h('div', { class: 'ne-list' });
		this.footerEl = h('div', { class: 'ne-footer ne-policy' });

		container.append(
			h('div', { class: 'ne-view ne-resources' },
				h('div', { class: 'ne-toolbar ne-wrap' }, this.searchInput, this.filterSelect, sortSelect, refreshButton),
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

		sortSelect.addEventListener('change', () => {
			this.sort = sortSelect.value as ResourceSort;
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
			if (scan.cancelled) {
				this.footerEl.textContent = '扫描已取消';
				return;
			}
			this.footerEl.textContent = scan.groupCount > 0
				? `找到 ${scan.groupCount} 组重复（${scan.itemCount} 个文件，可释放 ${formatBytes(scan.wasted)}；其中可安全删除 ${scan.groups.reduce((sum, group) => sum + group.safeDeleteCount, 0)} 个、${formatBytes(scan.groups.reduce((sum, group) => sum + group.wastedSafe, 0))}${scan.skipped ? `；${scan.skipped} 个文件无法校验` : ''}）`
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

	private async deleteDuplicate(item: DuplicateItem): Promise<void> {
		try {
			await this.ctx.request('resources.deleteDuplicate', { resourceId: item.id });
			await this.reload();
		} catch (error) {
			this.footerEl.textContent = `删除失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async relinkAndDelete(group: DuplicateGroup, item: DuplicateItem): Promise<void> {
		if (!group.keepId) return;
		try {
			await this.ctx.request('resources.relinkAndDelete', { deleteId: item.id, keepId: group.keepId });
			await this.reload();
		} catch (error) {
			this.footerEl.textContent = `改链失败：${error instanceof Error ? error.message : String(error)}`;
		}
	}

	private async relinkOnly(group: DuplicateGroup, item: DuplicateItem): Promise<void> {
		if (!group.keepId) return;
		try {
			const result = await this.ctx.request<{ report: RelinkReport | null; failed?: number }>('resources.relinkOnly', {
				deleteId: item.id,
				keepId: group.keepId,
			});
			await this.reload();
			if (result?.failed) this.footerEl.textContent = `有 ${result.failed} 篇笔记改链失败，详见报告。`;
		} catch (error) {
			this.footerEl.textContent = `合并引用失败：${error instanceof Error ? error.message : String(error)}`;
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
		const filtered = this.state.items.filter(item => {
			if (this.filter === 'unused' && item.risk !== 'unused') return false;
			if (this.filter === 'used' && item.risk !== 'used') return false;
			if (this.filter === 'trash' && item.risk !== 'trash') return false;
			if (this.filter === 'duplicates' && item.duplicateCount < 2) return false;
			if (this.search && !`${item.title} ${item.mime}`.toLowerCase().includes(this.search)) return false;
			return true;
		});

		return sortResourceItems(filtered, this.sort);
	}

	private render(): void {
		const items = this.visibleItems();
		const fragment = document.createDocumentFragment();

		if (this.state.lastRelink) {
			fragment.append(this.renderRelinkReport(this.state.lastRelink));
		}

		if (this.state.duplicates && this.state.duplicates.groups.length > 0 && this.filter !== 'unused' && this.filter !== 'used' && this.filter !== 'trash') {
			fragment.append(this.renderDuplicateGroups(this.state.duplicates));
		}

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
		const safe = scan ? scan.groups.reduce((sum, group) => sum + group.safeDeleteCount, 0) : 0;
		this.cleanupDuplicatesButton.disabled = !scan || safe === 0;
		this.cleanupDuplicatesButton.textContent = safe > 0 ? `清理安全副本（${safe}）` : '清理安全副本';
	}

	private renderRelinkReport(report: RelinkReport): HTMLElement {
		const rows = report.notes.map(note => h('div', { class: 'ne-relink-note' },
			h('div', { class: 'ne-row-title-row' },
				h('button', {
					class: 'ne-link-btn',
					type: 'button',
					text: note.noteTitle,
					onClick: () => { void this.openNote(note.noteId); },
				}),
				h('span', { class: 'ne-row-meta', text: `${note.count} 处 · 第 ${note.lines.join('、')} 行` }),
			),
			...note.before.map((before, index) => h('div', { class: 'ne-relink-diff' },
				h('div', { class: 'ne-diff-before', text: `- ${before}` }),
				h('div', { class: 'ne-diff-after', text: `+ ${note.after[index] ?? ''}` }),
			)),
		));

		const collapsed = this.sectionCollapsed.has('relink');

		return h('section', { class: 'ne-section ne-relink-section' },
			h('button', {
				class: 'ne-section-header',
				type: 'button',
				'aria-expanded': String(!collapsed),
				onClick: () => this.toggleSection('relink'),
			},
				h('span', { class: 'ne-chevron', text: collapsed ? '▸' : '▾', 'aria-hidden': 'true' }),
				h('span', { class: 'ne-section-title', text: '合并引用报告' }),
				h('span', {
					class: `ne-badge${report.deleted ? '' : ' ne-badge-keep'}`,
					text: report.deleted ? '已删除旧附件' : '旧附件已保留',
				}),
				report.failedNotes > 0 ? h('span', { class: 'ne-badge ne-badge-danger', text: `${report.failedNotes} 篇失败` }) : null,
			),
			h('div', { class: `ne-section-body${collapsed ? ' ne-hidden' : ''}` },
				h('div', { class: 'ne-row-meta-row ne-relink-summary' },
					h('span', { class: 'ne-row-meta', text: `「${report.deleteTitle}」→「${report.keepTitle}」 · ${report.relinkedNotes} 篇笔记 / ${report.totalLinks} 处引用` }),
				),
				...rows,
				h('div', { class: 'ne-row-meta-row' },
					h('span', { class: 'ne-row-meta', text: `完成于 ${formatDateTime(report.at)}` }),
				),
			),
		);
	}

	private renderDuplicateGroups(scan: DuplicateScan): HTMLElement {
		const rows = scan.groups.map(group => this.renderDuplicateGroup(group));
		const safeWasted = scan.groups.reduce((sum, group) => sum + group.wastedSafe, 0);

		const collapsed = this.sectionCollapsed.has('duplicates');

		return h('section', { class: 'ne-section ne-dup-section' },
			h('button', {
				class: 'ne-section-header',
				type: 'button',
				'aria-expanded': String(!collapsed),
				onClick: () => this.toggleSection('duplicates'),
			},
				h('span', { class: 'ne-chevron', text: collapsed ? '▸' : '▾', 'aria-hidden': 'true' }),
				h('span', { class: 'ne-section-title', text: '重复分组' }),
				h('span', { class: 'ne-count', text: `${scan.groupCount} 组` }),
				h('span', { class: 'ne-badge', text: `可安全释放 ${formatBytes(safeWasted)}` }),
			),
			h('div', { class: `ne-section-body${collapsed ? ' ne-hidden' : ''}` }, ...rows),
		);
	}

	private toggleSection(key: string): void {
		if (this.sectionCollapsed.has(key)) this.sectionCollapsed.delete(key);
		else this.sectionCollapsed.add(key);
		this.render();
	}

	private toggleGroup(key: string): void {
		if (this.collapsedGroups.has(key)) this.collapsedGroups.delete(key);
		else this.collapsedGroups.add(key);
		this.render();
	}

	private renderDuplicateGroup(group: DuplicateGroup): HTMLElement {
		const copies = group.items.map(item => this.renderDuplicateCopy(group, item));

		const collapsed = this.collapsedGroups.has(group.key);

		return h('div', { class: 'ne-dup-group' },
			h('button', {
				class: 'ne-dup-head',
				type: 'button',
				'aria-expanded': String(!collapsed),
				onClick: () => this.toggleGroup(group.key),
			},
				h('span', { class: 'ne-chevron', text: collapsed ? '▸' : '▾', 'aria-hidden': 'true' }),
				h('span', { class: 'ne-dup-size', text: formatBytes(group.size) }),
				h('span', { class: 'ne-row-meta', text: `${group.items.length} 个副本 · 可安全删除 ${group.safeDeleteCount} 个` }),
			),
			h('div', { class: `ne-dup-copies${collapsed ? ' ne-hidden' : ''}` }, ...copies),
		);
	}

	private renderDuplicateCopy(group: DuplicateGroup, item: DuplicateItem): HTMLElement {
		const isKeep = item.id === group.keepId;
		const actions: HTMLElement[] = [];

		if (isKeep) {
			actions.push(h('span', { class: 'ne-badge ne-badge-keep', title: '建议保留的副本', text: '保留' }));
		} else if (item.safeToDelete) {
			actions.push(h('button', {
				class: 'ne-icon-btn ne-icon-btn-danger',
				type: 'button',
				title: '删除这个未被引用的副本',
				text: '✕',
				onClick: () => { void this.deleteDuplicate(item); },
			}));
		} else if (item.usedCount > 0) {
			actions.push(h('button', {
				class: 'ne-btn ne-btn-small',
				type: 'button',
				title: '只把引用改到保留副本，旧附件保留（会修改笔记正文）',
				text: '仅合并引用',
				onClick: () => { void this.relinkOnly(group, item); },
			}));
			actions.push(h('button', {
				class: 'ne-btn ne-btn-small ne-btn-danger',
				type: 'button',
				title: '把引用改到保留副本，然后删除这个副本（会修改笔记正文）',
				text: '合并引用并删除',
				onClick: () => { void this.relinkAndDelete(group, item); },
			}));
		} else {
			actions.push(h('button', {
				class: 'ne-icon-btn ne-icon-btn-danger',
				type: 'button',
				title: '该副本仅被回收站笔记引用，删除后恢复笔记会断链',
				text: '✕',
				onClick: () => { void this.deleteDuplicate(item); },
			}));
		}

		const refs: HTMLElement[] = [];
		for (const ref of item.usedBy.slice(0, 5)) {
			refs.push(h('button', {
				class: 'ne-link-btn',
				type: 'button',
				title: ref.snippet || `第 ${ref.line + 1} 行`,
				text: `${ref.title} · 第 ${ref.line + 1} 行`,
				onClick: () => { void this.openNote(ref.id); },
			}));
		}
		for (const note of item.trashUsedBy.slice(0, 5)) {
			refs.push(h('span', {
				class: 'ne-ref-trash',
				text: `${note.title}（回收站${note.purgeAt ? ` · ${formatDateTime(note.purgeAt)} 删除` : ''}）`,
			}));
		}

		return h('div', { class: 'ne-dup-copy' },
			h('div', { class: 'ne-row-title-row' },
				h('span', { class: 'ne-row-title', text: item.title || item.id.slice(0, 8) }),
				...actions,
			),
			h('div', { class: 'ne-row-meta-row' },
				h('span', {
					class: `ne-row-meta${item.safeToDelete ? '' : ' ne-cleanup-warn'}`,
					text: item.earliestTrashPurgeAt
						? `${item.reason.replace('（最早随笔记于该时间删除）', '')}（关联笔记 ${formatDateTime(item.earliestTrashPurgeAt)} 删除）`
						: item.reason,
				}),
			),
			refs.length > 0 ? h('div', { class: 'ne-row-meta-row ne-wrap' }, ...refs) : null,
		);
	}

	private renderRow(item: ResourceItem): HTMLElement {
		const cleanup = this.cleanupInfo(item);
		const riskText = item.risk === 'used'
			? `被 ${item.usedCount} 处引用`
			: (item.risk === 'trash' ? '仅被回收站引用' : '未引用');

		const badges: HTMLElement[] = [
			h('span', {
				class: `ne-badge${item.risk === 'unused' ? ' ne-badge-danger' : (item.risk === 'trash' ? ' ne-badge-warn' : '')}`,
				text: riskText,
			}),
		];

		if (item.duplicateCount > 1) {
			badges.push(h('span', {
				class: 'ne-badge ne-badge-warn',
				title: '与其它附件内容完全相同（SHA-256 相同）',
				text: `重复 ×${item.duplicateCount}`,
			}));
		}

		const refs = [
			...item.usedBy.slice(0, 3).map(ref => h('button', {
				class: 'ne-link-btn',
				type: 'button',
				title: ref.snippet || `第 ${ref.line + 1} 行`,
				text: ref.title,
				onClick: () => { void this.openNote(ref.id); },
			})),
			...item.trashUsedBy.slice(0, 3).map(note => h('span', {
				class: 'ne-ref-trash',
				text: `${note.title}（回收站${note.purgeAt ? ` · ${formatDateTime(note.purgeAt)} 删除` : ''}）`,
			})),
		];

		return h('div', { class: 'ne-row ne-row-block ne-resource-row' },
			h('div', { class: 'ne-row-title-row' },
				h('span', { class: 'ne-row-title', text: item.title || '(未命名附件)' }),
				h('span', { class: cleanup.className, title: cleanup.title, text: cleanup.text }),
				item.cleanupSafe ? h('button', {
					class: 'ne-icon-btn ne-icon-btn-danger',
					type: 'button',
					title: '删除附件（未被任何笔记引用）',
					text: '✕',
					onClick: () => { void this.deleteItem(item); },
				}) : null,
			),
			h('div', { class: 'ne-row-meta-row' }, ...badges,
				h('span', { class: 'ne-row-meta', text: `${formatBytes(item.size)} · ${item.mime || '未知类型'} · ${formatDateTime(item.updatedTime)}` }),
			),
			refs.length > 0 ? h('div', { class: 'ne-row-meta-row ne-wrap ne-resource-refs' }, ...refs) : null,
		);
	}

	private cleanupInfo(item: ResourceItem): { text: string; title: string; className: string } {
		if (item.risk === 'used') {
			return {
				text: '不会自动清理',
				title: '仍被笔记引用，Joplin 不会自动清理该附件',
				className: 'ne-badge',
			};
		}

		if (item.risk === 'trash') {
			if (!item.earliestCleanupAt) {
				return {
					text: '回收站不会自动删除',
					title: '引用它的笔记在回收站中且不会自动删除，因此附件也不会被自动清理',
					className: 'ne-badge ne-badge-warn',
				};
			}

			const left = daysLeft(item.earliestCleanupAt);
			const date = formatDateTime(item.earliestCleanupAt);
			return {
				text: left <= 0 ? '笔记即将删除 · 随后清理' : `约 ${left} 天后随笔记删除`,
				title: `关联笔记最早 ${date} 被永久删除，之后附件在下次资源清理时删除`,
				className: 'ne-badge ne-badge-warn',
			};
		}

		const ttl = this.state.policy.orphanTtlDays;
		if (!item.earliestCleanupAt) {
			return {
				text: `未引用超过 ${ttl} 天后清理`,
				title: 'Joplin 的清理计时从最后一次被引用开始，该时间未通过 API 暴露',
				className: 'ne-badge',
			};
		}

		const left = daysLeft(item.earliestCleanupAt);
		const date = formatDateTime(item.earliestCleanupAt);
		if (left <= 0) {
			return {
				text: '已到期 · 随时清理',
				title: `最早可能清理时间 ${date}`,
				className: 'ne-badge ne-badge-danger',
			};
		}

		return {
			text: `约 ${left} 天后清理`,
			title: `最早可能清理时间 ${date}（约 ${left} 天后）`,
			className: left <= 7 ? 'ne-badge ne-badge-warn' : 'ne-badge',
		};
	}

	private renderStats(visible: number): void {
		const stats = this.state.stats;
		const parts = [`${stats.count} 个附件 · 共 ${formatBytes(stats.totalSize)}`];

		if (stats.unusedCount > 0) parts.push(`未引用 ${stats.unusedCount} 个 · ${formatBytes(stats.unusedSize)}`);
		if (stats.duplicateGroups > 0) parts.push(`重复 ${stats.duplicateGroups} 组 · 可释放 ${formatBytes(stats.duplicateWasted)}`);
		if (visible !== stats.count) parts.push(`当前显示 ${visible} 个`);
		if (this.state.truncated) parts.push('仅显示前 2000 个');

		this.statsEl.textContent = parts.join(' · ');
	}

	private renderFooter(): void {
		const ttl = this.state.policy.orphanTtlDays;
		const scan = this.state.duplicates;
		const lines = [
			'引用分级：已引用 / 仅被回收站引用 / 未引用（仅“未引用”可安全删除）。',
			`未引用附件由 Joplin 在启动时 + 每 4 小时检查，超过 ${ttl} 天未引用会被自动清理（计时从最后一次被引用开始，API 不暴露该时间）。`,
			'回收站附件：回收站笔记到期被永久删除后，附件才会进入未引用状态，并在后续资源清理中删除。',
			'「查找重复」读取并哈希本地文件（只读）；「仅合并引用」只改正文，「合并引用并删除」会改正文并删除旧附件（历史记录可找回旧版本）。',
		];
		if (scan) {
			lines.push(`上次扫描：${formatDateTime(scan.scannedAt)} · ${scan.groupCount} 组 · 可安全释放 ${formatBytes(scan.groups.reduce((sum, group) => sum + group.wastedSafe, 0))}`);
		}
		this.footerEl.textContent = lines.join('\n');
	}
}
