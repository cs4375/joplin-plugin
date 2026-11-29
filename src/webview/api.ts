import { BootPayload } from '../shared/types';

interface WebviewBridge {
	postMessage(message: unknown): Promise<unknown>;
	onMessage(handler: (message: unknown) => void): void;
}

declare const webviewApi: WebviewBridge;

const PROTOCOL_VERSION = 1;
let requestCounter = 0;

interface RpcEnvelope {
	v?: number;
	id?: string;
	ok?: boolean;
	result?: unknown;
	error?: { code?: string; message?: string };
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

export type EventHandler = (topic: string, payload: unknown) => void;

/**
 * Subscribes to events pushed by the plugin main thread.
 *
 * Joplin wraps plugin -> webview payloads as `{ message: <content> }` before
 * handing them to `webviewApi.onMessage`, so the envelope must be unwrapped
 * first (otherwise every event looks invalid and is silently dropped).
 */
export function onEvent(handler: EventHandler): void {
	webviewApi.onMessage(rawMessage => {
		const envelope = rawMessage as { message?: unknown } | null;
		const content = envelope && typeof envelope === 'object' && 'message' in envelope
			? envelope.message
			: envelope;

		const event = content as { v?: number; type?: string; topic?: string; payload?: unknown } | null;
		if (!event || event.v !== PROTOCOL_VERSION || event.type !== 'event' || typeof event.topic !== 'string') return;

		handler(event.topic, event.payload);
	});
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
