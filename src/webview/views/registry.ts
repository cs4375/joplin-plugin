import { AppSettings, IndexStatus } from '../../shared/types';
import { request, saveUiState } from '../api';

export interface ViewMeta {
	noteId: string | null;
	noteTitle: string;
	settings: AppSettings;
	active: boolean;
	indexStatus?: IndexStatus | null;
}

export interface ViewContext {
	request: typeof request;
	saveUiState: typeof saveUiState;
}

export interface View {
	attach(container: HTMLElement, ctx: ViewContext): void;
	update(state: unknown, meta: ViewMeta): void;
	setActive?(active: boolean): void;
	/** Plugin events forwarded by the shell (e.g. `tree:reveal`). */
	onEvent?(topic: string, payload: unknown): void;
	destroy?(): void;
}

export type ViewFactory = () => View;

const factories = new Map<string, ViewFactory>();

export function registerView(id: string, factory: ViewFactory): void {
	factories.set(id, factory);
}

export function createView(id: string): View | null {
	const factory = factories.get(id);
	return factory ? factory() : null;
}
