import type { RootProviderV1 } from '#tool-vault-core/root-kek-ring';
import { concatenateBytes, encodeUtf8 } from '#tool-vault-core/vault-byte-encoding';
import type { RootWrapFormat } from '#tool-vault-core/vault-root-wrapper-port';

type Bytes = Uint8Array<ArrayBuffer>;
function lengthPrefix(length: number): Bytes {
	if (length > 0xffff_ffff) throw new RangeError('AAD field exceeds u32');
	const bytes = new Uint8Array(4);
	new DataView(bytes.buffer).setUint32(0, length);
	return bytes;
}
function compareUtf8(left: Bytes, right: Bytes): number {
	for (const [index, byte] of left.entries()) {
		const other = right[index];
		if (other === undefined) return 1;
		if (byte !== other) return byte - other;
	}
	return left.length - right.length;
}

type AadEntries = readonly (readonly [string, string])[];
export function encodeCanonicalAad(input: Readonly<Record<string, string>> | AadEntries): Bytes {
	const entries: AadEntries = Array.isArray(input) ? input : Object.entries(input);
	const seen = new Set<string>();
	const fields = entries
		.map(([key, value]) => {
			if (
				typeof key !== 'string' ||
				!key ||
				!key.isWellFormed() ||
				seen.has(key) ||
				Array.from(key).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
			)
				throw new TypeError('Invalid or repeated AAD key');
			// TextEncoder would silently collapse lone surrogates onto U+FFFD.
			if (typeof value !== 'string' || !value.isWellFormed())
				throw new TypeError('Invalid AAD value');
			seen.add(key);
			return { key: encodeUtf8(key), value: encodeUtf8(value) };
		})
		.toSorted((left, right) => compareUtf8(left.key, right.key));
	return concatenateBytes([
		encodeUtf8('SB-AAD-V1'),
		lengthPrefix(fields.length),
		...fields.flatMap(({ key, value }) => [
			lengthPrefix(key.length),
			key,
			lengthPrefix(value.length),
			value,
		]),
	]);
}
function decimal(value: number): string {
	if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Invalid AAD integer');
	return String(value);
}
interface TenantBinding {
	readonly orgId: string;
	readonly orgKeyId: string;
	readonly orgKeyGeneration: number;
	readonly vaultEnvironment: string;
}
interface CapabilityBinding {
	readonly rootKeyRef: string;
	readonly vaultEnvironment: string;
}
export function encodeOrgKeyWrapAad(
	props: TenantBinding &
		CapabilityBinding & {
			readonly rootProvider: RootProviderV1;
			readonly rootWrapFormat: RootWrapFormat;
			readonly purpose?: 'org-key-wrap/v1';
		},
): Bytes {
	const {
		orgId,
		orgKeyGeneration,
		orgKeyId,
		rootKeyRef,
		rootProvider,
		rootWrapFormat,
		vaultEnvironment,
	} = props;
	return encodeCanonicalAad({
		orgId,
		orgKeyGeneration: decimal(orgKeyGeneration),
		orgKeyId,
		purpose: 'org-key-wrap/v1',
		rootKeyRef,
		rootProvider,
		rootWrapFormat,
		vaultEnvironment,
	});
}
export function encodeDekWrapAad(
	props: TenantBinding & { readonly rowId: string; readonly purpose?: 'dek-wrap/v2' },
): Bytes {
	const { orgId, orgKeyGeneration, orgKeyId, rowId, vaultEnvironment } = props;
	return encodeCanonicalAad({
		orgId,
		orgKeyGeneration: decimal(orgKeyGeneration),
		orgKeyId,
		purpose: 'dek-wrap/v2',
		rowId,
		vaultEnvironment,
	});
}
export function encodeCredPayloadAad(props: {
	readonly orgId: string;
	readonly rowId: string;
	readonly rowGeneration: number;
	readonly rowVersion: number;
	readonly vaultEnvironment: string;
	readonly purpose?: 'cred-payload/v2';
}): Bytes {
	const { orgId, rowId, rowGeneration, rowVersion, vaultEnvironment } = props;
	return encodeCanonicalAad({
		orgId,
		purpose: 'cred-payload/v2',
		rowGeneration: decimal(rowGeneration),
		rowId,
		rowVersion: decimal(rowVersion),
		vaultEnvironment,
	});
}
export function encodeOAuthStateCapabilityAad({
	rootKeyRef,
	vaultEnvironment,
}: CapabilityBinding & { readonly purpose?: 'oauth-state/v2' }): Bytes {
	return encodeCanonicalAad({ purpose: 'oauth-state/v2', rootKeyRef, vaultEnvironment });
}
export function encodePollCapabilityAad({
	rootKeyRef,
	vaultEnvironment,
}: CapabilityBinding & { readonly purpose?: 'poll/v2' }): Bytes {
	return encodeCanonicalAad({ purpose: 'poll/v2', rootKeyRef, vaultEnvironment });
}
