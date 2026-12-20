import { createLocalJWKSet, type FetchImplementation, type CompactVerifyGetKey } from 'jose';

import { createAkpJwksCacheGuard } from '#tool-access/contracts/akp-jwks';

export function createAkpJwksFetcher(props: {
	readonly jwksUrl: URL;
	readonly now?: () => number;
	readonly jwksFetch?: FetchImplementation;
}): CompactVerifyGetKey {
	const guard = createAkpJwksCacheGuard();
	const now = props.now ?? Date.now;
	const request = props.jwksFetch ?? fetch;
	return async (header, token) => {
		const cached = guard.readFresh(now());
		if (cached.ok && cached.document.keys.some((key) => key.kid === header.kid)) {
			return createLocalJWKSet({ keys: [...cached.document.keys] })(header, token);
		}
		const response = await request(props.jwksUrl.href, {
			method: 'GET',
			headers: new Headers({ accept: 'application/json' }),
			redirect: 'manual',
			signal: AbortSignal.timeout(5000),
		});
		if (response.status !== 200) throw new Error('Signing keys unavailable');
		const accepted = guard.accept(await response.json(), now());
		if (!accepted.ok) throw new Error(accepted.reason);
		return createLocalJWKSet({ keys: [...accepted.document.keys] })(header, token);
	};
}
