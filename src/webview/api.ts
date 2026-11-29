import { BootPayload } from '../shared/types';

interface WebviewBridge {
	postMessage(message: unknown): Promise<unknown>;
	onMessage(handler: (message: unknown) => void): void;
}

declare const webviewApi: WebviewBridge;

const PROTOCOL_VERSION = 1;
let requestCounter = 0;

type EventHandler = (topic: string, payload: unknown) => void;
type RawHandler = (content: unknown) => void;

const eventHandlers: EventHandler[] = [];
const rawHandlers: RawHandler[] = [];
let dispatcherInstalled = false;

interface RpcEnvelope {
	v?: number;
	id?: string;
	ok?: boolean;
	result?: unknown;
	error?: { code?: string; message?: string };
}

/** Joplin wraps plugin -> webview payloads as `{ message: <content> }`. */
function unwrap(rawMessage: unknown): unknown {
	const envelope = rawMessage as { message?: unknown } | null;
	return envelope && typeof envelope === 'object' && 'message' in envelope
		? envelope.message
		: envelope;
}

/**
 * Installs the single message listener Joplin allows. It fans out to raw
 * subscribers (used by the popout bridge) and to event subscribers (Shell).
 */
function ensureDispatcher(): void {
	if (dispatcherInstalled) return;
	dispatcherInstalled = true;

	webviewApi.onMessage(rawMessage => {
		const content = unwrap(rawMessage);

		for (const handler of rawHandlers) {
			try {
				handler(content);
			} catch (error) {
				console.warn('[NotesExplorer] raw message handler failed', error);
			}
		}

		const event = content as { v?: number; type?: string; topic?: string; payload?: unknown } | null;
		if (!event || event.v !== PROTOCOL_VERSION || event.type !== 'event' || typeof event.topic !== 'string') return;

		for (const handler of eventHandlers) {
			try {
				handler(event.topic, event.payload);
			} catch (error) {
				console.warn('[NotesExplorer] event handler failed', error);
			}
		}
	});
}

/** Sends a request to the plugin main thread and unwraps the response. */
export async function request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
	const id = `r${Date.now().toString(36)}-${requestCounter++}`;
	const raw = await webviewApi.postMessage({ v: PROTOCOL_VERSION, id, method, params });
	const response = raw as RpcEnvelope | null;

	if (!response || response.v !== PROTOCOL_VERSION || response.id !== id) {
		throw new Error('RPC 响应无效');
	}
	if (!response.ok) {
		throw new Error(response.error?.message || response.error?.code || 'RPC 调用失败');
	}

	return response.result as T;
}

/** Raw passthrough used by the popout bridge. */
export function rawPostMessage(message: unknown): Promise<unknown> {
	return webviewApi.postMessage(message);
}

/** Subscribes to events pushed by the plugin main thread. Returns an unsubscribe function. */
export function onEvent(handler: EventHandler): () => void {
	ensureDispatcher();
	eventHandlers.push(handler);
	return () => {
		const index = eventHandlers.indexOf(handler);
		if (index >= 0) eventHandlers.splice(index, 1);
	};
}

/** Subscribes to the raw (already unwrapped) plugin messages. */
export function onRawMessage(handler: RawHandler): void {
	ensureDispatcher();
	rawHandlers.push(handler);
}

export function boot(): Promise<BootPayload> {
	return request<BootPayload>('app.boot');
}

/** Persists UI state in plugin settings (whitelisted keys only, see PanelManager). */
export function saveUiState(key: string, value: unknown): void {
	void request('ui.saveState', { key, value }).catch(error => {
		console.warn('[NotesExplorer] could not save UI state', key, error);
	});
}
