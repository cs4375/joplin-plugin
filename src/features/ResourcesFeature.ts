import { JoplinAdapter } from '../adapter/JoplinAdapter';
import { DAY_MS } from '../core/retention';
import { summarizeResources } from '../core/resourceSummary';
import { groupDuplicates } from '../core/resourceDuplicates';
import { fileSize, hashFile, MAX_HASH_BYTES } from '../core/resourceFingerprint';
import { parseNoteLinks } from '../core/LinkParser';
import { planRelink, RelinkPlan } from '../core/relink';
import { Feature, FeatureContext, RpcHandler } from './Feature';
import { Logger } from '../logger';
import { BacklinksFeature } from './BacklinksFeature';
import { DuplicateScan, RelinkNoteChange, RelinkReport, ResourceItem, ResourceRef, ResourceRisk, ResourcesState } from '../shared/types';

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
	private trashUsage: Map<string, { id: string; title: string; purgeAt: number | null }[]> | null = null;
	private trashUsageAt = 0;
	private lastRelink: RelinkReport | null = null;
	private scanRunning = false;
	private scanCancelled = false;

	constructor(
		private adapter: JoplinAdapter,
		private backlinks: BacklinksFeature,
		private logger: Logger,
	) {}

	readonly rpc: Record<string, RpcHandler> = {
		'resources.get': async (params, ctx) => this.buildState(ctx, params.force === true),

		'resources.cancelScan': async () => {
			this.scanCancelled = true;
			return { cancelRequested: true };
		},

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
			this.emitTask(ctx, 'cleanup', '删除重复副本', 0, toDelete.length, false);
			for (let index = 0; index < toDelete.length; index++) {
				const item = toDelete[index];
				try {
					await ctx.adapter.deleteResource(item.id);
					deleted++;
				} catch (error) {
					this.logger.warn(`could not delete duplicate resource ${item.id}`, error);
				}
				this.emitTask(ctx, 'cleanup', '删除重复副本', index + 1, toDelete.length, false);
			}
			this.emitTask(ctx, 'cleanup', '删除重复副本', toDelete.length, toDelete.length, true);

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

		'resources.relinkOnly': async (params, ctx) => {
			const { deleteId, keepId } = readRelinkParams(params);

			const prepared = await this.prepareRelink(ctx, deleteId, keepId);
			const totalLinks = prepared.plans.reduce((sum, entry) => sum + entry.plan.count, 0);

			const ok = await ctx.adapter.confirm(
				`把 ${prepared.plans.length} 篇笔记中的 ${totalLinks} 处引用从「${prepared.deleteTitle}」改为「${prepared.keepTitle}」？\n\n只改引用，旧附件会保留。会修改笔记正文（历史记录可找回旧版本）。`,
				'仅合并引用',
			);
			if (!ok) return { relinked: 0, deleted: false, report: null };

			const result = await this.applyRelink(ctx, prepared, false);
			await this.refreshAfterRelink(ctx, result.report);
			return { relinked: result.report.relinkedNotes, deleted: false, report: result.report, failed: result.failed };
		},

		/**
		 * Rewrites every reference to `deleteId` so it points at `keepId`, then deletes
		 * `deleteId`. Preflights all notes first: if any note is locked/encrypted or cannot
		 * be rewritten, nothing is changed.
		 */
		'resources.relinkAndDelete': async (params, ctx) => {
			const { deleteId, keepId } = readRelinkParams(params);

			const prepared = await this.prepareRelink(ctx, deleteId, keepId);
			const totalLinks = prepared.plans.reduce((sum, entry) => sum + entry.plan.count, 0);

			const ok = await ctx.adapter.confirm(
				`把 ${prepared.plans.length} 篇笔记中的 ${totalLinks} 处引用从「${prepared.deleteTitle}」改为「${prepared.keepTitle}」，然后删除「${prepared.deleteTitle}」？\n\n这会修改笔记正文；Joplin 的历史记录仍可找回旧版本。`,
				'改链并删除',
			);
			if (!ok) return { relinked: 0, deleted: false, report: null };

			const result = await this.applyRelink(ctx, prepared, true);
			await this.refreshAfterRelink(ctx, result.report);
			return { relinked: result.report.relinkedNotes, deleted: result.report.deleted, report: result.report, failed: result.failed };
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

	async onSyncComplete(_event: { withErrors: boolean }, ctx: FeatureContext): Promise<void> {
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

	private async ensureTrashUsage(ctx: FeatureContext): Promise<Map<string, { id: string; title: string; purgeAt: number | null }[]>> {
		if (this.trashUsage && Date.now() - this.trashUsageAt < TRASH_USAGE_TTL) return this.trashUsage;

		const global = await ctx.adapter.globalValues(['trash.autoDeletionEnabled', 'trash.ttlDays']);
		const autoDelete = global['trash.autoDeletionEnabled'] !== false;
		const parsedTrashTtl = Number(global['trash.ttlDays']);
		const trashTtlDays = Number.isFinite(parsedTrashTtl) ? Math.min(300, Math.max(1, Math.round(parsedTrashTtl))) : 90;

		const usage = new Map<string, { id: string; title: string; purgeAt: number | null }[]>();
		try {
			const notes = await ctx.adapter.trashNotesWithBodies();
			for (const note of notes) {
				const purgeAt = autoDelete ? note.deletedTime + trashTtlDays * DAY_MS : null;
				for (const link of parseNoteLinks(note.body)) {
					const list = usage.get(link.targetId) ?? [];
					if (!list.some(entry => entry.id === note.id)) list.push({ id: note.id, title: note.title, purgeAt });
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

	private emitTask(
		ctx: FeatureContext,
		taskId: string,
		label: string,
		current: number,
		total: number | null,
		done = false,
		error?: string,
		cancelMethod?: string,
	): void {
		ctx.broadcast('task:progress', { taskId, label, current, total, done, error, cancelMethod });
	}

	private async scanDuplicates(ctx: FeatureContext): Promise<DuplicateScan> {
		if (this.scanRunning) throw new Error('已有扫描在进行中');
		this.scanRunning = true;
		this.scanCancelled = false;

		const emit = (current: number, total: number | null, label: string): void => {
			this.emitTask(ctx, 'duplicate-scan', label, current, total, false, undefined, 'resources.cancelScan');
		};

		try {
			return await this.runDuplicateScan(ctx, emit);
		} finally {
			this.scanRunning = false;
		}
	}

	private async runDuplicateScan(
		ctx: FeatureContext,
		emit: (current: number, total: number | null, label: string) => void,
	): Promise<DuplicateScan> {
		const state = await this.buildState(ctx, true);
		const trashUsage = await this.ensureTrashUsage(ctx);

		// Pre-filter on the *actual file size on disk* (not the DB size, which can be stale).
		const entries: { item: ResourceItem; filePath: string; size: number }[] = [];
		let unavailable = 0;
		let lastEmit = 0;

		emit(0, state.items.length, '读取附件大小');
		for (let index = 0; index < state.items.length; index++) {
			const item = state.items[index];
			const filePath = await this.adapter.resourcePath(item.id);
			const size = filePath ? await fileSize(filePath) : null;
			if (!filePath || !size) {
				unavailable++;
			} else {
				this.actualSizes.set(item.id, size);
				entries.push({ item, filePath, size });
			}

			const now = Date.now();
			if (now - lastEmit > 150 || index === state.items.length - 1) {
				lastEmit = now;
				emit(index + 1, state.items.length, '读取附件大小');
			}
		}

		if (this.scanCancelled) {
			this.emitTask(ctx, 'duplicate-scan', '扫描重复附件', 0, null, true, '已取消');
			return { groups: [], scannedAt: Date.now(), groupCount: 0, itemCount: 0, wasted: 0, skipped: unavailable, cancelled: true };
		}

		const bySize = new Map<number, typeof entries>();
		for (const entry of entries) {
			const bucket = bySize.get(entry.size);
			if (bucket) bucket.push(entry);
			else bySize.set(entry.size, [entry]);
		}

		const buckets = Array.from(bySize.values()).filter(bucket => bucket.length > 1);
		const totalToHash = buckets.reduce((sum, bucket) => sum + bucket.length, 0);
		const candidates = [];
		let hashed = 0;
		lastEmit = 0;

		emit(0, totalToHash, '计算内容哈希');
		for (const bucket of buckets) {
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

				hashed++;
				const now = Date.now();
				if (now - lastEmit > 150 || hashed === totalToHash) {
					lastEmit = now;
					emit(hashed, totalToHash, '计算内容哈希');
				}

				if (this.scanCancelled) {
					this.emitTask(ctx, 'duplicate-scan', '扫描重复附件', hashed, totalToHash, true, '已取消');
					return { groups: [], scannedAt: Date.now(), groupCount: 0, itemCount: 0, wasted: 0, skipped: unavailable, cancelled: true };
				}
			}
		}

		const scan = groupDuplicates(candidates);
		this.duplicates = { ...scan, skipped: scan.skipped + unavailable };
		this.emitTask(ctx, 'duplicate-scan', '扫描重复附件', scan.itemCount, scan.itemCount, true);
		this.logger.info(`duplicate scan: ${this.duplicates.groupCount} groups, ${this.duplicates.wasted} bytes wasted, ${this.duplicates.skipped} skipped`);
		return this.duplicates;
	}

	private async prepareRelink(ctx: FeatureContext, deleteId: string, keepId: string): Promise<{
		deleteId: string;
		keepId: string;
		deleteTitle: string;
		keepTitle: string;
		plans: { noteId: string; noteTitle: string; plan: RelinkPlan }[];
	}> {
		await this.backlinks.ensureIndex(ctx);
		const index = this.backlinks.getIndex();

		const refs = index.getIncoming(deleteId).filter(ref => index.hasNote(ref.sourceId));
		const noteIds = Array.from(new Set(refs.map(ref => ref.sourceId)));
		if (noteIds.length === 0) throw new Error('该附件没有被笔记引用，可直接删除');

		const plans: { noteId: string; noteTitle: string; plan: RelinkPlan }[] = [];
		const blocked: string[] = [];

		for (const noteId of noteIds) {
			const note = await ctx.adapter.noteForEditing(noteId);
			const noteTitle = index.getNote(noteId)?.title ?? noteId;
			if (!note || note.locked || note.encrypted) {
				blocked.push(noteTitle);
				continue;
			}
			const plan = planRelink(note.body, deleteId, keepId);
			if (plan.count === 0) {
				blocked.push(noteTitle);
				continue;
			}
			plans.push({ noteId, noteTitle, plan });
		}

		if (blocked.length > 0) {
			throw new Error(`有 ${blocked.length} 篇笔记无法自动改链（锁定/加密/未找到引用），已中止，不会修改任何笔记：${blocked.slice(0, 5).join('、')}`);
		}

		const deleteTitle = this.duplicates?.groups
			.flatMap(group => group.items)
			.find(item => item.id === deleteId)?.title ?? index.getResource(deleteId)?.title ?? deleteId.slice(0, 8);
		const keepTitle = this.duplicates?.groups
			.flatMap(group => group.items)
			.find(item => item.id === keepId)?.title ?? index.getResource(keepId)?.title ?? keepId.slice(0, 8);

		return { deleteId, keepId, deleteTitle, keepTitle, plans };
	}

	private async applyRelink(
		ctx: FeatureContext,
		prepared: { deleteId: string; keepId: string; deleteTitle: string; keepTitle: string; plans: { noteId: string; noteTitle: string; plan: RelinkPlan }[] },
		deleteOld: boolean,
	): Promise<{ report: RelinkReport; failed: number }> {
		const notes: RelinkNoteChange[] = [];
		let failed = 0;
		const total = prepared.plans.length;

		this.emitTask(ctx, 'relink', '改写引用', 0, total, false);
		for (let index = 0; index < total; index++) {
			const entry = prepared.plans[index];
			try {
				await ctx.adapter.updateNoteBody(entry.noteId, entry.plan.body);
				notes.push({
					noteId: entry.noteId,
					noteTitle: entry.noteTitle,
					count: entry.plan.count,
					lines: entry.plan.changes.map(change => change.line),
					before: entry.plan.changes.map(change => change.before),
					after: entry.plan.changes.map(change => change.after),
				});
			} catch (error) {
				failed++;
				this.logger.warn(`could not relink note ${entry.noteId}`, error);
			}

			this.emitTask(ctx, 'relink', '改写引用', index + 1, total, false);
		}
		this.emitTask(ctx, 'relink', '改写引用', total, total, true, failed > 0 ? `${failed} 篇失败` : undefined);

		let deleted = false;
		if (deleteOld && failed === 0 && notes.length > 0) {
			try {
				await ctx.adapter.deleteResource(prepared.deleteId);
				deleted = true;
			} catch (error) {
				this.logger.warn(`could not delete resource ${prepared.deleteId}`, error);
			}
		}

		const report: RelinkReport = {
			deleteId: prepared.deleteId,
			keepId: prepared.keepId,
			deleteTitle: prepared.deleteTitle,
			keepTitle: prepared.keepTitle,
			notes,
			totalLinks: notes.reduce((sum, note) => sum + note.count, 0),
			relinkedNotes: notes.length,
			deleted,
			failedNotes: failed,
			at: Date.now(),
		};

		return { report, failed };
	}

	private async refreshAfterRelink(ctx: FeatureContext, report: RelinkReport): Promise<void> {
		this.lastRelink = report;
		this.invalidateAfterMutation();
		this.lastRelink = report;
		this.backlinks.scheduleRebuild(ctx);
		await this.broadcastState(ctx);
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
		const trashUsedBy = new Map<string, { id: string; title: string; purgeAt: number | null }[]>();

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

			// For trash-only attachments the earliest cleanup is when the referencing
			// trash note is permanently deleted (the resource is then cleaned by the
			// 4-hourly resource maintenance).
			const purgeTimes = trashRefs.map(note => note.purgeAt).filter((time): time is number => typeof time === 'number');
			const earliestTrashPurgeAt = purgeTimes.length > 0 ? Math.min(...purgeTimes) : null;

			const earliestCleanupAt = risk === 'unused'
				? item.updatedTime + orphanTtlDays * DAY_MS
				: (risk === 'trash' ? earliestTrashPurgeAt : null);

			return {
				...item,
				usedBy: refs,
				trashUsedBy: trashRefs,
				risk,
				cleanupSafe,
				earliestCleanupAt,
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
			lastRelink: this.lastRelink,
			truncated: withDetails.length > MAX_ITEMS,
		};

		this.cache = { state, at: Date.now() };
		return state;
	}
}

function readRelinkParams(params: Record<string, unknown>): { deleteId: string; keepId: string } {
	const deleteId = typeof params.deleteId === 'string' ? params.deleteId : '';
	const keepId = typeof params.keepId === 'string' ? params.keepId : '';
	if (!deleteId || !keepId || deleteId === keepId) throw new Error('参数无效');
	return { deleteId, keepId };
}

function formatSize(bytes: number): string {
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
