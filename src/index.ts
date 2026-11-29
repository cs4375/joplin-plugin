import joplin from 'api';
import { MenuItem, MenuItemLocation, ToolbarButtonLocation } from 'api/types';
import { JoplinAdapter } from './adapter/JoplinAdapter';
import { FeatureContext } from './features/Feature';
import { BacklinksFeature } from './features/BacklinksFeature';
import { GraphFeature } from './features/GraphFeature';
import { ResourcesFeature } from './features/ResourcesFeature';
import { TrashFeature } from './features/TrashFeature';
import { NotebookTreeFeature } from './features/NotebookTreeFeature';
import { TocFeature } from './features/TocFeature';
import { FeatureRegistry } from './features/registry';
import { diag, getDiagnosticsPath, initDiagnostics } from './diagnostics';
import { createLogger } from './logger';
import { PanelManager } from './panel/PanelManager';
import { readAppSettings, readBacklinksSettings, readGraphSettings, readIndexSettings, readMentionsSettings, readTocSettings, readUiState, registerSettings } from './settings';
import { BootPayload } from './shared/types';

const logger = createLogger();
const PLUGIN_VERSION = '0.7.3';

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

		const registry = new FeatureRegistry(ctx);
		registry.register(new TocFeature());
		const backlinks = new BacklinksFeature(adapter, createLogger('backlinks'));
		registry.register(backlinks);
		registry.register(new GraphFeature(adapter, backlinks, createLogger('graph')));
		registry.register(new TrashFeature(adapter, backlinks, createLogger('trash')));
		registry.register(new ResourcesFeature(adapter, backlinks, createLogger('resources')));
		registry.register(new NotebookTreeFeature(adapter, createLogger('tree')));

		const panel = new PanelManager({
			dispatch: (method, params) => registry.dispatch(method, params),
			getSettings: readAppSettings,
			onBoot: () => buildBootPayload(registry),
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

		await registerCommands(panel, registry);
		await registerMenus(registry);
		await registerWorkspaceHooks(adapter, registry, panel);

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
	const items: MenuItem[] = [
		{ commandName: COMMAND_TOGGLE_PANEL },
		{ type: 'separator' },
		...registry.descriptors().map(feature => ({ commandName: `explorer.show.${feature.id}` })),
		{ type: 'separator' },
		{ commandName: 'explorer.revealCurrentNote' },
		{ commandName: 'explorer.refreshTree' },
	];

	await joplin.views.menus.create('notesExplorerMenu', 'Notes Explorer', items, MenuItemLocation.Tools);
	await joplin.views.menuItems.create('notesExplorerViewMenu', COMMAND_TOGGLE_PANEL, MenuItemLocation.View);
	await joplin.views.toolbarButtons.create('notesExplorerToolbar', COMMAND_TOGGLE_PANEL, ToolbarButtonLocation.NoteToolbar);
}

async function registerWorkspaceHooks(adapter: JoplinAdapter, registry: FeatureRegistry, panel: PanelManager): Promise<void> {
	await joplin.workspace.onNoteSelectionChange(async () => {
		try {
			const note = await adapter.selectedNote();
			logger.info('note selection changed', note?.id ?? null);
			panel.broadcast('note:selected', { noteId: note?.id ?? null, noteTitle: note?.title ?? '' });
			await registry.onNoteSelected(note?.id ?? null);
		} catch (error) {
			logger.error('onNoteSelectionChange failed', error);
		}
	});

	await joplin.workspace.onNoteChange(async event => {
		try {
			await registry.onNoteChanged(event.id);
		} catch (error) {
			logger.error('onNoteChange failed', error);
		}
	});

	await joplin.workspace.onSyncComplete(async () => {
		try {
			await registry.onSyncComplete();
		} catch (error) {
			logger.error('onSyncComplete failed', error);
		}
	});

	await joplin.settings.onChange(async event => {
		try {
			panel.broadcast('settings:changed', { settings: await readAppSettings() });
			await registry.onSettingsChanged(event.keys);
		} catch (error) {
			logger.error('settings.onChange failed', error);
		}
	});
}
