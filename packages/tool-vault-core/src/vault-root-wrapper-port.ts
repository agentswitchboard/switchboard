import type { RootProviderV1, WrappedTenantKek } from '#tool-vault-core/root-kek-ring';
export const rootWrapFormatV1 = 'aes-256-gcm/v1' as const;
export type RootWrapFormat = typeof rootWrapFormatV1;
export type RootKeyWrapRefusalReason = 'root_key_not_active' | 'unsupported_provider';
export type RootKeyUnwrapRefusalReason =
	| 'root_key_missing'
	| 'unsupported_provider'
	| 'authentication_failed'
	| 'malformed';
interface TenantScope {
	readonly vaultEnvironment: string;
	readonly orgId: string;
	readonly orgKeyId: string;
	readonly rootWrapFormat: RootWrapFormat;
}
export interface WrapTenantKekProps extends TenantScope {
	readonly plaintextTenantKek: Uint8Array<ArrayBuffer>;
	readonly orgKeyGeneration: number;
	readonly rootKeyRef?: string;
	readonly rootProvider?: string;
}
export interface UnwrapTenantKekProps extends TenantScope {
	readonly wrapped: WrappedTenantKek;
}
export type WrapTenantKekResult =
	| { readonly ok: true; readonly wrapped: WrappedTenantKek }
	| { readonly ok: false; readonly reason: RootKeyWrapRefusalReason };
export type UnwrapTenantKekResult =
	| { readonly ok: true; readonly plaintextTenantKek: Uint8Array<ArrayBuffer> }
	| { readonly ok: false; readonly reason: RootKeyUnwrapRefusalReason };
export interface RootKeyWrapperPort {
	readonly activeRootKeyRef: string;
	readonly activeProvider: RootProviderV1;
	hasRootKey(rootProvider: RootProviderV1, rootKeyRef: string): boolean;
	wrapTenantKek(props: WrapTenantKekProps): Promise<WrapTenantKekResult>;
	unwrapTenantKek(props: UnwrapTenantKekProps): Promise<UnwrapTenantKekResult>;
}
