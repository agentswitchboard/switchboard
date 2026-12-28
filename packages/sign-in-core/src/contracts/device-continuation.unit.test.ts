import { describe, expect, it } from 'vitest';

import { ownerAuthorizationContinuation } from '#sign-in-core/better-auth/minimal-owner-pages';
import { signInConfigurationSchema } from '#sign-in-core/contracts/deployment-configuration';
import {
	deviceContinuationLandingPath,
	deviceContinuationOwnerReadyLocation,
	deviceContinuationSearch,
	deviceContinuationSignInLocation,
	readDeviceContinuation,
} from '#sign-in-core/contracts/device-continuation';

/** Every request that reads the continuation: both sign-in pages and the factor routes. */
const continuationCarrierPaths = [
	'/sign-in',
	'/owner-ready',
	'/api/auth/two-factor/enable',
	'/api/auth/two-factor/verify-totp',
] as const;

const approvalRequestId = '019a3dce-2000-7000-8000-0000000000a9';
const nativeAuthorization = encodeURIComponent('https://sign-in.invalid/api/auth/oauth2/authorize');

function carrierUrl(pathname: string, search: string): URL {
	return new URL(`https://sign-in.invalid${pathname}${search}`);
}

describe('device sign-in continuation', () => {
	it.each([false, true])(
		'reads the bare /device return on every carrier (machine login %s)',
		(machineLoginEnabled): void => {
			for (const pathname of continuationCarrierPaths) {
				for (const search of ['?returnTo=%2Fdevice', '?returnTo=/device'])
					expect(
						readDeviceContinuation(carrierUrl(pathname, search), { machineLoginEnabled }),
					).toEqual({ kind: 'enter' });
				expect(readDeviceContinuation(carrierUrl(pathname, ''), { machineLoginEnabled })).toEqual({
					kind: 'absent',
				});
			}
		},
	);

	it('reads one machine code, normalized, only while machine login is enabled', (): void => {
		for (const pathname of continuationCarrierPaths) {
			const url = carrierUrl(pathname, '?device=ABCD-EFGH');
			expect(readDeviceContinuation(url, { machineLoginEnabled: true })).toEqual({
				kind: 'code',
				userCode: 'ABCDEFGH',
			});
			expect(readDeviceContinuation(url, { machineLoginEnabled: false })).toEqual({
				kind: 'refused',
			});
		}
	});

	it.each([
		['an absolute https URL', '?returnTo=https://evil.example/device'],
		['an absolute http URL', '?returnTo=http://evil.example/device'],
		['a protocol-relative URL', '?returnTo=//evil.example'],
		['a backslash authority', '?returnTo=/%5Cevil.example'],
		['a script URL', '?returnTo=javascript:alert(1)'],
		['the root path', '?returnTo=/'],
		['another signed-in page', '?returnTo=/approvals'],
		['the account page', '?returnTo=/me'],
		['a trailing slash', '?returnTo=/device/'],
		['another letter case', '?returnTo=/DEVICE'],
		['a nested user code', '?returnTo=/device%3Fuser_code%3DABCDEFGH'],
		['a fragment', '?returnTo=/device%23frag'],
		['a parent segment', '?returnTo=/device/../approvals'],
		['a double-encoded path', '?returnTo=%252Fdevice'],
		['an empty return', '?returnTo='],
		['leading whitespace', '?returnTo=%20/device'],
		['trailing whitespace', '?returnTo=/device%20'],
		['a control character', '?returnTo=/device%00'],
		['a line break', '?returnTo=/device%0A'],
		['a duplicate return', '?returnTo=%2Fdevice&returnTo=%2Fdevice'],
		['a second, foreign return', '?returnTo=%2Fdevice&returnTo=https://evil.example'],
		['an empty code', '?device='],
		['a URL-shaped code', '?device=https://evil.example'],
		['a duplicate code', '?device=ABCDEFGH&device=ABCDEFGH'],
		['a return beside a code', '?returnTo=%2Fdevice&device=ABCDEFGH'],
		['a return beside an approval', `?returnTo=%2Fdevice&approval=${approvalRequestId}`],
		['a return beside an authorization', `?returnTo=%2Fdevice&authorize=${nativeAuthorization}`],
		['a return beside a client', '?returnTo=%2Fdevice&client_id=owner-cli'],
		['a code beside an approval', `?device=ABCDEFGH&approval=${approvalRequestId}`],
		['a code beside an authorization', `?device=ABCDEFGH&authorize=${nativeAuthorization}`],
		['a code beside a client', '?device=ABCDEFGH&client_id=owner-cli'],
	] as const)('refuses %s on every carrier', (_case, search): void => {
		for (const pathname of continuationCarrierPaths)
			for (const machineLoginEnabled of [false, true])
				expect(
					readDeviceContinuation(carrierUrl(pathname, search), { machineLoginEnabled }),
				).toEqual({ kind: 'refused' });
	});

	it('builds the fixed sign-in, setup and landing paths', (): void => {
		const code = { kind: 'code', userCode: 'ABCDEFGH' } as const;
		expect(deviceContinuationSearch({ kind: 'absent' })).toBe('');
		expect(deviceContinuationSearch({ kind: 'enter' })).toBe('?returnTo=%2Fdevice');
		expect(deviceContinuationSearch(code)).toBe('?device=ABCDEFGH');
		expect(deviceContinuationSignInLocation(null)).toBe('/sign-in?returnTo=%2Fdevice');
		expect(deviceContinuationSignInLocation('ABCDEFGH')).toBe('/sign-in?device=ABCDEFGH');
		expect(deviceContinuationOwnerReadyLocation({ kind: 'enter' })).toBe(
			'/owner-ready?returnTo=%2Fdevice',
		);
		expect(deviceContinuationOwnerReadyLocation(code)).toBe('/owner-ready?device=ABCDEFGH');
		expect(deviceContinuationLandingPath({ kind: 'enter' })).toBe('/device');
		expect(deviceContinuationLandingPath(code)).toBe('/device?user_code=ABCDEFGH');
	});
});

it('refuses a Fleet CLI authorization beside a /device continuation', (): void => {
	// Arrange
	const configuration = signInConfigurationSchema.parse({
		issuer: 'http://127.0.0.1:3000',
		mode: 'private',
		ownerEmail: 'owner@example.invalid',
		toolPortalOrigin: 'https://portal.invalid',
		managementAudience: 'https://portal.invalid/management',
		centralIdentityAudience: 'https://central.example.invalid/identity',
		centralAdminAudience: 'https://central.example.invalid/admin',
		centralWebLinkAudience: 'https://central.example.invalid/ws-web',
		centralCliLinkAudience: 'https://central.example.invalid/ws-cli',
		centralWebSocketOrigin: 'wss://central.example.invalid',
		centralPublicOrigin: 'https://central.example.invalid',
		adminPageClientId: 'admin-page-local',
		ownerFleetCliClientId: 'owner-fleet-cli-local',
		organizationStatementLifetimeSeconds: 10_368_000,
		organizationIds: ['11111111-1111-7111-8111-111111111111'],
		ownerCliClientId: 'owner-cli-local',
		ownerCliRedirectUri: 'http://127.0.0.1/callback',
		turnstile: { kind: 'local', siteKey: '1x00000000000000000000AA' },
	});
	const authorization = new URL('/api/auth/oauth2/authorize', configuration.issuer);
	authorization.search = new URLSearchParams({
		client_id: configuration.ownerFleetCliClientId,
		response_type: 'code',
		redirect_uri: 'http://127.0.0.1:45678/callback',
		scope: 'fleet:admin offline_access',
		resource: configuration.centralAdminAudience,
		code_challenge: 'fixture-challenge',
		code_challenge_method: 'S256',
		state: 'fixture-state',
	}).toString();
	// Nested, the Fleet request is exact on its own; only this guard sees what stands beside it.
	const fleetRequest = new URL('/owner-ready', configuration.issuer);
	fleetRequest.searchParams.set('authorize', authorization.toString());

	// Act / Assert: the same request is admitted alone.
	expect(ownerAuthorizationContinuation(fleetRequest, configuration, 'page')).toMatchObject({
		kind: 'resume',
		profile: 'fleet',
	});
	for (const [name, value] of [
		['returnTo', '/device'],
		['device', 'ABCDEFGH'],
	] as const) {
		const combined = new URL(fleetRequest);
		combined.searchParams.set(name, value);
		expect(ownerAuthorizationContinuation(combined, configuration, 'page'), name).toEqual({
			kind: 'refused',
		});
	}
});
