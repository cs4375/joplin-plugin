type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, unknown>;

export function h(tag: string, attrs?: Attrs | null, ...children: (Child | Child[])[]): HTMLElement {
	const element = document.createElement(tag);

	for (const [key, value] of Object.entries(attrs ?? {})) {
		if (value === undefined || value === null || value === false) continue;

		if (key.startsWith('on') && typeof value === 'function') {
			element.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
		} else if (key === 'class') {
			element.className = String(value);
		} else if (key === 'dataset' && typeof value === 'object') {
			Object.assign(element.dataset, value as Record<string, string>);
		} else if (key === 'style' && typeof value === 'object') {
			Object.assign(element.style, value as Partial<CSSStyleDeclaration>);
		} else if (key === 'text') {
			element.textContent = String(value);
		} else if (key === 'html') {
			element.innerHTML = String(value);
		} else if (key === 'value') {
			(element as HTMLInputElement).value = String(value);
		} else if (value === true) {
			element.setAttribute(key, '');
		} else {
			element.setAttribute(key, String(value));
		}
	}

	appendChildren(element, children);
	return element;
}

export function appendChildren(element: Element, children: (Child | Child[])[]): void {
	for (const child of children.flat(Infinity) as Child[]) {
		if (child === null || child === undefined || child === false) continue;
		element.append(child instanceof Node ? child : document.createTextNode(String(child)));
	}
}

/** Replaces the content of `container` with `next`, preserving its scroll offset. */
export function replaceChildren(container: HTMLElement, next: Element): void {
	const scrollTop = container.scrollTop;
	container.replaceChildren(next);
	container.scrollTop = scrollTop;
}

export function toggleClass(element: Element, className: string, enabled: boolean): void {
	element.classList.toggle(className, enabled);
}
