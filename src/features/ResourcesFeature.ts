import { JoplinAdapter } from '../adapter/JoplinAdapter';
import { summarizeResources } from '../core/resourceSummary';
import { Feature, FeatureContext, RpcHandler } from './Feature';
import { Logger } from '../logger';
import { BacklinksFeature } from './BacklinksFeature';
import { ResourceItem, ResourcesState } from '../shared/types';

const MAX_ITEMS = 2000;

/**
 * Attachment (resource) manager.
 *
 * "Unused" means no indexed note links to the resource. Joplin's own cleanup
 * removes such resources after `revisionService.ttlDays` days (default 90) on
 * its 4-hourly maintenance, so this panel shows both usage and the retention
 * policy, and only deletes on explicit user action.
 */
export class ResourcesFeature implements Feature {
	readonly id = 'resources';
	readonly title = '附件';
	readonly icon = 'paperclip';
	readonly order = 60;
	readonly stateMethod = 'resources.get';

	constructor(
		private adapter: JoplinAdapter,
		private backlinks: BacklinksFeature,
		private logger: Logger,
	) {}

	readonly rpc: Record<string, RpcHandler> = {
		'resources.get': async (params, ctx) => this.buildState(ctx, params.force === true),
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
			this.logger.info(`deleted resource ${resourceId}`);
			this.backlinks.scheduleRebuild(ctx);
			await this.broadcastState(ctx);
			return { deleted: true };
		},
		'resources.deleteUnused': async (_params, ctx) => {
			const state = await this.buildState(ctx);
			const unused = state.items.filter(item => item.unused);
			if (unused.length === 0) return { deleted: 0 };

			const ok = await ctx.adapter.confirm(
				`永久删除 ${unused.length} 个未被引用的附件？\n此操作不可恢复。`,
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

			this.cache = null;
			this.backlinks.scheduleRebuild(ctx);
			await this.broadcastState(ctx);
			return { deleted };
		},
	};

	async getState(ctx: FeatureContext): Promise<ResourcesState> {
		return this.buildState(ctx);
	}

	async onSyncComplete(ctx: FeatureContext): Promise<void> {
		await this.broadcastState(ctx);
	}

	private async broadcastState(ctx: FeatureContext): Promise<void> {
		ctx.broadcast('feature:state', { featureId: this.id, state: await this.buildState(ctx) });
	}

	private cache: { state: ResourcesState; at: number } | null = null;
	private cacheTtl = 10_000;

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

		const { items, stats } = summarizeResources(resources, usage);
		const withUsedBy: ResourceItem[] = items.map(item => ({
			...item,
			usedBy: usedBy.get(item.id) ?? [],
		}));

		const state: ResourcesState = {
			items: withUsedBy.slice(0, MAX_ITEMS),
			policy: { orphanTtlDays },
			stats,
			truncated: withUsedBy.length > MAX_ITEMS,
		};
		this.cache = { state, at: Date.now() };
		return state;
	}
}
