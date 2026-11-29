import { JoplinAdapter } from '../adapter/JoplinAdapter';
import { DAY_MS } from '../core/retention';
import { summarizeResources } from '../core/resourceSummary';
import { groupDuplicates } from '../core/resourceDuplicates';
import { fileSize, hashFile, MAX_HASH_BYTES } from '../core/resourceFingerprint';
import { parseNoteLinks } from '../core/LinkParser';
import { replaceResourceLinks } from '../core/relink';
import { Feature, FeatureContext, RpcHandler } from './Feature';
import { Logger } from '../logger';
import { BacklinksFeature } from './BacklinksFeature';
import { DuplicateScan, ResourceItem, ResourceRef, ResourceRisk, ResourcesState } from '../shared/types';

const MAX_ITEMS = 2000;
const TRASH_USAGE_TTL = 15_000;

/**
 * Attachment (resource) manager.
 *
 * Safety model:
 * - "used"   -> referenced by at least one active note;
 * - "trash"  -> only referenced by notes currently in the trash (deleting it would
 *               break those notes once restored, so it is NOT safe to delete);
 * - "unused" -> no active or trashed note references it (safe to delete).
 *
 * Duplicate detection hashes the actual files on disk. Cleanup only ever removes
 * "unused" copies; referenced copies can only be removed through the explicit
 * "relink then delete" action, which rewrites note bodies first.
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
	private actualSizes = new Map<string, number>();
	private trashUsage: Map<string, { id: string; title: string }[]> | null = null;
	private trashUsageAt = 0;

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
				for (const item of group.items) {
					if (!item.safeToDelete || item.id === group.keepId) continue;
					toDelete.push({ id: item.id, title: item.title });
				}
			}

			if (toDelete.length === 0) return { deleted: 0 };

			const bytes = scan.groups
				.flatMap(group => group.items)
				.filter(item => toDelete.some(entry => entry.id === item.id))
				.reduce((sum, item) => sum + item.size, 0);

			const ok = await ctx.adapter.confirm(
				`删除 ${toDelete.length} 个未被任何笔记（含回收站）引用的重复附件？\n每组保留一个副本，可释放约 ${formatSize(bytes)}。`,
				'删除安全副本',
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

			this.invalidateAfterMutation();
			this.backlinks.scheduleRebuild(ctx);
			await this.broadcastState(ctx);
			return { deleted };
		},

		'resources.deleteDuplicate': async (params, ctx) => {
			const resourceId = typeof params.resourceId === 'string' ? params.resourceId : '';
			if (!resourceId) throw new Error('缺少 resourceId');

			const scan = this.duplicates ?? await this.scanDuplicates(ctx);
			const item = scan.groups.flatMap(group => group.items).find(entry => entry.id === resourceId);
			if (!item) throw new Error('该附件不在重复分组中，请重新扫描');

			if (item.usedCount > 0) {
				throw new Error('该副本仍被笔记引用；请使用「合并引用并删除」，或先在笔记中取消引用');
			}

			const warnings: string[] = [`永久删除附件「${item.title}」？`];
			if (item.trashUsedBy.length > 0) {
				warnings.push(`它仍被 ${item.trashUsedBy.length} 篇回收站笔记引用，删除后这些笔记恢复时会断链：`);
				warnings.push(...item.trashUsedBy.map(note => `· ${note.title}`));
			}

			const ok = await ctx.adapter.confirm(warnings.join('\n'), '删除');
			if (!ok) return { deleted: false };

			await ctx.adapter.deleteResource(resourceId);
			this.invalidateAfterMutation();
			this.backlinks.scheduleRebuild(ctx);
			await this.broadcastState(ctx);
			return { deleted: true };
		},

		/**
		 * Rewrites every reference to `deleteId` so it points at `keepId`, then deletes
		 * `deleteId`. Preflights all notes first: if any note is locked/encrypted or cannot
		 * be rewritten, nothing is changed.
		 */
		'resources.relinkAndDelete': async (params, ctx) => {
			const deleteId = typeof params.deleteId === 'string' ? params.deleteId : '';
			const keepId = typeof params.keepId === 'string' ? params.keepId : '';
			if (!deleteId || !keepId || deleteId === keepId) throw new Error('参数无效');

			await this.backlinks.ensureIndex(ctx);
			const index = this.backlinks.getIndex();
			const refs = index.getIncoming(deleteId).filter(ref => index.hasNote(ref.sourceId));
			const noteIds = Array.from(new Set(refs.map(ref => ref.sourceId)));
			if (noteIds.length === 0) throw new Error('该附件没有被笔记引用，可直接删除');

			const plans: { noteId: string; body: string; count: number }[] = [];
			const blocked: string[] = [];

			for (const noteId of noteIds) {
				const note = await ctx.adapter.noteForEditing(noteId);
				if (!note || note.locked || note.encrypted) {
					blocked.push(index.getNote(noteId)?.title ?? noteId);
					continue;
				}
				const { body, count } = replaceResourceLinks(note.body, deleteId, keepId);
				if (count === 0) {
					blocked.push(index.getNote(noteId)?.title ?? noteId);
					continue;
				}
				plans.push({ noteId, body, count });
			}

			if (blocked.length > 0) {
				throw new Error(`有 ${blocked.length} 篇笔记无法自动改链（锁定/加密/未找到引用），已中止，不会删除任何文件：${blocked.slice(0, 5).join('、')}`);
			}

			const totalLinks = plans.reduce((sum, plan) => sum + plan.count, 0);
			const deleteTitle = this.duplicates?.groups
				.flatMap(group => group.items)
				.find(item => item.id === deleteId)?.title ?? deleteId.slice(0, 8);
			const keepTitle = this.duplicates?.groups
				.flatMap(group => group.items)
				.find(item => item.id === keepId)?.title ?? keepId.slice(0, 8);

			const ok = await ctx.adapter.confirm(
				`把 ${plans.length} 篇笔记中的 ${totalLinks} 处引用从「${deleteTitle}」改为「${keepTitle}」，然后删除「${deleteTitle}」？\n\n这会修改笔记正文；Joplin 的历史记录仍可找回旧版本。`,
				'改链并删除',
			);
			if (!ok) return { relinked: 0, deleted: false };

			let relinked = 0;
			for (const plan of plans) {
				try {
					await ctx.adapter.updateNoteBody(plan.noteId, plan.body);
					relinked++;
				} catch (error) {
					this.logger.warn(`could not relink note ${plan.noteId}`, error);
				}
			}

			if (relinked !== plans.length) {
				// Do not delete if some notes could not be updated - that would break them.
				this.invalidateAfterMutation();
				this.backlinks.scheduleRebuild(ctx);
				await this.broadcastState(ctx);
				throw new Error(`只有 ${relinked}/${plans.length} 篇笔记改链成功，已保留附件未删除`);
			}

			await ctx.adapter.deleteResource(deleteId);
			this.invalidateAfterMutation();
			this.backlinks.scheduleRebuild(ctx);
			await this.broadcastState(ctx);
			return { relinked, deleted: true };
		},

		'resources.deleteUnused': async (_params, ctx) => {
			const state = await this.buildState(ctx, true);
			const unused = state.items.filter(item => item.cleanupSafe);
			if (unused.length === 0) return { deleted: 0 };

			const bytes = unused.reduce((sum, item) => sum + item.size, 0);
			const ok = await ctx.adapter.confirm(
				`删除 ${unused.length} 个未被任何笔记（含回收站）引用的附件？\n共 ${formatSize(bytes)}，此操作不可恢复。`,
				'全部删除',
			);
			if (!ok) return { deleted: 0 };

			let deleted = 0;
			for (const item of unused) {
				try {
					await ctx.adapter.deleteResource(item.id);
					deleted++;
				} catch (error) {
					this.logger.warn(`could not delete resource ${item.id}`, error);
				}
			}

			this.invalidateAfterMutation();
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
			if (!item) throw new Error('找不到该附件');
			if (!item.cleanupSafe) throw new Error('该附件仍被笔记引用，不能直接删除');

			const ok = await ctx.adapter.confirm(`永久删除附件「${item.title}」？\n引用它的笔记将显示为断链。`, '删除附件');
			if (!ok) return { deleted: false };

			await ctx.adapter.deleteResource(resourceId);
			this.logger.info(`deleted resource ${resourceId}`);
			this.invalidateAfterMutation();
			this.backlinks.scheduleRebuild(ctx);
			await this.broadcastState(ctx);
			return { deleted: true };
		},
	};

	async getState(ctx: FeatureContext): Promise<ResourcesState> {
		return this.buildState(ctx);
	}

	async onSyncComplete(ctx: FeatureContext): Promise<void> {
		this.invalidateAfterMutation();
		await this.broadcastState(ctx);
	}

	private invalidateAfterMutation(): void {
		this.cache = null;
		this.duplicates = null;
		this.trashUsage = null;
		this.trashUsageAt = 0;
		this.hashCache.clear();
		this.actualSizes.clear();
	}

	private async broadcastState(ctx: FeatureContext): Promise<void> {
		ctx.broadcast('feature:state', { featureId: this.id, state: await this.buildState(ctx, true) });
	}

	private async ensureTrashUsage(ctx: FeatureContext): Promise<Map<string, { id: string; title: string }[]>> {
		if (this.trashUsage && Date.now() - this.trashUsageAt < TRASH_USAGE_TTL) return this.trashUsage;

		const usage = new Map<string, { id: string; title: string }[]>();
		try {
			const notes = await ctx.adapter.trashNotesWithBodies();
			for (const note of notes) {
				for (const link of parseNoteLinks(note.body)) {
					const list = usage.get(link.targetId) ?? [];
					if (!list.some(entry => entry.id === note.id)) list.push({ id: note.id, title: note.title });
					usage.set(link.targetId, list);
				}
			}
		} catch (error) {
			this.logger.warn('could not scan trash for resource usage', error);
		}

		this.trashUsage = usage;
		this.trashUsageAt = Date.now();
		return usage;
	}

	private async scanDuplicates(ctx: FeatureContext): Promise<DuplicateScan> {
		const state = await this.buildState(ctx, true);
		const trashUsage = await this.ensureTrashUsage(ctx);

		// Pre-filter on the *actual file size on disk* (not the DB size, which can be stale).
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

				if (hash === undefined) {
					hash = await hashFile(filePath, MAX_HASH_BYTES);
					if (hash) this.hashCache.set(cacheKey, hash);
				}

				candidates.push({
					id: item.id,
					title: item.title,
					size,
					usedCount: item.usedCount,
					updatedTime: item.updatedTime,
					hash,
					usedBy: item.usedBy,
					trashUsedBy: trashUsage.get(item.id) ?? [],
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
		const trashUsage = await this.ensureTrashUsage(ctx);

		const global = await ctx.adapter.globalValues(['revisionService.ttlDays']);
		const parsedTtl = Number(global['revisionService.ttlDays']);
		const orphanTtlDays = Number.isFinite(parsedTtl) ? Math.min(99999, Math.max(1, Math.round(parsedTtl))) : 90;

		const resources = await this.adapter.listResourcesDetailed();
		const usage = new Map<string, number>();
		const usedBy = new Map<string, ResourceRef[]>();
		const trashUsedBy = new Map<string, { id: string; title: string }[]>();

		for (const resource of resources) {
			const refs = index.getIncoming(resource.id).filter(ref => index.hasNote(ref.sourceId));
			usage.set(resource.id, refs.length);

			const seen = new Set<string>();
			const details: ResourceRef[] = [];
			for (const ref of refs) {
				if (seen.has(ref.sourceId)) continue;
				seen.add(ref.sourceId);
				const note = index.getNote(ref.sourceId);
				details.push({
					id: ref.sourceId,
					title: note?.title ?? ref.sourceId,
					line: ref.line,
					snippet: ref.snippet,
				});
				if (details.length >= 10) break;
			}
			usedBy.set(resource.id, details);
			trashUsedBy.set(resource.id, trashUsage.get(resource.id) ?? []);
		}

		// Prefer real on-disk sizes when they are known (learned by a previous scan).
		const sized = resources.map(resource => ({
			...resource,
			size: this.actualSizes.get(resource.id) ?? resource.size,
		}));
		const { items, stats } = summarizeResources(sized, usage);

		const duplicateCounts = new Map<string, number>();
		if (this.duplicates) {
			for (const group of this.duplicates.groups) {
				for (const item of group.items) duplicateCounts.set(item.id, group.items.length);
			}
		}

		const withDetails: ResourceItem[] = items.map(item => {
			const trashRefs = trashUsedBy.get(item.id) ?? [];
			const refs = usedBy.get(item.id) ?? [];
			const risk: ResourceRisk = refs.length > 0 ? 'used' : (trashRefs.length > 0 ? 'trash' : 'unused');
			const cleanupSafe = risk === 'unused';

			return {
				...item,
				usedBy: refs,
				trashUsedBy: trashRefs,
				risk,
				cleanupSafe,
				earliestCleanupAt: cleanupSafe ? item.updatedTime + orphanTtlDays * DAY_MS : null,
				duplicateCount: duplicateCounts.get(item.id) ?? 0,
			};
		});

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

function formatSize(bytes: number): string {
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
