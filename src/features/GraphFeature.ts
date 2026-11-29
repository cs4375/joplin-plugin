import { LinkIndex } from '../core/LinkIndex';
import { buildGraph } from '../core/GraphBuilder';
import { Feature, FeatureContext, RpcHandler } from './Feature';
import { Logger } from '../logger';
import { BacklinksFeature } from './BacklinksFeature';
import { GraphDirection, GraphState } from '../shared/types';

/**
 * M5 feature: relationship graph around the current note (or the whole profile).
 *
 * Layout and rendering happen in the webview (Canvas); the plugin only returns
 * the subgraph, so panning/zooming/hovering never costs an RPC.
 */
export class GraphFeature implements Feature {
	readonly id = 'graph';
	readonly title = '图谱';
	readonly icon = 'project-diagram';
	readonly order = 40;
	readonly stateMethod = 'graph.get';

	constructor(
		private adapter: import('../adapter/JoplinAdapter').JoplinAdapter,
		private backlinks: BacklinksFeature,
		private logger: Logger,
	) {}

	readonly rpc: Record<string, RpcHandler> = {
		'graph.get': async (params, ctx) => {
			const raw = params.depth;
			const depth = raw === 'all'
				? 'all'
				: (typeof raw === 'number' && raw >= 1 && raw <= 5 ? Math.floor(raw) : undefined);

			const overrides: BuildOverrides = {
				includeOrphans: typeof params.includeOrphans === 'boolean' ? params.includeOrphans : undefined,
				includeTags: typeof params.includeTags === 'boolean' ? params.includeTags : undefined,
				includeResources: typeof params.includeResources === 'boolean' ? params.includeResources : undefined,
				direction: params.direction === 'outgoing' || params.direction === 'incoming' ? params.direction : undefined,
			};

			return this.build(ctx, depth, overrides);
		},
		'graph.open': async (params, ctx) => {
			const noteId = typeof params.noteId === 'string' ? params.noteId : '';
			if (!noteId) throw new Error('缺少 noteId');
			await this.adapter.openNote(noteId);
			void ctx;
			return { opened: true };
		},
	};

	async getState(ctx: FeatureContext): Promise<GraphState> {
		return this.build(ctx);
	}

	private async build(
		ctx: FeatureContext,
		depthOverride?: number | 'all',
		overrides: BuildOverrides = {},
	): Promise<GraphState> {
		await this.backlinks.ensureIndex(ctx);

		const settings = await ctx.graphSettings();
		const depth = depthOverride ?? settings.defaultDepth;
		const includeOrphans = overrides.includeOrphans ?? settings.includeOrphans;
		const includeTags = overrides.includeTags ?? settings.includeTags;
		const includeResources = overrides.includeResources ?? settings.includeResources;
		const direction: GraphDirection = overrides.direction ?? 'both';

		const note = await ctx.adapter.selectedNote();
		const index: LinkIndex = this.backlinks.getIndex();

		const data = buildGraph(index, {
			rootId: note?.id ?? null,
			depth,
			maxNodes: settings.maxNodes,
			includeOrphans,
			includeTags,
			includeResources,
			direction,
		});

		this.logger.debug(`graph: depth=${depth} nodes=${data.nodes.length} edges=${data.edges.length} tags=${includeTags} resources=${includeResources}`);

		return {
			depth,
			rootId: note?.id ?? null,
			includeOrphans,
			includeTags,
			includeResources,
			direction,
			stats: this.backlinks.getStats(),
			data,
		};
	}
}

interface BuildOverrides {
	includeOrphans?: boolean;
	includeTags?: boolean;
	includeResources?: boolean;
	direction?: GraphDirection;
}
