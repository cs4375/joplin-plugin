import { JoplinAdapter } from '../adapter/JoplinAdapter';
import { LinkIndex } from '../core/LinkIndex';
import { LinkIndexer, MentionOptions, toIndexedNote } from '../core/LinkIndexer';
import { MentionMatcher } from '../core/MentionMatcher';
import { buildMentionMatcher } from '../core/MentionMatcherFactory';
import { Feature, FeatureContext, RpcHandler } from './Feature';
import { Logger } from '../logger';
import { IndexStore } from '../persistence/IndexStore';
import {
	BacklinkRef,
	BacklinksState,
	IndexStats,
	MentionRef,
	OutgoingLink,
	UnresolvedLink,
} from '../shared/types';

const MAX_BACKLINKS = 500;
const MAX_MENTIONS = 200;

function emptyStats(): IndexStats {
	return { notes: 0, links: 0, unresolved: 0, state: 'idle', indexed: 0, lastBuiltAt: 0 };
}

/**
 * M2 + M4 feature: backlinks, outgoing links and unlinked mentions.
 *
 * The index is built in the background (full rebuild) and then kept up to date
 * from note change events. A cached index makes the panel usable immediately
 * after startup; the background rebuild then refreshes it.
 */
export class BacklinksFeature implements Feature {
	readonly id = 'backlinks';
	readonly title = '反链';
	readonly icon = 'link';
	readonly order = 20;
	readonly stateMethod = 'backlinks.get';

	private index = new LinkIndex();
	private matcher: MentionMatcher | null = null;
	private stats: IndexStats = emptyStats();
	private indexer: LinkIndexer;
	private store: IndexStore;
	private loaded = false;
	private loadPromise: Promise<void> | null = null;
	private rebuilding = false;
	private pendingRebuild = false;
	private pendingNotes = new Map<string, ReturnType<typeof setTimeout>>();
	private syncTimer: ReturnType<typeof setTimeout> | null = null;
	private rebuildTimer: ReturnType<typeof setTimeout> | null = null;
	private folderPaths = new Map<string, string>();
	private foldersLoadedAt = 0;

	constructor(private adapter: JoplinAdapter, private logger: Logger) {
		this.indexer = new LinkIndexer(adapter, logger);
		this.store = new IndexStore(logger);
	}

	readonly rpc: Record<string, RpcHandler> = {
		'backlinks.get': async (_params, ctx) => {
			await this.ensureIndex(ctx);
			return this.buildState(ctx);
		},
		'backlinks.jump': async (params, ctx) => {
			const sourceId = typeof params.sourceId === 'string' ? params.sourceId : '';
			if (!sourceId) throw new Error('缺少 sourceId');
			const lineText = typeof params.lineText === 'string' ? params.lineText : '';
			await ctx.adapter.openNoteAndScroll(sourceId, lineText || undefined);
			return { opened: true };
		},
		'backlinks.open': async (params, ctx) => {
			const noteId = typeof params.noteId === 'string' ? params.noteId : '';
			if (!noteId) throw new Error('缺少 noteId');
			await ctx.adapter.openNote(noteId);
			return { opened: true };
		},
		'index.status': async () => this.statusPayload(),
		'index.rebuild': async (_params, ctx) => {
			void this.runFullRebuild(ctx, true);
			return this.statusPayload();
		},
	};

	async onStart(ctx: FeatureContext): Promise<void> {
		await this.ensureIndex(ctx);
	}

	async getState(ctx: FeatureContext): Promise<BacklinksState> {
		await this.ensureIndex(ctx);
		return this.buildState(ctx);
	}

	async onNoteSelected(_noteId: string | null, ctx: FeatureContext): Promise<void> {
		ctx.broadcast('feature:state', { featureId: this.id, state: await this.buildState(ctx) });
	}

	async onNoteChanged(noteId: string, ctx: FeatureContext): Promise<void> {
		this.scheduleNoteReindex(noteId, ctx);
	}

	async onSyncComplete(_event: { withErrors: boolean }, ctx: FeatureContext): Promise<void> {
		this.foldersLoadedAt = 0;
		const settings = await ctx.indexSettings();
		if (!settings.autoRebuildOnSync) return;

		if (this.syncTimer) clearTimeout(this.syncTimer);
		this.syncTimer = setTimeout(() => {
			this.syncTimer = null;
			void this.runFullRebuild(ctx, true);
		}, 3000);
	}

	async onSettingsChanged(keys: string[], ctx: FeatureContext): Promise<void> {
		if (keys.some(key => key.startsWith('backlinks.'))) {
			ctx.broadcast('feature:state', { featureId: this.id, state: await this.buildState(ctx) });
		}

		if (keys.some(key => key.startsWith('mentions.'))) {
			// The matcher depends on titles/aliases, so a full rebuild is needed.
			this.scheduleFullRebuild(ctx, 800);
		}

		if (keys.includes('index.persist') && !(await ctx.indexSettings()).persist) {
			await this.store.clear();
		}
	}

	dispose(): void {
		for (const timer of this.pendingNotes.values()) clearTimeout(timer);
		this.pendingNotes.clear();
		if (this.syncTimer) clearTimeout(this.syncTimer);
		if (this.rebuildTimer) clearTimeout(this.rebuildTimer);
		this.syncTimer = null;
		this.rebuildTimer = null;
	}

	/** Public accessors used by the graph / trash / resources features. */
	scheduleRebuild(ctx: FeatureContext): void {
		this.scheduleFullRebuild(ctx, 1000);
	}

	getIndex(): LinkIndex {
		return this.index;
	}

	getStats(): IndexStats {
		return this.stats;
	}

	async ensureIndex(ctx: FeatureContext): Promise<void> {
		await this.ensureReady(ctx);
	}

	private statusPayload() {
		return {
			state: this.stats.state,
			indexed: this.stats.indexed,
			notes: this.stats.notes,
			links: this.stats.links,
			unresolved: this.stats.unresolved,
			lastBuiltAt: this.stats.lastBuiltAt,
			error: this.stats.error,
		};
	}

	private emitStatus(ctx: FeatureContext): void {
		ctx.broadcast('index:status', this.statusPayload());
	}

	/** Loads the cached index (if any) and schedules a background rebuild. */
	private async ensureReady(ctx: FeatureContext): Promise<void> {
		if (this.loaded) return;
		if (this.loadPromise) {
			await this.loadPromise;
			return;
		}

		this.loadPromise = (async () => {
			this.loaded = true;
			const settings = await ctx.indexSettings();

			if (settings.persist) {
				const cached = await this.store.load();
				if (cached) {
					this.index = cached;
					this.rebuildMatcher(ctx);
					const summary = cached.summary();
					this.stats = {
						...this.stats,
						...summary,
						state: 'ready',
						indexed: summary.notes,
						lastBuiltAt: cached.builtAt,
					};
					this.logger.info(`index cache loaded: ${summary.notes} notes`);
					this.emitStatus(ctx);
					// Refresh in the background; the cached data is already usable.
					void this.runFullRebuild(ctx, false);
					return;
				}
			}

			void this.runFullRebuild(ctx, false);
		})();

		try {
			await this.loadPromise;
		} finally {
			this.loadPromise = null;
		}
	}

	private async mentionOptions(ctx: FeatureContext): Promise<MentionOptions> {
		const settings = await ctx.mentionsSettings();
		return { enabled: settings.enabled, minTitleLength: settings.minTitleLength, aliases: settings.aliases };
	}

	/** Rebuilds the matcher from the current index titles (no API calls). */
	private async rebuildMatcher(ctx: FeatureContext): Promise<void> {
		const settings = await ctx.mentionsSettings();
		if (!settings.enabled) {
			this.matcher = null;
			return;
		}

		const titles: { id: string; title: string }[] = [];
		for (const id of this.index.noteIds()) {
			const note = this.index.getNote(id);
			if (note) titles.push({ id: note.id, title: note.title });
		}

		this.matcher = buildMentionMatcher(titles, settings.aliases, settings.minTitleLength);
	}

	private scheduleFullRebuild(ctx: FeatureContext, delay: number): void {
		if (this.rebuildTimer) clearTimeout(this.rebuildTimer);
		this.rebuildTimer = setTimeout(() => {
			this.rebuildTimer = null;
			void this.runFullRebuild(ctx, true);
		}, delay);
	}

	private async runFullRebuild(ctx: FeatureContext, reportState: boolean): Promise<void> {
		if (this.rebuilding) {
			this.pendingRebuild = true;
			return;
		}
		this.rebuilding = true;

		this.stats = { ...this.stats, state: 'indexing', indexed: 0, error: undefined };
		this.emitStatus(ctx);

		try {
			const options = await this.mentionOptions(ctx);
			const { index, indexed, matcher } = await this.indexer.buildFull(options, processed => {
				this.stats = { ...this.stats, indexed: processed };
				if (processed % 500 === 0) this.emitStatus(ctx);
			});

			this.index = index;
			this.matcher = matcher;
			const summary = index.summary();
			this.stats = {
				...summary,
				state: 'ready',
				indexed,
				lastBuiltAt: index.builtAt,
			};
			this.emitStatus(ctx);

			const settings = await ctx.indexSettings();
			if (settings.persist) await this.store.save(index);

			if (reportState) {
				ctx.broadcast('feature:state', { featureId: this.id, state: await this.buildState(ctx) });
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.stats = { ...this.stats, state: 'error', error: message };
			this.logger.error('full index rebuild failed', error);
			this.emitStatus(ctx);
		} finally {
			this.rebuilding = false;
			if (this.pendingRebuild) {
				this.pendingRebuild = false;
				void this.runFullRebuild(ctx, reportState);
			}
		}
	}

	private scheduleNoteReindex(noteId: string, ctx: FeatureContext): void {
		const existing = this.pendingNotes.get(noteId);
		if (existing) clearTimeout(existing);

		const timer = setTimeout(() => {
			this.pendingNotes.delete(noteId);
			void this.reindexNote(noteId, ctx);
		}, 600);

		this.pendingNotes.set(noteId, timer);
	}

	private async reindexNote(noteId: string, ctx: FeatureContext): Promise<void> {
		try {
			const note = await this.indexer.fetchNote(noteId);
			if (!note) {
				this.index.removeNote(noteId);
			} else {
				const previous = this.index.getNote(noteId);
				const options = await this.mentionOptions(ctx);
				this.indexer.addNote(this.index, note, this.matcher, options);
				await this.indexer.refreshNoteTags(this.index, noteId);

				// A new or renamed note changes the mention matcher for every other note.
				if (!previous || previous.title !== note.title) {
					this.scheduleFullRebuild(ctx, 2000);
				}
			}

			const summary = this.index.summary();
			this.stats = { ...this.stats, ...summary, lastBuiltAt: this.index.builtAt };
			this.emitStatus(ctx);

			const settings = await ctx.indexSettings();
			if (settings.persist) await this.store.save(this.index);

			ctx.broadcast('feature:state', { featureId: this.id, state: await this.buildState(ctx) });
		} catch (error) {
			this.logger.warn(`could not reindex note ${noteId}`, error);
		}
	}

	private async buildState(ctx: FeatureContext): Promise<BacklinksState> {
		const settings = await ctx.backlinksSettings();
		const mentionsEnabled = (await ctx.mentionsSettings()).enabled;
		const note = await ctx.adapter.selectedNote();

		if (!note) {
			return {
				noteId: null,
				noteTitle: '',
				inTrash: false,
				noteFolderPath: '',
				backlinks: [],
				backlinksTruncated: false,
				outgoing: [],
				unresolved: [],
				mentions: [],
				mentionsTruncated: false,
				stats: this.stats,
			};
		}

		await this.ensureFolders(ctx);
		const folderPath = this.folderPathOf(note.folderId);

		const refs = this.index.getIncoming(note.id)
			.filter(ref => settings.includeSelf || ref.sourceId !== note.id)
			.map(ref => this.toBacklinkRef(ref, settings.contextLength));

		const outgoing = this.aggregateOutgoing(note.id);
		const unresolved: UnresolvedLink[] = outgoing
			.filter(entry => !entry.exists)
			.map(entry => ({ targetId: entry.targetId, label: entry.title, count: entry.count }));

		const mentions = mentionsEnabled
			? this.index.getMentions(note.id).map(ref => this.toMentionRef(ref, settings.contextLength))
			: [];

		return {
			noteId: note.id,
			noteTitle: note.title,
			inTrash: note.inTrash,
			noteFolderPath: folderPath,
			backlinks: refs.slice(0, MAX_BACKLINKS),
			backlinksTruncated: refs.length > MAX_BACKLINKS,
			outgoing: outgoing.filter(entry => entry.exists),
			unresolved,
			mentions: mentions.slice(0, MAX_MENTIONS),
			mentionsTruncated: mentions.length > MAX_MENTIONS,
			stats: this.stats,
		};
	}

	private toBacklinkRef(
		ref: { sourceId: string; line: number; label: string; snippet: string; lineText: string; hash?: string; kind: BacklinkRef['kind'] },
		contextLength: number,
	): BacklinkRef {
		const source = this.index.getNote(ref.sourceId);
		return {
			sourceId: ref.sourceId,
			sourceTitle: source?.title || ref.sourceId,
			sourceFolderPath: this.folderPathOf(source?.parentId ?? ''),
			line: ref.line,
			label: ref.label,
			snippet: truncate(ref.snippet, contextLength),
			lineText: ref.lineText,
			hash: ref.hash,
			kind: ref.kind,
			updatedTime: source?.updatedTime ?? 0,
		};
	}

	private toMentionRef(
		ref: { sourceId: string; line: number; matchedText: string; snippet: string; lineText: string },
		contextLength: number,
	): MentionRef {
		const source = this.index.getNote(ref.sourceId);
		return {
			sourceId: ref.sourceId,
			sourceTitle: source?.title || ref.sourceId,
			sourceFolderPath: this.folderPathOf(source?.parentId ?? ''),
			line: ref.line,
			matchedText: ref.matchedText,
			snippet: truncate(ref.snippet, contextLength),
			lineText: ref.lineText,
			updatedTime: source?.updatedTime ?? 0,
		};
	}

	private aggregateOutgoing(noteId: string): OutgoingLink[] {
		const byTarget = new Map<string, OutgoingLink>();

		for (const { link, target } of this.index.getOutgoing(noteId)) {
			const existing = byTarget.get(link.targetId);
			if (existing) {
				existing.count++;
				existing.hash = existing.hash ?? link.hash;
				continue;
			}
			byTarget.set(link.targetId, {
				targetId: link.targetId,
				title: target?.title || link.label || shortId(link.targetId),
				exists: !!target,
				hash: link.hash,
				count: 1,
			});
		}

		return Array.from(byTarget.values()).sort((a, b) => {
			if (a.exists !== b.exists) return a.exists ? -1 : 1;
			return a.title.localeCompare(b.title);
		});
	}

	private async ensureFolders(ctx: FeatureContext): Promise<void> {
		if (Date.now() - this.foldersLoadedAt < 60_000) return;

		try {
			const folders = await ctx.adapter.listFolders();
			this.folderPaths.clear();
			const byId = new Map(folders.map(folder => [folder.id, folder]));

			const pathOf = (folderId: string, guard = 0): string => {
				if (!folderId || guard > 20) return '';
				const folder = byId.get(folderId);
				if (!folder) return '';
				const parent = pathOf(folder.parentId, guard + 1);
				return parent ? `${parent} / ${folder.title}` : folder.title;
			};

			for (const folder of folders) this.folderPaths.set(folder.id, pathOf(folder.id));
			this.foldersLoadedAt = Date.now();
		} catch (error) {
			this.logger.warn('could not load folders', error);
		}
	}

	private folderPathOf(folderId: string): string {
		return this.folderPaths.get(folderId) ?? '';
	}
}

function shortId(id: string): string {
	return id.slice(0, 8);
}

function truncate(text: string, limit: number): string {
	return text.length > limit ? `${text.slice(0, limit)}…` : text;
}
