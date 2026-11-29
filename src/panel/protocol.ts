export const PROTOCOL_VERSION = 1;

export interface RpcRequest {
	v: number;
	id: string;
	method: string;
	params?: Record<string, unknown>;
}

export interface RpcSuccess {
	v: number;
	id: string;
	ok: true;
	result: unknown;
}

export interface RpcFailure {
	v: number;
	id: string;
	ok: false;
	error: { code: string; message: string };
}

export type RpcResponse = RpcSuccess | RpcFailure;

export interface PanelEvent {
	v: number;
	type: 'event';
	topic: string;
	payload: unknown;
}

export function isRpcRequest(value: unknown): value is RpcRequest {
	if (!value || typeof value !== 'object') return false;
	const candidate = value as Partial<RpcRequest>;
	return candidate.v === PROTOCOL_VERSION
		&& typeof candidate.id === 'string'
		&& typeof candidate.method === 'string'
		&& candidate.method.length > 0;
}

export function makeResponse(id: string, result: unknown): RpcSuccess {
	return { v: PROTOCOL_VERSION, id, ok: true, result };
}

export function makeError(id: string, code: string, message: string): RpcFailure {
	return { v: PROTOCOL_VERSION, id, ok: false, error: { code, message } };
}

export function makeEvent(topic: string, payload: unknown): PanelEvent {
	return { v: PROTOCOL_VERSION, type: 'event', topic, payload };
}
