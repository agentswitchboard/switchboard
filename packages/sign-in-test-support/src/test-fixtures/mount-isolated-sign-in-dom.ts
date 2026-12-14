import { AsyncLocalStorage } from 'node:async_hooks';

import { z } from 'zod';

import { createIsolatedPageDom } from '#sign-in-test-support/test-fixtures/isolated-page-dom';

type IsolatedDom = ReturnType<typeof createIsolatedPageDom>;

const islandModuleSchema = z.object({
	mountSignInIslands: z.custom<(doc: Document) => void>((value) => typeof value === 'function'),
	unmountSignInIslands: z.custom<(doc: Document) => void>((value) => typeof value === 'function'),
});

const islandAssetDirectory = new URL('../../../sign-in-core/__generated__/', import.meta.url);
const islandEntryPathsSchema = z.object({
	signInRouteEntryPaths: z.record(z.string(), z.string()),
});

async function resolveIslandModule(document: Document): Promise<URL> {
	const bootstrap = document.querySelector('script[type="module"][nonce]')?.textContent ?? '';
	// The navigation refusal proof adds inline statements before the import.
	const match =
		/(?:^|\r?\n)import \{ mountSignInIslands \} from "(\/assets\/([a-z-]+)-island-[a-f0-9]{16}\.js)"; mountSignInIslands\(document\);$/u.exec(
			bootstrap,
		);
	const servedPath = match?.[1];
	const routeKey = match?.[2];
	if (routeKey === undefined || servedPath === undefined)
		throw new Error('The served page has no fingerprinted island entry');
	const { signInRouteEntryPaths } = islandEntryPathsSchema.parse(
		await import(new URL('sign-in-page-assets.js', islandAssetDirectory).href),
	);
	if (signInRouteEntryPaths[routeKey] !== servedPath)
		throw new Error('The served island entry does not match the same-checkout build');
	// Node loads the generated entry whose relative chunk imports resolve on disk.
	return new URL(`islands/${routeKey}-island.js`, islandAssetDirectory);
}

export interface MountedIsolatedSignInDom {
	readonly dom: IsolatedDom;
	readonly document: Document;
	readonly setInputValue: (input: HTMLInputElement, value: string) => void;
	readonly flush: () => Promise<void>;
	readonly close: () => Promise<void>;
}

const globalKeysToRestore = [
	'window',
	'self',
	'history',
	'scrollTo',
	'document',
	'Node',
	'Element',
	'HTMLElement',
	'HTMLInputElement',
	'HTMLButtonElement',
	'HTMLFormElement',
	'HTMLTextAreaElement',
	'Event',
	'CustomEvent',
	'MouseEvent',
	'KeyboardEvent',
	'MutationObserver',
	'FormData',
	'location',
	'fetch',
	'navigator',
	'PublicKeyCredential',
	'AuthenticatorAssertionResponse',
	'sessionStorage',
	'requestAnimationFrame',
	'cancelAnimationFrame',
] as const;

/**
 * Mounts the route entry named by the served HTML into an isolated JSDOM page
 * with controlled `fetch`, `location`, `turnstile`, and `navigator.credentials` ports.
 * Close the page before mounting another: React uses process-wide DOM globals.
 */
export async function mountIsolatedSignInDom(props: {
	readonly html: string;
	readonly url: string;
	readonly fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
	readonly location?: {
		readonly assign: (url: string) => void;
		readonly replace: (url: string) => void;
		readonly reload: () => void;
		readonly href: string;
	};
	readonly turnstile?: {
		readonly render: (
			container: HTMLElement,
			options: { readonly callback: (token: string) => void },
		) => string;
		readonly reset: (widgetId: string) => void;
	};
	readonly credentials?: unknown;
}): Promise<MountedIsolatedSignInDom> {
	const dom = createIsolatedPageDom(props.html, props.url);
	const win = dom.window;
	const doc = win.document;
	const islandModule = await resolveIslandModule(doc).catch((error: unknown): never => {
		win.close();
		throw error;
	});

	const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
	for (const key of globalKeysToRestore) {
		savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
	}

	function setGlobal(key: string, value: unknown): void {
		Object.defineProperty(globalThis, key, {
			value,
			configurable: true,
			writable: true,
		});
	}

	const defaultLocation = {
		assign: (): void => undefined,
		replace: (): void => undefined,
		reload: (): void => undefined,
		href: props.url,
	};
	const effectiveLocation = props.location ?? defaultLocation;
	const parsedUrl = new URL(props.url);
	const locationProxy = {
		assign: effectiveLocation.assign,
		replace: effectiveLocation.replace,
		reload: effectiveLocation.reload,
		get href(): string {
			return effectiveLocation.href;
		},
		set href(next: string) {
			effectiveLocation.assign(next);
		},
		origin: parsedUrl.origin,
		pathname: parsedUrl.pathname,
		search: parsedUrl.search,
		hash: parsedUrl.hash,
	};

	const storageEntries = new Map<string, string>();
	const memoryStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'clear'> = {
		getItem: (key: string): string | null => storageEntries.get(key) ?? null,
		setItem: (key: string, value: string): void => {
			storageEntries.set(key, value);
		},
		removeItem: (key: string): void => {
			storageEntries.delete(key);
		},
		clear: (): void => {
			storageEntries.clear();
		},
	};

	const originalFetch = globalThis.fetch;
	const insideCustomFetch = new AsyncLocalStorage<boolean>();
	const customTurnstile = props.turnstile;
	if (customTurnstile !== undefined) {
		Reflect.set(win, 'turnstile', {
			render: (
				container: HTMLElement,
				options: { readonly callback: (token: string) => void },
			): string => insideCustomFetch.run(true, () => customTurnstile.render(container, options)),
			reset: (widgetId: string): void => {
				insideCustomFetch.run(true, () => customTurnstile.reset(widgetId));
			},
		});
		Reflect.set(win, 'signInTurnstile', 'ready');
	}
	Object.defineProperty(win, 'sessionStorage', {
		value: memoryStorage,
		configurable: true,
	});
	const navigatorValue = {
		userAgent: 'jsdom',
		clipboard: { writeText: async (): Promise<void> => undefined },
		...(props.credentials === undefined ? {} : { credentials: props.credentials }),
	};
	Object.defineProperty(win, 'navigator', {
		value: navigatorValue,
		configurable: true,
	});

	Reflect.set(win, 'scrollTo', (): void => undefined);
	setGlobal('window', win);
	setGlobal('self', win);
	setGlobal('history', Reflect.get(win, 'history'));
	setGlobal('scrollTo', Reflect.get(win, 'scrollTo'));
	setGlobal('document', doc);
	for (const key of [
		'Node',
		'Element',
		'HTMLElement',
		'HTMLInputElement',
		'HTMLButtonElement',
		'HTMLFormElement',
		'HTMLTextAreaElement',
		'Event',
		'CustomEvent',
		'MouseEvent',
		'KeyboardEvent',
		'MutationObserver',
		'FormData',
	] as const) {
		setGlobal(key, Reflect.get(win, key));
	}
	if (props.credentials !== undefined) {
		class StubPublicKeyCredential {}
		class StubAuthenticatorAssertionResponse {}
		Reflect.set(win, 'PublicKeyCredential', StubPublicKeyCredential);
		Reflect.set(win, 'AuthenticatorAssertionResponse', StubAuthenticatorAssertionResponse);
		setGlobal('PublicKeyCredential', StubPublicKeyCredential);
		setGlobal('AuthenticatorAssertionResponse', StubAuthenticatorAssertionResponse);
	}
	setGlobal('location', locationProxy);
	setGlobal('navigator', navigatorValue);
	setGlobal('sessionStorage', memoryStorage);
	setGlobal('requestAnimationFrame', (callback: (time: number) => void): number => {
		queueMicrotask(() => callback(0));
		return 1;
	});
	setGlobal('cancelAnimationFrame', (): void => undefined);
	const customFetch = props.fetch;
	if (customFetch !== undefined) {
		setGlobal('fetch', (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
			const rawUrl =
				typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			const parsedInput = new URL(rawUrl, props.url);
			if (
				insideCustomFetch.getStore() === true ||
				parsedInput.origin !== parsedUrl.origin ||
				parsedInput.pathname.startsWith('/__auth-proof/')
			) {
				return originalFetch(input, init);
			}
			return insideCustomFetch.run(true, () => customFetch(input, init));
		});
	}

	async function flushTicks(remaining: number): Promise<void> {
		if (remaining <= 0) return;
		await new Promise<void>((resolve) => setImmediate(resolve));
		await flushTicks(remaining - 1);
	}
	function flush(): Promise<void> {
		return flushTicks(8);
	}

	const inputValueDescriptor = Object.getOwnPropertyDescriptor(
		win.HTMLInputElement.prototype,
		'value',
	);
	function setInputValue(input: HTMLInputElement, value: string): void {
		inputValueDescriptor?.set?.call(input, value);
		input.dispatchEvent(new win.Event('input', { bubbles: true }));
		input.dispatchEvent(new win.Event('change', { bubbles: true }));
	}

	let island: z.infer<typeof islandModuleSchema> | undefined;
	let closed = false;
	async function close(): Promise<void> {
		if (closed) return;
		closed = true;
		try {
			island?.unmountSignInIslands(doc);
			await flush();
		} finally {
			try {
				win.close();
			} finally {
				for (const key of globalKeysToRestore) {
					const original = savedDescriptors.get(key);
					if (original === undefined) {
						Reflect.deleteProperty(globalThis, key);
					} else {
						Object.defineProperty(globalThis, key, original);
					}
				}
			}
		}
	}

	try {
		island = islandModuleSchema.parse(await import(islandModule.href));
		island.mountSignInIslands(doc);
		await flush();
	} catch (error: unknown) {
		await close();
		throw error;
	}

	return {
		dom,
		document: doc,
		setInputValue,
		flush,
		close,
	};
}
