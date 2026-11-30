import { Feature, FeatureContext, RpcHandler, descriptorOf } from './Feature';
import { FeatureDescriptor, SyncCompleteInfo } from '../shared/types';

export class UnknownMethodError extends Error {
	constructor(method: string) {
		super(`Unknown method: ${method}`);
		this.name = 'UnknownMethodError';
	}
}

export class FeatureRegistry {
	private features: Feature[] = [];
	private handlers = new Map<string, RpcHandler>();

	constructor(private ctx: FeatureContext) {}

	register(feature: Feature): void {
		if (this.features.some(existing => existing.id === feature.id)) {
			throw new Error(`Feature already registered: ${feature.id}`);
		}

		for (const method of Object.keys(feature.rpc ?? {})) {
			if (this.handlers.has(method)) throw new Error(`Duplicate RPC method: ${method}`);
		}

		this.features.push(feature);
		this.features.sort((a, b) => a.order - b.order);

		for (const [method, handler] of Object.entries(feature.rpc ?? {})) {
			this.handlers.set(method, handler);
		}
	}

	descriptors(): FeatureDescriptor[] {
		return this.features.map(descriptorOf);
	}

	has(id: string): boolean {
		return this.features.some(feature => feature.id === id);
	}

	async dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
		const handler = this.handlers.get(method);
		if (!handler) throw new UnknownMethodError(method);
		return handler(params, this.ctx);
	}

	async start(): Promise<void> {
		for (const feature of this.features) {
			if (!feature.onStart) continue;
			await this.guard(feature.id, () => feature.onStart!(this.ctx));
		}
	}

	async getStates(): Promise<Record<string, unknown>> {
		const states: Record<string, unknown> = {};
		for (const feature of this.features) {
			states[feature.id] = await this.guard(feature.id, () => feature.getState(this.ctx));
		}
		return states;
	}

	async onNoteSelected(noteId: string | null): Promise<void> {
		for (const feature of this.features) {
			if (!feature.onNoteSelected) continue;
			await this.guard(feature.id, () => feature.onNoteSelected!(noteId, this.ctx));
		}
	}

	async onNoteChanged(noteId: string): Promise<void> {
		for (const feature of this.features) {
			if (!feature.onNoteChanged) continue;
			await this.guard(feature.id, () => feature.onNoteChanged!(noteId, this.ctx));
		}
	}

	async onSettingsChanged(keys: string[]): Promise<void> {
		for (const feature of this.features) {
			if (!feature.onSettingsChanged) continue;
			await this.guard(feature.id, () => feature.onSettingsChanged!(keys, this.ctx));
		}
	}

	async onSyncStart(): Promise<void> {
		for (const feature of this.features) {
			if (!feature.onSyncStart) continue;
			await this.guard(feature.id, () => feature.onSyncStart!(this.ctx));
		}
	}

	async onSyncComplete(event: SyncCompleteInfo): Promise<void> {
		for (const feature of this.features) {
			if (!feature.onSyncComplete) continue;
			await this.guard(feature.id, () => feature.onSyncComplete!(event, this.ctx));
		}
	}

	dispose(): void {
		for (const feature of this.features) feature.dispose?.();
		this.features = [];
		this.handlers.clear();
	}

	/** Feature failures must never break the panel or other features. */
	private async guard<T>(featureId: string, fn: () => Promise<T>): Promise<T | undefined> {
		try {
			return await fn();
		} catch (error) {
			this.ctx.logger.error(`Feature "${featureId}" failed`, error);
			return undefined;
		}
	}
}
