import { uuid7Schema } from '@agent-collaboration/sign-in-core';
import { expect, it } from 'vitest';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { mountIsolatedSignInDom } from '#sign-in-test-support/test-fixtures/mount-isolated-sign-in-dom';
import {
	peoplePost,
	signInPeopleBrowser,
} from '#sign-in-test-support/test-fixtures/people-browser-login';

useControlledSignInClock();
const ownerEmail = 'owner@example.invalid';
const ownerReady = '/owner-ready?device=ABCDEFGH';

it('returns a fresh owner to the checked device continuation after native factor and organization setup', async (): Promise<void> => {
	const harness = await startLocalAuthHarness({
		turnstileSecret: 'published-test',
		machineLogin: {
			routerClientId: uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000a1'),
			machineAudience: 'https://central.example.invalid/machine',
		},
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
