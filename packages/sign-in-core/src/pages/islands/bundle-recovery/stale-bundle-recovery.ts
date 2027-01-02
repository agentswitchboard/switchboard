import {
	signedInRouteContextPath,
	signInAssetVersionHeader,
} from '#sign-in-core/contracts/sign-in-route-bundles';

export type StaleBundleSnapshot =
	| { readonly stale: false; readonly nextVersion: null }
	| { readonly stale: true; readonly nextVersion: string };

export interface StaleBundleRecovery {
	readonly getSnapshot: () => StaleBundleSnapshot;
	readonly subscribe: (listener: () => void) => () => void;
	readonly observeServerVersion: (serverVersion: string | null | undefined) => boolean;
	readonly reportChunkLoadFailure: () => Promise<boolean>;
	readonly reloadNow: () => void;
}

const storageKey = 'sb:stale-bundle-reloaded';

const textInputTypes = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'number', 'password']);

function hasActiveUserInput(): boolean {
	if (typeof document === 'undefined') return false;
	if (
		document.querySelector(
			'[role="dialog"], dialog[open], [data-sb-compose-open="true"], [data-agent-surface-autofocus]',
		)
	)
		return true;
	for (const field of document.querySelectorAll<HTMLElement>(
		'textarea,input,[contenteditable="true"]',
	)) {
		if (field.closest('[hidden]')) continue;
		if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
			if (
				field.matches(':disabled') ||
				field.readOnly ||
				(field instanceof HTMLInputElement && !textInputTypes.has(field.type))
			)
				continue;
			if (field.value.trim().length > 0) return true;
		} else if (field.textContent?.trim()) return true;
	}
	return false;
}

export function createStaleBundleRecovery(options: {
	readonly currentVersion?: string | undefined;
	readonly reload: () => void;
	readonly fetchVersion?: (() => Promise<string | null>) | undefined;
	readonly pathname?: () => string;
	readonly isOnline?: () => boolean;
	readonly canAutoReload?: () => boolean;
	readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null | undefined;
}): StaleBundleRecovery {
	const {
		currentVersion,
		reload,
		pathname = () => location.pathname,
		isOnline = () => typeof navigator === 'undefined' || navigator.onLine,
	} = options;
	let snapshot: StaleBundleSnapshot = { stale: false, nextVersion: null };
	const listeners = new Set<() => void>();
	let pendingProbe: Promise<boolean> | undefined;

	function observeServerVersion(version: string | null | undefined): boolean {
		if (!currentVersion || !version || version === currentVersion) return false;
		if (snapshot.nextVersion !== version) {
			snapshot = { stale: true, nextVersion: version };
			for (const listener of listeners) listener();
		}
		return true;
	}

	async function fetchVersion(): Promise<string | null> {
		const response = await fetch(
			signedInRouteContextPath + '?route=' + encodeURIComponent(pathname()),
			{ credentials: 'same-origin', cache: 'no-store', redirect: 'manual' },
		);
		return response.status === 200 || response.status === 403
			? response.headers.get(signInAssetVersionHeader)
			: null;
	}

	function reserveReload(transition: string): boolean {
		try {
			if (hasActiveUserInput()) return false;
			if (options.canAutoReload?.() === false) return false;
			const storage = options.storage === undefined ? window.sessionStorage : options.storage;
			if (!storage || storage.getItem(storageKey) === transition) return false;
			storage.setItem(storageKey, transition);
			return true;
		} catch {
			return false;
		}
	}

	async function probe(): Promise<boolean> {
		let version: string | null;
		try {
			version = await (options.fetchVersion ?? fetchVersion)();
		} catch {
			return snapshot.stale;
		}
		if (snapshot.stale) return true;
		if (!isOnline() || !version || !observeServerVersion(version)) return false;
		if (reserveReload(`${currentVersion}->${version}`)) reload();
		return true;
	}

	return {
		getSnapshot: () => snapshot,
		subscribe: (listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		observeServerVersion,
		reportChunkLoadFailure: () => {
			if (snapshot.stale) return Promise.resolve(true);
			if (!currentVersion || !isOnline()) return Promise.resolve(false);
			pendingProbe ??= probe().finally(() => {
				pendingProbe = undefined;
			});
			return pendingProbe;
		},
		reloadNow: reload,
	};
}
