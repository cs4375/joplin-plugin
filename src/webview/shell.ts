import { AppSettings, BacklinksState, BootPayload, FeatureDescriptor, IndexStatus } from '../shared/types';
import { boot, onEvent, request, saveUiState } from './api';
import { h } from './render';
import { getPopout, installPopoutBridge, openPopout } from './popout';
import { View, ViewContext, ViewMeta, createView } from './views/registry';

interface PendingEvent {
	topic: string;
	payload: unknown;
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export class Shell {
	private bootData: BootPayload | null = null;
	private features: FeatureDescriptor[] = [];
	private views = new Map<string, View>();
	private panes = new Map<string, HTMLElement>();
	private tabs = new Map<string, HTMLButtonElement>();
	private settings!: AppSettings;
	private states: Record<string, unknown> = {};
	private note: { noteId: string | null; noteTitle: string } = { noteId: null, noteTitle: '' };
	private indexStatus: IndexStatus | null = null;
	private activeId = '';
	private pending: PendingEvent[] = [];

	private reportTimer: number | null = null;
	private lastReportKey = '';
	private unsubscribe: (() => void) | null = null;
	private disposed = false;
	private tabBar!: HTMLElement;
	private content!: HTMLElement;
	private noteTitleEl!: HTMLElement;
	private statusBar!: HTMLElement;
	private statusText!: HTMLElement;
	private progressBar!: HTMLElement;
	private cancelButton!: HTMLButtonElement;
	private activeTask: import('../shared/types').TaskProgress | null = null;
	private taskClearTimer: number | null = null;

	constructor(private root: HTMLElement) {}

	async start(): Promise<void> {
		this.disposed = false;
		this.renderSkeleton();
		installPopoutBridge();

		if (this.unsubscribe) {
			this.unsubscribe();
			this.unsubscribe = null;
		}

		// Subscribe before boot: events emitted while booting are buffered here.
		this.unsubscribe = onEvent((topic, payload) => {
			if (!this.bootData) {
				this.pending.push({ topic, payload });
				return;
			}
			this.handleEvent(topic, payload);
		});

		try {
			this.bootData = await boot();
		} catch (error) {
			this.showError(`无法连接插件主进程：${describeError(error)}`);
			return;
		}

		this.features = this.bootData.features;
		this.settings = this.bootData.settings;
		this.states = this.bootData.states;
		this.indexStatus = this.indexStatusFromStates();
		this.note = this.noteFromStates();
		this.activeId = this.resolveActiveFeature(this.bootData.ui.activeFeature);

		this.renderTabs();
		this.mountViews();
		this.activate(this.activeId, false);
		this.updateNoteTitle();

		const buffered = this.pending;
		this.pending = [];
		for (const event of buffered) this.handleEvent(event.topic, event.payload);

		// Joplin may restore the selected note after our boot; always re-read the
		// state once so a missed selection event cannot leave the panel stuck.
		void this.refreshAllFeatures();
		this.scheduleReport();
	}

	/**
	 * Pulls fresh snapshots from the plugin main thread for every feature.
	 * The panel must not depend on pushed events alone (they can be delayed or lost
	 * while Joplin is still restoring the layout).
	 */
	private async refreshAllFeatures(): Promise<void> {
		await Promise.all(this.features.map(async feature => {
			if (!feature.stateMethod) return;
			try {
				const state = await request<unknown>(feature.stateMethod);
				this.states[feature.id] = state;
				this.applyNoteFromState(state);
				this.views.get(feature.id)?.update(state, this.metaFor(feature.id));
			} catch (error) {
				console.warn(`[NotesExplorer] could not refresh ${feature.id}`, error);
			}
		}));
	}

	/** Diagnostics only: lets the plugin log what the panel actually rendered. */
	private scheduleReport(): void {
		if (this.reportTimer !== null) window.clearTimeout(this.reportTimer);
		this.reportTimer = window.setTimeout(() => {
			this.reportTimer = null;
			const visibleEmpty = Array.from(this.root.querySelectorAll<HTMLElement>('.ne-empty'))
				.find(element => !element.classList.contains('ne-hidden'));
			const rows = this.root.querySelectorAll('.ne-row').length;
			const reportKey = `${this.activeId}|${rows}|${visibleEmpty?.textContent ?? ''}|${this.note.noteId}`;
			if (reportKey === this.lastReportKey) return;
			this.lastReportKey = reportKey;
			void request('app.clientReport', {
				activeFeature: this.activeId,
				features: this.features.map(feature => feature.id),
				rows: this.root.querySelectorAll('.ne-row').length,
				placeholder: visibleEmpty?.textContent ?? '',
				noteId: this.note.noteId,
				noteTitle: this.note.noteTitle,
			}).catch(() => {});
		}, 600);
	}

	private async restart(): Promise<void> {
		if (this.disposed) return;
		this.disposed = true;

		this.unsubscribe?.();
		this.unsubscribe = null;

		if (this.reportTimer !== null) {
			window.clearTimeout(this.reportTimer);
			this.reportTimer = null;
		}
		if (this.taskClearTimer !== null) {
			window.clearTimeout(this.taskClearTimer);
			this.taskClearTimer = null;
		}
		this.activeTask = null;

		const popup = getPopout();
		if (popup) popup.close();

		for (const view of this.views.values()) view.destroy?.();
		this.views.clear();
		this.panes.clear();
		this.tabs.clear();

		this.bootData = null;
		this.states = {};
		this.pending = [];
		this.lastReportKey = '';
		this.indexStatus = null;
		this.note = { noteId: null, noteTitle: '' };

		await this.start();
	}

	private renderSkeleton(): void {
		this.root.classList.add('ne-root');
		this.root.replaceChildren();

		this.tabBar = h('div', { class: 'ne-tabbar', role: 'tablist' });
		this.noteTitleEl = h('div', { class: 'ne-note-title ne-hidden' });
		this.content = h('div', { class: 'ne-content' });

		this.statusText = h('span', { class: 'ne-status-text' });
		this.progressBar = h('div', { class: 'ne-progress-bar' });
		this.cancelButton = h('button', {
			class: 'ne-status-cancel ne-hidden',
			type: 'button',
			text: '取消',
			onClick: () => { void this.cancelActiveTask(); },
		}) as HTMLButtonElement;
		this.statusBar = h('div', { class: 'ne-statusbar ne-hidden' },
			this.statusText,
			h('div', { class: 'ne-progress' }, this.progressBar),
			this.cancelButton,
		);

		this.root.append(
			h('div', { class: 'ne-shell' },
				this.tabBar,
				this.noteTitleEl,
				this.content,
				this.statusBar,
			),
		);
	}

	private noteFromStates(): { noteId: string | null; noteTitle: string } {
		for (const feature of this.features) {
			const state = this.states[feature.id] as { noteId?: string | null; noteTitle?: string } | undefined;
			if (state?.noteId) return { noteId: state.noteId, noteTitle: state.noteTitle ?? '' };
		}
		return { noteId: null, noteTitle: '' };
	}

	private indexStatusFromStates(): IndexStatus | null {
		const backlinks = this.states.backlinks as BacklinksState | undefined;
		return backlinks?.stats ?? null;
	}

	private resolveActiveFeature(preferred: string): string {
		if (preferred && this.features.some(feature => feature.id === preferred)) return preferred;
		return this.features[0]?.id ?? '';
	}

	private renderTabs(): void {
		this.tabBar.replaceChildren();

		// A single feature does not need a tab bar.
		this.tabBar.classList.toggle('ne-hidden', this.features.length <= 1);

		for (const feature of this.features) {
			const tab = h('button', {
				class: 'ne-tab',
				type: 'button',
				role: 'tab',
				'aria-selected': 'false',
				title: feature.title,
				text: feature.title,
			}) as HTMLButtonElement;

			tab.addEventListener('click', () => this.activate(feature.id, true));
			this.tabs.set(feature.id, tab);
			this.tabBar.append(tab);
		}

		this.tabBar.append(h('button', {
			class: 'ne-tab ne-tab-action',
			type: 'button',
			title: '在独立窗口打开',
			'aria-label': '在独立窗口打开',
			text: '⧉',
			onClick: () => openPopout(),
		}));
	}

	private viewContext(): ViewContext {
		return { request, saveUiState };
	}

	private mountViews(): void {
		const ctx = this.viewContext();

		for (const feature of this.features) {
			const pane = h('div', { class: 'ne-pane ne-hidden', dataset: { feature: feature.id } });
			this.content.append(pane);
			this.panes.set(feature.id, pane);

			const view = createView(feature.id);
			if (!view) continue;

			view.attach(pane, ctx);
			this.views.set(feature.id, view);
			view.update(this.states[feature.id], this.metaFor(feature.id));
		}
	}

	private metaFor(featureId: string): ViewMeta {
		return {
			noteId: this.note.noteId,
			noteTitle: this.note.noteTitle,
			settings: this.settings,
			active: featureId === this.activeId,
			indexStatus: this.indexStatus,
		};
	}

	private activate(featureId: string, persist: boolean): void {
		const next = this.features.some(feature => feature.id === featureId)
			? featureId
			: this.features[0]?.id ?? '';

		this.activeId = next;

		for (const [id, pane] of this.panes) {
			pane.classList.toggle('ne-hidden', id !== next);
		}
		for (const [id, tab] of this.tabs) {
			const active = id === next;
			tab.classList.toggle('ne-active', active);
			tab.setAttribute('aria-selected', String(active));
		}

		const view = this.views.get(next);
		view?.setActive?.(true);
		if (view) view.update(this.states[next], this.metaFor(next));

		if (persist && next) saveUiState('ui.activeFeature', next);
	}

	private handleEvent(topic: string, payload: unknown): void {
		switch (topic) {
			case 'feature:state': {
				const data = payload as { featureId?: string; state?: unknown };
				if (!data?.featureId) return;
				this.states[data.featureId] = data.state;
				this.applyNoteFromState(data.state);
				if (data.featureId === 'backlinks') this.indexStatus = (data.state as BacklinksState)?.stats ?? this.indexStatus;
				this.views.get(data.featureId)?.update(this.states[data.featureId], this.metaFor(data.featureId));
				break;
			}
			case 'index:status': {
				this.indexStatus = payload as IndexStatus;
				this.updateAllViews();
				this.renderStatus();
				break;
			}
			case 'task:progress': {
				const task = payload as import('../shared/types').TaskProgress | null;
				if (!task || typeof task.taskId !== 'string') break;
				this.activeTask = task;
				if (this.taskClearTimer !== null) {
					window.clearTimeout(this.taskClearTimer);
					this.taskClearTimer = null;
				}
				if (task.done) {
					// Keep the final state (success/error) visible briefly.
					this.taskClearTimer = window.setTimeout(() => {
						this.taskClearTimer = null;
						this.activeTask = null;
						this.renderStatus();
					}, 2000);
				}
				this.renderStatus();
				break;
			}
			case 'note:selected': {
				const data = payload as { noteId?: string | null; noteTitle?: string };
				this.note = { noteId: data?.noteId ?? null, noteTitle: data?.noteTitle ?? '' };
				this.updateNoteTitle();
				this.updateAllViews();
				// Do not depend on the pushed feature:state event: pull the states too.
				void this.refreshAllFeatures();
				break;
			}
			case 'settings:changed': {
				const data = payload as { settings?: AppSettings };
				if (data?.settings) this.settings = data.settings;
				this.updateAllViews();
				break;
			}
			case 'ui:activate': {
				const data = payload as { featureId?: string };
				if (data?.featureId) this.activate(data.featureId, false);
				break;
			}
			case 'ui:reload': {
				// Plugin reset: rebuild the shell in place (a page reload would lose the
				// scripts Joplin injected into the webview).
				void this.restart();
				return;
			}
			default: {
				for (const view of this.views.values()) view.onEvent?.(topic, payload);
				break;
			}
		}

		this.scheduleReport();
	}

	private applyNoteFromState(state: unknown): void {
		const data = state as { noteId?: string | null; noteTitle?: string } | null;
		if (!data || typeof data.noteId === 'undefined') return;
		this.note = { noteId: data.noteId ?? null, noteTitle: data.noteTitle ?? '' };
		this.updateNoteTitle();
	}

	private updateAllViews(): void {
		for (const [id, view] of this.views) {
			view.update(this.states[id], this.metaFor(id));
		}
	}

	private async cancelActiveTask(): Promise<void> {
		const method = this.activeTask?.cancelMethod;
		if (!method) return;
		this.cancelButton.disabled = true;
		try {
			await request(method);
		} catch (error) {
			console.warn('[NotesExplorer] could not cancel task', error);
		}
	}

	private renderStatus(): void {
		const task = this.activeTask;
		const indexing = this.indexStatus?.state === 'indexing' ? this.indexStatus : null;

		if (!task && !indexing) {
			this.statusBar.classList.add('ne-hidden');
			return;
		}

		this.statusBar.classList.remove('ne-hidden');

		if (task) {
			const total = typeof task.total === 'number' && task.total > 0 ? task.total : null;
			const percent = total ? Math.min(100, Math.round((task.current / total) * 100)) : 0;
			this.progressBar.classList.toggle('ne-progress-indeterminate', !total);
			this.progressBar.style.width = total ? `${percent}%` : '35%';

			if (task.done) {
				this.statusText.textContent = task.error ? `${task.label}失败：${task.error}` : `${task.label}完成`;
				this.progressBar.style.width = task.error ? '100%' : '100%';
				this.progressBar.classList.toggle('ne-progress-error', !!task.error);
			} else {
				this.statusText.textContent = total
					? `${task.label} ${task.current}/${total}（${percent}%）`
					: `${task.label}… ${task.current}`;
				this.progressBar.classList.remove('ne-progress-error');
			}

			const cancelable = !task.done && !!task.cancelMethod;
			this.cancelButton.classList.toggle('ne-hidden', !cancelable);
			this.cancelButton.disabled = false;
			return;
		}

		this.cancelButton.classList.add('ne-hidden');
		this.progressBar.classList.add('ne-progress-indeterminate');
		this.progressBar.classList.remove('ne-progress-error');
		this.progressBar.style.width = '35%';
		this.statusText.textContent = `正在建立链接索引… 已处理 ${indexing?.indexed ?? 0} 篇`;
	}

	private updateNoteTitle(): void {
		const title = this.note.noteTitle;
		this.noteTitleEl.textContent = title;
		this.noteTitleEl.classList.toggle('ne-hidden', !title);
		this.noteTitleEl.title = title;
	}

	private showError(message: string): void {
		const retry = h('button', {
			class: 'ne-btn',
			type: 'button',
			text: '重新加载',
			onClick: () => window.location.reload(),
		});
		this.root.replaceChildren(
			h('div', { class: 'ne-error' },
				h('div', { class: 'ne-error-title', text: 'Notes Explorer 加载失败' }),
				h('div', { class: 'ne-error-message', text: message }),
				retry,
			),
		);
	}
}
