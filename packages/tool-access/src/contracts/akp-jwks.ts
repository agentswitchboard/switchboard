import { z } from 'zod';
export const akpMlDsa65PublicJwkSchema = z
	.strictObject({
		kty: z.literal('AKP'),
		alg: z.literal('ML-DSA-65'),
		use: z.literal('sig'),
		kid: z.uuidv7().lowercase(),
		// 1952 bytes, unpadded base64url. The last sextet has two unused low bits.
		pub: z
			.string()
			.length(2603)
			.regex(/^[A-Za-z0-9_-]{2602}[AEIMQUYcgkosw048]$/u),
	})
	.readonly();
export const keySetOrderSchema = z
	.strictObject({ restore_epoch: z.int().nonnegative(), generation: z.int().nonnegative() })
	.readonly();
export const signInAkpJwksDocumentSchema = z
	.strictObject({
		keys: z
			.array(akpMlDsa65PublicJwkSchema)
			.min(1)
			.max(3)
			.refine((keys) => new Set(keys.map((key) => key.kid)).size === keys.length)
			.readonly(),
		key_set_order: keySetOrderSchema,
	})
	.readonly();
export type KeySetOrder = z.infer<typeof keySetOrderSchema>;
export type AkpMlDsa65PublicJwk = z.infer<typeof akpMlDsa65PublicJwkSchema>;
export type SignInAkpJwksDocument = z.infer<typeof signInAkpJwksDocumentSchema>;
export function compareKeySetOrder(left: KeySetOrder, right: KeySetOrder): number {
	return left.restore_epoch - right.restore_epoch || left.generation - right.generation;
}
export function validateAkpJwksDocument(value: unknown): SignInAkpJwksDocument {
	return signInAkpJwksDocumentSchema.parse(value);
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
			const parsed = signInAkpJwksDocumentSchema.safeParse(value);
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
