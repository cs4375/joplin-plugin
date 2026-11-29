import joplin from 'api';
import { ViewHandle } from 'api/types';
import { Logger } from '../logger';
import { BootPayload } from '../shared/types';
import {
	PanelEvent,
	isRpcRequest,
	makeError,
	makeEvent,
	makeResponse,
} from './protocol';

export const PANEL_ID = 'notes-explorer';

const SHELL_HTML = `
<div id="notes-explorer-root" class="ne-root">
	<div class="ne-loading">正在加载 Notes Explorer…</div>
</div>
`;

const MAX_QUEUED_EVENTS = 100;

/** Keys the webview is allowed to persist through `ui.saveState`. */
const WRITABLE_UI_KEYS = new Set(['ui.activeFeature', 'ui.toc.collapsed', 'ui.tree.expanded', 'ui.trash.collapsed']);

export type ResetMode = 'caches' | 'all';

export interface PanelDependencies {
	dispatch(method: string, params: Record<string, unknown>): Promise<unknown>;
	onBoot(): Promise<BootPayload>;
	saveUiState(key: string, value: unknown): Promise<void>;
	getSettings(): Promise<unknown>;
	reset(mode: ResetMode): Promise<boolean>;
}

export class PanelManager {
	private handle: ViewHandle | null = null;
	private isReady = false;
	private queuedEvents: PanelEvent[] = [];

	constructor(private deps: PanelDependencies, private logger: Logger) {}

	async init(): Promise<void> {
		const handle = await joplin.views.panels.create(PANEL_ID);
		this.handle = handle;

		// The HTML is injected once; every later update goes through postMessage so
		// that scroll position, tab selection and collapsed state are preserved.
		await joplin.views.panels.setHtml(handle, SHELL_HTML);
		// There is no addCss() in the plugin API - CSS is loaded through addScript().
		await joplin.views.panels.addScript(handle, './webview/styles.css');
		await joplin.views.panels.addScript(handle, './webview/index.js');
		await joplin.views.panels.onMessage(handle, (message: unknown) => this.onMessage(message));
	}

	async show(show = true): Promise<void> {
		if (!this.handle) return;
		await joplin.views.panels.show(this.handle, show);
	}

	async visible(): Promise<boolean> {
		if (!this.handle) return false;
		return joplin.views.panels.visible(this.handle);
	}

	async toggle(): Promise<void> {
		await this.show(!(await this.visible()));
	}

	/** Reloads the panel webview so it boots from the plugin state again. */
	reloadWebview(): void {
		this.broadcast('ui:reload', {});
	}

	broadcast(topic: string, payload: unknown): void {
		const event = makeEvent(topic, payload);

		if (!this.isReady) {
			if (this.queuedEvents.length < MAX_QUEUED_EVENTS) this.queuedEvents.push(event);
			return;
		}

		this.logger.debug('broadcast', topic);
		this.post(event);
	}

	private post(event: PanelEvent): void {
		if (!this.handle) return;
		try {
			joplin.views.panels.postMessage(this.handle, event);
		} catch (error) {
			this.logger.warn('Could not post panel event', event.topic, error);
		}
	}

	private flushQueue(): void {
		const queued = this.queuedEvents;
		this.queuedEvents = [];
		for (const event of queued) this.post(event);
	}

	/**
	 * The return value of this callback is sent back to the webview as the RPC
	 * response, so invalid messages must still produce a serialisable answer.
	 */
	private async onMessage(message: unknown): Promise<unknown> {
		if (!isRpcRequest(message)) {
			this.logger.warn('Ignoring invalid panel message', message);
			return makeError('unknown', 'BAD_REQUEST', 'Invalid request envelope');
		}

		const { id, method } = message;
		const params = message.params ?? {};

		try {
			if (method === 'app.boot') {
				this.isReady = true;
				const boot = await this.deps.onBoot();
				this.flushQueue();
				return makeResponse(id, boot);
			}

			if (method === 'ui.saveState') {
				const key = params.key;
				if (typeof key !== 'string' || !WRITABLE_UI_KEYS.has(key)) {
					return makeError(id, 'FORBIDDEN_KEY', `Cannot save UI state: ${String(key)}`);
				}
				await this.deps.saveUiState(key, params.value);
				return makeResponse(id, { saved: true });
			}

			if (method === 'app.clientReport') {
				// Diagnostic heartbeat from the webview: proves the panel booted and
				// what it actually rendered (useful in log.txt while developing).
				this.logger.info('webview report', JSON.stringify(params));
				return makeResponse(id, { received: true });
			}

			if (method === 'settings.get') {
				return makeResponse(id, await this.deps.getSettings());
			}

			if (method === 'app.reset') {
				const mode = params.mode === 'all' ? 'all' : 'caches';
				return makeResponse(id, { reset: await this.deps.reset(mode) });
			}

			return makeResponse(id, await this.deps.dispatch(method, params));
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : String(error);
			this.logger.error(`RPC failed: ${method}`, error);
			return makeError(id, 'RPC_ERROR', errorMessage);
		}
	}
}
