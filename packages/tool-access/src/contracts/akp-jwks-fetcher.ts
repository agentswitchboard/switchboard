import {
	createLocalJWKSet,
	errors,
	type FetchImplementation,
	type CompactVerifyGetKey,
} from 'jose';

import {
	createAkpJwksCacheGuard,
	type SignInAkpJwksDocument,
} from '#tool-access/contracts/akp-jwks';

export function createAkpJwksFetcher(props: {
	readonly jwksUrl: URL;
	readonly now?: () => number;
	readonly jwksFetch?: FetchImplementation;
	readonly cooldownDurationMs?: number;
}): CompactVerifyGetKey {
	const cooldownDurationMs = props.cooldownDurationMs ?? 30_000;
	if (
		!Number.isSafeInteger(cooldownDurationMs) ||
		cooldownDurationMs < 0 ||
		cooldownDurationMs > 60_000
	)
		throw new RangeError('Invalid key refetch cooldown');
	const guard = createAkpJwksCacheGuard();
	const now = props.now ?? Date.now;
	const request = props.jwksFetch ?? fetch;
	let lastFetchedAt: number | undefined;
	let pendingFetch: Promise<SignInAkpJwksDocument> | undefined;
	return async (header, token) => {
		const currentNow = now();
		const cached = guard.readFresh(currentNow);
		if (cached.ok) {
			if (header.kid !== undefined && cached.document.keys.some((key) => key.kid === header.kid))
				return createLocalJWKSet({ keys: [...cached.document.keys] })(header, token);
			if (
				lastFetchedAt !== undefined &&
				currentNow >= lastFetchedAt &&
				currentNow - lastFetchedAt < cooldownDurationMs
			)
				throw new errors.JWKSNoMatchingKey();
		}
		pendingFetch ??= (async () => {
			try {
				const response = await request(props.jwksUrl.href, {
					method: 'GET',
					headers: new Headers({ accept: 'application/json' }),
					redirect: 'manual',
					signal: AbortSignal.timeout(5000),
				});
				if (response.status !== 200) throw new Error('Signing keys unavailable');
				const fetchedAt = now();
				const accepted = guard.accept(await response.json(), fetchedAt);
				if (!accepted.ok) throw new Error(accepted.reason);
				lastFetchedAt = fetchedAt;
				return accepted.document;
			} finally {
				pendingFetch = undefined;
			}
		})();
		const document = await pendingFetch;
		return createLocalJWKSet({ keys: [...document.keys] })(header, token);
	};
}
