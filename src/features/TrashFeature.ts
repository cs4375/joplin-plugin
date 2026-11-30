import { JoplinAdapter, FolderRecord, NoteRecord } from '../adapter/JoplinAdapter';
import { folderPath, folderSubtreeIds } from '../core/NotebookTree';
import { groupRevisionsByNote } from '../core/revisionHistory';
import { daysLeft, isExpired, purgeTime } from '../core/retention';
import { Feature, FeatureContext, RpcHandler } from './Feature';
import { Logger } from '../logger';
import { BacklinksFeature } from './BacklinksFeature';
import { RevisionGroup, RevisionRecord, TrashFolder, TrashNote, TrashPolicy, TrashState } from '../shared/types';

const HISTORY_CACHE_TTL = 30_000;

function clamp(value: unknown, min: number, max: number, fallback: number): number {
	const parsed = typeof value === 'number' ? value : Number(value);
	if (!Number.isFinite(parsed)) return fallback;
	return Math.min(max, Math.max(min, Math.round(parsed)));
}

function requireString(value: unknown, name: string): string {
	if (typeof value !== 'string' || !value) throw new Error(`缺少 ${name}`);
	return value;
}

/**
 * Trash + note history manager.
 *
 * Everything here is read-only until the user explicitly clicks an action
 * (restore / delete permanently / empty trash / restore a revision), and every
 * destructive action goes through a confirmation dialog.
 */
export class TrashFeature implements Feature {
	readonly id = 'trash';
	readonly title = '回收站';
	readonly icon = 'trash';
	readonly order = 50;
	readonly stateMethod = 'trash.get';

	private refreshTimer: ReturnType<typeof setTimeout> | null = null;
	private historySource: { revisions: RevisionRecord[]; notes: NoteRecord[]; at: number } | null = null;

	constructor(
		private adapter: JoplinAdapter,
		private backlinks: BacklinksFeature,
		private logger: Logger,
	) {}

	readonly rpc: Record<string, RpcHandler> = {
		'trash.get': async (_params, ctx) => this.buildState(ctx),
		'trash.restore': async (params, ctx) => {
			const noteId = requireString(params.noteId, 'noteId');
			const note = await this.findNote(ctx, noteId);
			if (!note) throw new Error('回收站中找不到该笔记');

			const folders = await ctx.adapter.listFolders(true);
			const parent = folders.find(folder => folder.id === note.parentId);
			if (parent && parent.deletedTime > 0) {
				throw new Error('所属笔记本也在回收站，请先在回收站中恢复该笔记本');
			}

			await ctx.adapter.restoreNote(noteId);
			this.logger.info(`restored note ${noteId}`);
			this.backlinks.scheduleRebuild(ctx);
			this.invalidateHistoryCache();
			await this.refresh(ctx, true);
			return { restored: true };
		},
		'trash.restoreFolder': async (params, ctx) => {
			const folderId = requireString(params.folderId, 'folderId');
			const folders = await ctx.adapter.listFolders(true);
			const folder = folders.find(entry => entry.id === folderId);
			if (!folder || folder.deletedTime <= 0) throw new Error('回收站中找不到该笔记本');

			const parent = folders.find(entry => entry.id === folder.parentId);
			if (parent && parent.deletedTime > 0) {
				throw new Error('上级笔记本也在回收站，请先恢复上级笔记本');
			}

			const subtree = folderSubtreeIds(folders, folderId);
			const notes = await ctx.adapter.trashNotes();

			// Resetting `deleted_time` through the data API only restores the notebook
			// itself, so restore the nested notebooks and their notes explicitly.
			const byId = new Map(folders.map(entry => [entry.id, entry]));
			for (const id of subtree) {
				const entry = byId.get(id);
				if (entry && entry.deletedTime > 0) await ctx.adapter.restoreFolder(id);
			}

			const subtreeIds = new Set(subtree);
			for (const note of notes) {
				if (subtreeIds.has(note.parentId)) await ctx.adapter.restoreNote(note.id);
			}

			this.logger.info(`restored folder ${folderId} (${subtree.length} notebooks)`);
			this.backlinks.scheduleRebuild(ctx);
			this.invalidateHistoryCache();
			await this.refresh(ctx, true);
			return { restored: true };
		},
		'trash.delete': async (params, ctx) => {
			const noteId = requireString(params.noteId, 'noteId');
			const note = await this.findNote(ctx, noteId);
			const title = note?.title ?? noteId;
			const ok = await ctx.adapter.confirm(`永久删除笔记「${title}」？此操作不可恢复。`, '永久删除');
			if (!ok) return { deleted: false };

			await ctx.adapter.deleteNotePermanently(noteId);
			this.logger.info(`permanently deleted note ${noteId}`);
			this.invalidateHistoryCache();
			await this.refresh(ctx, true);
			return { deleted: true };
		},
		'trash.deleteFolder': async (params, ctx) => {
			const folderId = requireString(params.folderId, 'folderId');
			const folder = await this.findFolder(ctx, folderId);
			const title = folder?.title ?? folderId;
			const ok = await ctx.adapter.confirm(`永久删除笔记本「${title}」及其子笔记本与笔记？此操作不可恢复。`, '永久删除');
			if (!ok) return { deleted: false };

			await ctx.adapter.deleteFolderPermanently(folderId);
			this.logger.info(`permanently deleted folder ${folderId}`);
			this.invalidateHistoryCache();
			await this.refresh(ctx, true);
			return { deleted: true };
		},
		'trash.open': async (params, ctx) => {
			const noteId = requireString(params.noteId, 'noteId');
			await ctx.adapter.openNote(noteId);
			return { opened: true };
		},
		'trash.preview': async (params, ctx) => {
			const noteId = requireString(params.noteId, 'noteId');
			const preview = await ctx.adapter.notePreview(noteId);
			if (!preview) throw new Error('无法读取该笔记内容');
			return preview;
		},
		'trash.empty': async (_params, ctx) => {
			// Our own confirmation first, then Joplin's own confirmation dialog.
			const ok = await ctx.adapter.confirm('清空回收站会永久删除其中所有笔记与笔记本，且无法恢复。继续？', '继续');
			if (!ok) return { emptied: false };

			await ctx.adapter.emptyTrash();
			this.invalidateHistoryCache();
			await this.refresh(ctx, true);
			return { emptied: true };
		},
		'trash.restoreRevision': async (params, ctx) => {
			const noteId = requireString(params.noteId, 'noteId');
			const noteTitle = typeof params.noteTitle === 'string' ? params.noteTitle : '';
			const reverseIndex = typeof params.reverseIndex === 'number' ? Math.max(0, Math.floor(params.reverseIndex)) : 0;
			const ok = await ctx.adapter.confirm(`用笔记「${noteTitle || noteId}」的这个历史版本覆盖当前内容？当前内容会先保存为新的历史版本。`, '恢复此版本');
			if (!ok) return { restored: false };

			await ctx.adapter.restoreRevision(noteId, reverseIndex);
			this.logger.info(`restored revision #${reverseIndex} of note ${noteId}`);
			this.invalidateHistoryCache();
			await this.refresh(ctx, true);
			return { restored: true };
		},
		'trash.deleteRevision': async (params, ctx) => {
			const revisionId = requireString(params.revisionId, 'revisionId');
			const noteTitle = typeof params.noteTitle === 'string' ? params.noteTitle : '';
			const ok = await ctx.adapter.confirm(`删除笔记「${noteTitle || '该笔记'}」的这个历史版本？此操作不可恢复。`, '删除');
			if (!ok) return { deleted: false };

			await ctx.adapter.deleteRevision(revisionId);
			this.invalidateHistoryCache();
			await this.refresh(ctx, true);
			return { deleted: true };
		},
		'trash.deleteHistory': async (params, ctx) => {
			const noteId = requireString(params.noteId, 'noteId');
			const noteTitle = typeof params.noteTitle === 'string' ? params.noteTitle : '';
			const ok = await ctx.adapter.confirm(`删除笔记「${noteTitle || noteId}」的全部历史版本？此操作不可恢复。`, '删除全部历史');
			if (!ok) return { deleted: false };

			await ctx.adapter.deleteNoteHistory(noteId);
			this.invalidateHistoryCache();
			await this.refresh(ctx, true);
			return { deleted: true };
		},
	};

	async getState(ctx: FeatureContext): Promise<TrashState> {
		return this.buildState(ctx);
	}

	async onNoteSelected(_noteId: string | null, ctx: FeatureContext): Promise<void> {
		await this.refresh(ctx, true);
	}

	async onNoteChanged(_noteId: string, ctx: FeatureContext): Promise<void> {
		if (this.refreshTimer) clearTimeout(this.refreshTimer);
		this.refreshTimer = setTimeout(() => {
			this.refreshTimer = null;
			void this.refresh(ctx, true);
		}, 800);
	}

	async onSyncComplete(_event: { withErrors: boolean }, ctx: FeatureContext): Promise<void> {
		this.invalidateHistoryCache();
		await this.refresh(ctx, true);
	}

	dispose(): void {
		if (this.refreshTimer) clearTimeout(this.refreshTimer);
		this.refreshTimer = null;
	}

	private async refresh(ctx: FeatureContext, broadcast: boolean): Promise<void> {
		const state = await this.buildState(ctx);
		if (broadcast) ctx.broadcast('feature:state', { featureId: this.id, state });
	}

	private invalidateHistoryCache(): void {
		this.historySource = null;
	}

	private async loadHistorySource(ctx: FeatureContext): Promise<{ revisions: RevisionRecord[]; notes: NoteRecord[] }> {
		if (this.historySource && Date.now() - this.historySource.at < HISTORY_CACHE_TTL) return this.historySource;

		try {
			const [revisions, notes] = await Promise.all([
				ctx.adapter.listAllRevisions(),
				ctx.adapter.allNotes(),
			]);
			this.historySource = { revisions, notes, at: Date.now() };
		} catch (error) {
			this.logger.warn('could not load revision history', error);
			this.historySource = { revisions: [], notes: [], at: Date.now() };
		}

		return this.historySource;
	}

	private async buildHistory(
		ctx: FeatureContext,
		trashNotes: TrashNote[],
		folders: FolderRecord[],
		policy: TrashPolicy,
	): Promise<RevisionGroup[]> {
		const source = await this.loadHistorySource(ctx);

		const noteMeta = new Map<string, { title: string; parentId: string; deleted: boolean }>();
		for (const note of source.notes) {
			noteMeta.set(note.id, { title: note.title, parentId: note.parentId, deleted: note.deleted });
		}
		for (const note of trashNotes) {
			noteMeta.set(note.id, { title: note.title, parentId: note.parentId, deleted: true });
		}

		const folderMeta = new Map<string, { title: string; deleted: boolean }>();
		for (const folder of folders) {
			folderMeta.set(folder.id, { title: folder.title, deleted: folder.deletedTime > 0 });
		}

		return groupRevisionsByNote(source.revisions, noteMeta, folderMeta, policy);
	}

	private async findNote(ctx: FeatureContext, noteId: string): Promise<TrashNote | null> {
		const state = await this.buildState(ctx);
		return state.notes.find(note => note.id === noteId) ?? null;
	}

	private async findFolder(ctx: FeatureContext, folderId: string): Promise<TrashFolder | null> {
		const state = await this.buildState(ctx);
		return state.folders.find(folder => folder.id === folderId) ?? null;
	}

	private async buildState(ctx: FeatureContext): Promise<TrashState> {
		const global = await ctx.adapter.globalValues([
			'trash.autoDeletionEnabled',
			'trash.ttlDays',
			'revisionService.enabled',
			'revisionService.ttlDays',
		]);

		const policy: TrashPolicy = {
			autoDeletionEnabled: global['trash.autoDeletionEnabled'] !== false,
			ttlDays: clamp(global['trash.ttlDays'], 1, 300, 90),
			revisionsEnabled: global['revisionService.enabled'] !== false,
			revisionTtlDays: clamp(global['revisionService.ttlDays'], 1, 99999, 90),
		};

		const [notes, folders] = await Promise.all([
			ctx.adapter.trashNotes(),
			ctx.adapter.listFolders(true),
		]);

		const folderTitles = new Map(folders.map(folder => [folder.id, folder]));
		const now = Date.now();

		const trashFolders: TrashFolder[] = folders
			.filter(folder => folder.deletedTime > 0)
			.map(folder => {
				const parent = folderTitles.get(folder.parentId);
				const parentPath = folderPath(folders, folder.parentId);
				const purgeAt = policy.autoDeletionEnabled ? purgeTime(folder.deletedTime, policy.ttlDays, now) : null;
				return {
					id: folder.id,
					title: folder.title,
					parentId: folder.parentId,
					parentTitle: parentPath
						? (parent && parent.deletedTime > 0 ? `${parentPath}（已删除）` : parentPath)
						: '（根目录）',
					deletedTime: folder.deletedTime,
					purgeAt,
					expired: isExpired(purgeAt, now),
				};
			});

		const trashNotes: TrashNote[] = notes.map(note => {
			const folder = folderTitles.get(note.parentId);
			const purgeAt = policy.autoDeletionEnabled ? purgeTime(note.deletedTime, policy.ttlDays, now) : null;
			return {
				id: note.id,
				title: note.title,
				parentId: note.parentId,
				folderTitle: folder
					? (folder.deletedTime > 0 ? `${folder.title}（已删除）` : folder.title)
					: '（笔记本已删除）',
				deletedTime: note.deletedTime,
				updatedTime: note.updatedTime,
				purgeAt,
				expired: isExpired(purgeAt, now),
			};
		});

		const history = await this.buildHistory(ctx, trashNotes, folders, policy);

		return {
			notes: trashNotes,
			folders: trashFolders,
			policy,
			history,
		};
	}

	/** Exposed for the UI footer: human readable summary of the purge rules. */
	static describePolicy(policy: TrashPolicy): string {
		const parts: string[] = [];
		parts.push(policy.autoDeletionEnabled
			? `回收站保留 ${policy.ttlDays} 天（启动时 + 每 18 小时清理）`
			: '回收站自动清理已关闭');
		parts.push(policy.revisionsEnabled
			? `历史保留 ${policy.revisionTtlDays} 天（每 10 分钟整理）`
			: '历史记录已关闭');
		return parts.join(' · ');
	}
}

export function formatDaysLeft(purgeAt: number | null): string {
	if (purgeAt === null) return '不会自动删除';
	const left = daysLeft(purgeAt);
	return left <= 0 ? '已过期' : `约 ${left} 天后自动删除`;
}
