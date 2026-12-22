import { it, expect, vi, afterEach } from 'vitest';

import * as encoding from '#tool-vault-core/vault-byte-encoding';
import {
	computeOAuthStateDigest,
	sealOAuthStateV2,
	openOAuthStateV2,
	sealPollCapabilityV2,
	openPollCapabilityV2,
} from '#tool-vault-core/vault-capability-v2-sealing';
import { syntheticUuidV7 as uuid } from '#tool-vault-core/vault-store-test-fixture';
const root = {
	rootKeyRef: 'root-1',
	keyBase64Url: encoding.encodeBase64Url(new Uint8Array(32).fill(1)),
};
const keyRing = { activeRootKeyRef: 'root-1', keys: [root] };
const context = { keyRing, vaultEnvironment: 'test', nowMs: 1000 };
const state = {
	orgId: uuid(1),
	personId: uuid(2),
	connectorId: uuid(3),
	accountId: uuid(4),
	ceremonyId: uuid(5),
	expectedPriorGeneration: 0,
	targetGeneration: 1,
	expiresAtMs: 901000,
};
const poll = {
	orgId: uuid(1),
	workspaceId: uuid(2),
	operationId: uuid(3),
	principal: 'caller',
	centralPollToken: 'synthetic',
};
const sealedState =
	'osv2.cm9vdC0x.BgYGBgYGBgYGBgYG.sT0SyhpLmZOuYmDYHPXN9zw-j-P7qeR7hWWHSzIrk9EiAo2fH0L8asmHkgTVPAUaylEstiprQWP5-naWRGh2GjJ3HvxMqIQQWNdGkT3TkhIi3VSZ9y43T_Mv-QF1_p09nhGsUQOGSutrS2WhuKRD2fEuGmqeKQHqCZvjHrN-PTKvQMrSXDMxgXgAweDGrMZ-qv-_U81lvbv7JkofFsqECEEtLVHzCS2a8YqwM-NESO1iCPaNHzZ0-YUxPneBkS75BxmrWO3-lT-BW2JuAD2bjljMyt8Hl7YAjJPxNZ1hKNVLGJ8PXpFQtcytazqiiydr8b-vjQCP-kKGy5f5IItRZMbOzMdQSQs6kwjI5DObD99oW-fTGjonGm3AmkJSBeOstlWvlRhLsYlkXgLzCaIyOc5XYIqu6vkSnfV_TiwHPAJR0STLpbXb930LidRIln7k3lmzqg';
const pollCapability =
	'pcv2.cm9vdC0x.BwcHBwcHBwcHBwcH.-rPAv3dbooUsTBNk5q8i7QcbIr3wFgEOZ92S8Id7zfa4uvp7Du55Rr0Ub3WWl2LVMsV-oPxVM5H_h1tchXFVajPiw0AHTyF3j_UNQIUDb0iPEUPunHWTIMptjYhui7ZwjkpsiPGRiTbTLT0Nm58Z-kasxZe0mGWh-gZ0y2NUiTbUyVscRbQ_nGraXUB618Qqsyu8GvIorZOppKwgDuaqsXudhSy25yGi8p-xmi4ZiSAnrY_K2d1BUkRn-UnWC5ELTwhLQ2ExQZnhY6Jiu2MXp1pTUJlTlPeyV1KX1KRkWS6RgKCPGXiQzBDzF2fCc97PgI2vDkN_3Dki6Kr5Av3ZHmTV3rlhabOmdWBkpVA';
const oauthRequest = { ...context, sealedState, sessionPersonId: uuid(2) };
const pollRequest = {
	...context,
	pollCapability,
	requestedMethod: 'pollDecision',
	operationId: uuid(3),
	workspaceId: uuid(2),
	claimedOrgId: null,
};
afterEach(() => {
	vi.restoreAllMocks();
});
it('binds the callback to the full lowercase SHA-512 digest of the sealed state', async () => {
	const bytes = await crypto.subtle.digest('SHA-512', new TextEncoder().encode(sealedState));
	const stateDigest = await computeOAuthStateDigest(sealedState);
	expect(stateDigest).toMatch(/^[0-9a-f]{128}$/u);
	expect(stateDigest).toBe(Buffer.from(bytes).toString('hex'));
	expect(await openOAuthStateV2(oauthRequest)).toMatchObject({ ok: true, stateDigest });
});

it('pins osv2 at the 15-minute limit and requires the callback person', async () => {
	vi.spyOn(encoding, 'randomBytes').mockReturnValueOnce(new Uint8Array(12).fill(6));
	expect(await sealOAuthStateV2({ ...context, payload: state })).toEqual({
		ok: true,
		token: sealedState,
		expiresAtMs: 901000,
	});
	expect(await openOAuthStateV2(oauthRequest)).toMatchObject({ ok: true, state });
	expect(await openOAuthStateV2({ ...oauthRequest, sessionPersonId: uuid(9) })).toEqual({
		ok: false,
		reason: 'person_mismatch',
	});
	await Promise.all(
		[1000, 901001].map(async (expiresAtMs) => {
			expect(await sealOAuthStateV2({ ...context, payload: { ...state, expiresAtMs } })).toEqual({
				ok: false,
				reason: 'invalid_expiry',
			});
		}),
	);
});
it('pins pcv2 with the same 24-hour clamp inside and outside the token', async () => {
	vi.spyOn(encoding, 'randomBytes').mockReturnValueOnce(new Uint8Array(12).fill(7));
	expect(
		await sealPollCapabilityV2({ ...context, payload: poll, centralExpiresAtMs: 172801000 }),
	).toEqual({ ok: true, token: pollCapability, expiresAtMs: 86401000 });
	expect(await openPollCapabilityV2(pollRequest)).toEqual({
		ok: true,
		capability: { ...poll, method: 'pollDecision', expiresAtMs: 86401000 },
	});
	expect(
		await sealPollCapabilityV2({ ...context, payload: poll, centralExpiresAtMs: 1000 }),
	).toEqual({ ok: false, reason: 'invalid_expiry' });
	expect(
		await sealPollCapabilityV2({ ...context, payload: poll, centralExpiresAtMs: 1234 }),
	).toMatchObject({ ok: true, expiresAtMs: 1234 });
	await Promise.all(
		(
			[
				[{ requestedMethod: 'start' }, 'wrong_method'],
				[{ operationId: uuid(8) }, 'operation_mismatch'],
				[{ workspaceId: uuid(8) }, 'workspace_mismatch'],
				[{ claimedOrgId: uuid(8) }, 'org_mismatch'],
			] as const
		).map(async ([patch, reason]) => {
			expect(await openPollCapabilityV2({ ...pollRequest, ...patch })).toEqual({
				ok: false,
				reason,
			});
		}),
	);
});
it('separates purpose, environment, removed roots and expiry for both tags', async () => {
	const next = { ...root, rootKeyRef: 'next' };
	const rotated = {
		activeRootKeyRef: 'next',
		keys: [next, { ...root, deactivatedAt: '2026-01-01T00:00:00Z' }],
	};
	const inactive = { ...context, keyRing: rotated, rootKeyRef: 'root-1' };
	expect(await sealOAuthStateV2({ ...inactive, payload: state })).toEqual({
		ok: false,
		reason: 'root_key_not_active',
	});
	expect(
		await sealPollCapabilityV2({ ...inactive, payload: poll, centralExpiresAtMs: 2000 }),
	).toEqual({ ok: false, reason: 'root_key_not_active' });
	expect((await openOAuthStateV2({ ...oauthRequest, keyRing: rotated })).ok).toBe(true);
	expect((await openPollCapabilityV2({ ...pollRequest, keyRing: rotated })).ok).toBe(true);
	await Promise.all(
		(
			[
				[{ vaultEnvironment: 'production' }, 'forged'],
				[{ keyRing: { activeRootKeyRef: 'next', keys: [next] } }, 'unknown_root_key'],
				[
					{
						sealedState: sealedState.replace('osv2', 'osv1'),
						pollCapability: pollCapability.replace('pcv2', 'pcv1'),
					},
					'forged',
				],
				[
					{
						sealedState: pollCapability.replace('pcv2', 'osv2'),
						pollCapability: sealedState.replace('osv2', 'pcv2'),
					},
					'forged',
				],
				[{ sealedState: '', pollCapability: '' }, 'forged'],
			] as const
		).map(async ([patch, reason]) => {
			expect(await openOAuthStateV2({ ...oauthRequest, ...patch })).toEqual({ ok: false, reason });
			expect(await openPollCapabilityV2({ ...pollRequest, ...patch })).toEqual({
				ok: false,
				reason,
			});
		}),
	);
	expect(await openOAuthStateV2({ ...oauthRequest, nowMs: 901000 })).toEqual({
		ok: false,
		reason: 'expired',
	});
	expect(await openPollCapabilityV2({ ...pollRequest, nowMs: 86401000 })).toEqual({
		ok: false,
		reason: 'expired',
	});
});
