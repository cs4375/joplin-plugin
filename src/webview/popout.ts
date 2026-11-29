import { onRawMessage, rawPostMessage } from './api';

const POPUP_NAME = 'notes-explorer-popout';

/**
 * The popup runs the very same webview bundle as the side panel. Since it is a
 * real browser window it has no `webviewApi`, so this shim relays every RPC and
 * event through the opener (the panel webview), which has the real bridge.
 */
const POPUP_SHIM = `
(function () {
	var pending = new Map();
	var seq = 0;
	window.webviewApi = {
		postMessage: function (message) {
			return new Promise(function (resolve, reject) {
				var id = 'pop' + (++seq);
				pending.set(id, { resolve: resolve, reject: reject });
				if (!window.opener) { reject(new Error('窗口已与主窗口断开')); return; }
				window.opener.postMessage({ __ne_popout_request: true, id: id, message: message }, '*');
			});
		},
		onMessage: function (handler) {
			window.addEventListener('message', function (event) {
				var data = event.data;
				if (!data) return;
				if (data.__ne_popout_response && pending.has(data.id)) {
					var request = pending.get(data.id);
					pending.delete(data.id);
					if (data.ok) request.resolve(data.result);
					else request.reject(new Error(data.error || 'RPC failed'));
				} else if (data.__ne_popout_event) {
					handler(data.message);
				}
			});
		},
		menuPopupFromTemplate: function () {}
	};
})();
`;

let popupWindow: Window | null = null;
let bridgeInstalled = false;

export function isPopout(): boolean {
	return !!window.opener;
}

export function getPopout(): Window | null {
	return popupWindow && !popupWindow.closed ? popupWindow : null;
}

function copyStyles(target: Document): void {
	for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
		if (!link.href) continue;
		const clone = target.createElement('link');
		clone.rel = 'stylesheet';
		clone.href = link.href;
		target.head.append(clone);
	}

	for (const style of document.querySelectorAll('style')) {
		const clone = target.createElement('style');
		clone.textContent = style.textContent;
		target.head.append(clone);
	}
}

export function openPopout(): void {
	if (window.opener) {
		window.focus();
		return;
	}

	const existing = getPopout();
	if (existing) {
		existing.focus();
		return;
	}

	const popup = window.open('', POPUP_NAME, 'width=1000,height=760');
	if (!popup) {
		console.warn('[NotesExplorer] popout window was blocked');
		return;
	}

	popupWindow = popup;

	const doc = popup.document;
	doc.head.replaceChildren();
	doc.title = 'Notes Explorer';

	const meta = doc.createElement('meta');
	meta.setAttribute('charset', 'utf-8');
	doc.head.append(meta);

	const baseStyle = doc.createElement('style');
	baseStyle.textContent = 'html,body{margin:0;padding:0;height:100%;overflow:hidden}#notes-explorer-root{position:absolute;inset:0}';
	doc.head.append(baseStyle);

	copyStyles(doc);

	const root = doc.createElement('div');
	root.id = 'notes-explorer-root';
	root.className = 'ne-root ne-popout';
	doc.body.append(root);

	const shim = doc.createElement('script');
	shim.textContent = POPUP_SHIM;
	doc.body.append(shim);

	// Load only this plugin's bundle (not Joplin's UserWebviewIndex.js, which would
	// overwrite the shim above). The shim must exist before the bundle runs.
	for (const script of Array.from(document.querySelectorAll<HTMLScriptElement>('script[src]'))) {
		if (!script.src.startsWith('joplin-content://plugin-webview/')) continue;
		const clone = doc.createElement('script');
		clone.src = script.src;
		doc.body.append(clone);
	}

	popup.addEventListener('beforeunload', () => {
		if (popupWindow === popup) popupWindow = null;
	});
}

/** Relays popup requests/events through the real `webviewApi` of the panel. */
export function installPopoutBridge(): void {
	if (bridgeInstalled) return;
	bridgeInstalled = true;

	window.addEventListener('message', event => {
		const popup = popupWindow;
		if (!popup || popup.closed || event.source !== popup) return;

		const data = event.data as { __ne_popout_request?: boolean; id?: string; message?: unknown } | null;
		if (!data || data.__ne_popout_request !== true || typeof data.id !== 'string') return;

		void rawPostMessage(data.message).then(
			result => popup.postMessage({ __ne_popout_response: true, id: data.id, ok: true, result }, '*'),
			error => popup.postMessage({
				__ne_popout_response: true,
				id: data.id,
				ok: false,
				error: error instanceof Error ? error.message : String(error),
			}, '*'),
		);
	});

	onRawMessage(content => {
		const popup = popupWindow;
		if (!popup || popup.closed) return;
		popup.postMessage({ __ne_popout_event: true, message: content }, '*');
	});
}
