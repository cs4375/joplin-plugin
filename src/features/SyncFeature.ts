import { FolderRecord, JoplinAdapter } from '../adapter/JoplinAdapter';
import { folderPath } from '../core/NotebookTree';
import { diffNoteSnapshots, NoteSnapshotEntry, SyncDiffChange } from '../core/syncDiff';
import { Feature, FeatureContext, RpcHandler } from './Feature';
import { Logger } from '../logger';
import { SyncCompleteInfo, SyncNoteChange, SyncSession, SyncState } from '../shared/types';
import { SyncHistoryStore, SyncSnapshot } from '../persistence/SyncHistoryStore';

const MAX_SESSIONS = 50;
const MAX_CHANGES = 200;

function requireString(value: unknown, name: string): string {
	if (typeof value !== 'string' || !value) throw new Error(`缺少 ${name}`);
	return value;
}

/**
 * Sync history manager.
 *
 * Joplin only exposes sync start/complete events, so the plugin records its own
 * sessions and diffs the note snapshot saved after the previous sync. Changes
 * made locally before a sync are included, but cannot be attributed to a
 * specific device, and history before the plugin started cannot be rebuilt.
 */
export class SyncFeature implements Feature {
	readonly id = 'sync';
	readonly title = '同步';
	readonly icon = 'history';
	readonly order = 70;
	readonly stateMethod = 'sync.get';

	private store: SyncHistoryStore;
	private sessions: SyncSession[] = [];
	private runningSince: number | null = null;
	private lastSnapshotAt: number | null = null;
	private storedSnapshot: SyncSnapshot | null = null;
	private loaded = false;
	private loadPromise: Promise<void> | null = null;

	constructor(private adapter: JoplinAdapter, private logger: Logger) {
		this.store = new SyncHistoryStore(logger);
	}

	readonly rpc: Record<string, RpcHandler> = {
		'sync.get': async (_params, ctx) => this.getState(ctx),
		'sync.clear': async (_params, ctx) => {
			const ok = await ctx.adapter.confirm('清空同步历史？只删除插件记录的同步会话，不影响笔记或 Joplin 同步数据。', '清空同步历史');
			if (!ok) return { cleared: false };

			this.sessions = [];
			await this.store.clearSessions();
			await this.broadcastState(ctx);
			return { cleared: true };
		},
		'sync.openNote': async (params, ctx) => {
			const noteId = requireString(params.noteId, 'noteId');
			await ctx.adapter.openNote(noteId);
			return { opened: true };
		},
	};

	async getState(ctx: FeatureContext): Promise<SyncState> {
		await this.ensureLoaded();
		return {
			sessions: this.sessions.slice(),
			runningSince: this.runningSince,
			lastSnapshotAt: this.lastSnapshotAt,
			limits: { maxSessions: MAX_SESSIONS, maxChanges: MAX_CHANGES },
		};
	}

	async onStart(ctx: FeatureContext): Promise<void> {
		await this.ensureLoaded();
		await this.broadcastState(ctx);
	}

	async onSyncStart(ctx: FeatureContext): Promise<void> {
		await this.ensureLoaded();
		this.runningSince = Date.now();
		await this.broadcastState(ctx);
	}

	async onSyncComplete(event: SyncCompleteInfo, ctx: FeatureContext): Promise<void> {
		await this.ensureLoaded();
		const finishedAt = Date.now();
		const baseline = this.storedSnapshot;
		const startedAt = this.runningSince ?? baseline?.at ?? finishedAt;

		let after: SyncSnapshot | null = null;
		try {
			after = await this.captureSnapshot(ctx);
		} catch (error) {
			this.logger.warn('could not capture post-sync snapshot', error);
		}

		const diff = after
			? diffNoteSnapshots(baseline?.notes ?? null, after.notes, MAX_CHANGES)
			: diffNoteSnapshots(null, [], MAX_CHANGES);
		const changes = after ? await this.withFolderTitles(ctx, diff.changes) : [];

		const session: SyncSession = {
			id: `${startedAt}-${finishedAt}`,
			startedAt,
			finishedAt,
			durationMs: Math.max(0, finishedAt - startedAt),
			withErrors: event.withErrors === true,
			baselineAt: after ? (baseline?.at ?? null) : null,
			counts: diff.counts,
			changes,
			changesTruncated: diff.truncated,
		};

		this.sessions = [session, ...this.sessions].slice(0, MAX_SESSIONS);
		if (after) {
			this.storedSnapshot = after;
			this.lastSnapshotAt = after.at;
			await this.store.saveSnapshot(after);
		}
		await this.store.saveSessions(this.sessions);

		this.runningSince = null;
		await this.broadcastState(ctx);
	}

	private async ensureLoaded(): Promise<void> {
		if (this.loaded) return;
		if (this.loadPromise) return this.loadPromise;

		this.loadPromise = (async () => {
			const [sessions, snapshot] = await Promise.all([
				this.store.loadSessions(),
				this.store.loadSnapshot(),
			]);
			this.sessions = sessions.slice(0, MAX_SESSIONS);
			this.storedSnapshot = snapshot;
			this.lastSnapshotAt = snapshot?.at ?? null;
			this.loaded = true;
		})();

		try {
			await this.loadPromise;
		} finally {
			this.loadPromise = null;
		}
	}

	private async captureSnapshot(ctx: FeatureContext): Promise<SyncSnapshot> {
		const notes = await ctx.adapter.allNotes(true);
		const entries: NoteSnapshotEntry[] = notes.map(note => ({
			id: note.id,
			title: note.title,
			parentId: note.parentId,
			updatedTime: note.updatedTime,
			deletedTime: note.deletedTime,
		}));
		return { at: Date.now(), notes: entries };
	}

	private async withFolderTitles(ctx: FeatureContext, changes: SyncDiffChange[]): Promise<SyncNoteChange[]> {
		if (changes.length === 0) return [];

		let folders: FolderRecord[] = [];
		try {
			folders = await ctx.adapter.listFolders(true);
		} catch (error) {
			this.logger.warn('could not resolve folders for sync changes', error);
		}

		const byId = new Map(folders.map(folder => [folder.id, folder]));
		return changes.map(change => {
			const folder = byId.get(change.parentId);
			const path = folderPath(folders, change.parentId);
			const folderTitle = path
				? (folder && folder.deletedTime > 0 ? `${path}（已删除）` : path)
				: '（笔记本已删除）';

			return {
				noteId: change.id,
				title: change.title,
				folderTitle,
				kind: change.kind,
				updatedTime: change.updatedTime,
			};
		});
	}

	private async broadcastState(ctx: FeatureContext): Promise<void> {
		ctx.broadcast('feature:state', { featureId: this.id, state: await this.getState(ctx) });
	}
}
