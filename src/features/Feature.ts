import { JoplinAdapter } from '../adapter/JoplinAdapter';
import { Logger } from '../logger';
import { AppSettings, BacklinksSettings, FeatureDescriptor, GraphSettings, IndexSettings, MentionsSettings, SyncCompleteInfo, TocSettings, UiState } from '../shared/types';

export type RpcHandler = (params: Record<string, unknown>, ctx: FeatureContext) => Promise<unknown>;

export interface FeatureContext {
	adapter: JoplinAdapter;
	logger: Logger;
	settings(): Promise<TocSettings>;
	backlinksSettings(): Promise<BacklinksSettings>;
	indexSettings(): Promise<IndexSettings>;
	mentionsSettings(): Promise<MentionsSettings>;
	graphSettings(): Promise<GraphSettings>;
	appSettings(): Promise<AppSettings>;
	uiState(): Promise<UiState>;
	broadcast(topic: string, payload: unknown): void;
}

/**
 * A Feature is the only extension point of the plugin.
 *
 * Adding a feature = one file here + one view file in the webview + registering
 * it in `src/index.ts`. Panel management, RPC routing and the shell stay untouched.
 */
export interface Feature {
	/** Stable id, also used by the webview view registry. */
	id: string;
	title: string;
	icon?: string;
	order: number;

	/** RPC method that returns a fresh snapshot for this feature. */
	stateMethod: string;

	/** Initial snapshot, also returned by `app.boot`. */
	getState(ctx: FeatureContext): Promise<unknown>;

	/** Webview -> plugin requests, keyed by globally unique method name. */
	rpc?: Record<string, RpcHandler>;

	onStart?(ctx: FeatureContext): Promise<void>;
	onNoteSelected?(noteId: string | null, ctx: FeatureContext): Promise<void>;
	onNoteChanged?(noteId: string, ctx: FeatureContext): Promise<void>;
	onSettingsChanged?(keys: string[], ctx: FeatureContext): Promise<void>;
	onSyncStart?(ctx: FeatureContext): Promise<void>;
	onSyncComplete?(event: SyncCompleteInfo, ctx: FeatureContext): Promise<void>;

	dispose?(): void;
}

export function descriptorOf(feature: Feature): FeatureDescriptor {
	return {
		id: feature.id,
		title: feature.title,
		icon: feature.icon,
		order: feature.order,
		stateMethod: feature.stateMethod,
	};
}
