import type {
	createPersonTokenVerifier,
	PersonTokenVerifier,
} from '@agent-collaboration/tool-access/contracts';
import { z } from 'zod';

export const maxManagementVerifierCacheEntries = 8;

/** Reuse the verifier's JWKS cache, bounded across validated deployment configurations. */
export function createManagementVerifierCache(props: {
	readonly createVerifier: (
		configuration: Parameters<typeof createPersonTokenVerifier>[0],
	) => PersonTokenVerifier;
	readonly maxEntries?: number;
}): (bindings: Readonly<Record<string, unknown>>) => PersonTokenVerifier {
	const maxEntries = z
		.number()
		.int()
		.positive()
		.parse(props.maxEntries ?? maxManagementVerifierCacheEntries);
	const cache = new Map<string, PersonTokenVerifier>();
	return (bindings) => {
		const deployment = z.url().parse(bindings.SIGN_IN_ISSUER);
		const audience = z.string().min(1).parse(bindings.MANAGEMENT_AUDIENCE);
		const jwksUrl = z.url().parse(bindings.SIGN_IN_JWKS_URL);
		const key = JSON.stringify([deployment, audience, jwksUrl]);
		const cached = cache.get(key);
		if (cached !== undefined) return cached;
		const verifier = props.createVerifier({ deployment, audience, jwksUrl: new URL(jwksUrl) });
		if (cache.size >= maxEntries) {
			const oldestKey = cache.keys().next().value;
			if (oldestKey !== undefined) cache.delete(oldestKey);
		}
		cache.set(key, verifier);
		return verifier;
	};
}
