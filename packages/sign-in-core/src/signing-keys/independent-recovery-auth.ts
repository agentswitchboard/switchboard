import { z } from 'zod';

import { canonicalJson } from '#sign-in-core/contracts/canonical-json';
import { canonicalLength } from '#sign-in-core/signing-keys/dual-slot-kek-slots';
import { decodeSigningBytes, type SignInPqCrypto } from '#sign-in-core/signing-keys/pq-crypto-port';

const id = z.uuidv7().lowercase();
export const recoveryOperatorKeysSchema = z
	.array(
		z.strictObject({
			keyId: id,
			publicKeyB64url: z
				.string()
				.length(2603)
				.refine((value) => canonicalLength(value, 1952)),
		}),
	)
	.min(1)
	.max(2)
	.refine((keys) => new Set(keys.map((key) => key.keyId)).size === keys.length);
export type RecoveryOperatorKeys = z.infer<typeof recoveryOperatorKeysSchema>;
const label = z.string().min(1).max(64);
export const recoveryAuthSchema = z.strictObject({
	opId: id,
	domain: z.literal('sign-in'),
	environment: label,
	targetId: id,
	action: label,
	payloadSha512: z.string().regex(/^[0-9a-f]{128}$/u),
	issuedAtMs: z.int().nonnegative(),
	expiresAtMs: z.int().nonnegative(),
	signerKeyId: id,
	signatureB64url: z.string().length(4412),
});
export type IndependentRecoveryAuthEnvelope = z.infer<typeof recoveryAuthSchema>;
const verifiedOrigin = Object.freeze({});
export class VerifiedRecoveryAuthorization {
	readonly #envelope: Readonly<IndependentRecoveryAuthEnvelope>;
	constructor(origin: object, envelope: IndependentRecoveryAuthEnvelope) {
		if (origin !== verifiedOrigin) throw new TypeError('Unverified recovery authorization');
		this.#envelope = Object.freeze(envelope);
		Object.freeze(this);
	}
	get envelope(): Readonly<IndependentRecoveryAuthEnvelope> {
		return this.#envelope;
	}
	static is(value: unknown): value is VerifiedRecoveryAuthorization {
		return typeof value === 'object' && value !== null && #envelope in value;
	}
}
export function authorizesRecoverySeal(
	grant: VerifiedRecoveryAuthorization | undefined,
	operation: { kind: string; opId: string; payloadDigest?: string },
	identity: string,
): boolean {
	if (!VerifiedRecoveryAuthorization.is(grant)) return false;
	const { envelope } = grant;
	return (
		envelope.targetId === identity &&
		envelope.action === operation.kind &&
		envelope.opId === operation.opId &&
		operation.payloadDigest === envelope.payloadSha512
	);
}
const utf8 = new TextEncoder();
export async function requestDigest(crypto: SignInPqCrypto, value: unknown): Promise<string> {
	const bytes = utf8.encode(canonicalJson(z.json().parse(value)));
	return Array.from(await crypto.sha512(bytes), (byte) => byte.toString(16).padStart(2, '0')).join(
		'',
	);
}
export interface IndependentRecoveryAuthority {
	readonly expectedDbIdentity: string;
	readonly pqCrypto: SignInPqCrypto;
	readonly recoveryOperatorPublicKeys: RecoveryOperatorKeys;
	readonly now: () => number;
}
export async function verifyRecoveryOperator(
	authority: IndependentRecoveryAuthority,
	request: { action: string; payload: unknown; auth: unknown },
): Promise<VerifiedRecoveryAuthorization | null> {
	try {
		const auth = recoveryAuthSchema.parse(request.auth);
		const { signatureB64url, ...signed } = auth;
		const { pqCrypto } = authority;
		const pin = authority.recoveryOperatorPublicKeys.find((key) => key.keyId === auth.signerKeyId);
		if (
			!pin ||
			auth.targetId !== authority.expectedDbIdentity ||
			auth.action !== request.action ||
			auth.expiresAtMs <= auth.issuedAtMs ||
			auth.expiresAtMs - auth.issuedAtMs > 120000
		)
			return null;
		if (
			request.payload &&
			typeof request.payload === 'object' &&
			'opId' in request.payload &&
			auth.opId !== request.payload.opId
		)
			return null;
		if (auth.payloadSha512 !== (await requestDigest(pqCrypto, request.payload))) return null;
		const key = await pqCrypto.importMlDsa65PublicKey(decodeSigningBytes(pin.publicKeyB64url));
		const valid = await pqCrypto.verifyMlDsa65(
			key,
			decodeSigningBytes(signatureB64url),
			utf8.encode('switchboard/recovery-auth/v1\0' + canonicalJson(signed)),
		);
		const now = authority.now();
		if (!valid || now < auth.issuedAtMs - 5000 || now > auth.expiresAtMs) return null;
		return new VerifiedRecoveryAuthorization(verifiedOrigin, auth);
	} catch {
		return null;
	}
}
