import { uuid7Schema } from '@agent-collaboration/sign-in-core';
import { expect, it } from 'vitest';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { mountIsolatedSignInDom } from '#sign-in-test-support/test-fixtures/mount-isolated-sign-in-dom';
import {
	peoplePost,
	signInPeopleBrowser,
	signInPeopleBrowserWithCallbackLocation,
} from '#sign-in-test-support/test-fixtures/people-browser-login';

useControlledSignInClock();
const ownerEmail = 'owner@example.invalid';
const ownerReady = '/owner-ready?device=ABCDEFGH';
const machineLogin = {
	routerClientId: uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000a1'),
	machineAudience: 'https://central.example.invalid/machine',
};

it('returns a fresh owner to the checked device continuation after native factor and organization setup', async (): Promise<void> => {
	const harness = await startLocalAuthHarness({
		turnstileSecret: 'published-test',
		machineLogin,
	});
	const enrollmentAction = '/api/auth/two-factor/enable?device=ABCDEFGH';
	const confirmAction = '/api/auth/two-factor/verify-totp?device=ABCDEFGH';
	const submit = (pathname: string, body: Readonly<Record<string, string>>): Promise<Response> =>
		harness.auth(pathname, {
			method: 'POST',
			headers: { accept: 'text/html', 'content-type': 'application/json' },
			body: JSON.stringify(body),
		});
	try {
		harness.centralProvisioning.replyWith('provisioned');
		await signInPeopleBrowser({ harness, email: ownerEmail });
		const setup = await harness.auth(ownerReady);
		expect(setup.status).toBe(200);
		const setupHtml = await setup.text();
		expect(setupHtml).toContain('&quot;deviceUserCode&quot;:&quot;ABCDEFGH&quot;');
		expect(setupHtml).toContain('&quot;factorPage&quot;:&quot;enroll-app&quot;');
		const enrollment = await submit(enrollmentAction, { method: 'totp' });
		expect(enrollment.status).toBe(200);
		const html = await enrollment.text();
		expect(html).toContain('&quot;kind&quot;:&quot;factor-enrollment&quot;');
		expect(html).toContain(
			'&quot;ownerReadyLocation&quot;:&quot;/owner-ready?device=ABCDEFGH&quot;',
		);
		const mounted = await mountIsolatedSignInDom({
			html,
			url: new URL(enrollmentAction, harness.issuer).href,
		});
		try {
			harness.totpAuthenticator.observeEnrollment(ownerEmail, {
				method: 'totp',
				totpURI: mounted.document.querySelector('#totp-uri')?.textContent ?? null,
				backupCodes: [...mounted.document.querySelectorAll('ul code')].map(
					(entry) => entry.textContent,
				),
			});
		} finally {
			await mounted.close();
		}
		const confirmation = await submit(confirmAction, {
			code: await harness.totpAuthenticator.currentCode(ownerEmail),
		});
		expect(confirmation.status).toBe(303);
		expect(confirmation.headers.get('location')).toBe(ownerReady);

		const organizationId = await ensureLocalOwnerOrganization(harness);
		expect((await peoplePost(harness, 'set-active', { organizationId })).status).toBe(200);
		const continued = await harness.auth(ownerReady);
		expect(continued.status).toBe(303);
		expect(continued.headers.get('location')).toBe('/device?user_code=ABCDEFGH');
		expect((await harness.auth('/device?user_code=ABCDEFGH')).status).toBe(200);
	} finally {
		await harness.close();
	}
});

it('returns a fresh owner to the checked D118 approval continuation after native factor and organization setup', async (): Promise<void> => {
	const approvalRequestId = '019a3dce-2000-7000-8000-0000000000a9';
	const approvalContinuation = `?approval=${approvalRequestId}`;
	const approvalOwnerReady = `/owner-ready${approvalContinuation}`;
	const focusedApprovalPath = `/approvals/${approvalRequestId}`;
	const harness = await startLocalAuthHarness({ turnstileSecret: 'published-test' });
	const enrollmentAction = `/api/auth/two-factor/enable${approvalContinuation}`;
	const confirmAction = `/api/auth/two-factor/verify-totp${approvalContinuation}`;
	const submit = (pathname: string, body: Readonly<Record<string, string>>): Promise<Response> =>
		harness.auth(pathname, {
			method: 'POST',
			headers: { accept: 'text/html', 'content-type': 'application/json' },
			body: JSON.stringify(body),
		});
	try {
		harness.centralProvisioning.replyWith('provisioned');
		await signInPeopleBrowser({ harness, email: ownerEmail });
		const setup = await harness.auth(approvalOwnerReady);
		expect(setup.status).toBe(200);
		const setupHtml = await setup.text();
		expect(setupHtml).toContain(`&quot;approvalRequestId&quot;:&quot;${approvalRequestId}&quot;`);
		expect(setupHtml).toContain('&quot;factorPage&quot;:&quot;enroll-app&quot;');

		// A flat client_id beside approval is refused before any native factor effect.
		const combined = await submit(`${enrollmentAction}&client_id=owner-cli`, { method: 'totp' });
		expect(combined.status).toBe(400);
		expect(combined.headers.getSetCookie()).toEqual([]);

		const enrollment = await submit(enrollmentAction, { method: 'totp' });
		expect(enrollment.status).toBe(200);
		const html = await enrollment.text();
		expect(html).toContain('&quot;kind&quot;:&quot;factor-enrollment&quot;');
		expect(html).toContain(`&quot;ownerReadyLocation&quot;:&quot;${approvalOwnerReady}&quot;`);
		const mounted = await mountIsolatedSignInDom({
			html,
			url: new URL(enrollmentAction, harness.issuer).href,
		});
		try {
			harness.totpAuthenticator.observeEnrollment(ownerEmail, {
				method: 'totp',
				totpURI: mounted.document.querySelector('#totp-uri')?.textContent ?? null,
				backupCodes: [...mounted.document.querySelectorAll('ul code')].map(
					(entry) => entry.textContent,
				),
			});
		} finally {
			await mounted.close();
		}
		const confirmation = await submit(confirmAction, {
			code: await harness.totpAuthenticator.currentCode(ownerEmail),
		});
		expect(confirmation.status).toBe(303);
		expect(confirmation.headers.get('location')).toBe(approvalOwnerReady);

		const organizationId = await ensureLocalOwnerOrganization(harness);
		expect((await peoplePost(harness, 'set-active', { organizationId })).status).toBe(200);
		const continued = await harness.auth(approvalOwnerReady);
		expect(continued.status).toBe(303);
		expect(continued.headers.get('location')).toBe(focusedApprovalPath);
		const focused = await harness.auth(focusedApprovalPath);
		expect(focused.status).toBe(200);
		expect(await focused.text()).toContain(
			`&quot;focusedApprovalId&quot;:&quot;${approvalRequestId}&quot;`,
		);
	} finally {
		await harness.close();
	}
});

/** Open redirects, combined continuations and duplicates; the unit test owns the full list. */
const refusedDeviceContinuations = [
	'?returnTo=https%3A%2F%2Fevil.example%2Fdevice',
	'?returnTo=%2F%2Fevil.example',
	'?returnTo=%2F%5Cevil.example',
	'?returnTo=%2Fapprovals',
	'?returnTo=%2Fdevice%3Fuser_code%3DABCDEFGH',
	'?returnTo=',
	'?returnTo=%2Fdevice&returnTo=%2Fdevice',
	'?returnTo=%2Fdevice&device=ABCDEFGH',
	'?returnTo=%2Fdevice&approval=019a3dce-2000-7000-8000-0000000000a9',
	'?returnTo=%2Fdevice&client_id=owner-cli',
	'?returnTo=%2Fdevice&authorize=%2Fapi%2Fauth%2Foauth2%2Fauthorize',
	'?device=',
] as const;

async function expectRefusedContinuation(response: Response, request: string): Promise<void> {
	expect(response.status, request).toBe(400);
	expect(response.headers.get('cache-control'), request).toBe('no-store');
	expect(response.headers.getSetCookie(), request).toEqual([]);
	expect(await response.json(), request).toEqual({ error: 'invalid-request' });
}

async function expectSeeOther(
	harness: Awaited<ReturnType<typeof startLocalAuthHarness>>,
	path: string,
	location: string,
): Promise<void> {
	const response = await harness.auth(path);
	expect(response.status, path).toBe(303);
	expect(response.headers.get('cache-control'), path).toBe('no-store');
	expect(response.headers.get('location'), path).toBe(location);
}

it.each([false, true])(
	'returns a fresh owner to bare /device after native factor and organization setup (machine login %s)',
	async (machineLoginEnabled): Promise<void> => {
		const deviceOwnerReady = '/owner-ready?returnTo=%2Fdevice';
		const harness = await startLocalAuthHarness({
			turnstileSecret: 'published-test',
			...(machineLoginEnabled ? { machineLogin } : {}),
		});
		const submit = (pathname: string, body: Readonly<Record<string, string>>): Promise<Response> =>
			harness.auth(pathname, {
				method: 'POST',
				headers: { accept: 'text/html', 'content-type': 'application/json' },
				body: JSON.stringify(body),
			});
		const refused = [
			...refusedDeviceContinuations,
			...(machineLoginEnabled ? [] : ['?device=ABCDEFGH']),
		];
		try {
			harness.centralProvisioning.replyWith('provisioned');

			// Signed out, `/owner-ready` would redirect after a session read; a refusal comes first.
			await Promise.all(
				refused
					.flatMap((search) => [`/sign-in${search}`, `/owner-ready${search}`])
					.map(async (path) => {
						const response = await fetch(harness.issuer + path, { redirect: 'manual' });
						await expectRefusedContinuation(response, path);
					}),
			);

			// The sign-in page hands both provider and passkey sign-in the kept return.
			const signInHtml = await (
				await fetch(`${harness.issuer}/sign-in?returnTo=%2Fdevice`, { redirect: 'manual' })
			).text();
			expect(signInHtml).toContain(
				`&quot;callback&quot;:&quot;${harness.issuer}${deviceOwnerReady}&quot;`,
			);
			expect(signInHtml).toContain(`&quot;continueLocation&quot;:&quot;${deviceOwnerReady}&quot;`);

			const signedIn = await signInPeopleBrowserWithCallbackLocation({
				harness,
				email: ownerEmail,
				callbackURL: new URL(deviceOwnerReady, harness.issuer).toString(),
			});
			expect(signedIn.callbackLocation.pathname + signedIn.callbackLocation.search).toBe(
				deviceOwnerReady,
			);

			await Promise.all(
				refused.map(async (search) => {
					const enable = `/api/auth/two-factor/enable${search}`;
					await expectRefusedContinuation(await submit(enable, { method: 'totp' }), enable);
				}),
			);

			// Signed in without an organization: both pages keep the return through setup.
			await expectSeeOther(harness, '/sign-in?returnTo=%2Fdevice', deviceOwnerReady);
			await expectSeeOther(harness, '/device', deviceOwnerReady);
			// An unusable code is never echoed: dropped, or refused where `/device` checks machine codes.
			const unusableCode = '/device?user_code=https%3A%2F%2Fevil.example';
			if (machineLoginEnabled) {
				await expectRefusedContinuation(await harness.auth(unusableCode), unusableCode);
				await expectSeeOther(harness, '/sign-in?device=ABCDEFGH', ownerReady);
				await expectSeeOther(harness, '/device?user_code=ABCDEFGH', ownerReady);
			} else await expectSeeOther(harness, unusableCode, deviceOwnerReady);

			// The refused requests enrolled nothing.
			const setup = await harness.auth(deviceOwnerReady);
			expect(setup.status).toBe(200);
			const setupHtml = await setup.text();
			expect(setupHtml).toContain('&quot;deviceReturnTo&quot;:&quot;/device&quot;');
			expect(setupHtml).toContain('&quot;factorPage&quot;:&quot;enroll-app&quot;');

			const enrollmentAction = '/api/auth/two-factor/enable?returnTo=%2Fdevice';
			const enrollment = await submit(enrollmentAction, { method: 'totp' });
			expect(enrollment.status).toBe(200);
			const html = await enrollment.text();
			expect(html).toContain(`&quot;ownerReadyLocation&quot;:&quot;${deviceOwnerReady}&quot;`);
			const mounted = await mountIsolatedSignInDom({
				html,
				url: new URL(enrollmentAction, harness.issuer).href,
			});
			try {
				harness.totpAuthenticator.observeEnrollment(ownerEmail, {
					method: 'totp',
					totpURI: mounted.document.querySelector('#totp-uri')?.textContent ?? null,
					backupCodes: [...mounted.document.querySelectorAll('ul code')].map(
						(entry) => entry.textContent,
					),
				});
			} finally {
				await mounted.close();
			}
			const confirmation = await submit('/api/auth/two-factor/verify-totp?returnTo=%2Fdevice', {
				code: await harness.totpAuthenticator.currentCode(ownerEmail),
			});
			expect(confirmation.status).toBe(303);
			expect(confirmation.headers.get('location')).toBe(deviceOwnerReady);

			const organizationId = await ensureLocalOwnerOrganization(harness);
			expect((await peoplePost(harness, 'set-active', { organizationId })).status).toBe(200);
			await expectSeeOther(harness, deviceOwnerReady, '/device');
			await expectSeeOther(harness, '/sign-in?returnTo=%2Fdevice', '/device');
			if (machineLoginEnabled)
				await expectSeeOther(harness, '/sign-in?device=ABCDEFGH', '/device?user_code=ABCDEFGH');
			const device = await harness.auth('/device');
			expect(device.status).toBe(200);
			expect(await device.text()).toContain('&quot;kind&quot;:&quot;enter&quot;');
		} finally {
			await harness.close();
		}
	},
);
