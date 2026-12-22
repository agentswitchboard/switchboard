import type { oauthProvider } from '@better-auth/oauth-provider';

type ProviderAlgorithms = NonNullable<
	NonNullable<Parameters<typeof oauthProvider>[0]['dpop']>['signingAlgorithms']
>;

// Owner exception D1. See dpop-ml-dsa-65-typing.workaround.md for the removal check.
export function mlDsa65DpopSigningAlgorithms(): ProviderAlgorithms {
	const algorithms: string[] = ['ML-DSA-65'];
	return algorithms as ProviderAlgorithms;
}
