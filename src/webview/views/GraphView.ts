import { GraphData, GraphDirection, GraphNodeType, GraphState, IndexStatus } from '../../shared/types';
import { h } from '../render';
import { View, ViewContext, ViewMeta } from './registry';

interface VisNode {
	index: number;
	id: string;
	title: string;
	folderId: string;
	degree: number;
	type: GraphNodeType;
	x: number;
	y: number;
	vx: number;
	vy: number;
	fixed: boolean;
}

interface VisEdge {
	a: VisNode;
	b: VisNode;
	/** True when the arrow points from a to b. */
	aToB: boolean;
	bidirectional: boolean;
}

const MIN_SCALE = 0.1;
const MAX_SCALE = 6;
const DEPTH_OPTIONS: { value: string; label: string }[] = [
	{ value: '1', label: '1 跳' },
	{ value: '2', label: '2 跳' },
	{ value: '3', label: '3 跳' },
	{ value: '5', label: '5 跳' },
	{ value: 'all', label: '全库' },
];

const TYPE_COLORS: Record<GraphNodeType, string> = {
	note: '',
	tag: 'hsl(173, 55%, 45%)',
	resource: 'hsl(28, 70%, 55%)',
};

export class GraphView implements View {
	private ctx!: ViewContext;
	private stage!: HTMLElement;
	private canvas!: HTMLCanvasElement;
	private canvas2d!: CanvasRenderingContext2D;
	private overlay!: HTMLElement;
	private infoEl!: HTMLElement;
	private depthSelect!: HTMLSelectElement;
	private directionSelect!: HTMLSelectElement;
	private filterInput!: HTMLInputElement;
	private orphansCheckbox!: HTMLInputElement;
	private tagsCheckbox!: HTMLInputElement;
	private resourcesCheckbox!: HTMLInputElement;
	private arrowsCheckbox!: HTMLInputElement;

	private meta: ViewMeta | null = null;
	private state: GraphState | null = null;
	private depth: number | 'all' = 1;
	private includeOrphans = true;
	private includeTags = true;
	private includeResources = true;
	private direction: GraphDirection = 'both';
	private arrows = false;
	private rootId: string | null = null;
	private dataKey = '';

	private allNodes: VisNode[] = [];
	private allEdges: VisEdge[] = [];
	private visibleNodes: VisNode[] = [];
	private visibleEdges: VisEdge[] = [];
	private filter = '';

	private scale = 1;
	private offsetX = 0;
	private offsetY = 0;
	private hovered: VisNode | null = null;
	private draggingNode: VisNode | null = null;
	private panning: { startX: number; startY: number; offsetX: number; offsetY: number } | null = null;
	private pointerDown: { x: number; y: number; node: VisNode | null } | null = null;
	private userInteracted = false;
	private animHandle: number | null = null;
	private width = 0;
	private height = 0;
	private colorCache = new Map<string, string>();

	attach(container: HTMLElement, ctx: ViewContext): void {
		this.ctx = ctx;

		this.depthSelect = h('select', { class: 'ne-select', 'aria-label': '图谱范围' },
			...DEPTH_OPTIONS.map(option => h('option', { value: option.value, text: option.label })),
		) as HTMLSelectElement;

		this.directionSelect = h('select', { class: 'ne-select ne-select-small', 'aria-label': '链接方向', title: '局部图：链接方向' },
			h('option', { value: 'both', text: '双向' }),
			h('option', { value: 'outgoing', text: '出链' }),
			h('option', { value: 'incoming', text: '入链' }),
		) as HTMLSelectElement;

		this.filterInput = h('input', {
			class: 'ne-input ne-filter ne-graph-filter',
			type: 'search',
			placeholder: '过滤节点…',
			'aria-label': '过滤图谱节点',
		}) as HTMLInputElement;

		this.orphansCheckbox = this.checkbox(true);
		this.tagsCheckbox = this.checkbox(true);
		this.resourcesCheckbox = this.checkbox(true);
		this.arrowsCheckbox = this.checkbox(false);

		const refreshButton = h('button', {
			class: 'ne-icon-btn',
			type: 'button',
			title: '重新载入图谱',
			'aria-label': '重新载入图谱',
			text: '↻',
			onClick: () => { void this.reload(); },
		});

		const fitButton = h('button', {
			class: 'ne-icon-btn',
			type: 'button',
			title: '适配视图',
			'aria-label': '适配视图',
			text: '⤢',
			onClick: () => this.fitToView(),
		});

		this.infoEl = h('span', { class: 'ne-count' });
		this.canvas = h('canvas', { class: 'ne-graph-canvas' }) as HTMLCanvasElement;
		this.overlay = h('div', { class: 'ne-graph-overlay ne-hidden' });

		const toolbar = h('div', { class: 'ne-toolbar' },
			this.depthSelect,
			this.directionSelect,
			this.filterInput,
			refreshButton,
			fitButton,
		);

		const filters = h('div', { class: 'ne-toolbar ne-toolbar-secondary ne-graph-filters' },
			h('label', { class: 'ne-checkbox' }, this.tagsCheckbox, '标签'),
			h('label', { class: 'ne-checkbox' }, this.resourcesCheckbox, '附件'),
			h('label', { class: 'ne-checkbox' }, this.orphansCheckbox, '孤立'),
			h('label', { class: 'ne-checkbox' }, this.arrowsCheckbox, '箭头'),
		);

		const legend = h('div', { class: 'ne-toolbar ne-toolbar-secondary ne-graph-legend' },
			h('span', { class: 'ne-legend-item' }, h('span', { class: 'ne-legend-dot', style: { background: 'var(--ne-accent)' } }), '笔记'),
			h('span', { class: 'ne-legend-item' }, h('span', { class: 'ne-legend-dot ne-legend-diamond', style: { background: TYPE_COLORS.tag } }), '标签'),
			h('span', { class: 'ne-legend-item' }, h('span', { class: 'ne-legend-dot ne-legend-square', style: { background: TYPE_COLORS.resource } }), '附件'),
			this.infoEl,
		);

		this.stage = h('div', { class: 'ne-graph-stage' }, this.canvas, this.overlay);
		container.append(h('div', { class: 'ne-view ne-graph' }, toolbar, filters, legend, this.stage));

		const context = this.canvas.getContext('2d');
		if (!context) throw new Error('Canvas 2D 不可用');
		this.canvas2d = context;

		this.depthSelect.addEventListener('change', () => {
			const value = this.depthSelect.value;
			void this.reloadWith(value === 'all' ? 'all' : Number(value));
		});

		this.directionSelect.addEventListener('change', () => {
			this.direction = this.directionSelect.value as GraphDirection;
			void this.reload();
		});

		this.filterInput.addEventListener('input', () => {
			this.filter = this.filterInput.value.trim().toLowerCase();
			this.applyFilter();
			this.renderInfo();
			this.renderOverlay();
			this.draw();
		});

		this.orphansCheckbox.addEventListener('change', () => {
			this.includeOrphans = this.orphansCheckbox.checked;
			void this.reload();
		});

		this.tagsCheckbox.addEventListener('change', () => {
			this.includeTags = this.tagsCheckbox.checked;
			void this.reload();
		});

		this.resourcesCheckbox.addEventListener('change', () => {
			this.includeResources = this.resourcesCheckbox.checked;
			void this.reload();
		});

		this.arrowsCheckbox.addEventListener('change', () => {
			this.arrows = this.arrowsCheckbox.checked;
			this.draw();
		});

		this.bindPointerEvents();

		const observer = new ResizeObserver(() => this.resize());
		observer.observe(this.stage);
	}

	private checkbox(checked: boolean): HTMLInputElement {
		return h('input', { type: 'checkbox', checked }) as HTMLInputElement;
	}

	destroy(): void {
		if (this.animHandle !== null) window.cancelAnimationFrame(this.animHandle);
		this.animHandle = null;
	}

	update(state: unknown, meta: ViewMeta): void {
		this.meta = meta;
		const graph = state as GraphState | null;
		if (!graph?.data) return;

		this.state = graph;
		this.depth = graph.depth ?? this.depth;
		this.includeOrphans = graph.includeOrphans !== false;
		this.includeTags = graph.includeTags !== false;
		this.includeResources = graph.includeResources !== false;
		this.direction = graph.direction ?? 'both';
		this.rootId = graph.rootId ?? meta.noteId;

		this.depthSelect.value = String(this.depth);
		this.directionSelect.value = this.direction;
		this.orphansCheckbox.checked = this.includeOrphans;
		this.tagsCheckbox.checked = this.includeTags;
		this.resourcesCheckbox.checked = this.includeResources;

		const localMode = this.depth !== 'all';
		this.directionSelect.classList.toggle('ne-hidden', !localMode);
		this.orphansCheckbox.parentElement?.classList.toggle('ne-hidden', localMode);

		const key = [
			this.rootId, this.depth, this.includeOrphans, this.includeTags, this.includeResources, this.direction,
			graph.data.nodes.length, graph.data.edges.length,
			graph.data.nodes.map(node => node.id).join(','),
		].join('|');

		if (key !== this.dataKey) {
			this.dataKey = key;
			this.setData(graph.data);
			this.renderInfo();
			this.renderOverlay();
		} else {
			this.renderOverlay();
		}
	}

	private renderInfo(): void {
		if (!this.state) return;
		const total = this.state.data.nodes.length;
		const visible = this.visibleNodes.length;
		const notes = this.visibleNodes.filter(node => node.type === 'note').length;
		const tags = this.visibleNodes.filter(node => node.type === 'tag').length;
		const resources = this.visibleNodes.filter(node => node.type === 'resource').length;

		const count = visible === total ? `${total} 个节点` : `${visible} / ${total} 个节点`;
		const parts = [`${count}（笔记 ${notes} · 标签 ${tags} · 附件 ${resources}）`, `${this.visibleEdges.length} 条连线`];
		if (this.state.data.truncated) parts.push(`已截断（共 ${this.state.data.totalNodes} 个）`);
		this.infoEl.textContent = parts.join(' · ');
	}

	private renderOverlay(): void {
		const status: IndexStatus | null | undefined = this.meta?.indexStatus;
		const data = this.state?.data;

		let message = '';
		if (status?.state === 'indexing' && (!data || data.nodes.length === 0)) {
			message = `正在建立索引…（已处理 ${status.indexed} 篇）`;
		} else if (!data || data.nodes.length === 0) {
			message = this.depth === 'all'
				? '还没有任何笔记链接，先建立一些 [链接](:/笔记ID) 吧'
				: '此笔记没有链接关系（可切换到「全库」或增加跳数）';
		} else if (this.visibleNodes.length === 0) {
			message = '没有匹配的节点';
		}

		this.overlay.textContent = message;
		this.overlay.classList.toggle('ne-hidden', !message);
	}

	private async reloadWith(depth: number | 'all'): Promise<void> {
		this.depth = depth;
		await this.reload();
	}

	private async reload(): Promise<void> {
		try {
			const state = await this.ctx.request<GraphState>('graph.get', {
				depth: this.depth,
				includeOrphans: this.includeOrphans,
				includeTags: this.includeTags,
				includeResources: this.includeResources,
				direction: this.direction,
			});
			this.update(state, this.meta ?? { noteId: null, noteTitle: '', settings: null as never, active: true });
		} catch (error) {
			this.overlay.textContent = `加载失败：${error instanceof Error ? error.message : String(error)}`;
			this.overlay.classList.remove('ne-hidden');
		}
	}

	private setData(data: GraphData): void {
		const previous = new Map(this.allNodes.map(node => [node.id, node]));
		const cx = this.width / 2 || 240;
		const cy = this.height / 2 || 240;
		const count = Math.max(1, data.nodes.length);
		const radius = Math.min(cx, cy) * (count > 300 ? 0.95 : 0.7);

		this.allNodes = data.nodes.map((node, index) => {
			const existing = previous.get(node.id);
			if (existing) {
				existing.title = node.title;
				existing.folderId = node.folderId;
				existing.degree = node.degree;
				existing.type = node.type;
				return existing;
			}
			const angle = (index / count) * Math.PI * 2;
			return {
				index,
				id: node.id,
				title: node.title,
				folderId: node.folderId,
				degree: node.degree,
				type: node.type,
				x: cx + Math.cos(angle) * radius,
				y: cy + Math.sin(angle) * radius,
				vx: 0,
				vy: 0,
				fixed: false,
			};
		});

		const byId = new Map(this.allNodes.map(node => [node.id, node]));

		this.allEdges = data.edges
			.map(edge => {
				const a = byId.get(edge.source);
				const b = byId.get(edge.target);
				if (!a || !b) return null;
				return { a, b, aToB: true, bidirectional: edge.bidirectional };
			})
			.filter((edge): edge is VisEdge => !!edge);

		this.applyFilter();
		this.settle(this.iterationsFor(this.visibleNodes.length), () => {
			if (!this.userInteracted) this.fitToView();
		});
	}

	private iterationsFor(count: number): number {
		if (count <= 300) return 220;
		if (count <= 1000) return 140;
		if (count <= 3000) return 80;
		return 50;
	}

	private applyFilter(): void {
		const query = this.filter;
		this.visibleNodes = query
			? this.allNodes.filter(node => node.title.toLowerCase().includes(query))
			: this.allNodes;

		const visible = new Set(this.visibleNodes.map(node => node.id));
		this.visibleEdges = this.allEdges.filter(edge => visible.has(edge.a.id) && visible.has(edge.b.id));
	}

	private resize(): void {
		const dpr = window.devicePixelRatio || 1;
		const rect = this.stage.getBoundingClientRect();
		this.width = Math.max(1, Math.floor(rect.width));
		this.height = Math.max(1, Math.floor(rect.height));

		this.canvas.width = Math.floor(this.width * dpr);
		this.canvas.height = Math.floor(this.height * dpr);
		this.canvas.style.width = `${this.width}px`;
		this.canvas.style.height = `${this.height}px`;
		this.canvas2d.setTransform(dpr, 0, 0, dpr, 0, 0);

		this.draw();
	}

	private fitToView(): void {
		if (this.visibleNodes.length === 0) return;

		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;

		for (const node of this.visibleNodes) {
			minX = Math.min(minX, node.x);
			minY = Math.min(minY, node.y);
			maxX = Math.max(maxX, node.x);
			maxY = Math.max(maxY, node.y);
		}

		const padding = 40;
		const graphWidth = Math.max(1, maxX - minX);
		const graphHeight = Math.max(1, maxY - minY);
		const scale = Math.min(
			(this.width - padding * 2) / graphWidth,
			(this.height - padding * 2) / graphHeight,
			2,
		);

		this.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
		this.offsetX = this.width / 2 - ((minX + maxX) / 2) * this.scale;
		this.offsetY = this.height / 2 - ((minY + maxY) / 2) * this.scale;
		this.draw();
	}

	// ---------------------------------------------------------------- physics

	private settle(steps: number, onDone?: () => void): void {
		if (this.animHandle !== null) window.cancelAnimationFrame(this.animHandle);

		let remaining = steps;
		const tick = (): void => {
			if (this.stage.offsetParent === null) {
				this.animHandle = null;
				return;
			}

			const batch = Math.min(this.visibleNodes.length > 1500 ? 1 : 3, remaining);
			for (let i = 0; i < batch; i++) this.simulate();
			this.draw();

			remaining -= batch;
			if (remaining > 0) {
				this.animHandle = window.requestAnimationFrame(tick);
			} else {
				this.animHandle = null;
				onDone?.();
			}
		};

		this.animHandle = window.requestAnimationFrame(tick);
	}

	private simulate(): void {
		const nodes = this.visibleNodes;
		const count = nodes.length;
		if (count === 0) return;

		const repulsion = count > 600 ? 1500 : 2600;
		const cx = this.width / 2;
		const cy = this.height / 2;

		// Grid-based repulsion keeps large graphs usable (O(n) instead of O(n²)).
		const cell = Math.max(60, Math.sqrt((this.width * this.height) / Math.max(1, count)) * 0.9);
		const buckets = new Map<string, VisNode[]>();

		for (const node of nodes) {
			const key = `${Math.floor(node.x / cell)},${Math.floor(node.y / cell)}`;
			const bucket = buckets.get(key);
			if (bucket) bucket.push(node);
			else buckets.set(key, [node]);
		}

		for (const node of nodes) {
			const gx = Math.floor(node.x / cell);
			const gy = Math.floor(node.y / cell);

			for (let dx = -1; dx <= 1; dx++) {
				for (let dy = -1; dy <= 1; dy++) {
					const bucket = buckets.get(`${gx + dx},${gy + dy}`);
					if (!bucket) continue;

					for (const other of bucket) {
						if (other.index <= node.index) continue;

						let ox = other.x - node.x;
						let oy = other.y - node.y;
						let d2 = ox * ox + oy * oy;

						if (d2 < 1) {
							ox = Math.random() - 0.5;
							oy = Math.random() - 0.5;
							d2 = 0.5;
						}

						const distance = Math.sqrt(d2);
						const force = repulsion / d2;
						const fx = (ox / distance) * force;
						const fy = (oy / distance) * force;
						node.vx -= fx;
						node.vy -= fy;
						other.vx += fx;
						other.vy += fy;
					}
				}
			}
		}

		const springLength = count > 1200 ? 45 : (count > 400 ? 55 : 70);

		for (const edge of this.visibleEdges) {
			const dx = edge.b.x - edge.a.x;
			const dy = edge.b.y - edge.a.y;
			const distance = Math.hypot(dx, dy) || 1;
			const force = (distance - springLength) * 0.012;
			const fx = (dx / distance) * force;
			const fy = (dy / distance) * force;
			edge.a.vx += fx;
			edge.a.vy += fy;
			edge.b.vx -= fx;
			edge.b.vy -= fy;
		}

		for (const node of nodes) {
			if (node.fixed) {
				node.vx = 0;
				node.vy = 0;
				continue;
			}

			node.vx += (cx - node.x) * 0.0008;
			node.vy += (cy - node.y) * 0.0008;
			node.vx *= 0.86;
			node.vy *= 0.86;
			node.x += Math.max(-30, Math.min(30, node.vx));
			node.y += Math.max(-30, Math.min(30, node.vy));
		}
	}

	// ------------------------------------------------------------------ draw

	private draw(): void {
		const context = this.canvas2d;
		if (!context) return;

		context.clearRect(0, 0, this.width, this.height);
		context.save();
		context.translate(this.offsetX, this.offsetY);
		context.scale(this.scale, this.scale);

		const styles = getComputedStyle(this.canvas);
		const color = styles.getPropertyValue('--ne-color') || '#222';
		const faded = styles.getPropertyValue('--ne-faded') || '#777';
		const accent = styles.getPropertyValue('--ne-accent') || '#1a73e8';

		const neighbours = this.hovered ? this.neighboursOf(this.hovered.id) : null;

		// One path for all edges: much faster than per-edge strokes on big graphs.
		context.lineWidth = 1 / this.scale;
		context.strokeStyle = faded;
		context.globalAlpha = 0.22;
		context.beginPath();
		for (const edge of this.visibleEdges) {
			context.moveTo(edge.a.x, edge.a.y);
			context.lineTo(edge.b.x, edge.b.y);
		}
		context.stroke();
		context.globalAlpha = 1;

		if (this.hovered) {
			context.strokeStyle = accent;
			context.globalAlpha = 0.9;
			context.beginPath();
			for (const edge of this.visibleEdges) {
				if (edge.a !== this.hovered && edge.b !== this.hovered) continue;
				context.moveTo(edge.a.x, edge.a.y);
				context.lineTo(edge.b.x, edge.b.y);
			}
			context.stroke();
			context.globalAlpha = 1;
		}

		if (this.arrows) {
			context.fillStyle = faded;
			context.globalAlpha = 0.65;
			for (const edge of this.visibleEdges) {
				this.drawArrow(edge.a, edge.b);
				if (edge.bidirectional) this.drawArrow(edge.b, edge.a);
			}
			context.globalAlpha = 1;
		}

		this.drawNodes(accent, neighbours);
		this.drawLabels(color, neighbours);

		context.restore();
	}

	private drawNodes(accent: string, neighbours: Set<string> | null): void {
		const context = this.canvas2d;
		const noteBuckets = new Map<string, VisNode[]>();
		const tags: VisNode[] = [];
		const resources: VisNode[] = [];

		for (const node of this.visibleNodes) {
			if (node.type === 'tag') {
				tags.push(node);
				continue;
			}
			if (node.type === 'resource') {
				resources.push(node);
				continue;
			}

			const special = node.id === this.rootId || node.id === this.meta?.noteId || node === this.hovered || !!neighbours?.has(node.id);
			const key = special ? '__accent' : this.colorFor(node.folderId);
			const bucket = noteBuckets.get(key);
			if (bucket) bucket.push(node);
			else noteBuckets.set(key, [node]);
		}

		for (const [key, bucket] of noteBuckets) {
			context.fillStyle = key === '__accent' ? accent : key;
			context.globalAlpha = key === '__accent' ? 0.95 : 0.78;
			context.beginPath();
			for (const node of bucket) {
				const radius = this.radiusFor(node);
				context.moveTo(node.x + radius, node.y);
				context.arc(node.x, node.y, radius, 0, Math.PI * 2);
			}
			context.fill();
		}

		context.fillStyle = TYPE_COLORS.tag;
		context.globalAlpha = 0.9;
		context.beginPath();
		for (const node of tags) {
			const radius = this.radiusFor(node);
			context.moveTo(node.x, node.y - radius);
			context.lineTo(node.x + radius, node.y);
			context.lineTo(node.x, node.y + radius);
			context.lineTo(node.x - radius, node.y);
			context.closePath();
		}
		context.fill();

		context.fillStyle = TYPE_COLORS.resource;
		context.globalAlpha = 0.9;
		context.beginPath();
		for (const node of resources) {
			const radius = this.radiusFor(node) * 0.9;
			context.rect(node.x - radius, node.y - radius, radius * 2, radius * 2);
		}
		context.fill();

		context.globalAlpha = 1;
	}

	private drawLabels(color: string, neighbours: Set<string> | null): void {
		const context = this.canvas2d;
		const styles = getComputedStyle(this.canvas);
		const showAllLabels = this.scale > 1.1 || this.visibleNodes.length <= 80;
		const minDegreeForLabel = this.scale > 0.6 ? 2 : (this.scale > 0.35 ? 4 : 8);
		const large = this.visibleNodes.length > 1200;

		context.font = `${11 / this.scale}px ${styles.getPropertyValue('--ne-font') || 'sans-serif'}`;
		context.textAlign = 'center';
		context.textBaseline = 'bottom';

		for (const node of this.visibleNodes) {
			const isSpecial = node.id === this.rootId || node.id === this.meta?.noteId || node === this.hovered || !!neighbours?.has(node.id);
			if (!isSpecial && !showAllLabels && node.degree < minDegreeForLabel) continue;
			if (large && !isSpecial && node.degree < minDegreeForLabel) continue;

			const label = node.title.length > 28 ? `${node.title.slice(0, 28)}…` : node.title;
			context.fillStyle = color;
			context.globalAlpha = isSpecial ? 1 : 0.75;
			context.fillText(label, node.x, node.y - this.radiusFor(node) - 3);
		}

		context.globalAlpha = 1;
	}

	private drawArrow(from: VisNode, to: VisNode): void {
		const context = this.canvas2d;
		const dx = to.x - from.x;
		const dy = to.y - from.y;
		const length = Math.hypot(dx, dy) || 1;
		const ux = dx / length;
		const uy = dy / length;

		const tipX = to.x - ux * (this.radiusFor(to) + 1.5);
		const tipY = to.y - uy * (this.radiusFor(to) + 1.5);
		const size = 6;

		context.beginPath();
		context.moveTo(tipX, tipY);
		context.lineTo(tipX - ux * size - uy * size * 0.45, tipY - uy * size + ux * size * 0.45);
		context.lineTo(tipX - ux * size + uy * size * 0.45, tipY - uy * size - ux * size * 0.45);
		context.closePath();
		context.fill();
	}

	private radiusFor(node: VisNode): number {
		const base = node.type === 'note' ? (this.visibleNodes.length > 2000 ? 2.5 : 4) : (this.visibleNodes.length > 2000 ? 2 : 3.2);
		return base + Math.min(10, Math.sqrt(node.degree) * 2.2);
	}

	private colorFor(folderId: string): string {
		const cached = this.colorCache.get(folderId);
		if (cached) return cached;

		let hash = 0;
		for (let i = 0; i < folderId.length; i++) {
			hash = (hash * 31 + folderId.charCodeAt(i)) % 360;
		}

		const color = `hsl(${hash}, 55%, 58%)`;
		this.colorCache.set(folderId, color);
		return color;
	}

	private neighboursOf(id: string): Set<string> {
		const set = new Set<string>();
		for (const edge of this.allEdges) {
			if (edge.a.id === id) set.add(edge.b.id);
			if (edge.b.id === id) set.add(edge.a.id);
		}
		return set;
	}

	// ------------------------------------------------------------ interaction

	private bindPointerEvents(): void {
		this.canvas.addEventListener('wheel', event => {
			event.preventDefault();
			this.userInteracted = true;

			const rect = this.canvas.getBoundingClientRect();
			const px = event.clientX - rect.left;
			const py = event.clientY - rect.top;
			const factor = event.deltaY < 0 ? 1.12 : 0.89;
			const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, this.scale * factor));
			const ratio = next / this.scale;

			this.offsetX = px - (px - this.offsetX) * ratio;
			this.offsetY = py - (py - this.offsetY) * ratio;
			this.scale = next;
			this.draw();
		}, { passive: false });

		this.canvas.addEventListener('pointerdown', event => {
			this.userInteracted = true;
			this.canvas.setPointerCapture(event.pointerId);

			const point = this.toWorld(event);
			const node = this.nodeAt(point.x, point.y);
			this.pointerDown = { x: event.clientX, y: event.clientY, node };

			if (node) {
				this.draggingNode = node;
				node.fixed = true;
			} else {
				this.panning = {
					startX: event.clientX,
					startY: event.clientY,
					offsetX: this.offsetX,
					offsetY: this.offsetY,
				};
			}
		});

		this.canvas.addEventListener('pointermove', event => {
			if (this.draggingNode) {
				const point = this.toWorld(event);
				this.draggingNode.x = point.x;
				this.draggingNode.y = point.y;
				this.draw();
				return;
			}

			if (this.panning) {
				this.offsetX = this.panning.offsetX + (event.clientX - this.panning.startX);
				this.offsetY = this.panning.offsetY + (event.clientY - this.panning.startY);
				this.draw();
				return;
			}

			const point = this.toWorld(event);
			const node = this.nodeAt(point.x, point.y);
			if (node !== this.hovered) {
				this.hovered = node;
				this.canvas.style.cursor = node ? 'pointer' : 'grab';
				this.draw();
			}
		});

		const end = (event: PointerEvent): void => {
			const down = this.pointerDown;
			const moved = down ? Math.hypot(event.clientX - down.x, event.clientY - down.y) : 0;

			if (this.draggingNode) {
				this.draggingNode.fixed = false;
				this.draggingNode = null;
				this.settle(40);
			}

			this.panning = null;

			if (down?.node && moved < 4) void this.openNode(down.node);
			this.pointerDown = null;
		};

		this.canvas.addEventListener('pointerup', end);
		this.canvas.addEventListener('pointercancel', end);
		this.canvas.addEventListener('pointerleave', () => {
			if (!this.hovered) return;
			this.hovered = null;
			this.draw();
		});
	}

	private toWorld(event: PointerEvent): { x: number; y: number } {
		const rect = this.canvas.getBoundingClientRect();
		return {
			x: (event.clientX - rect.left - this.offsetX) / this.scale,
			y: (event.clientY - rect.top - this.offsetY) / this.scale,
		};
	}

	private nodeAt(x: number, y: number): VisNode | null {
		let best: VisNode | null = null;
		let bestDistance = Infinity;

		for (const node of this.visibleNodes) {
			const distance = Math.hypot(node.x - x, node.y - y);
			const radius = this.radiusFor(node) + 6 / this.scale;
			if (distance <= radius && distance < bestDistance) {
				best = node;
				bestDistance = distance;
			}
		}

		return best;
	}

	private async openNode(node: VisNode): Promise<void> {
		if (node.type !== 'note') {
			this.overlay.textContent = node.type === 'tag'
				? `标签节点：${node.title}（在反链面板中可查看相关笔记）`
				: `附件节点：${node.title}`;
			this.overlay.classList.remove('ne-hidden');
			window.setTimeout(() => this.renderOverlay(), 1600);
			return;
		}

		try {
			await this.ctx.request('graph.open', { noteId: node.id });
		} catch (error) {
			this.overlay.textContent = `打开失败：${error instanceof Error ? error.message : String(error)}`;
			this.overlay.classList.remove('ne-hidden');
		}
	}
}
