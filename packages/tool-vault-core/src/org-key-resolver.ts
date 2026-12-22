import type {
	RootKeyUnwrapRefusalReason,
	RootKeyWrapRefusalReason,
} from '#tool-vault-core/vault-root-wrapper-port';
export interface ResolvedOrgKey {
	readonly orgKeyId: string;
	readonly orgKeyGeneration: number;
	readonly hkdfBaseKey: CryptoKey;
}
export type OrgKeyResolveResult =
	| { readonly ok: true; readonly key: ResolvedOrgKey }
	| {
			readonly ok: false;
			readonly reason:
				| RootKeyUnwrapRefusalReason
				| RootKeyWrapRefusalReason
				| 'unknown_generation'
				| 'already_retired'
				| 'invalid_identifier'
				| 'org_mismatch'
				| 'stale_writer';
	  };
type Loader = () => Promise<OrgKeyResolveResult>;
export async function importNonExtractableOrgHkdfKey(
	plaintextTenantKek: Uint8Array<ArrayBuffer>,
): Promise<CryptoKey> {
	try {
		if (plaintextTenantKek.length !== 32) throw new RangeError('Expected a 32-byte tenant key');
		return await crypto.subtle.importKey('raw', plaintextTenantKek, 'HKDF', false, ['deriveKey']);
	} finally {
		plaintextTenantKek.fill(0);
	}
}

interface ResolverScope {
	readonly database: object;
	readonly rootWrapper: object;
	readonly orgId: string;
	readonly vaultEnvironment: string;
}
/** One resolver per organization and root-ring snapshot. Eviction never mutates a caller's key. */
export class OrgKeyResolver {
	readonly #resolved = new Map<number, ResolvedOrgKey>();
	readonly #failed = new Map<number, Extract<OrgKeyResolveResult, { ok: false }>>();
	readonly #inFlight = new Map<number, Promise<OrgKeyResolveResult>>();
	#bootstrapInFlight: Promise<OrgKeyResolveResult> | null = null;
	#epoch = 0;
	#scope: ResolverScope | undefined;
	bindScope(scope: ResolverScope): void {
		const prior = this.#scope;
		if (
			!prior ||
			prior.database !== scope.database ||
			prior.rootWrapper !== scope.rootWrapper ||
			prior.orgId !== scope.orgId ||
			prior.vaultEnvironment !== scope.vaultEnvironment
		) {
			this.invalidateAll();
			this.#scope = scope;
		}
	}
	invalidateAll(): void {
		this.#epoch += 1;
		this.#resolved.clear();
		this.#failed.clear();
		this.#inFlight.clear();
		this.#bootstrapInFlight = null;
	}
	async resolveGeneration(generation: number, loader: Loader): Promise<OrgKeyResolveResult> {
		const cached = this.#resolved.get(generation);
		if (cached) return { ok: true, key: cached };
		const cachedFailure = this.#failed.get(generation);
		if (cachedFailure) return cachedFailure;
		const existing = this.#inFlight.get(generation);
		if (existing) return await existing;
		const promise = this.#load(loader, generation, () => {
			if (this.#inFlight.get(generation) === promise) this.#inFlight.delete(generation);
		});
		this.#inFlight.set(generation, promise);
		return await promise;
	}
	async resolveBootstrap(loader: Loader): Promise<OrgKeyResolveResult> {
		if (this.#bootstrapInFlight) return await this.#bootstrapInFlight;
		const promise = this.#load(loader, null, () => {
			if (this.#bootstrapInFlight === promise) this.#bootstrapInFlight = null;
		});
		this.#bootstrapInFlight = promise;
		return await promise;
	}
	async #load(
		loader: Loader,
		generation: number | null,
		release: () => void,
	): Promise<OrgKeyResolveResult> {
		const epoch = this.#epoch;
		// Publish the promise before a synchronous throw can run its cleanup.
		await Promise.resolve();
		try {
			const result = await loader();
			if (result.ok) {
				const { hkdfBaseKey, orgKeyGeneration } = result.key;
				if (
					(generation !== null && generation !== orgKeyGeneration) ||
					hkdfBaseKey.extractable ||
					hkdfBaseKey.algorithm.name !== 'HKDF' ||
					hkdfBaseKey.usages.length !== 1 ||
					hkdfBaseKey.usages[0] !== 'deriveKey'
				)
					return { ok: false, reason: 'malformed' };
				if (epoch === this.#epoch) this.#resolved.set(orgKeyGeneration, result.key);
			} else if (
				epoch === this.#epoch &&
				generation !== null &&
				(result.reason === 'root_key_missing' ||
					result.reason === 'unsupported_provider' ||
					result.reason === 'authentication_failed' ||
					result.reason === 'malformed')
			) {
				this.#failed.set(generation, result);
			}
			return result;
		} finally {
			release();
		}
	}
}
