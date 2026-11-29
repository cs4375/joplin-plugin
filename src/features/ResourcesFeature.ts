import { JoplinAdapter } from '../adapter/JoplinAdapter';
import { DAY_MS } from '../core/retention';
import { summarizeResources } from '../core/resourceSummary';
import { groupDuplicates } from '../core/resourceDuplicates';
import { fileSize, hashFile, MAX_HASH_BYTES } from '../core/resourceFingerprint';
import { Feature, FeatureContext, RpcHandler } from './Feature';
import { Logger } from '../logger';
import { BacklinksFeature } from './BacklinksFeature';
import { DuplicateScan, ResourceItem, ResourcesState } from '../shared/types';

const MAX_ITEMS = 2000;

/**
 * Attachment (resource) manager.
 *
 * "Unused" means no indexed note links to the resource. Joplin's own cleanup
 * removes such resources after `revisionService.ttlDays` days (default 90) on
 * its 4-hourly maintenance, so this panel shows usage, the retention policy and
 * an earliest-possible cleanup date (Joplin does not expose the internal
 * last-seen timestamp). Duplicate detection hashes local files on demand.
 */
export class ResourcesFeature implements Feature {
	readonly id = 'resources';
	readonly title = '附件';
	readonly icon = 'paperclip';
	readonly order = 60;
	readonly stateMethod = 'resources.get';

	private cache: { state: ResourcesState; at: number } | null = null;
	private cacheTtl = 10_000;
	private duplicates: DuplicateScan | null = null;
	private hashCache = new Map<string, string | null>();
	/** Actual on-disk sizes learned during the last scan (DB sizes can be stale). */
	private actualSizes = new Map<string, number>();

	constructor(
		private adapter: JoplinAdapter,
		private backlinks: BacklinksFeature,
		private logger: Logger,
	) {}

	readonly rpc: Record<string, RpcHandler> = {
		'resources.get': async (params, ctx) => this.buildState(ctx, params.force === true),

		'resources.scanDuplicates': async (_params, ctx) => {
			const scan = await this.scanDuplicates(ctx);
			this.cache = null;
			await this.broadcastState(ctx);
			return scan;
		},

		'resources.deleteDuplicateUnused': async (_params, ctx) => {
			const scan = this.duplicates ?? await this.scanDuplicates(ctx);

			const toDelete: { id: string; title: string }[] = [];
			for (const group of scan.groups) {
				const used = group.items.filter(item => !item.unused);
				const keep = used[0] ?? group.items.slice().sort((a, b) => b.updatedTime - a.updatedTime)[0];
				for (const item of group.items) {
					if (item.id !== keep.id && item.unused) toDelete.push({ id: item.id, title: item.title });
				}
			}

			if (toDelete.length === 0) return { deleted: 0 };

			const wasted = scan.groups
				.flatMap(group => group.items)
				.filter(item => toDelete.some(entry => entry.id === item.id))
				.reduce((sum, item) => sum + item.size, 0);

			const ok = await ctx.adapter.confirm(
				`删除 ${toDelete.length} 个未被引用的重复附件（每组保留一个）？\n可释放约 ${formatMb(wasted)}。`,
				'删除重复项',
			);
			if (!ok) return { deleted: 0 };

			let deleted = 0;
			for (const item of toDelete) {
				try {
					await ctx.adapter.deleteResource(item.id);
					deleted++;
				} catch (error) {
					this.logger.warn(`could not delete duplicate resource ${item.id}`, error);
				}
			}

			this.cache = null;
			this.duplicates = null;
			this.backlinks.scheduleRebuild(ctx);
			await this.broadcastState(ctx);
			return { deleted };
		},

		'resources.openNote': async (params, ctx) => {
			const noteId = typeof params.noteId === 'string' ? params.noteId : '';
			if (!noteId) throw new Error('缺少 noteId');
			await ctx.adapter.openNote(noteId);
			return { opened: true };
		},

		'resources.delete': async (params, ctx) => {
			const resourceId = typeof params.resourceId === 'string' ? params.resourceId : '';
			if (!resourceId) throw new Error('缺少 resourceId');

			const state = await this.buildState(ctx);
			const item = state.items.find(entry => entry.id === resourceId);
			const label = item?.title || resourceId.slice(0, 8);
			const ok = await ctx.adapter.confirm(`永久删除附件「${label}」？\n引用它的笔记将显示为断链。`, '删除附件');
			if (!ok) return { deleted: false };

			await ctx.adapter.deleteResource(resourceId);
			this.cache = null;
			this.duplicates = null;
			this.logger.info(`deleted resource ${resourceId}`);
			this.backlinks.scheduleRebuild(ctx);
			await this.broadcastState(ctx);
			return { deleted: true };
		},
	};

	async getState(ctx: FeatureContext): Promise<ResourcesState> {
		return this.buildState(ctx);
	}

	async onSyncComplete(ctx: FeatureContext): Promise<void> {
		this.cache = null;
		this.duplicates = null;
		this.hashCache.clear();
		this.actualSizes.clear();
		await this.broadcastState(ctx);
	}

	private async broadcastState(ctx: FeatureContext): Promise<void> {
		ctx.broadcast('feature:state', { featureId: this.id, state: await this.buildState(ctx, true) });
	}

	private async scanDuplicates(ctx: FeatureContext): Promise<DuplicateScan> {
		const state = await this.buildState(ctx, true);

		// Pre-filter on the *actual file size on disk* (not the size stored in the DB,
		// which can be stale): only files of the same real size can be duplicates.
		const entries: { item: ResourceItem; filePath: string; size: number }[] = [];
		let unavailable = 0;

		for (const item of state.items) {
			const filePath = await this.adapter.resourcePath(item.id);
			const size = filePath ? await fileSize(filePath) : null;
			if (!filePath || !size) {
				unavailable++;
				continue;
			}
			this.actualSizes.set(item.id, size);
			entries.push({ item, filePath, size });
		}

		const bySize = new Map<number, typeof entries>();
		for (const entry of entries) {
			const bucket = bySize.get(entry.size);
			if (bucket) bucket.push(entry);
			else bySize.set(entry.size, [entry]);
		}

		const candidates = [];

		for (const bucket of bySize.values()) {
			if (bucket.length < 2) continue;

			for (const entry of bucket) {
				const { item, filePath, size } = entry;
				const cacheKey = `${item.id}:${size}:${item.updatedTime}`;
				let hash = this.hashCache.get(cacheKey);

				// Only successful hashes are cached: a file may become available later
				// (e.g. after sync), so failures are retried on the next scan.
				if (hash === undefined) {
					hash = await hashFile(filePath, MAX_HASH_BYTES);
					if (hash) this.hashCache.set(cacheKey, hash);
				}

				candidates.push({
					id: item.id,
					title: item.title,
					// The duplicate group reports the real on-disk size.
					size,
					usedCount: item.usedCount,
					updatedTime: item.updatedTime,
					hash,
				});
			}
		}

		const scan = groupDuplicates(candidates);
		this.duplicates = { ...scan, skipped: scan.skipped + unavailable };
		this.logger.info(`duplicate scan: ${this.duplicates.groupCount} groups, ${this.duplicates.wasted} bytes wasted, ${this.duplicates.skipped} skipped`);
		return this.duplicates;
	}

	private async buildState(ctx: FeatureContext, force = false): Promise<ResourcesState> {
		if (!force && this.cache && Date.now() - this.cache.at < this.cacheTtl) return this.cache.state;

		await this.backlinks.ensureIndex(ctx);
		const index = this.backlinks.getIndex();
		const global = await ctx.adapter.globalValues(['revisionService.ttlDays']);
		const parsedTtl = Number(global['revisionService.ttlDays']);
		const orphanTtlDays = Number.isFinite(parsedTtl) ? Math.min(99999, Math.max(1, Math.round(parsedTtl))) : 90;

		const resources = await this.adapter.listResourcesDetailed();
		const usage = new Map<string, number>();
		const usedBy = new Map<string, { id: string; title: string }[]>();

		for (const resource of resources) {
			const refs = index.getIncoming(resource.id).filter(ref => index.hasNote(ref.sourceId));
			usage.set(resource.id, refs.length);

			const seen = new Set<string>();
			const notes: { id: string; title: string }[] = [];
			for (const ref of refs) {
				if (seen.has(ref.sourceId)) continue;
				seen.add(ref.sourceId);
				const note = index.getNote(ref.sourceId);
				notes.push({ id: ref.sourceId, title: note?.title ?? ref.sourceId });
				if (notes.length >= 3) break;
			}
			usedBy.set(resource.id, notes);
		}

		const duplicateCounts = new Map<string, number>();
		if (this.duplicates) {
			for (const group of this.duplicates.groups) {
				for (const item of group.items) duplicateCounts.set(item.id, group.items.length);
			}
		}

		// Prefer real on-disk sizes when they are known (learned by a previous scan).
		const sized = resources.map(resource => ({
			...resource,
			size: this.actualSizes.get(resource.id) ?? resource.size,
		}));
		const { items, stats } = summarizeResources(sized, usage);
		const withDetails: ResourceItem[] = items.map(item => ({
			...item,
			usedBy: usedBy.get(item.id) ?? [],
			earliestCleanupAt: item.unused ? item.updatedTime + orphanTtlDays * DAY_MS : null,
			duplicateCount: duplicateCounts.get(item.id) ?? 0,
		}));

		const state: ResourcesState = {
			items: withDetails.slice(0, MAX_ITEMS),
			policy: { orphanTtlDays },
			stats: {
				...stats,
				duplicateGroups: this.duplicates?.groupCount ?? 0,
				duplicateItems: this.duplicates?.itemCount ?? 0,
				duplicateWasted: this.duplicates?.wasted ?? 0,
			},
			duplicates: this.duplicates,
			truncated: withDetails.length > MAX_ITEMS,
		};

		this.cache = { state, at: Date.now() };
		return state;
	}
}

function formatMb(bytes: number): string {
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
