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
	readonly isStaleVersion: (serverVersion: string | null | undefined) => boolean;
	readonly reportChunkLoadFailure: () => Promise<boolean>;
	readonly reloadNow: () => void;
}

export function createStaleBundleRecovery(options: {
	readonly currentVersion?: string | undefined;
	readonly reload: () => void;
	readonly fetchVersion?: (() => Promise<string | null>) | undefined;
	readonly pathname?: () => string;
	readonly isOnline?: () => boolean;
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

	function isStaleVersion(version: string | null | undefined): boolean {
		return Boolean(currentVersion && version && version !== currentVersion);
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

	async function probe(): Promise<boolean> {
		let version: string | null;
		try {
			version = await (options.fetchVersion ?? fetchVersion)();
		} catch {
			return snapshot.stale;
		}
		if (snapshot.stale) return true;
		if (!isOnline() || !version || !isStaleVersion(version)) return false;
		snapshot = { stale: true, nextVersion: version };
		for (const listener of listeners) listener();
		return true;
	}

	return {
		getSnapshot: () => snapshot,
		subscribe: (listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		isStaleVersion,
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
