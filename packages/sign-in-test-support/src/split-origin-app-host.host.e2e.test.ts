import { createLocalJWKSet, jwtVerify } from 'jose';
import { chromium, type Browser } from 'playwright';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { initialSignInTestTime } from '#sign-in-test-support/test-fixtures/controlled-sign-in-time';
import { confirmFreshSigningKeyStepUp } from '#sign-in-test-support/test-fixtures/fresh-signing-key-step-up';
import { startSplitOriginAppRuntime } from '#sign-in-test-support/test-fixtures/split-origin-app-runtime';
import {
	withSplitOriginBrowserDiagnostics,
	waitForSplitOriginPasskeyRegistration,
} from '#sign-in-test-support/test-fixtures/split-origin-browser-diagnostics';
import { assertSplitOriginRegistrationTransport } from '#sign-in-test-support/test-fixtures/split-origin-registration-transport';

import {
	appSessionKeysSchema,
	readAppSession,
	readOAuthTransaction,
} from '../../app-host-cloudflare/src/session-cookie';

const composeBody = {
	submissionId: '11111111-1111-7111-8111-111111111111',
	prompt: 'Show pending approvals',
	organizationName: 'Fixture',
	viewerRole: 'owner',
	location: {
		page: 'approvals',
		selection: null,
		listFilter: null,
		visibleItems: [],
		knownThreads: [],
		knownLiveAgents: [],
		availableCardKinds: ['createWorkspace'],
	},
	task: {
		turns: [{ ask: 'Create a workspace', replyText: 'Which name?' }],
		draft: { cardKind: 'createWorkspace', fields: [{ fieldId: 'name', value: 'Fixture' }] },
	},
};

it('starts production auth/app workerd bindings and completes confidential PKCE over the real D1 store without Chromium', async () => {
	const runtime = await startSplitOriginAppRuntime({ sessionAge: 'day-old' });
	try {
		expect(runtime.now()).toBe(initialSignInTestTime);
		const tls = await runtime.httpsRequest('auth.switchboard.test', '/api/auth/jwks');
		expect(tls.status).toBe(200);
		expect(
			z
				.object({ keys: z.array(z.object({ kty: z.string() })).min(1) })
				.safeParse(JSON.parse(tls.body)).success,
		).toBe(true);
		await assertSplitOriginRegistrationTransport(runtime);
		const login = await runtime.dispatch(runtime.appOrigin + '/auth/login?returnTo=%2Fapprovals');
		expect(login.status).toBe(303);
		const tx = login.headers
			.getSetCookie()
			.find((cookie) => cookie.startsWith('__Host-sb_oauth_tx='))
			?.split(';')[0];
		if (tx === undefined) throw new Error('Missing OAuth transaction');
		const authorized = await runtime.dispatch(z.string().parse(login.headers.get('location')), {
			headers: {
				cookie: `${runtime.cookie.name}=${runtime.cookie.value}`,
				accept: 'text/html',
				'sec-fetch-mode': 'navigate',
			},
		});
		expect([302, 303], await authorized.clone().text()).toContain(authorized.status);
		const callback = await runtime.dispatch(z.string().parse(authorized.headers.get('location')), {
			headers: { cookie: tx },
		});
		expect(callback.status).toBe(303);
		expect(callback.headers.get('location')).toBe('/approvals');
		const appCookie = callback.headers
			.getSetCookie()
			.find((cookie) => cookie.startsWith('__Host-sb_app_session='));
		expect(appCookie).toContain('HttpOnly; Secure; SameSite=Lax; Path=/');
		expect(appCookie).not.toMatch(/Domain=/iu);
		const appHandle = await readAppSession(
			z.string().parse(appCookie?.split(';')[0]).slice('__Host-sb_app_session='.length),
			runtime.now(),
			{
				keys: appSessionKeysSchema.parse(runtime.currentKeys()),
				appOrigin: runtime.appOrigin,
				crypto,
			},
		);
		expect(appHandle?.issuedAt).toBe(initialSignInTestTime);
		const page = await runtime.dispatch(runtime.appOrigin + '/approvals', {
			headers: { cookie: appCookie?.split(';')[0] ?? '' },
		});
		expect(page.status).toBe(200);
		expect(page.headers.get('content-security-policy')).toContain(
			"connect-src 'self' " + runtime.centralOrigin,
		);
		expect(await page.text()).toContain('signed-in-app');
		await runtime.rotateKeys();
		await runtime.demote('member');
		expect(
			(
				await runtime.dispatch(
					runtime.appOrigin + '/api/fleet/signed-in-route-context?route=%2Fpeople',
					{
						headers: { cookie: z.string().parse(appCookie?.split(';')[0]) },
					},
				)
			).status,
		).toBe(403);
		await runtime.demote('owner');
		expect(
			(
				await runtime.dispatch(runtime.appOrigin + '/api/auth/organization/self-context', {
					headers: { cookie: z.string().parse(appCookie?.split(';')[0]) },
				})
			).status,
		).toBe(200);

		const authorizationUrl = new URL(z.string().parse(login.headers.get('location')));
		const authHeaders = {
			cookie: `${runtime.cookie.name}=${runtime.cookie.value}`,
			accept: 'text/html',
			'sec-fetch-mode': 'navigate',
		};
		for (const [name, value] of [
			['redirect_uri', 'https://evil.invalid/auth/callback'],
			['code_challenge_method', 'plain'],
			['resource', 'https://admin.switchboard.test'],
		] as const) {
			const invalid = new URL(authorizationUrl);
			invalid.searchParams.set(name, value);
			expect((await runtime.dispatch(invalid.href, { headers: authHeaders })).status).toBe(400);
		}
		const anotherCode = await runtime.dispatch(authorizationUrl.href, { headers: authHeaders });
		expect([302, 303]).toContain(anotherCode.status);
		const nativeTransaction = await readOAuthTransaction(
			tx.slice('__Host-sb_oauth_tx='.length),
			runtime.now(),
			{
				keys: appSessionKeysSchema.parse(runtime.currentKeys()),
				appOrigin: runtime.appOrigin,
				crypto,
			},
		);
		if (nativeTransaction === null) throw new Error('Missing transaction');
		const nativeBody = new URLSearchParams({
			grant_type: 'authorization_code',
			code: z
				.string()
				.parse(
					new URL(z.string().parse(anotherCode.headers.get('location'))).searchParams.get('code'),
				),
			code_verifier: nativeTransaction.codeVerifier,
			redirect_uri: runtime.appOrigin + '/auth/callback',
			resource: runtime.appOrigin,
		});
		for (const authorization of [undefined, 'Basic ' + btoa('app-web:wrong-secret')]) {
			const refused = await runtime.dispatch(runtime.authOrigin + '/api/auth/oauth2/token', {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					...(authorization === undefined ? {} : { authorization }),
				},
				body: nativeBody.toString(),
			});
			expect([400, 401]).toContain(refused.status);
			expect(await refused.json()).not.toHaveProperty('access_token');
		}
		const redeem = (): Promise<Response> =>
			runtime.dispatch(runtime.authOrigin + '/api/auth/oauth2/token', {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					authorization: 'Basic ' + btoa(`app-web:${runtime.clientSecret}`),
				},
				body: nativeBody.toString(),
			});
		const redeemed = await redeem();
		expect(redeemed.status).toBe(200);
		const token = z
			.object({ access_token: z.string(), refresh_token: z.never().optional() })
			.parse(await redeemed.json()).access_token;
		const publicKeys = z
			.object({ keys: z.array(z.object({ kty: z.string() }).loose()) })
			.parse(await (await runtime.dispatch(runtime.authOrigin + '/api/auth/jwks')).json());
		const verified = await jwtVerify(token, createLocalJWKSet(publicKeys), {
			algorithms: ['EdDSA'],
			typ: 'at+jwt',
			issuer: runtime.authOrigin,
			audience: runtime.appOrigin,
			currentDate: new Date(runtime.now()),
		});
		expect(verified.payload.iat).toBe(initialSignInTestTime / 1000);
		expect(verified.payload).toMatchObject({
			aud: runtime.appOrigin,
			sid: runtime.sid,
			sub: runtime.sub,
			second_factor_method: 'passkey',
		});
		expect(Number(verified.payload.exp) - Number(verified.payload.iat)).toBeLessThanOrEqual(300);
		await expect(
			jwtVerify(token, createLocalJWKSet(publicKeys), {
				audience: 'https://admin.switchboard.test',
				currentDate: new Date(runtime.now()),
			}),
		).rejects.toThrow();
		expect([400, 401]).toContain((await redeem()).status);
		const stepUp = new URL(authorizationUrl);
		stepUp.searchParams.set('max_age', '300');
		stepUp.searchParams.set('acr_values', 'urn:switchboard:2fa:passkey');
		await runtime.staleFactor();
		expect(
			(await runtime.dispatch(stepUp.href, { headers: authHeaders })).headers.get('location'),
		).toMatch(/^\/owner-ready\?authorize=/u);
		await runtime.confirmFactor('app');
		expect(
			(await runtime.dispatch(stepUp.href, { headers: authHeaders })).headers.get('location'),
		).toMatch(/^\/owner-ready\?authorize=/u);
		stepUp.searchParams.set('acr_values', 'urn:switchboard:2fa:any');
		const anyFactor = new URL(
			z
				.string()
				.parse(
					(await runtime.dispatch(stepUp.href, { headers: authHeaders })).headers.get('location'),
				),
		);
		expect(anyFactor.origin).toBe(runtime.appOrigin);
		nativeBody.set('code', z.string().parse(anyFactor.searchParams.get('code')));
		const totpToken = await redeem();
		expect(totpToken.status).toBe(200);
		const totpPayload = z.object({ access_token: z.string() }).parse(await totpToken.json());
		expect(
			(
				await jwtVerify(totpPayload.access_token, createLocalJWKSet(publicKeys), {
					algorithms: ['EdDSA'],
					issuer: runtime.authOrigin,
					audience: runtime.appOrigin,
					currentDate: new Date(runtime.now()),
				})
			).payload.second_factor_method,
		).toBe('totp');
		const revoked = await runtime.revoke(z.string().parse(appCookie?.split(';')[0]));
		expect(revoked.status).toBe(200);
		const endSessionUrl = z
			.object({ endSessionUrl: z.string() })
			.parse(await revoked.json()).endSessionUrl;
		const mismatched = await runtime.dispatch(endSessionUrl, {
			headers: { cookie: runtime.otherSession.cookie },
		});
		expect(mismatched.status).toBe(403);
		expect(mismatched.headers.has('set-cookie')).toBe(false);
		const otherLive = await runtime.dispatch(runtime.authOrigin + '/api/auth/get-session', {
			headers: { cookie: runtime.otherSession.cookie },
		});
		expect(otherLive.status).toBe(200);
		expect(
			z.object({ session: z.object({ id: z.string() }) }).parse(await otherLive.json()).session.id,
		).toBe(runtime.otherSession.sid);
		const revokedDocument = await runtime.dispatch(runtime.appOrigin + '/approvals', {
			headers: { cookie: z.string().parse(appCookie?.split(';')[0]) },
		});
		expect(revokedDocument.status).toBe(303);
		expect(revokedDocument.headers.get('location')).toBe('/auth/login?returnTo=%2Fapprovals');
		expect(
			revokedDocument.headers
				.getSetCookie()
				.some(
					(cookie) => cookie.startsWith('__Host-sb_app_session=;') && cookie.includes('Max-Age=0'),
				),
		).toBe(true);
		const repeatedSignOut = await runtime.revoke(z.string().parse(appCookie?.split(';')[0]));
		expect(repeatedSignOut.status).toBe(200);
		expect(await repeatedSignOut.json()).toEqual({ endSessionUrl: '/signed-out' });
		expect(
			repeatedSignOut.headers.getSetCookie().some((cookie) => cookie.includes('Max-Age=0')),
		).toBe(true);
		const confused = new URL(endSessionUrl);
		confused.searchParams.set('end_session_proof', token);
		expect((await runtime.dispatch(confused.href, { headers: authHeaders })).status).toBe(403);
		const foreign = new URL(endSessionUrl);
		foreign.searchParams.set('post_logout_redirect_uri', 'https://evil.invalid');
		expect((await runtime.dispatch(foreign.href, { headers: authHeaders })).status).toBe(403);
		expect(
			(
				await runtime.dispatch(endSessionUrl, {
					headers: { cookie: `${runtime.cookie.name}=tampered` },
				})
			).status,
		).toBe(403);
		const ended = await runtime.dispatch(endSessionUrl, { headers: authHeaders });
		expect(ended.status).toBe(303);
		expect(ended.headers.get('location')).toBe(runtime.appOrigin + '/signed-out');
		expect(ended.headers.getSetCookie().some((cookie) => cookie.includes('Max-Age=0'))).toBe(true);
		expect((await runtime.dispatch(endSessionUrl)).status).toBe(303);
	} finally {
		await runtime.close();
	}
}, 120_000);

it('proves sibling-origin CSRF, host cookies, rotation, one SPA socket, real passkey step-up identity retention and immediate revocation in HTTPS Chromium', async () => {
	const runtime = await startSplitOriginAppRuntime({ sessionAge: 'fresh' });
	let browser: Browser | undefined;
	try {
		browser = await chromium.launch({
			args: [
				'--host-resolver-rules=MAP auth.switchboard.test 127.0.0.1, MAP app.switchboard.test 127.0.0.1, MAP central.switchboard.test 127.0.0.1',
				'--ignore-certificate-errors-spki-list=' + runtime.spkiSha256,
			],
		});
		const context = await browser.newContext({
			ignoreHTTPSErrors: false,
			serviceWorkers: 'block',
			viewport: { width: 1440, height: 900 },
		});
		await context.addCookies([
			{ ...runtime.cookie, url: runtime.authOrigin, httpOnly: true, secure: true, sameSite: 'Lax' },
		]);
		const page = await context.newPage();
		await withSplitOriginBrowserDiagnostics(context, async () => {
			const violations: string[] = [];
			await page.exposeFunction('recordSplitOriginCsp', (directive: string): void => {
				violations.push(directive);
			});
			await page.addInitScript(() => {
				document.addEventListener('securitypolicyviolation', (event) => {
					const record: unknown = Reflect.get(window, 'recordSplitOriginCsp');
					if (typeof record === 'function')
						void Reflect.apply(record, window, [event.effectiveDirective]);
				});
			});
			const protocol = await context.newCDPSession(page);
			await protocol.send('WebAuthn.enable');
			await protocol.send('WebAuthn.addVirtualAuthenticator', {
				options: {
					protocol: 'ctap2',
					transport: 'internal',
					hasResidentKey: true,
					hasUserVerification: true,
					isUserVerified: true,
					automaticPresenceSimulation: true,
				},
			});
			await page.goto(runtime.authOrigin + '/me');
			const options = page.waitForResponse(
				(response) =>
					new URL(response.url()).pathname === '/api/auth/passkey/generate-register-options',
			);
			void options.catch(() => undefined);
			const registered = waitForSplitOriginPasskeyRegistration(page);
			await page.getByRole('button', { name: 'Add passkey', exact: true }).click();
			expect((await options).status()).toBe(200);
			expect((await registered).status()).toBe(200);
			// Security counts waiting approvals, so its auth. document opens its own one link.
			await expect.poll(() => runtime.central.passages.length).toBe(1);
			await page.goto(runtime.appOrigin + '/approvals');
			await page.locator('[data-sb-view="m2-approvals-inbox"]').first().waitFor();
			const cookies = await context.cookies(runtime.appOrigin);
			const sessionCookie = cookies.find((cookie) => cookie.name === '__Host-sb_app_session');
			if (sessionCookie === undefined) throw new Error('Missing app cookie');
			expect(sessionCookie).toMatchObject({
				domain: 'app.switchboard.test',
				path: '/',
				httpOnly: true,
				secure: true,
				sameSite: 'Lax',
			});
			expect(
				(await context.cookies(runtime.authOrigin)).some(
					(cookie) => cookie.name === '__Host-sb_app_session',
				),
			).toBe(false);
			expect(await page.evaluate(() => document.cookie)).not.toContain('__Host-sb_app_session');
			const handle = await readAppSession(sessionCookie.value, runtime.now(), {
				keys: appSessionKeysSchema.parse(runtime.currentKeys()),
				appOrigin: runtime.appOrigin,
				crypto,
			});
			expect(handle).toMatchObject({ sid: runtime.sid, sub: runtime.sub, v: 1 });
			await expect.poll(() => runtime.central.passages.length).toBe(2);
			const owner = await page.evaluateHandle(() => window);
			for (const path of ['/organization-admin', '/people', '/approvals']) {
				await page
					.getByRole('navigation', { name: 'Signed-in navigation' })
					.locator(`a[href="${path}"]`)
					.click();
				await page.waitForURL(runtime.appOrigin + path);
				expect(await owner.evaluate((original) => original === window)).toBe(true);
			}
			expect(runtime.central.passages).toHaveLength(2);
			const composed = await page.evaluate(async (body) => {
				const response = await fetch('/api/ui/compose', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(body),
				});
				return response.status;
			}, composeBody);
			expect(composed).toBe(200);
			expect(runtime.composeCalls()).toBe(1);
			for (const route of ['/auth/login', '/auth/step-up', '/auth/callback'])
				for (const value of ['//evil.test', 'https://evil.test', '/\\evil.test']) {
					expect(
						await page.evaluate(
							async ({ route, value }) =>
								(
									await fetch(route + '?returnTo=' + encodeURIComponent(value), {
										redirect: 'manual',
									})
								).status,
							{ route, value },
						),
					).toBe(400);
				}
			const sibling = await context.newPage();
			await sibling.goto(runtime.authOrigin + '/__split-origin/sibling');
			for (const pathname of [
				'/ws/web-token',
				'/api/ui/compose',
				'/api/auth/organization/invite-member',
				'/auth/sign-out',
			]) {
				const observed = sibling.waitForResponse(
					(response) =>
						response.url() === runtime.appOrigin + pathname &&
						response.request().method() === 'POST',
				);
				void observed.catch(() => undefined);
				await sibling.evaluate(
					async ({ url, organizationId }) => {
						await fetch(url, {
							method: 'POST',
							mode: 'no-cors',
							credentials: 'include',
							headers: { 'content-type': 'text/plain' },
							body: JSON.stringify({
								organizationId,
								email: 'synthetic-invite@example.invalid',
								role: 'member',
							}),
						});
					},
					{ url: runtime.appOrigin + pathname, organizationId: runtime.organizationId },
				);
				expect((await observed).status()).toBe(403);
			}
			expect(runtime.mutations.filter((entry) => entry.origin === runtime.authOrigin)).toEqual(
				expect.arrayContaining(
					[
						'/ws/web-token',
						'/api/ui/compose',
						'/api/auth/organization/invite-member',
						'/auth/sign-out',
					].map((path) => ({
						path,
						origin: runtime.authOrigin,
						site: 'same-site',
						cookiePresent: true,
						status: 403,
					})),
				),
			);
			expect(runtime.composeCalls()).toBe(1);
			await sibling.close();
			await page
				.getByRole('navigation', { name: 'Signed-in navigation' })
				.locator('a[href="/organization-admin"]')
				.click();
			await page.getByRole('tab', { name: 'Manage', exact: true }).click();
			await runtime.staleFactor();
			await page.getByRole('button', { name: 'New workspace', exact: true }).click();
			await page.locator('#workspace-name').fill('Retained fixture workspace');
			await page.getByRole('button', { name: 'Create workspace', exact: true }).click();
			await page.waitForURL(
				(url) => url.origin === runtime.authOrigin && url.pathname === '/owner-ready',
			);
			const before = runtime.central.calls.filter(
				(call) => call.call === 'createOrganizationWorkspace',
			);
			expect(before).toHaveLength(1);
			const operationId = z.object({ operationId: z.string() }).parse(before[0]?.body).operationId;
			const confirmed = page.waitForResponse((response) =>
				response.url().endsWith('/api/auth/passkey/confirm'),
			);
			void confirmed.catch(() => undefined);
			await page.getByRole('button', { name: 'Confirm with passkey', exact: true }).click();
			expect((await confirmed).status()).toBe(200);
			await page.waitForURL(
				(url) => url.origin === runtime.appOrigin && url.pathname === '/organization-admin',
			);
			await page.getByRole('tab', { name: 'Manage', exact: true }).waitFor();
			expect(
				runtime.central.calls.filter((call) => call.call === 'createOrganizationWorkspace'),
			).toHaveLength(1);
			expect(
				await page.evaluate(
					(key) => sessionStorage.getItem(key),
					`switchboard:pending-step-up:v1:${runtime.organizationId}`,
				),
			).toBeNull();
			await page.getByRole('tab', { name: 'Manage', exact: true }).click();
			await page.getByRole('button', { name: 'New workspace', exact: true }).click();
			await page.locator('#workspace-name').fill('Retained fixture workspace');
			const createdCall = runtime.waitForCreates(2);
			const reloaded = page.waitForEvent('load');
			void reloaded.catch(() => undefined);
			await page.getByRole('button', { name: 'Create workspace', exact: true }).click();
			await createdCall;
			await reloaded;
			const after = runtime.central.calls.filter(
				(call) => call.call === 'createOrganizationWorkspace',
			);
			expect(after).toHaveLength(2);
			expect(z.object({ operationId: z.string() }).parse(after[1]?.body).operationId).toBe(
				operationId,
			);
			await runtime.rotateKeys();
			expect(
				(
					await runtime.dispatch(runtime.appOrigin + '/api/auth/organization/self-context', {
						headers: { cookie: `__Host-sb_app_session=${sessionCookie.value}` },
					})
				).status,
			).toBe(200);
			await confirmFreshSigningKeyStepUp(page, runtime);
			await page.goto(runtime.appOrigin + '/auth/login?returnTo=%2Fpeople');
			await page.waitForURL(runtime.appOrigin + '/people');
			const rotated = (await context.cookies(runtime.appOrigin)).find(
				(cookie) => cookie.name === '__Host-sb_app_session',
			);
			expect(rotated?.value).toMatch(/^v1\.new\./u);
			await page.getByRole('button', { name: 'Account menu', exact: true }).click();
			await page.getByRole('menuitem', { name: /Security/u }).click();
			await page.waitForURL(runtime.authOrigin + '/me');
			await page.goto(runtime.appOrigin + '/device');
			await page.waitForURL(runtime.authOrigin + '/device');
			await page.goto(runtime.appOrigin + '/approvals');
			await runtime.demote('member');
			expect(
				await page.evaluate(
					async () => (await fetch('/api/fleet/signed-in-route-context?route=%2Fpeople')).status,
				),
			).toBe(403);
			expect(
				await page.evaluate(
					async (organizationId) =>
						(
							await fetch('/api/auth/organization/invite-member', {
								method: 'POST',
								headers: { 'content-type': 'application/json' },
								body: JSON.stringify({
									organizationId,
									email: 'demoted-invite@example.invalid',
									role: 'member',
								}),
							})
						).status,
					runtime.organizationId,
				),
			).toBe(403);
			await runtime.demote('owner');
			const activeCookie = (await context.cookies(runtime.appOrigin)).find(
				(cookie) => cookie.name === '__Host-sb_app_session',
			);
			if (activeCookie === undefined) throw new Error('Missing retained cookie');
			expect((await runtime.revoke(`__Host-sb_app_session=${activeCookie.value}`)).status).toBe(
				200,
			);
			for (const pathname of [
				'/api/fleet/signed-in-route-context?route=%2Fapprovals',
				`/api/fleet/organizations/${runtime.organizationId}/ws/web-token`,
				'/api/ui/compose',
			]) {
				expect(
					await page.evaluate(
						async ({ pathname, body }) =>
							(
								await fetch(
									pathname,
									pathname.startsWith('/api/fleet/signed-in-route-context')
										? {}
										: {
												method: 'POST',
												headers: { 'content-type': 'application/json' },
												body: JSON.stringify(body),
											},
								)
							).status,
						{ pathname, body: pathname === '/api/ui/compose' ? composeBody : {} },
					),
				).toBe(401);
			}
			expect(runtime.composeCalls()).toBe(1);
			expect(violations).toEqual([]);
			expect(runtime.central.violations).toEqual([]);
		});
	} finally {
		await browser?.close();
		await runtime.close();
	}
}, 180_000);
