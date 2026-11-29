import { buildOutline } from '../core/OutlineBuilder';
import { OutlineHeading, OutlineState } from '../shared/types';
import { Feature, FeatureContext, RpcHandler } from './Feature';

function emptyState(maxLevel: number): OutlineState {
	return { noteId: null, noteTitle: '', inTrash: false, headings: [], maxLevel, truncated: false, encrypted: false };
}

/**
 * M1 feature: the outline (TOC) of the currently selected note.
 *
 * It only depends on the selected note body, so it works even before the
 * backlink index of M2 is ready.
 */
export class TocFeature implements Feature {
	readonly id = 'outline';
	readonly title = '大纲';
	readonly icon = 'list';
	readonly order = 10;
	readonly stateMethod = 'outline.get';

	private state: OutlineState = emptyState(6);
	private refreshTimer: ReturnType<typeof setTimeout> | null = null;
	private retryTimer: ReturnType<typeof setTimeout> | null = null;
	private retryCount = 0;

	readonly rpc: Record<string, RpcHandler> = {
		'outline.get': async (_params, ctx) => this.refresh(ctx, false),
		'outline.jump': async (params, ctx) => {
			const heading = this.findHeading(params.slug, params.line);
			if (!heading) throw new Error('标题不存在，可能笔记已修改');
			const result = await ctx.adapter.jumpToHeading({
				slug: heading.slug,
				rawText: heading.rawText,
				uniqueText: heading.occurrences === 1,
			});
			ctx.logger.debug('outline.jump', heading.slug, result.attempted.join('+'));
			return result;
		},
	};

	async getState(ctx: FeatureContext): Promise<OutlineState> {
		return this.refresh(ctx, false);
	}

	async onNoteSelected(_noteId: string | null, ctx: FeatureContext): Promise<void> {
		await this.refresh(ctx, true);
	}

	async onNoteChanged(_noteId: string, ctx: FeatureContext): Promise<void> {
		// Saving a note fires on every keystroke burst; debounce before re-parsing.
		this.scheduleRefresh(ctx);
	}

	async onSettingsChanged(keys: string[], ctx: FeatureContext): Promise<void> {
		if (keys.some(key => key.startsWith('toc.'))) await this.refresh(ctx, true);
	}

	dispose(): void {
		if (this.refreshTimer) clearTimeout(this.refreshTimer);
		if (this.retryTimer) clearTimeout(this.retryTimer);
		this.refreshTimer = null;
		this.retryTimer = null;
	}

	/**
	 * Joplin can restore the selected note slightly after the plugin boots, and the
	 * selection event may be missed (e.g. the panel was created later). Retry a few
	 * times while there is no selected note so the panel heals itself.
	 */
	private scheduleRetry(ctx: FeatureContext): void {
		if (this.retryCount >= 3) return;
		const delays = [300, 1000, 2500];
		const delay = delays[this.retryCount] ?? 2500;
		this.retryCount++;

		if (this.retryTimer) clearTimeout(this.retryTimer);
		this.retryTimer = setTimeout(() => {
			this.retryTimer = null;
			void this.refresh(ctx, true);
		}, delay);
	}

	private scheduleRefresh(ctx: FeatureContext): void {
		if (this.refreshTimer) clearTimeout(this.refreshTimer);
		this.refreshTimer = setTimeout(() => {
			this.refreshTimer = null;
			void this.refresh(ctx, true);
		}, 250);
	}

	private findHeading(slug: unknown, line: unknown): OutlineHeading | null {
		return this.state.headings.find(heading => {
			if (typeof slug === 'string' && slug.length > 0 && heading.slug === slug) return true;
			return typeof line === 'number' && heading.line === line;
		}) ?? null;
	}

	private async refresh(ctx: FeatureContext, broadcast: boolean): Promise<OutlineState> {
		const settings = await ctx.settings();

		let note = null;
		try {
			note = await ctx.adapter.selectedNote();
		} catch (error) {
			ctx.logger.warn('Could not read the selected note', error);
		}

		if (!note) {
			ctx.logger.debug('no selected note yet (retry', this.retryCount, ')');
			this.state = emptyState(settings.maxLevel);
		} else {
			this.retryCount = 0;
			const outline = buildOutline(note.body);
			this.state = {
				noteId: note.id,
				noteTitle: note.title,
				inTrash: note.inTrash,
				headings: outline.headings.filter(heading => heading.level <= settings.maxLevel),
				maxLevel: settings.maxLevel,
				truncated: outline.truncated,
				encrypted: note.encrypted,
			};
		}

		if (note) {
			ctx.logger.debug(`outline: note=${note.id} headings=${this.state.headings.length} encrypted=${note.encrypted} truncated=${this.state.truncated}`);
		}

		if (broadcast) {
			ctx.broadcast('feature:state', { featureId: this.id, state: this.state });
		}

		if (!note && broadcast) this.scheduleRetry(ctx);

		return this.state;
	}
}
