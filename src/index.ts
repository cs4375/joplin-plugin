import joplin from 'api';
import { MenuItem, MenuItemLocation, ToolbarButtonLocation } from 'api/types';
import { JoplinAdapter } from './adapter/JoplinAdapter';
import { FeatureContext } from './features/Feature';
import { BacklinksFeature } from './features/BacklinksFeature';
import { GraphFeature } from './features/GraphFeature';
import { ResourcesFeature } from './features/ResourcesFeature';
import { TrashFeature } from './features/TrashFeature';
import { NotebookTreeFeature } from './features/NotebookTreeFeature';
import { SyncFeature } from './features/SyncFeature';
import { TocFeature } from './features/TocFeature';
import { FeatureRegistry } from './features/registry';
import { diag, getDiagnosticsPath, initDiagnostics } from './diagnostics';
import { createLogger } from './logger';
import { PanelManager } from './panel/PanelManager';
import { readAppSettings, readBacklinksSettings, readGraphSettings, readIndexSettings, readMentionsSettings, readTocSettings, readUiState, registerSettings, resetPluginSettings, resetUiState } from './settings';
import { IndexStore } from './persistence/IndexStore';
import { SyncHistoryStore } from './persistence/SyncHistoryStore';
import { BootPayload } from './shared/types';

const logger = createLogger();
const PLUGIN_VERSION = '0.7.11';

const COMMAND_TOGGLE_PANEL = 'explorer.togglePanel';

joplin.plugins.register({
	onStart: async () => {
		await initDiagnostics();
		await registerSettings();

		const adapter = new JoplinAdapter();

		// Assigned right after the panel is created; features only broadcast after boot.
		let broadcast: (topic: string, payload: unknown) => void = () => {};

		const ctx: FeatureContext = {
			adapter,
			logger,
			settings: readTocSettings,
			backlinksSettings: readBacklinksSettings,
			indexSettings: readIndexSettings,
			mentionsSettings: readMentionsSettings,
			graphSettings: readGraphSettings,
			appSettings: readAppSettings,
			uiState: readUiState,
			broadcast: (topic, payload) => broadcast(topic, payload),
		};

		const createRegistry = (): FeatureRegistry => {
			const next = new FeatureRegistry(ctx);
			next.register(new TocFeature());
			const backlinks = new BacklinksFeature(adapter, createLogger('backlinks'));
			next.register(backlinks);
			next.register(new GraphFeature(adapter, backlinks, createLogger('graph')));
			next.register(new TrashFeature(adapter, backlinks, createLogger('trash')));
			next.register(new ResourcesFeature(adapter, backlinks, createLogger('resources')));
			next.register(new NotebookTreeFeature(adapter, createLogger('tree')));
			next.register(new SyncFeature(adapter, createLogger('sync')));
			return next;
		};

		let registry = createRegistry();
		// Register sync hooks before panel/command setup: Joplin may start a
		// scheduled sync while the plugin is still starting up.
		await registerSyncHooks(() => registry);

		const resetPlugin = async (mode: 'caches' | 'all'): Promise<boolean> => {
			const message = mode === 'all'
				? '恢复 Notes Explorer 的默认设置，并清除缓存与界面状态？\n\n只影响插件自身（插件命名空间设置、插件数据目录、面板 UI），不会修改笔记/笔记本/标签/附件、Joplin 全局设置或界面布局。'
				: '清除链接索引缓存并重建？\n\n只删除插件的 index.v1.json 并重建；设置与界面状态保留，不会修改任何笔记或 Joplin 全局设置，也不需要重启 Joplin。';
			const verified = await adapter.confirm(message, mode === 'all' ? '重置全部' : '重置缓存');
			if (!verified) return false;

			try {
				registry.dispose();
			} catch (error) {
				logger.warn('registry dispose failed', error);
			}

			if (mode === 'all') {
				await resetPluginSettings();
				await resetUiState();
			}
			await new IndexStore(logger).clear();
			if (mode === 'all') await new SyncHistoryStore(logger).clearAll();

			registry = createRegistry();
			await registry.start();

			panel.reloadWebview();
			logger.info(`plugin reset (${mode})`);
			return true;
		};

		const panel = new PanelManager({
			dispatch: (method, params) => registry.dispatch(method, params),
			getSettings: readAppSettings,
			onBoot: () => buildBootPayload(registry),
			reset: mode => resetPlugin(mode),
			saveUiState: async (key, value) => {
				if (key === 'ui.activeFeature' && typeof value === 'string') {
					await joplin.settings.setValue(key, value);
					return;
				}
				if (key === 'ui.toc.collapsed' && value && typeof value === 'object') {
					await joplin.settings.setValue(key, value);
					return;
				}
				if (key === 'ui.tree.expanded' && Array.isArray(value)) {
					await joplin.settings.setValue(key, value);
					return;
				}
				if (key === 'ui.trash.collapsed' && Array.isArray(value)) {
					await joplin.settings.setValue(key, value);
					return;
				}
				logger.warn('Rejected UI state value', key, value);
			},
		}, logger);

		await panel.init();
		broadcast = (topic, payload) => panel.broadcast(topic, payload);

		await registry.start();

		// All commands must exist before the menu is built, otherwise Joplin throws
		// "Command not found" while rendering the menu and the whole submenu disappears.
		await registerCommands(panel, registry);
		await registerResetCommands(resetPlugin);
		await registerMenus(registry);
		await registerWorkspaceHooks(adapter, () => registry, panel);

		logger.info(`Notes Explorer ready (v${PLUGIN_VERSION})`);
		logger.info(`diagnostics file: ${getDiagnosticsPath() ?? '(disabled)'}`);
	},
});

async function buildBootPayload(registry: FeatureRegistry): Promise<BootPayload> {
	return {
		pluginVersion: PLUGIN_VERSION,
		features: registry.descriptors(),
		settings: await readAppSettings(),
		ui: await readUiState(),
		states: await registry.getStates(),
	};
}

async function registerCommands(panel: PanelManager, registry: FeatureRegistry): Promise<void> {
	await joplin.commands.register({
		name: COMMAND_TOGGLE_PANEL,
		label: '显示/隐藏 Notes Explorer 面板',
		iconName: 'fas fa-compass',
		execute: async () => {
			await panel.toggle();
		},
	});

	for (const feature of registry.descriptors()) {
		await joplin.commands.register({
			name: `explorer.show.${feature.id}`,
			label: `Notes Explorer：${feature.title}`,
			iconName: feature.icon ? `fas fa-${feature.icon}` : 'fas fa-compass',
			execute: async () => {
				await joplin.settings.setValue('ui.activeFeature', feature.id);
				await panel.show(true);
				panel.broadcast('ui:activate', { featureId: feature.id });
			},
		});
	}

	await joplin.commands.register({
		name: 'explorer.revealCurrentNote',
		label: 'Notes Explorer：在目录树中定位当前笔记',
		iconName: 'fas fa-crosshairs',
		execute: async () => {
			await joplin.settings.setValue('ui.activeFeature', 'tree');
			await panel.show(true);
			panel.broadcast('ui:activate', { featureId: 'tree' });
			panel.broadcast('tree:reveal', {});
		},
	});

	await joplin.commands.register({
		name: 'explorer.refreshTree',
		label: 'Notes Explorer：刷新目录树',
		iconName: 'fas fa-sync',
		execute: async () => {
			panel.broadcast('tree:refresh', {});
		},
	});
}

async function registerMenus(registry: FeatureRegistry): Promise<void> {
	// Note: Joplin 3.7 crashes while rendering plugin submenus that contain
	// `type: 'separator'` items (it tries to look up a command named `undefined`).
	// Keep the submenu flat until that is fixed upstream.
	const items: MenuItem[] = [
		{ commandName: COMMAND_TOGGLE_PANEL },
		...registry.descriptors().map(feature => ({ commandName: `explorer.show.${feature.id}` })),
		{ commandName: 'explorer.revealCurrentNote' },
		{ commandName: 'explorer.refreshTree' },
		{ commandName: 'explorer.resetCaches' },
		{ commandName: 'explorer.resetAll' },
	];

	try {
		await joplin.views.menus.create('notesExplorerMenu', 'Notes Explorer', items, MenuItemLocation.Tools);
	} catch (error) {
		logger.error('could not create the Tools submenu, falling back to flat menu items', error);
		for (const item of items) {
			if (!item.commandName) continue;
			try {
				await joplin.views.menuItems.create(`notesExplorerMenuItem-${item.commandName}`, item.commandName, MenuItemLocation.Tools);
			} catch (fallbackError) {
				logger.error(`could not create menu item ${item.commandName}`, fallbackError);
			}
		}
	}

	await joplin.views.menuItems.create('notesExplorerViewMenu', COMMAND_TOGGLE_PANEL, MenuItemLocation.View);
	await joplin.views.toolbarButtons.create('notesExplorerToolbar', COMMAND_TOGGLE_PANEL, ToolbarButtonLocation.NoteToolbar);
}

async function registerResetCommands(resetPlugin: (mode: 'caches' | 'all') => Promise<boolean>): Promise<void> {
	await joplin.commands.register({
		name: 'explorer.resetCaches',
		label: 'Notes Explorer：重置缓存并重建（无需重启）',
		iconName: 'fas fa-broom',
		execute: async () => {
			await resetPlugin('caches');
		},
	});

	await joplin.commands.register({
		name: 'explorer.resetAll',
		label: 'Notes Explorer：恢复默认设置并重置（无需重启）',
		iconName: 'fas fa-undo',
		execute: async () => {
			await resetPlugin('all');
		},
	});
}

	async function registerWorkspaceHooks(adapter: JoplinAdapter, getRegistry: () => FeatureRegistry, panel: PanelManager): Promise<void> {
	await joplin.workspace.onNoteSelectionChange(async () => {
		try {
			const note = await adapter.selectedNote();
			logger.info('note selection changed', note?.id ?? null);
			panel.broadcast('note:selected', { noteId: note?.id ?? null, noteTitle: note?.title ?? '' });
			await getRegistry().onNoteSelected(note?.id ?? null);
		} catch (error) {
			logger.error('onNoteSelectionChange failed', error);
		}
	});

	await joplin.workspace.onNoteChange(async event => {
		try {
			await getRegistry().onNoteChanged(event.id);
		} catch (error) {
			logger.error('onNoteChange failed', error);
		}
	});

	await joplin.settings.onChange(async event => {
		try {
			panel.broadcast('settings:changed', { settings: await readAppSettings() });
			await getRegistry().onSettingsChanged(event.keys);
		} catch (error) {
			logger.error('settings.onChange failed', error);
		}
	});
}

async function registerSyncHooks(getRegistry: () => FeatureRegistry): Promise<void> {
	await joplin.workspace.onSyncStart(async () => {
		try {
			await getRegistry().onSyncStart();
		} catch (error) {
			logger.error('onSyncStart failed', error);
		}
	});

	await joplin.workspace.onSyncComplete(async event => {
		try {
			await getRegistry().onSyncComplete({ withErrors: event?.withErrors === true });
		} catch (error) {
			logger.error('onSyncComplete failed', error);
		}
	});
}
