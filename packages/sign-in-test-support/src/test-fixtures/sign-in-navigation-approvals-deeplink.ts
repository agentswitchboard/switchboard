import { expect } from 'vitest';
import { z } from 'zod';

import {
	acceptLocalInvitations,
	inviteLocalPerson,
} from '#sign-in-test-support/test-fixtures/local-owner-organization';
import {
	peoplePost,
	signInPeopleBrowserWithCallbackLocation,
} from '#sign-in-test-support/test-fixtures/people-browser-login';
import {
	navigationOwnerEmail,
	type NavigationSession,
} from '#sign-in-test-support/test-fixtures/sign-in-navigation-browser';

const focusedApprovalRequestId = '019a3dce-2000-7000-8000-0000000000a9';
const focusedApprovalPath = `/approvals/${focusedApprovalRequestId}`;
const approvalContinuation = `?approval=${focusedApprovalRequestId}`;
/** Never signed in before this case; joins the owner's organization by invitation. */
const freshApprovalsPersonEmail = 'fresh-approvals-member@example.invalid';

const signInPageStateSchema = z.looseObject({
	kind: z.literal('sign-in'),
	callback: z.url(),
	continueLocation: z.string(),
});

const ownerReadyStateSchema = z.looseObject({
	kind: z.literal('owner-ready'),
	approvalRequestId: z.string().optional(),
});

function connectSource(response: Response): string | undefined {
	return response.headers
		.get('content-security-policy')
		?.split('; ')
		.find((directive) => directive.startsWith('connect-src '));
}

/** The island state a page embeds, unescaped as the browser entry reads it. */
function embeddedIslandState(html: string): unknown {
	const serialized = /data-island-state="([^"]*)"/u.exec(html)?.[1];
	if (serialized === undefined) throw new Error('Expected an island state attribute');
	return JSON.parse(
		serialized
			.replaceAll('&quot;', '"')
			.replaceAll('&#39;', "'")
			.replaceAll('&lt;', '<')
			.replaceAll('&gt;', '>')
			.replaceAll('&amp;', '&'),
	);
}

/**
 * A browser without any session: the harness's own transport (`createLocalAuthBrowser`) without a
 * Cookie header, since `harness.auth` always sends its jar's session cookie.
 */
function fetchSignedOut(issuer: string, path: string): Promise<Response> {
	return fetch(new URL(path, issuer), {
		headers: { origin: issuer, 'sec-fetch-site': 'same-origin' },
		redirect: 'manual',
	});
}

/**
 * D118 `/approvals/<requestId>` on a real host. A signed-in owner gets the `/approvals` page with
 * central's exact `connect-src` and the request focused in its island state; a malformed segment is
 * not found; `/me` still connects only to sign-in itself. A signed-out browser keeps the request as
 * the `approval=` continuation through `/sign-in`, a real provider sign-in and `/owner-ready`, and
 * lands on the focused page; a malformed or combined continuation is refused before any effect.
 */
export async function observeApprovalsDeeplink(browser: NavigationSession): Promise<void> {
	const { harness, ownerCookie } = browser;
	const signedIn = { headers: { cookie: ownerCookie } };
	const centralConnectSource = `connect-src 'self' ${harness.centralWebSocketOrigin}`;

	const deeplink = await harness.auth(focusedApprovalPath, signedIn);
	expect(deeplink.status).toBe(200);
	expect(connectSource(deeplink)).toBe(centralConnectSource);
	const html = await deeplink.text();
	expect(html).toContain(`&quot;focusedApprovalId&quot;:&quot;${focusedApprovalRequestId}&quot;`);
	expect(html).toContain('&quot;page&quot;:&quot;/approvals&quot;');

	const list = await harness.auth('/approvals', signedIn);
	expect(list.status).toBe(200);
	expect(connectSource(list)).toBe(centralConnectSource);
	expect(await list.text()).not.toContain('focusedApprovalId');

	const security = await harness.auth('/me', signedIn);
	expect(security.status).toBe(200);
	expect(connectSource(security)).toBe("connect-src 'self'");

	for (const refusedPath of [
		'/approvals/not-a-uuid',
		'/approvals/019A3DCE-2000-7000-8000-0000000000A9',
		`${focusedApprovalPath}/decide`,
	]) {
		const refused = await harness.auth(refusedPath, signedIn);
		expect(refused.status, refusedPath).toBe(404);
	}

	// A signed-in, enrolled owner following the continuation goes straight to the focused page.
	const signedInContinuation = await harness.auth(`/sign-in${approvalContinuation}`, signedIn);
	expect(signedInContinuation.status).toBe(303);
	expect(signedInContinuation.headers.get('location')).toBe(focusedApprovalPath);

	// Malformed or combined continuations are refused before any session read.
	for (const refusedSearch of [
		'?approval=not-a-uuid',
		'?approval=019A3DCE-2000-7000-8000-0000000000A9',
		`${approvalContinuation}&approval=${focusedApprovalRequestId}`,
		`${approvalContinuation}&device=ABCD-EFGH`,
		`${approvalContinuation}&client_id=owner-cli`,
		`${approvalContinuation}&authorize=${encodeURIComponent(`${harness.issuer}/api/auth/oauth2/authorize`)}`,
	]) {
		for (const page of ['/sign-in', '/owner-ready']) {
			const refused = await fetchSignedOut(harness.issuer, `${page}${refusedSearch}`);
			expect(refused.status, `${page}${refusedSearch}`).toBe(400);
			expect(refused.headers.getSetCookie()).toEqual([]);
		}
	}

	// Signed out: the deeplink keeps its request as the continuation.
	const signedOut = await fetchSignedOut(harness.issuer, focusedApprovalPath);
	expect(signedOut.status).toBe(303);
	expect(signedOut.headers.get('location')).toBe(`/sign-in${approvalContinuation}`);
	expect(signedOut.headers.getSetCookie()).toEqual([]);

	// The sign-in page hands the browser a callback and passkey continuation that keep it.
	const signInPage = await fetchSignedOut(harness.issuer, `/sign-in${approvalContinuation}`);
	expect(signInPage.status).toBe(200);
	const signInState = signInPageStateSchema.parse(embeddedIslandState(await signInPage.text()));
	const callback = new URL(signInState.callback);
	expect(callback.origin).toBe(new URL(harness.issuer).origin);
	expect(`${callback.pathname}${callback.search}`).toBe(`/owner-ready${approvalContinuation}`);
	expect(signInState.continueLocation).toBe(`/owner-ready${approvalContinuation}`);

	// 1. A returning, enrolled owner: the callback's own Location goes straight to the approval.
	const returning = await signInPeopleBrowserWithCallbackLocation({
		harness,
		email: navigationOwnerEmail,
		callbackURL: signInState.callback,
	});
	expectApprovalContinuationLocation(harness.issuer, returning.callbackLocation);
	const returningOwnerReady = await harness.auth(returning.callbackLocation.toString());
	expect(returningOwnerReady.status).toBe(303);
	expect(returningOwnerReady.headers.get('location')).toBe(focusedApprovalPath);
	await expectFocusedApprovalPage(harness, centralConnectSource);

	// The owner, on a confirmed session, invites a person who has never signed in.
	await harness.totpAuthenticator.ensureConfirmed(navigationOwnerEmail, harness.auth);
	await inviteLocalPerson({
		auth: harness.auth,
		database: harness.database,
		email: freshApprovalsPersonEmail,
	});

	// 2. A fresh, unenrolled person: the callback's Location serves setup, still carrying the request.
	const fresh = await signInPeopleBrowserWithCallbackLocation({
		harness,
		email: freshApprovalsPersonEmail,
		callbackURL: signInState.callback,
	});
	expectApprovalContinuationLocation(harness.issuer, fresh.callbackLocation);
	const freshSetup = await harness.auth(fresh.callbackLocation.toString());
	expect(freshSetup.status).toBe(200);
	expect(ownerReadyStateSchema.parse(embeddedIslandState(await freshSetup.text()))).toMatchObject({
		kind: 'owner-ready',
		approvalRequestId: focusedApprovalRequestId,
	});

	// Setup: enroll and confirm the app factor, join the organization and choose it.
	await harness.totpAuthenticator.ensureConfirmed(freshApprovalsPersonEmail, harness.auth);
	await acceptLocalInvitations({
		auth: harness.auth,
		database: harness.database,
		email: freshApprovalsPersonEmail,
	});
	expect(
		(await peoplePost(harness, 'set-active', { organizationId: browser.organization.id })).status,
	).toBe(200);

	// The same Location now hands the ready account to the focused approval.
	const freshOwnerReady = await harness.auth(fresh.callbackLocation.toString());
	expect(freshOwnerReady.status).toBe(303);
	expect(freshOwnerReady.headers.get('location')).toBe(focusedApprovalPath);
	await expectFocusedApprovalPage(harness, centralConnectSource);
}

function expectApprovalContinuationLocation(issuer: string, callbackLocation: URL): void {
	expect(callbackLocation.origin).toBe(new URL(issuer).origin);
	expect(`${callbackLocation.pathname}${callbackLocation.search}`).toBe(
		`/owner-ready${approvalContinuation}`,
	);
}

async function expectFocusedApprovalPage(
	harness: NavigationSession['harness'],
	centralConnectSource: string,
): Promise<void> {
	const landed = await harness.auth(focusedApprovalPath);
	expect(landed.status).toBe(200);
	expect(connectSource(landed)).toBe(centralConnectSource);
	expect(embeddedIslandState(await landed.text())).toMatchObject({
		kind: 'signed-in-navigation',
		navigation: { page: '/approvals', focusedApprovalId: focusedApprovalRequestId },
	});
}
