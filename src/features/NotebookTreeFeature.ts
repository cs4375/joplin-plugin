import { JoplinAdapter } from '../adapter/JoplinAdapter';
import { ancestorFolderIds } from '../core/NotebookTree';
import { Logger } from '../logger';
import { Feature, FeatureContext, RpcHandler } from './Feature';
import { FolderInfo, NotebookTreeState, TreeNotesPage, TreeRevealResult } from '../shared/types';

const FOLDER_CACHE_TTL = 20_000;

/**
 * M3 feature: a navigable notebook/note tree for the whole profile.
 *
 * The folder list is small and fetched once (with a short cache); notes are
 * loaded lazily per folder, so opening the panel never scans every note.
 */
export class NotebookTreeFeature implements Feature {
	readonly id = 'tree';
	readonly title = '目录';
	readonly icon = 'folder-tree';
	readonly order = 30;
	readonly stateMethod = 'tree.get';

	private folderCache: { folders: FolderInfo[]; at: number } | null = null;

	constructor(private adapter: JoplinAdapter, private logger: Logger) {}

	readonly rpc: Record<string, RpcHandler> = {
		'tree.get': async () => this.getState(),
		'tree.refresh': async () => {
			this.folderCache = null;
			return this.getState();
		},
		'tree.getChildren': async (params, ctx): Promise<TreeNotesPage> => {
			const folderId = typeof params.folderId === 'string' ? params.folderId : '';
			if (!folderId) throw new Error('缺少 folderId');
			const page = typeof params.page === 'number' && params.page > 0 ? Math.floor(params.page) : 1;
			const result = await ctx.adapter.folderNotes(folderId, page);
			return { ...result, page };
		},
		'tree.reveal': async (params, ctx): Promise<TreeRevealResult> => {
			const noteId = typeof params.noteId === 'string' ? params.noteId : '';
			if (!noteId) throw new Error('缺少 noteId');

			const folderId = await ctx.adapter.noteParentId(noteId);
			if (!folderId) return { folderId: '', ancestors: [] };

			const { folders } = await this.getState();
			return { folderId, ancestors: ancestorFolderIds(folders, folderId) };
		},
		'tree.openNote': async (params, ctx) => {
			const noteId = typeof params.noteId === 'string' ? params.noteId : '';
			if (!noteId) throw new Error('缺少 noteId');
			await ctx.adapter.openNote(noteId);
			return { opened: true };
		},
		'tree.openFolder': async (params, ctx) => {
			const folderId = typeof params.folderId === 'string' ? params.folderId : '';
			if (!folderId) throw new Error('缺少 folderId');
			return { opened: await ctx.adapter.openFolder(folderId) };
		},
	};

	async getState(): Promise<NotebookTreeState> {
		return { folders: await this.folders() };
	}

	async onSyncComplete(_event: { withErrors: boolean }, ctx: FeatureContext): Promise<void> {
		this.folderCache = null;
		ctx.broadcast('feature:state', { featureId: this.id, state: await this.getState() });
	}

	async onNoteChanged(_noteId: string, ctx: FeatureContext): Promise<void> {
		// Note titles in the tree would otherwise go stale; refresh lazily.
		this.folderCache = null;
		void ctx;
	}

	private async folders(): Promise<FolderInfo[]> {
		if (this.folderCache && Date.now() - this.folderCache.at < FOLDER_CACHE_TTL) {
			return this.folderCache.folders;
		}

		try {
			const folders = await this.adapter.listFolders();
			this.folderCache = { folders, at: Date.now() };
			return folders;
		} catch (error) {
			this.logger.warn('could not list folders', error);
			return this.folderCache?.folders ?? [];
		}
	}
}
