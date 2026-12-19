import { z } from 'zod';

import { returnToSchema } from '#app-host-cloudflare/return-to';

export const appSessionCookieName = '__Host-sb_app_session';
export const oauthTransactionCookieName = '__Host-sb_oauth_tx';
export const appSessionLifetimeMs = 604_800_000;
export const oauthTransactionLifetimeMs = 300_000;
export const appSessionKeysSchema = z
	.array(
		z.strictObject({
			keyId: z.string().regex(/^[A-Za-z0-9_-]+$/u),
			key: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
		}),
	)
	.min(1)
	.max(2)
	.refine((keys) => new Set(keys.map((key) => key.keyId)).size === keys.length);
export type AppSessionKeys = z.infer<typeof appSessionKeysSchema>;
export const appSessionSchema = z
	.strictObject({
		v: z.literal(1),
		sub: z.uuidv7(),
		sid: z.uuidv7(),
		issuedAt: z.number().int().nonnegative(),
		expiresAt: z.number().int().nonnegative(),
	})
	.refine(
		(session) =>
			session.expiresAt > session.issuedAt &&
			session.expiresAt - session.issuedAt <= appSessionLifetimeMs,
	);
export type AppSession = z.infer<typeof appSessionSchema>;
export const oauthTransactionSchema = z.strictObject({
	state: z.string().min(1),
	codeVerifier: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
	returnTo: returnToSchema,
	requiredAcr: z.enum(['urn:switchboard:2fa:any', 'urn:switchboard:2fa:passkey']).optional(),
	minAuthTime: z.number().int().positive().optional(),
	maxAge: z.number().int().nonnegative().optional(),
	issuedAt: z.number().int().nonnegative(),
});
export type OAuthTransaction = z.infer<typeof oauthTransactionSchema>;

export function encodeCookieBytes(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes))
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replace(/=+$/u, '');
}
function decodeCookieBytes(value: string): Uint8Array<ArrayBuffer> {
	if (!/^[A-Za-z0-9_-]+$/u.test(value)) throw new Error('Invalid envelope encoding');
	const bytes = Uint8Array.from(
		atob(value.replaceAll('-', '+').replaceAll('_', '/')),
		(character) => character.charCodeAt(0),
	);
	if (encodeCookieBytes(bytes) !== value) throw new Error('Non-canonical envelope encoding');
	return bytes;
}
interface CookieAuthority {
	readonly keys: AppSessionKeys;
	readonly appOrigin: string;
	readonly crypto: Crypto;
}
async function importCookieKey(authority: CookieAuthority, keyId: string): Promise<CryptoKey> {
	const selected = authority.keys.find((key) => key.keyId === keyId);
	if (selected === undefined) throw new Error('Unknown cookie key');
	return authority.crypto.subtle.importKey(
		'raw',
		decodeCookieBytes(selected.key),
		'AES-GCM',
		false,
		['encrypt', 'decrypt'],
	);
}
function cookieAad(
	appOrigin: string,
	keyId: string,
	purpose: 'session' | 'transaction',
): Uint8Array<ArrayBuffer> {
	return new TextEncoder().encode(
		`${purpose === 'session' ? 'sb-app-session/v1' : 'sb-oauth-tx/v1'}|${appOrigin}|${keyId}`,
	);
}
async function sealCookie(
	value: object,
	purpose: 'session' | 'transaction',
	authority: CookieAuthority,
): Promise<string> {
	const primary = authority.keys[0];
	if (primary === undefined) throw new Error('Missing cookie key');
	const iv = authority.crypto.getRandomValues(new Uint8Array(12));
	const ciphertext = await authority.crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv, additionalData: cookieAad(authority.appOrigin, primary.keyId, purpose) },
		await importCookieKey(authority, primary.keyId),
		new TextEncoder().encode(JSON.stringify(value)),
	);
	return `v1.${primary.keyId}.${encodeCookieBytes(iv)}.${encodeCookieBytes(new Uint8Array(ciphertext))}`;
}
async function openCookie(
	value: string,
	purpose: 'session' | 'transaction',
	authority: CookieAuthority,
): Promise<unknown> {
	const parts = value.split('.');
	const [version, keyId, encodedIv, encodedCiphertext] = parts;
	if (
		parts.length !== 4 ||
		version !== 'v1' ||
		keyId === undefined ||
		encodedIv === undefined ||
		encodedCiphertext === undefined
	)
		throw new Error('Invalid cookie envelope');
	const iv = decodeCookieBytes(encodedIv);
	if (iv.byteLength !== 12) throw new Error('Invalid cookie IV');
	const plaintext = await authority.crypto.subtle.decrypt(
		{ name: 'AES-GCM', iv, additionalData: cookieAad(authority.appOrigin, keyId, purpose) },
		await importCookieKey(authority, keyId),
		decodeCookieBytes(encodedCiphertext),
	);
	return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
}
export async function sealAppSession(
	input: {
		readonly sub: string;
		readonly sid: string;
		readonly issuedAt: number;
		readonly authSessionExpiresAtMs: number;
	},
	authority: CookieAuthority,
): Promise<{ readonly value: string; readonly session: AppSession }> {
	const session = appSessionSchema.parse({
		v: 1,
		sub: input.sub,
		sid: input.sid,
		issuedAt: input.issuedAt,
		expiresAt: Math.min(input.issuedAt + appSessionLifetimeMs, input.authSessionExpiresAtMs),
	});
	return { value: await sealCookie(session, 'session', authority), session };
}
export async function readAppSession(
	value: string,
	now: number,
	authority: CookieAuthority,
): Promise<AppSession | null> {
	try {
		const session = appSessionSchema.parse(await openCookie(value, 'session', authority));
		return session.issuedAt <= now && now < session.expiresAt ? session : null;
	} catch {
		return null;
	}
}
export function sealOAuthTransaction(
	transaction: OAuthTransaction,
	authority: CookieAuthority,
): Promise<string> {
	return sealCookie(oauthTransactionSchema.parse(transaction), 'transaction', authority);
}
export async function readOAuthTransaction(
	value: string,
	now: number,
	authority: CookieAuthority,
): Promise<OAuthTransaction | null> {
	try {
		const transaction = oauthTransactionSchema.parse(
			await openCookie(value, 'transaction', authority),
		);
		return transaction.issuedAt <= now && now < transaction.issuedAt + oauthTransactionLifetimeMs
			? transaction
			: null;
	} catch {
		return null;
	}
}
export function appSetCookie(
	name: typeof appSessionCookieName | typeof oauthTransactionCookieName,
	value: string,
	maxAgeSeconds: number,
): string {
	return `${name}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${Math.max(0, Math.min(604800, Math.floor(maxAgeSeconds)))}`;
}
export function readNamedAppCookie(request: Request, name: string): string | null {
	const matches = (request.headers.get('cookie') ?? '')
		.split(';')
		.map((part) => part.trim())
		.filter((part) => part.startsWith(`${name}=`));
	return matches.length === 1 ? (matches[0]?.slice(name.length + 1) ?? null) : null;
}
