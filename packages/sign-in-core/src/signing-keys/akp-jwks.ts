import { z } from 'zod';

import { liveKey, type SigningKeyRow } from '#sign-in-core/signing-keys/custody-operations';
import { decodeSigningBytes, encodeSigningBytes } from '#sign-in-core/signing-keys/pq-crypto-port';
import type { CustodyReader } from '#sign-in-core/signing-keys/signing-key-custody-store';
import { mlDsa65Algorithm } from '#sign-in-core/signing-keys/webcrypto-signing';
const keySchema = z
	.strictObject({
		kty: z.literal('AKP'),
		alg: z.literal(mlDsa65Algorithm),
		use: z.literal('sig'),
		kid: z.uuidv7().lowercase(),
		pub: z
			.string()
			.length(2603)
			.refine((value) => {
				try {
					return decodeSigningBytes(value).length === 1952;
				} catch {
					return false;
				}
			}),
	})
	.readonly();
const orderSchema = z
	.strictObject({ restore_epoch: z.int().nonnegative(), generation: z.int().nonnegative() })
	.readonly();
const documentSchema = z
	.strictObject({
		keys: z
			.array(keySchema)
			.min(1)
			.max(3)
			.refine((keys) => new Set(keys.map((key) => key.kid)).size === keys.length)
			.readonly(),
		key_set_order: orderSchema,
	})
	.readonly();
export type KeySetOrder = z.infer<typeof orderSchema>;
export type AkpMlDsa65PublicJwk = z.infer<typeof keySchema>;
export type SignInAkpJwksDocument = z.infer<typeof documentSchema>;
export function compareKeySetOrder(left: KeySetOrder, right: KeySetOrder): number {
	return left.restore_epoch - right.restore_epoch || left.generation - right.generation;
}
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
		const document = documentSchema.parse({
			keys: published,
			key_set_order: { restore_epoch: state.restoreEpoch, generation: state.keySetGeneration },
		});
		return { ok: true, document, cacheControl: 'public, max-age=60' };
	} catch {
		return { ok: false, reason: 'store-unavailable' };
	}
}
type Accepted = { ok: true; document: SignInAkpJwksDocument };
interface CacheGuard {
	accept(
		value: unknown,
		nowMs: number,
	):
		| Accepted
		| {
				ok: false;
				reason:
					| 'invalid-key-set'
					| 'regressive-key-set-order'
					| 'conflicting-key-set-at-same-order';
		  };
	readFresh(nowMs: number): Accepted | { ok: false; reason: 'expired' };
}
export function createAkpJwksCacheGuard({
	maxCacheAgeMs = 60000,
}: { maxCacheAgeMs?: number } = {}): CacheGuard {
	if (!Number.isSafeInteger(maxCacheAgeMs) || maxCacheAgeMs < 0 || maxCacheAgeMs > 60000)
		throw new RangeError('Invalid key cache lifetime');
	let current: SignInAkpJwksDocument | undefined;
	let fetchedAt = 0;
	return {
		accept(value, nowMs) {
			const parsed = documentSchema.safeParse(value);
			if (!parsed.success || !Number.isSafeInteger(nowMs))
				return { ok: false, reason: 'invalid-key-set' };
			const next = parsed.data;
			if (current) {
				const order = compareKeySetOrder(next.key_set_order, current.key_set_order);
				if (order < 0) return { ok: false, reason: 'regressive-key-set-order' };
				if (order === 0 && JSON.stringify(next.keys) !== JSON.stringify(current.keys))
					return { ok: false, reason: 'conflicting-key-set-at-same-order' };
			}
			current = next;
			fetchedAt = nowMs;
			return { ok: true, document: current };
		},
		readFresh(nowMs) {
			return current &&
				Number.isSafeInteger(nowMs) &&
				nowMs >= fetchedAt &&
				nowMs - fetchedAt <= maxCacheAgeMs
				? { ok: true, document: current }
				: { ok: false, reason: 'expired' };
		},
	};
}
