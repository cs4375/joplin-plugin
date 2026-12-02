import { JoplinAdapter } from '../adapter/JoplinAdapter';
import { folderPath } from '../core/NotebookTree';
import { diffEntitySnapshots, emptyEntityCounts, SyncEntityDiffChange, SyncEntitySnapshotEntry } from '../core/syncDiff';
import { formatBytes } from '../core/retention';
import { Feature, FeatureContext, RpcHandler } from './Feature';
import { Logger } from '../logger';
import {
	SyncCompleteInfo,
	SyncEntityCountsByType,
	SyncEntityType,
	SyncItemChange,
	SyncSession,
	SyncState,
} from '../shared/types';
import { SyncHistoryStore, SyncSnapshot } from '../persistence/SyncHistoryStore';

const MAX_SESSIONS = 50;
const MAX_CHANGES = 200;

const ENTITY_TYPES: SyncEntityType[] = ['note', 'folder', 'tag', 'resource', 'revision'];

function requireString(value: unknown, name: string): string {
	if (typeof value !== 'string' || !value) throw new Error(`缺少 ${name}`);
	return value;
}

function emptyCountsByType(): SyncEntityCountsByType {
	return {
		note: emptyEntityCounts(),
		folder: emptyEntityCounts(),
		tag: emptyEntityCounts(),
		resource: emptyEntityCounts(),
		revision: emptyEntityCounts(),
	};
}

/**
 * Sync history manager.
 *
 * Joplin only exposes sync start/complete events, so the plugin records its own
 * sessions and diffs the snapshots saved after the previous sync. Notes,
 * notebooks, tags, resources and revisions are covered; Joplin-internal items
 * (settings, master keys, sync info) are not exposed through the data API.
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
		await this.ensureCompleteBaseline(ctx);
		await this.broadcastState(ctx);
	}

	/** Fill entity types missing from a legacy/partial snapshot so the next sync can compare all of them. */
	private async ensureCompleteBaseline(ctx: FeatureContext): Promise<void> {
		// Never capture a baseline while a sync is already running, otherwise early
		// changes from this sync would be swallowed into the baseline.
		if (this.runningSince) return;

		const missing = this.storedSnapshot
			? ENTITY_TYPES.filter(type => !Array.isArray(this.storedSnapshot!.entities[type]))
			: ENTITY_TYPES.slice();
		if (missing.length === 0) return;

		try {
			const captured = await this.captureSnapshot(ctx);
			const existing = this.storedSnapshot?.entities ?? {};
			const entities = { ...captured.entities };
			for (const type of ENTITY_TYPES) {
				const current = existing[type];
				if (Array.isArray(current)) entities[type] = current;
			}

			this.storedSnapshot = { at: captured.at, entities };
			this.lastSnapshotAt = captured.at;
			await this.store.saveSnapshot(this.storedSnapshot);
			this.logger.info(`sync baseline initialized: ${missing.join(', ')}`);
		} catch (error) {
			this.logger.warn('could not initialize sync baseline', error);
		}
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
		const startedAt = this.runningSince;

		let after: SyncSnapshot | null = null;
		try {
			after = await this.captureSnapshot(ctx);
		} catch (error) {
			this.logger.warn('could not capture post-sync snapshot', error);
		}

		const counts = emptyCountsByType();
		let changes: SyncItemChange[] = [];
		let baselineMissingTypes: SyncEntityType[] = [];
		let truncated = false;

		if (after) {
			const noteTitles = new Map((after.entities.note ?? []).map(note => [note.id, note.title]));
			for (const type of ENTITY_TYPES) {
				const previousEntries = baseline?.entities?.[type];
				const previous = Array.isArray(previousEntries) ? previousEntries : null;
				const current = after.entities[type] ?? [];
				const result = diffEntitySnapshots(previous, current, MAX_CHANGES);
				counts[type] = result.counts;
				if (result.baselineMissing) baselineMissingTypes.push(type);
				if (result.truncated) truncated = true;
				for (const change of result.changes) {
					changes.push(this.toItemChange(change, type, after.entities.folder ?? [], noteTitles));
				}
			}

			changes.sort((a, b) => b.updatedTime - a.updatedTime);
			if (changes.length > MAX_CHANGES) {
				changes = changes.slice(0, MAX_CHANGES);
				truncated = true;
			}
		} else {
			baselineMissingTypes = ENTITY_TYPES.slice();
		}

		const session: SyncSession = {
			id: `${startedAt ?? finishedAt}-${finishedAt}`,
			startedAt: startedAt ?? finishedAt,
			finishedAt,
			durationMs: startedAt ? Math.max(0, finishedAt - startedAt) : 0,
			withErrors: event.withErrors === true,
			baselineAt: after ? (baseline?.at ?? null) : null,
			counts,
			changes,
			changesTruncated: truncated,
			baselineMissingTypes,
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
		const [notes, folders, tags, resources, revisions] = await Promise.all([
			ctx.adapter.allNotes(true),
			ctx.adapter.listFolders(true),
			ctx.adapter.listTagsDetailed(),
			ctx.adapter.listResourcesDetailed(),
			ctx.adapter.listAllRevisions(),
		]);

		const noteEntries: SyncEntitySnapshotEntry[] = notes.map(note => ({
			id: note.id,
			title: note.title,
			parentId: note.parentId,
			updatedTime: note.updatedTime,
			deletedTime: note.deletedTime,
			detail: '',
		}));
		const folderEntries: SyncEntitySnapshotEntry[] = folders.map(folder => ({
			id: folder.id,
			title: folder.title,
			parentId: folder.parentId,
			updatedTime: folder.updatedTime,
			deletedTime: folder.deletedTime,
			detail: '',
		}));
		const tagEntries: SyncEntitySnapshotEntry[] = tags.map(tag => ({
			id: tag.id,
			title: tag.title,
			parentId: '',
			updatedTime: tag.updatedTime,
			deletedTime: 0,
			detail: '',
		}));
		const resourceEntries: SyncEntitySnapshotEntry[] = resources.map(resource => ({
			id: resource.id,
			title: resource.title,
			parentId: '',
			updatedTime: resource.updatedTime,
			deletedTime: 0,
			detail: `${resource.mime || '未知类型'} · ${formatBytes(resource.size)}`,
		}));
		const revisionEntries: SyncEntitySnapshotEntry[] = revisions.map(revision => ({
			id: revision.id,
			title: '',
			parentId: revision.noteId,
			updatedTime: revision.updatedTime,
			deletedTime: 0,
			detail: '',
		}));

		return {
			at: Date.now(),
			entities: {
				note: noteEntries,
				folder: folderEntries,
				tag: tagEntries,
				resource: resourceEntries,
				revision: revisionEntries,
			},
		};
	}

	private toItemChange(
		change: SyncEntityDiffChange,
		type: SyncEntityType,
		folders: SyncEntitySnapshotEntry[],
		noteTitles: Map<string, string>,
	): SyncItemChange {
		if (type === 'note' || type === 'folder') {
			const path = folderPath(folders, change.parentId);
			const parent = folders.find(folder => folder.id === change.parentId);
			const detail = path
				? (parent && parent.deletedTime > 0 ? `${path}（已删除）` : path)
				: (type === 'folder' ? '（根目录）' : '（笔记本已删除）');
			return {
				id: change.id,
				type,
				title: change.title,
				detail,
				kind: change.kind,
				updatedTime: change.updatedTime,
			};
		}

		if (type === 'revision') {
			const noteTitle = noteTitles.get(change.parentId);
			return {
				id: change.id,
				type,
				title: noteTitle || '历史版本',
				detail: noteTitle ? `笔记：${noteTitle}` : `笔记 ${change.parentId.slice(0, 8)}`,
				kind: change.kind,
				updatedTime: change.updatedTime,
			};
		}

		if (type === 'resource') {
			return {
				id: change.id,
				type,
				title: change.title || '(未命名附件)',
				detail: change.detail || '附件',
				kind: change.kind,
				updatedTime: change.updatedTime,
			};
		}

		return {
			id: change.id,
			type,
			title: change.title,
			detail: '标签',
			kind: change.kind,
			updatedTime: change.updatedTime,
		};
	}

	private async broadcastState(ctx: FeatureContext): Promise<void> {
		ctx.broadcast('feature:state', { featureId: this.id, state: await this.getState(ctx) });
	}
}
