import { z } from 'zod';

import type { SignInClock } from '#sign-in-core/contracts/sign-in-platform';
import {
	liveKey,
	type SigningKeyRow,
	type CustodySnapshot,
} from '#sign-in-core/signing-keys/custody-operations';
import {
	decodeSigningBytes,
	encodeSigningBytes,
	equalSigningBytes,
	type MlDsa65PrivateKeyHandle,
	type SignInPqCrypto,
} from '#sign-in-core/signing-keys/pq-crypto-port';
import type { SigningCustody } from '#sign-in-core/signing-keys/signing-key-custody-store';
import {
	createTokenProfiles,
	validateProfileClaims,
	type SigningAudiences,
} from '#sign-in-core/signing-keys/token-profiles';
import { mlDsa65Algorithm } from '#sign-in-core/signing-keys/webcrypto-signing';
export {
	signInAccessTokenType,
	type SigningAudiences,
} from '#sign-in-core/signing-keys/token-profiles';

type Refusal = {
	ok: false;
	reason:
		| 'unknown-profile'
		| 'callback-override-refused'
		| 'invalid-claims'
		| 'uninitialized'
		| 'recovery-required'
		| 'signer-recovering-or-fenced'
		| 'signing-key-unavailable'
		| 'signing-key-revoked-or-fenced'
		| 'signing-key-tampered'
		| 'kek-unavailable'
		| 'invalid-token'
		| 'unsupported-algorithm'
		| 'store-unavailable'
		| 'watermark-refused'
		| 'invalid-signature';
};
export interface SwitchboardTokenSigner {
	signToken(input: {
		profile: string;
		claims: unknown;
		headerOverride?: unknown;
	}): Promise<Refusal | { ok: true; token: string; kid: string }>;
	verifyToken(input: {
		profile: string;
		token: string;
	}): Promise<Refusal | { ok: true; claims: unknown; kid: string }>;
}
const encoder = new TextEncoder();
function segment(value: unknown): string {
	return encodeSigningBytes(encoder.encode(JSON.stringify(value)));
}
async function parseSegment(encoded: string): Promise<unknown> {
	const bytes = decodeSigningBytes(encoded);
	const text = await new Response(bytes).text();
	if (!equalSigningBytes(bytes, encoder.encode(text))) throw new Error('Invalid token encoding');
	return JSON.parse(text);
}
const headerSchema = z.strictObject({
	alg: z.string(),
	typ: z.string(),
	kid: z.uuidv7().lowercase(),
});
function checkState(snapshot: CustodySnapshot, identity: string, issuing: boolean): Refusal | null {
	const { state } = snapshot;
	if (!state) return { ok: false, reason: 'uninitialized' };
	if (state.dbIdentity !== identity) return { ok: false, reason: 'recovery-required' };
	if (state.lifecycleMode !== 'normal' && (issuing || state.lifecycleMode !== 'recovering'))
		return { ok: false, reason: 'signer-recovering-or-fenced' };
	return null;
}
export function createSwitchboardTokenSigner(options: {
	custody: SigningCustody;
	pqCrypto: SignInPqCrypto;
	platform: { clock: SignInClock };
	audiences: SigningAudiences;
}): SwitchboardTokenSigner {
	const { custody, pqCrypto, audiences } = options;
	const profiles = createTokenProfiles(audiences);
	const now = (): number => Math.floor(options.platform.clock.now() / 1000);
	const identity = custody.expectedDbIdentity;
	let cached:
		| { kid: string; envelope: string; pub: string; kekId: string; key: MlDsa65PrivateKeyHandle }
		| undefined;
	async function signingKey(
		row: SigningKeyRow,
	): Promise<Refusal | { ok: true; key: MlDsa65PrivateKeyHandle }> {
		if (
			!row.wrappedSeedB64url ||
			!row.kekId ||
			row.dbIdentity !== identity ||
			row.algorithm !== mlDsa65Algorithm ||
			row.keyPurpose !== 'sign_in_token_signing'
		)
			return { ok: false, reason: 'signing-key-tampered' };
		if (
			cached &&
			cached.kid === row.kid &&
			cached.envelope === row.wrappedSeedB64url &&
			cached.pub === row.publicKeyB64url &&
			cached.kekId === row.kekId
		)
			return { ok: true, key: cached.key };
		const unlocked = await custody.unwrap(row);
		if (!unlocked.ok) return { ok: false, reason: unlocked.reason };
		cached = {
			kid: row.kid,
			envelope: row.wrappedSeedB64url,
			pub: row.publicKeyB64url,
			kekId: row.kekId,
			key: unlocked.privateKey,
		};
		return { ok: true, key: cached.key };
	}
	return {
		async signToken(input) {
			const profile = profiles.get(input.profile);
			if (!profile) return { ok: false, reason: 'unknown-profile' };
			const override = input.headerOverride;
			if (
				override !== undefined &&
				(typeof override !== 'object' ||
					override === null ||
					'alg' in override ||
					'typ' in override ||
					'kid' in override)
			)
				return { ok: false, reason: 'callback-override-refused' };
			try {
				const claims = await validateProfileClaims({
					profile,
					claims: input.claims,
					issuer: audiences.issuer,
					now: now(),
					issuing: true,
				});
				if (!claims) return { ok: false, reason: 'invalid-claims' };
				const snapshot = await custody.readFreshCustodySnapshot();
				const refusal = checkState(snapshot, identity, true);
				if (refusal) return refusal;
				const active = snapshot.keys.find((row) => row.slot === 'active');
				if (!active) return { ok: false, reason: 'signing-key-unavailable' };
				const key = await signingKey(active);
				if (!key.ok) return key;
				const kid = active.kid;
				if (!(await custody.advanceWatermark({ kid, track: profile.track, exp: claims.exp })))
					return { ok: false, reason: 'watermark-refused' };
				const message =
					segment({ alg: mlDsa65Algorithm, kid, typ: profile.typ }) + '.' + segment(claims);
				const signature = await pqCrypto.signMlDsa65(key.key, encoder.encode(message));
				const fresh = await custody.readFreshCustodySnapshot();
				if (
					checkState(fresh, identity, true) ||
					!fresh.keys.some(
						(row) =>
							row.kid === kid &&
							row.dbIdentity === identity &&
							(row.slot === 'active' || row.slot === 'grace'),
					)
				)
					return { ok: false, reason: 'signing-key-revoked-or-fenced' };
				if (signature.length !== 3309) return { ok: false, reason: 'invalid-signature' };
				return { ok: true, kid, token: message + '.' + encodeSigningBytes(signature) };
			} catch {
				return { ok: false, reason: 'store-unavailable' };
			}
		},
		async verifyToken({ profile: name, token }) {
			const profile = profiles.get(name);
			if (!profile) return { ok: false, reason: 'unknown-profile' };
			try {
				const [head, body, sig, extra] = token.split('.');
				if (!head || !body || sig === undefined || extra !== undefined)
					return { ok: false, reason: 'invalid-token' };
				const header = headerSchema.parse(await parseSegment(head));
				if (header.alg !== mlDsa65Algorithm) return { ok: false, reason: 'unsupported-algorithm' };
				if (header.typ !== profile.typ) return { ok: false, reason: 'invalid-token' };
				const signature = decodeSigningBytes(sig);
				let snapshot: CustodySnapshot;
				try {
					snapshot = await custody.readFreshCustodySnapshot();
				} catch {
					return { ok: false, reason: 'store-unavailable' };
				}
				const refusal = checkState(snapshot, identity, false);
				if (refusal) return refusal;
				const row = snapshot.keys.find((key) => key.kid === header.kid);
				if (
					!row ||
					!liveKey(row) ||
					(snapshot.state?.lifecycleMode === 'recovering' &&
						(row.slot !== 'staged' || row.kid !== snapshot.state.recoveryStagedKid))
				)
					return { ok: false, reason: 'signing-key-unavailable' };
				let checked;
				try {
					checked = await custody.unwrap(row);
				} catch {
					return { ok: false, reason: 'store-unavailable' };
				}
				if (!checked.ok) return { ok: false, reason: checked.reason };
				try {
					if (
						signature.length !== 3309 ||
						!(await pqCrypto.verifyMlDsa65(
							await pqCrypto.importMlDsa65PublicKey(checked.publicKey),
							signature,
							encoder.encode(head + '.' + body),
						))
					)
						return { ok: false, reason: 'invalid-signature' };
				} catch {
					return { ok: false, reason: 'invalid-signature' };
				}
				const claims = await validateProfileClaims({
					profile,
					issuer: audiences.issuer,
					claims: await parseSegment(body),
					now: now(),
					issuing: false,
				});
				if (!claims) return { ok: false, reason: 'invalid-claims' };
				return { ok: true, kid: header.kid, claims };
			} catch {
				return { ok: false, reason: 'invalid-token' };
			}
		},
	};
}
