import { request } from './api';
import { Shell } from './shell';
import { BacklinksView } from './views/BacklinksView';
import { GraphView } from './views/GraphView';
import { NotebookTreeView } from './views/NotebookTreeView';
import { ResourcesView } from './views/ResourcesView';
import { OutlineView } from './views/OutlineView';
import { SyncView } from './views/SyncView';
import { TrashView } from './views/TrashView';
import { registerView } from './views/registry';

registerView('outline', () => new OutlineView());
registerView('backlinks', () => new BacklinksView());
registerView('tree', () => new NotebookTreeView());
registerView('graph', () => new GraphView());
registerView('trash', () => new TrashView());
registerView('resources', () => new ResourcesView());
registerView('sync', () => new SyncView());

// Report webview exceptions to the plugin main thread (they are otherwise only
// visible in devtools, and end up in nothing when a user reports a problem).
function report(kind: string, detail: unknown): void {
	const message = detail instanceof Error ? `${detail.name}: ${detail.message}` : String(detail);
	void request('app.clientReport', { error: `${kind}: ${message}` }).catch(() => {});
}

window.addEventListener('error', event => report('error', event.message));
window.addEventListener('unhandledrejection', event => report('unhandledrejection', event.reason));

function start(attempt = 0): void {
	const root = document.getElementById('notes-explorer-root');

	if (!root) {
		// The webview HTML is injected by Joplin; the script may run a tick earlier.
		if (attempt < 100) {
			window.setTimeout(() => start(attempt + 1), 50);
		} else {
			console.error('[NotesExplorer] root element not found');
		}
		return;
	}

	root.replaceChildren();
	void new Shell(root).start().catch(error => {
		console.error('[NotesExplorer] shell failed to start', error);
		root.textContent = `Notes Explorer 加载失败：${error instanceof Error ? error.message : String(error)}`;
	});
}

start();
