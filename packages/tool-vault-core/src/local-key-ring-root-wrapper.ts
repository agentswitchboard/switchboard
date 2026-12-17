import { z } from 'zod';

import {
	decodeCanonicalBase64Url,
	derivePlatformSealingKey,
	orgKeyGenerationSchema,
	rootKekRingSchema,
	wrappedTenantKekSchema,
	type RootKekRing,
	type RootKekEntry,
} from '#tool-vault-core/root-kek-ring';
import { encodeBase64Url, randomBytes } from '#tool-vault-core/vault-byte-encoding';
import { encodeOrgKeyWrapAad } from '#tool-vault-core/vault-canonical-aad';
import {
	rootWrapFormatV1,
	type RootKeyWrapperPort,
	type WrapTenantKekProps,
	type UnwrapTenantKekProps,
	type WrapTenantKekResult,
	type UnwrapTenantKekResult,
} from '#tool-vault-core/vault-root-wrapper-port';

const providerHeader = z.object({ rootProvider: z.string() });
export class LocalKeyRingRootWrapper implements RootKeyWrapperPort {
	readonly activeProvider = 'cloudflare_secret';
	readonly activeRootKeyRef: string;
	readonly #keys: Map<string, RootKekEntry>;
	constructor(input: RootKekRing) {
		const ring = rootKekRingSchema.parse(input);
		this.activeRootKeyRef = ring.activeRootKeyRef;
		this.#keys = new Map(ring.keys.map((entry) => [entry.rootKeyRef, entry]));
	}
	hasRootKey(provider: string, ref: string): boolean {
		return provider === this.activeProvider && this.#keys.has(ref);
	}
	async wrapTenantKek(props: WrapTenantKekProps): Promise<WrapTenantKekResult> {
		const {
			rootProvider = this.activeProvider,
			rootKeyRef = this.activeRootKeyRef,
			orgKeyGeneration,
			plaintextTenantKek,
		} = props;
		if (rootProvider !== this.activeProvider) return { ok: false, reason: 'unsupported_provider' };
		const entry = this.#keys.get(rootKeyRef);
		if (rootKeyRef !== this.activeRootKeyRef || !entry || entry.deactivatedAt !== undefined)
			return { ok: false, reason: 'root_key_not_active' };
		if (plaintextTenantKek.length !== 32 || props.rootWrapFormat !== rootWrapFormatV1)
			throw new RangeError('Invalid tenant key or wrap format');
		orgKeyGenerationSchema.parse(orgKeyGeneration);
		const iv = randomBytes(12);
		const additionalData = encodeOrgKeyWrapAad({ ...props, rootProvider, rootKeyRef });
		const key = await derivePlatformSealingKey(entry, 'root-org-wrap/v1', props.vaultEnvironment);
		const ciphertext = new Uint8Array(
			await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, plaintextTenantKek),
		);
		return {
			ok: true,
			wrapped: {
				rootProvider,
				rootKeyRef,
				orgKeyGeneration,
				iv: encodeBase64Url(iv),
				ciphertext: encodeBase64Url(ciphertext),
			},
		};
	}
	async unwrapTenantKek(
		props: Omit<UnwrapTenantKekProps, 'wrapped'> & { readonly wrapped: unknown },
	): Promise<UnwrapTenantKekResult> {
		const header = providerHeader.safeParse(props.wrapped);
		if (header.success && header.data.rootProvider !== this.activeProvider)
			return { ok: false, reason: 'unsupported_provider' };
		const parsed = wrappedTenantKekSchema.safeParse(props.wrapped);
		if (!parsed.success || props.rootWrapFormat !== rootWrapFormatV1)
			return { ok: false, reason: 'malformed' };
		const wrapped = parsed.data;
		const iv = decodeCanonicalBase64Url(wrapped.iv);
		const ciphertext = decodeCanonicalBase64Url(wrapped.ciphertext);
		if (iv?.length !== 12 || ciphertext?.length !== 48) return { ok: false, reason: 'malformed' };
		const entry = this.#keys.get(wrapped.rootKeyRef);
		if (!entry) return { ok: false, reason: 'root_key_missing' };
		try {
			const additionalData = encodeOrgKeyWrapAad({ ...props, ...wrapped });
			const key = await derivePlatformSealingKey(entry, 'root-org-wrap/v1', props.vaultEnvironment);
			return {
				ok: true,
				plaintextTenantKek: new Uint8Array(
					await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData }, key, ciphertext),
				),
			};
		} catch {
			return { ok: false, reason: 'authentication_failed' };
		}
	}
}
