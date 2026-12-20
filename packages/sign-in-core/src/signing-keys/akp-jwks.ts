import {
	validateAkpJwksDocument,
	type AkpMlDsa65PublicJwk,
	type SignInAkpJwksDocument,
} from '@agent-collaboration/tool-access/contracts';
export {
	akpMlDsa65PublicJwkSchema,
	keySetOrderSchema,
	signInAkpJwksDocumentSchema,
	type AkpMlDsa65PublicJwk,
	type KeySetOrder,
	type SignInAkpJwksDocument,
	compareKeySetOrder,
	validateAkpJwksDocument,
	createAkpJwksCacheGuard,
} from '@agent-collaboration/tool-access/contracts';
import { liveKey, type SigningKeyRow } from '#sign-in-core/signing-keys/custody-operations';
import { encodeSigningBytes } from '#sign-in-core/signing-keys/pq-crypto-port';
import type { CustodyReader } from '#sign-in-core/signing-keys/signing-key-custody-store';
import { mlDsa65Algorithm } from '#sign-in-core/signing-keys/webcrypto-signing';
type Publication =
	| { ok: true; document: SignInAkpJwksDocument; cacheControl: string }
	| {
			ok: false;
			reason:
				| 'uninitialized'
				| 'recovery-required'
				| 'fenced'
				| 'key-set-cardinality-exceeded'
				| 'signing-key-tampered'
				| 'material-identity-mismatch'
				| 'kek-unavailable'
				| 'signing-key-unavailable'
				| 'store-unavailable';
	  };
const slots = ['active', 'staged', 'grace'];
export async function buildValidatedAkpJwks(custody: CustodyReader): Promise<Publication> {
	try {
		const { state, keys } = await custody.readFreshCustodySnapshot();
		if (!state) return { ok: false, reason: 'uninitialized' };
		if (state.dbIdentity !== custody.expectedDbIdentity)
			return { ok: false, reason: 'recovery-required' };
		if (state.lifecycleMode === 'fenced') return { ok: false, reason: 'fenced' };
		const selected = keys.filter((row) =>
			state.lifecycleMode === 'recovering'
				? row.slot === 'staged' && row.kid === state.recoveryStagedKid
				: state.lifecycleMode === 'normal' && liveKey(row),
		);
		if (selected.length === 0) return { ok: false, reason: 'signing-key-unavailable' };
		if (selected.length > 3 || new Set(selected.map((row) => row.kid)).size !== selected.length)
			return { ok: false, reason: 'key-set-cardinality-exceeded' };
		const results = await Promise.all(
			selected
				.toSorted((left, right) => slots.indexOf(left.slot) - slots.indexOf(right.slot))
				.map(async (row: SigningKeyRow) => {
					const checked = await custody.unwrap(row);
					if (!checked.ok) return checked;
					return {
						ok: true,
						key: {
							kty: 'AKP',
							alg: mlDsa65Algorithm,
							use: 'sig',
							kid: row.kid,
							pub: encodeSigningBytes(checked.publicKey),
						},
					} as const;
				}),
		);
		const published: AkpMlDsa65PublicJwk[] = [];
		for (const result of results) {
			if (!result.ok) return { ok: false, reason: result.reason };
			published.push(result.key);
		}
		const document = validateAkpJwksDocument({
			keys: published,
			key_set_order: { restore_epoch: state.restoreEpoch, generation: state.keySetGeneration },
		});
		return { ok: true, document, cacheControl: 'public, max-age=60' };
	} catch {
		return { ok: false, reason: 'store-unavailable' };
	}
}
