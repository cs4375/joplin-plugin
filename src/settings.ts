import joplin from 'api';
import { SettingItemType } from 'api/types';
import { AppSettings, BacklinksSettings, GraphSettings, IndexSettings, MentionsSettings, TocSettings, TreeSettings, UiState } from './shared/types';

export const SETTING_SECTION = 'notesExplorer';

export async function registerSettings(): Promise<void> {
	await joplin.settings.registerSection(SETTING_SECTION, {
		label: 'Notes Explorer',
		iconName: 'fas fa-compass',
		description: '笔记大纲、双向链接、目录树与关系图谱',
	});

	await joplin.settings.registerSettings({
		'toc.maxLevel': {
			value: 6,
			type: SettingItemType.Int,
			public: true,
			section: SETTING_SECTION,
			label: '大纲：最大层级',
			description: '只分析到该层级的标题（1-6）',
			minimum: 1,
			maximum: 6,
		},
		'toc.hideEmpty': {
			value: false,
			type: SettingItemType.Bool,
			public: true,
			section: SETTING_SECTION,
			label: '大纲：无标题时隐藏空状态',
		},
		'toc.fallbackScrollToText': {
			value: true,
			type: SettingItemType.Bool,
			public: true,
			section: SETTING_SECTION,
			label: '大纲：启用文本定位回退',
			description: '锚点无法定位时按标题文本滚动；仅在标题文本于笔记中唯一时生效',
		},
		'backlinks.includeSelf': {
			value: false,
			type: SettingItemType.Bool,
			public: true,
			section: SETTING_SECTION,
			label: '反链：显示自引用',
		},
		'backlinks.contextLength': {
			value: 160,
			type: SettingItemType.Int,
			public: true,
			section: SETTING_SECTION,
			label: '反链：上下文片段长度',
			description: '显示引用位置前后文的最大字符数',
			minimum: 20,
			maximum: 300,
		},
		'mentions.enabled': {
			value: true,
			type: SettingItemType.Bool,
			public: true,
			section: SETTING_SECTION,
			label: '未链接提及：启用',
			description: '在正文中查找未被链接的笔记标题（会增加索引时间）',
		},
		'mentions.minTitleLength': {
			value: 2,
			type: SettingItemType.Int,
			public: true,
			section: SETTING_SECTION,
			label: '未链接提及：标题最小长度',
			description: '短于此长度的标题不参与匹配，可减少误报',
			minimum: 1,
			maximum: 20,
		},
		'mentions.aliases': {
			value: '{}',
			type: SettingItemType.String,
			public: true,
			section: SETTING_SECTION,
			label: '未链接提及：别名（JSON）',
			description: '形如 {"<noteId>": ["别名1", "别名2"]}，用于匹配标题以外的叫法',
		},
		'graph.defaultDepth': {
			value: 1,
			type: SettingItemType.Int,
			public: true,
			section: SETTING_SECTION,
			label: '图谱：默认跳数',
			description: '1–5；「全库」显示整个知识库',
			minimum: 1,
			maximum: 5,
		},
		'graph.maxNodes': {
			value: 2000,
			type: SettingItemType.Int,
			public: true,
			section: SETTING_SECTION,
			label: '图谱：最大节点数',
			description: '超出后按连接数优先保留',
			minimum: 100,
			maximum: 5000,
		},
		'graph.includeOrphans': {
			value: true,
			type: SettingItemType.Bool,
			public: true,
			section: SETTING_SECTION,
			label: '图谱：全库模式包含孤立笔记',
		},
		'graph.includeTags': {
			value: true,
			type: SettingItemType.Bool,
			public: true,
			section: SETTING_SECTION,
			label: '图谱：显示标签节点',
		},
		'graph.includeResources': {
			value: true,
			type: SettingItemType.Bool,
			public: true,
			section: SETTING_SECTION,
			label: '图谱：显示附件节点',
		},
		'index.persist': {
			value: true,
			type: SettingItemType.Bool,
			public: true,
			section: SETTING_SECTION,
			label: '链接索引：缓存到磁盘',
			description: '关闭后每次启动都重新建立索引',
		},
		'index.autoRebuildOnSync': {
			value: true,
			type: SettingItemType.Bool,
			public: true,
			section: SETTING_SECTION,
			label: '链接索引：同步后自动重建',
		},
		'tree.autoRevealOnOpen': {
			value: true,
			type: SettingItemType.Bool,
			public: true,
			section: SETTING_SECTION,
			label: '目录树：打开面板时定位当前笔记',
		},
		'ui.activeFeature': {
			value: 'outline',
			type: SettingItemType.String,
			public: false,
			section: SETTING_SECTION,
			label: '上次打开的视图',
		},
		'ui.toc.collapsed': {
			value: {},
			type: SettingItemType.Object,
			public: false,
			section: SETTING_SECTION,
			label: '大纲折叠状态',
		},
		'ui.trash.collapsed': {
			value: [],
			type: SettingItemType.Array,
			public: false,
			section: SETTING_SECTION,
			label: '回收站/历史折叠状态',
		},
		'ui.tree.expanded': {
			value: [],
			type: SettingItemType.Array,
			public: false,
			section: SETTING_SECTION,
			label: '目录树展开的笔记本',
		},
	});
}

export async function readTocSettings(): Promise<TocSettings> {
	const values = await joplin.settings.values(['toc.maxLevel', 'toc.hideEmpty', 'toc.fallbackScrollToText']);
	return {
		maxLevel: clampLevel(values['toc.maxLevel']),
		hideEmpty: !!values['toc.hideEmpty'],
		fallbackScrollToText: values['toc.fallbackScrollToText'] !== false,
	};
}

export async function readUiState(): Promise<UiState> {
	const values = await joplin.settings.values(['ui.activeFeature', 'ui.toc.collapsed', 'ui.tree.expanded', 'ui.trash.collapsed']);
	const collapsed = values['ui.toc.collapsed'];
	return {
		activeFeature: typeof values['ui.activeFeature'] === 'string' ? values['ui.activeFeature'] as string : 'outline',
		tocCollapsed: collapsed && typeof collapsed === 'object' ? collapsed as Record<string, string[]> : {},
		treeExpanded: Array.isArray(values['ui.tree.expanded'])
			? values['ui.tree.expanded'].filter((id: unknown) => typeof id === 'string')
			: [],
		trashCollapsed: Array.isArray(values['ui.trash.collapsed'])
			? values['ui.trash.collapsed'].filter((id: unknown) => typeof id === 'string')
			: [],
	};
}

export async function readBacklinksSettings(): Promise<BacklinksSettings> {
	const values = await joplin.settings.values(['backlinks.includeSelf', 'backlinks.contextLength']);
	const contextLength = Number(values['backlinks.contextLength']);
	return {
		includeSelf: !!values['backlinks.includeSelf'],
		contextLength: Number.isFinite(contextLength) ? Math.min(300, Math.max(20, Math.round(contextLength))) : 160,
	};
}

export async function readMentionsSettings(): Promise<MentionsSettings> {
	const values = await joplin.settings.values(['mentions.enabled', 'mentions.minTitleLength', 'mentions.aliases']);
	const minTitleLength = Number(values['mentions.minTitleLength']);
	let aliases: Record<string, string[]> = {};

	try {
		const parsed = JSON.parse(typeof values['mentions.aliases'] === 'string' ? values['mentions.aliases'] : '{}');
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			for (const [noteId, list] of Object.entries(parsed)) {
				if (!Array.isArray(list)) continue;
				const clean = list.filter((alias): alias is string => typeof alias === 'string' && alias.trim().length > 0);
				if (clean.length > 0) aliases[noteId] = clean;
			}
		}
	} catch (error) {
		aliases = {};
	}

	return {
		enabled: values['mentions.enabled'] !== false,
		minTitleLength: Number.isFinite(minTitleLength) ? Math.min(20, Math.max(1, Math.round(minTitleLength))) : 2,
		aliases,
	};
}

export async function readGraphSettings(): Promise<GraphSettings> {
	const values = await joplin.settings.values([
		'graph.defaultDepth', 'graph.maxNodes', 'graph.includeOrphans',
		'graph.includeTags', 'graph.includeResources',
	]);
	const depth = Number(values['graph.defaultDepth']);
	const maxNodes = Number(values['graph.maxNodes']);
	return {
		defaultDepth: Number.isFinite(depth) ? Math.min(5, Math.max(1, Math.round(depth))) : 1,
		maxNodes: Number.isFinite(maxNodes) ? Math.min(5000, Math.max(100, Math.round(maxNodes))) : 2000,
		includeOrphans: values['graph.includeOrphans'] !== false,
		includeTags: values['graph.includeTags'] !== false,
		includeResources: values['graph.includeResources'] !== false,
	};
}

export async function readIndexSettings(): Promise<IndexSettings> {
	const values = await joplin.settings.values(['index.persist', 'index.autoRebuildOnSync']);
	return {
		persist: values['index.persist'] !== false,
		autoRebuildOnSync: values['index.autoRebuildOnSync'] !== false,
	};
}

export async function readTreeSettings(): Promise<TreeSettings> {
	const values = await joplin.settings.values(['tree.autoRevealOnOpen']);
	return { autoRevealOnOpen: values['tree.autoRevealOnOpen'] !== false };
}

export async function readAppSettings(): Promise<AppSettings> {
	return {
		toc: await readTocSettings(),
		backlinks: await readBacklinksSettings(),
		mentions: await readMentionsSettings(),
		graph: await readGraphSettings(),
		tree: await readTreeSettings(),
		ui: await readUiState(),
	};
}

export function clampLevel(value: unknown): number {
	const parsed = typeof value === 'number' ? value : Number(value);
	if (!Number.isFinite(parsed)) return 6;
	return Math.min(6, Math.max(1, Math.round(parsed)));
}

const PLUGIN_DEFAULTS: Record<string, unknown> = {
	'toc.maxLevel': 6,
	'toc.hideEmpty': false,
	'toc.fallbackScrollToText': true,
	'backlinks.includeSelf': false,
	'backlinks.contextLength': 160,
	'mentions.enabled': true,
	'mentions.minTitleLength': 2,
	'mentions.aliases': '{}',
	'graph.defaultDepth': 1,
	'graph.maxNodes': 2000,
	'graph.includeOrphans': true,
	'graph.includeTags': true,
	'graph.includeResources': true,
	'tree.autoRevealOnOpen': true,
	'index.persist': true,
	'index.autoRebuildOnSync': true,
};

/** Restores every public plugin setting to its default (notes are untouched). */
export async function resetPluginSettings(): Promise<void> {
	for (const [key, value] of Object.entries(PLUGIN_DEFAULTS)) {
		await joplin.settings.setValue(key, value);
	}
}

/** Resets the small amount of UI state stored in settings. */
export async function resetUiState(): Promise<void> {
	await joplin.settings.setValue('ui.activeFeature', 'outline');
	await joplin.settings.setValue('ui.toc.collapsed', {});
	await joplin.settings.setValue('ui.tree.expanded', []);
	await joplin.settings.setValue('ui.trash.collapsed', []);
}
