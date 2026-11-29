import { buildFolderTree, FolderNode } from '../../core/NotebookTree';
import { NotebookTreeState, TreeNote, TreeNotesPage, TreeRevealResult } from '../../shared/types';
import { h } from '../render';
import { View, ViewContext, ViewMeta } from './registry';

interface FolderRow {
	kind: 'folder';
	folder: FolderNode;
	expanded: boolean;
}

interface NoteRow {
	kind: 'note';
	note: TreeNote;
	depth: number;
}

interface MoreRow {
	kind: 'more';
	folderId: string;
	depth: number;
}

type Row = FolderRow | NoteRow | MoreRow;

interface FolderNotes {
	notes: TreeNote[];
	hasMore: boolean;
	page: number;
}

const EMPTY_STATE: NotebookTreeState = { folders: [] };
const MAX_AUTO_PAGES = 10;

export class NotebookTreeView implements View {
	private ctx!: ViewContext;
	private filterInput!: HTMLInputElement;
	private listEl!: HTMLElement;
	private emptyEl!: HTMLElement;
	private footerEl!: HTMLElement;

	private state: NotebookTreeState = EMPTY_STATE;
	private meta: ViewMeta | null = null;
	private forest: FolderNode[] = [];
	private foldersSignature = '';

	private expanded = new Set<string>();
	private notesByFolder = new Map<string, FolderNotes>();
	private loadingFolders = new Set<string>();
	private filter = '';
	private revealedOnce = false;
	private flashNoteId: string | null = null;
	private saveTimer: number | null = null;

	attach(container: HTMLElement, ctx: ViewContext): void {
		this.ctx = ctx;

		this.filterInput = h('input', {
			class: 'ne-input ne-filter',
			type: 'search',
			placeholder: '过滤笔记本 / 已加载的笔记…',
			'aria-label': '过滤目录',
		}) as HTMLInputElement;

		const revealButton = h('button', {
			class: 'ne-icon-btn',
			type: 'button',
			title: '定位当前笔记',
			'aria-label': '定位当前笔记',
			text: '⌖',
			onClick: () => { void this.revealCurrentNote(); },
		});

		const refreshButton = h('button', {
			class: 'ne-icon-btn',
			type: 'button',
			title: '刷新目录',
			'aria-label': '刷新目录',
			text: '↻',
			onClick: () => { void this.refresh(); },
		});

		this.listEl = h('div', { class: 'ne-list', role: 'tree', 'aria-label': '笔记本目录树' });
		this.emptyEl = h('div', { class: 'ne-empty' });
		this.footerEl = h('div', { class: 'ne-footer' });

		container.append(
			h('div', { class: 'ne-view ne-tree' },
				h('div', { class: 'ne-toolbar' }, this.filterInput, revealButton, refreshButton),
				this.listEl,
				this.emptyEl,
				this.footerEl,
			),
		);

		this.filterInput.addEventListener('input', () => {
			this.filter = this.filterInput.value.trim().toLowerCase();
			this.render();
		});

		this.listEl.addEventListener('keydown', event => this.onKeyDown(event));
	}

	destroy(): void {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = null;
	}

	update(state: unknown, meta: ViewMeta): void {
		this.state = (state as NotebookTreeState) ?? EMPTY_STATE;
		this.meta = meta;

		if (this.expanded.size === 0 && meta.settings.ui.treeExpanded?.length) {
			this.expanded = new Set(meta.settings.ui.treeExpanded);
		}

		const signature = this.state.folders.map(folder => folder.id).join(',');
		if (signature !== this.foldersSignature) {
			this.foldersSignature = signature;
			this.forest = buildFolderTree(this.state.folders);
			const ids = new Set(this.state.folders.map(folder => folder.id));
			for (const folderId of Array.from(this.notesByFolder.keys())) {
				if (!ids.has(folderId)) this.notesByFolder.delete(folderId);
			}
		}

		this.render();
		this.hydrateExpanded();

		if (!this.revealedOnce && meta.settings.tree.autoRevealOnOpen && meta.noteId) {
			this.revealedOnce = true;
			void this.revealCurrentNote();
		}
	}

	onEvent(topic: string): void {
		if (topic === 'tree:reveal') {
			void this.revealCurrentNote();
		} else if (topic === 'tree:refresh') {
			void this.refresh();
		}
	}

	/** Restored expansion (from settings) has no notes yet: load them. */
	private hydrateExpanded(): void {
		const known = new Set(this.state.folders.map(folder => folder.id));
		for (const folderId of this.expanded) {
			if (!known.has(folderId)) continue;
			void this.ensureNotes(folderId);
		}
	}

	private async refresh(): Promise<void> {
		try {
			this.foldersSignature = '';
			this.notesByFolder.clear();
			const state = await this.ctx.request<NotebookTreeState>('tree.refresh');
			this.state = state;
			this.forest = buildFolderTree(state.folders);
			this.foldersSignature = state.folders.map(folder => folder.id).join(',');
			this.render();
		} catch (error) {
			this.setFooterError(error);
		}
	}

	private async revealCurrentNote(): Promise<void> {
		const noteId = this.meta?.noteId;
		if (!noteId) {
			this.footerEl.textContent = '请先选择一篇笔记';
			return;
		}

		try {
			const result = await this.ctx.request<TreeRevealResult>('tree.reveal', { noteId });
			if (!result?.folderId) return;

			for (const id of result.ancestors) this.expanded.add(id);
			this.expanded.add(result.folderId);

			await this.ensureNoteVisible(result.folderId, noteId);
			this.persistExpanded();
			this.flashNoteId = noteId;
			this.render();
			this.scrollToNote(noteId);
		} catch (error) {
			this.setFooterError(error);
		}
	}

	private scrollToNote(noteId: string): void {
		const row = this.listEl.querySelector<HTMLElement>(`.ne-tree-note[data-id="${noteId}"]`);
		if (!row) return;
		row.scrollIntoView({ block: 'center' });
		row.classList.add('ne-flash');
		window.setTimeout(() => row.classList.remove('ne-flash'), 1200);
	}

	/** Loads pages until the note is present (or there is nothing left to load). */
	private async ensureNoteVisible(folderId: string, noteId: string): Promise<void> {
		let loaded = this.notesByFolder.get(folderId);

		for (let page = loaded?.page ?? 0; page < MAX_AUTO_PAGES; page++) {
			if (loaded && loaded.notes.some(note => note.id === noteId)) return;
			if (loaded && !loaded.hasMore) return;
			await this.ensureNotes(folderId, page + 1);
			loaded = this.notesByFolder.get(folderId);
		}
	}

	private async ensureNotes(folderId: string, page = 1): Promise<void> {
		if (this.loadingFolders.has(folderId)) return;
		if (page === 1 && this.notesByFolder.has(folderId)) return;
		if (page > 1 && (this.notesByFolder.get(folderId)?.page ?? 0) >= page) return;

		this.loadingFolders.add(folderId);
		this.render();
		try {
			const result = await this.ctx.request<TreeNotesPage>('tree.getChildren', { folderId, page });
			const previous = this.notesByFolder.get(folderId);
			const notes = page === 1 || !previous ? (result?.notes ?? []) : previous.notes.concat(result?.notes ?? []);
			this.notesByFolder.set(folderId, { notes, hasMore: !!result?.hasMore, page });
		} catch (error) {
			this.setFooterError(error);
		} finally {
			this.loadingFolders.delete(folderId);
			this.render();
		}
	}

	private async toggleFolder(folder: FolderNode, selectNotebook: boolean): Promise<void> {
		if (this.expanded.has(folder.id)) {
			this.expanded.delete(folder.id);
		} else {
			this.expanded.add(folder.id);
			await this.ensureNotes(folder.id);
		}

		this.persistExpanded();
		this.render();

		if (selectNotebook) {
			void this.ctx.request('tree.openFolder', { folderId: folder.id }).catch(() => {
				// Selecting a notebook is best effort.
			});
		}
	}

	private persistExpanded(): void {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			this.ctx.saveUiState('ui.tree.expanded', Array.from(this.expanded));
		}, 400);
	}

	private matches(text: string): boolean {
		return !this.filter || text.toLowerCase().includes(this.filter);
	}

	private folderSubtreeMatches(node: FolderNode): boolean {
		if (this.matches(node.title)) return true;
		if (node.children.some(child => this.folderSubtreeMatches(child))) return true;
		return (this.notesByFolder.get(node.id)?.notes ?? []).some(note => this.matches(note.title));
	}

	private flatten(nodes: FolderNode[], depth: number, output: Row[]): void {
		const filtering = this.filter.length > 0;

		for (const node of nodes) {
			if (filtering && !this.folderSubtreeMatches(node)) continue;

			const expanded = filtering || this.expanded.has(node.id);
			output.push({ kind: 'folder', folder: node, expanded });

			if (!expanded) continue;

			this.flatten(node.children, depth + 1, output);

			const loaded = this.notesByFolder.get(node.id);
			for (const note of loaded?.notes ?? []) {
				if (filtering && !this.matches(note.title)) continue;
				output.push({ kind: 'note', note, depth: depth + 1 });
			}

			if (loaded?.hasMore && !filtering) {
				output.push({ kind: 'more', folderId: node.id, depth: depth + 1 });
			}
		}
	}

	private render(): void {
		const scrollTop = this.listEl.scrollTop;
		const rows: Row[] = [];
		this.flatten(this.forest, 0, rows);

		const fragment = document.createDocumentFragment();
		for (const row of rows) {
			if (row.kind === 'folder') fragment.append(this.renderFolderRow(row));
			else if (row.kind === 'note') fragment.append(this.renderNoteRow(row));
			else fragment.append(this.renderMoreRow(row));
		}

		this.listEl.replaceChildren(fragment);
		this.listEl.scrollTop = scrollTop;

		this.renderEmptyState(rows.length);
		this.renderFooter();
	}

	private renderFolderRow(row: FolderRow): HTMLElement {
		const noteCount = this.notesByFolder.get(row.folder.id)?.notes.length;
		const loading = this.loadingFolders.has(row.folder.id);

		const chevron = h('span', {
			class: 'ne-chevron',
			text: loading ? '·' : (row.expanded ? '▾' : '▸'),
			'aria-hidden': 'true',
		});

		const button = h('button', {
			class: 'ne-row ne-tree-row ne-tree-folder',
			type: 'button',
			role: 'treeitem',
			'aria-expanded': String(row.expanded),
			title: row.folder.title,
			style: { paddingLeft: `${6 + row.folder.depth * 14}px` },
			dataset: { id: row.folder.id, kind: 'folder' },
		},
			chevron,
			h('span', { class: 'ne-tree-icon', text: row.expanded ? '📂' : '📁', 'aria-hidden': 'true' }),
			h('span', { class: 'ne-row-text', text: row.folder.title || '(未命名笔记本)' }),
			!!noteCount ? h('span', { class: 'ne-badge', text: String(noteCount) }) : null,
		);

		button.addEventListener('click', event => {
			const target = event.target as HTMLElement;
			void this.toggleFolder(row.folder, !target.closest('.ne-chevron'));
		});

		return button;
	}

	private renderNoteRow(row: NoteRow): HTMLElement {
		const current = this.meta?.noteId === row.note.id;
		const todoMark = row.note.isTodo ? (row.note.todoCompleted ? '☑' : '☐') : '';

		const button = h('button', {
			class: `ne-row ne-tree-row ne-tree-note${current ? ' ne-current' : ''}${this.flashNoteId === row.note.id ? ' ne-flash' : ''}`,
			type: 'button',
			role: 'treeitem',
			title: row.note.title,
			style: { paddingLeft: `${6 + row.depth * 14}px` },
			dataset: { id: row.note.id, kind: 'note' },
		},
			h('span', { class: 'ne-chevron ne-chevron-empty', text: '', 'aria-hidden': 'true' }),
			todoMark ? h('span', { class: 'ne-todo-mark', text: todoMark, 'aria-hidden': 'true' }) : null,
			h('span', { class: 'ne-row-text', text: row.note.title || '(无标题)' }),
		);

		button.addEventListener('click', () => { void this.openNote(row.note.id); });
		return button;
	}

	private renderMoreRow(row: MoreRow): HTMLElement {
		const button = h('button', {
			class: 'ne-row ne-tree-row ne-tree-more',
			type: 'button',
			style: { paddingLeft: `${6 + row.depth * 14}px` },
			dataset: { kind: 'more' },
			text: '加载更多…',
		});

		button.addEventListener('click', () => { void this.loadMore(row.folderId); });
		return button;
	}

	private async loadMore(folderId: string): Promise<void> {
		const loaded = this.notesByFolder.get(folderId);
		if (!loaded) return;
		await this.ensureNotes(folderId, loaded.page + 1);
	}

	private async openNote(noteId: string): Promise<void> {
		try {
			await this.ctx.request('tree.openNote', { noteId });
		} catch (error) {
			this.setFooterError(error);
		}
	}

	private renderEmptyState(visibleRows: number): void {
		let message = '';
		if (this.state.folders.length === 0) message = '还没有笔记本';
		else if (visibleRows === 0) message = '没有匹配的笔记本';

		this.emptyEl.textContent = message;
		this.emptyEl.classList.toggle('ne-hidden', !message);
		this.listEl.classList.toggle('ne-hidden', !!message);
	}

	private renderFooter(): void {
		const folders = this.state.folders.length;
		let loadedNotes = 0;
		for (const entry of this.notesByFolder.values()) loadedNotes += entry.notes.length;

		const parts = [`${folders} 个笔记本`];
		if (loadedNotes > 0) parts.push(`已加载 ${loadedNotes} 条笔记`);
		if (this.filter && loadedNotes === 0) parts.push('提示：展开笔记本后可过滤其笔记');
		this.footerEl.textContent = parts.join(' · ');
	}

	private setFooterError(error: unknown): void {
		this.footerEl.textContent = `操作失败：${error instanceof Error ? error.message : String(error)}`;
	}

	private onKeyDown(event: KeyboardEvent): void {
		const rows = Array.from(this.listEl.querySelectorAll<HTMLButtonElement>('.ne-tree-row'));
		if (rows.length === 0) return;

		const index = rows.indexOf(document.activeElement as HTMLButtonElement);

		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			const delta = event.key === 'ArrowDown' ? 1 : -1;
			const next = index < 0
				? (delta > 0 ? 0 : rows.length - 1)
				: Math.min(rows.length - 1, Math.max(0, index + delta));
			rows[next].focus();
			event.preventDefault();
			return;
		}

		if (index < 0) return;
		const row = rows[index];
		const expanded = row.getAttribute('aria-expanded');

		if (event.key === 'ArrowRight' && expanded === 'false') {
			row.click();
			event.preventDefault();
		} else if (event.key === 'ArrowLeft' && expanded === 'true') {
			row.click();
			event.preventDefault();
		}
	}
}
