import { expect, it } from 'vitest';

import {
	appSessionCookieName,
	oauthTransactionCookieName,
	appSetCookie,
	encodeCookieBytes,
	sealAppSession,
	readAppSession,
	sealOAuthTransaction,
	readOAuthTransaction,
	type AppSessionKeys,
} from '#app-host-cloudflare/session-cookie';

const oldKey = { keyId: 'old', key: encodeCookieBytes(new Uint8Array(32).fill(1)) };
const newKey = { keyId: 'new', key: encodeCookieBytes(new Uint8Array(32).fill(2)) };
const authority = { keys: [oldKey], appOrigin: 'https://app.example.invalid', crypto };
const now = 2_208_988_800_000;
const input = {
	sub: '019f0000-0000-7000-8000-00000000d240',
	sid: '019f0000-0000-7000-8000-00000000d241',
	issuedAt: now,
	authSessionExpiresAtMs: now + 120_000,
};

it('caps the sealed handle at the canonical auth deadline, enforces expiry, AAD and host-only attributes', async () => {
	const sealed = await sealAppSession(input, authority);
	expect(sealed.session).toEqual({
		v: 1,
		sub: input.sub,
		sid: input.sid,
		issuedAt: now,
		expiresAt: now + 120_000,
	});
	expect(await readAppSession(sealed.value, now + 119_999, authority)).toEqual(sealed.session);
	expect(await readAppSession(sealed.value, now + 120_000, authority)).toBeNull();
	expect(await readAppSession(sealed.value, now - 1, authority)).toBeNull();
	expect(
		await readAppSession(sealed.value, now, {
			...authority,
			appOrigin: 'https://admin.example.invalid',
		}),
	).toBeNull();
	const header = appSetCookie(appSessionCookieName, sealed.value, 120);
	expect(header).toContain('; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=120');
	expect(header).not.toMatch(/Domain=/iu);
	const sevenDays = await sealAppSession(
		{ ...input, authSessionExpiresAtMs: now + 900_000_000 },
		authority,
	);
	expect(sevenDays.session.expiresAt).toBe(now + 604_800_000);
});

it('seals with the primary key and decrypts the retained previous key during rotation', async () => {
	const old = await sealAppSession(input, authority);
	const rotated = { ...authority, keys: [newKey, oldKey] satisfies AppSessionKeys };
	expect(await readAppSession(old.value, now, rotated)).toEqual(old.session);
	const current = await sealAppSession(input, rotated);
	expect(current.value).toMatch(/^v1\.new\./u);
	expect(await readAppSession(current.value, now, authority)).toBeNull();
	expect(await readAppSession(old.value, now, { ...authority, keys: [newKey] })).toBeNull();
	const parts = current.value.split('.');
	const ciphertext = parts[3] ?? '';
	parts[3] = (ciphertext.startsWith('A') ? 'B' : 'A') + ciphertext.slice(1);
	expect(await readAppSession(parts.join('.'), now, rotated)).toBeNull();
});

it('isolates the five-minute OAuth transaction from the session purpose and clears it on expiry', async () => {
	const transaction = {
		state: 'state',
		codeVerifier: 'a'.repeat(43),
		returnTo: '/approvals',
		requiredAcr: 'urn:switchboard:2fa:passkey',
		maxAge: 300,
		issuedAt: now,
	} as const;
	const value = await sealOAuthTransaction(transaction, authority);
	expect(await readOAuthTransaction(value, now + 299_999, authority)).toEqual(transaction);
	expect(await readOAuthTransaction(value, now + 300_000, authority)).toBeNull();
	expect(await readAppSession(value, now, authority)).toBeNull();
	expect(appSetCookie(oauthTransactionCookieName, '', 0)).toContain('Max-Age=0');
});
