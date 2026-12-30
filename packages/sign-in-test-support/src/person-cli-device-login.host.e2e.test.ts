import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	member,
	oauthClient,
	createPersonProofKey,
	personProofKeyThumbprint,
	signTokenEndpointProof,
	signPersonLinkTokenProof,
	uuid7Schema,
	personCliDeviceCode,
	personLinkTokenAnswerSchema,
} from '@agent-collaboration/sign-in-core';
import { createMemoryProofKeyStore, signInFleetCli } from '@agent-collaboration/sign-in-owner-cli';
import { eq } from 'drizzle-orm';
import { jwtVerify, decodeJwt, type JWTPayload } from 'jose';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { otherOrigin } from '#sign-in-test-support/fuzz/request-families/person-link-mint';
import { exerciseDeviceCodeConstraints } from '#sign-in-test-support/storage-cases/device-code-constraints';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	initialTime,
	ownerEmail,
	publicKeys,
	setupFleetCli,
	type FleetFixture,
} from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';
import { inviteLocalPerson } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { installOrganizationBrowserCookie } from '#sign-in-test-support/test-fixtures/organization-browser-transport';
import {
	peoplePost,
	signInPeopleBrowser,
} from '#sign-in-test-support/test-fixtures/people-browser-login';
import {
	launchProofBrowser,
	runProofBrowserScenario,
} from '#sign-in-test-support/test-fixtures/playwright-browser';

useControlledSignInClock();
const machineLogin = {
	routerClientId: uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000b1'),
	machineAudience: 'https://central.example.invalid/machine',
};
const startSchema = z.strictObject({
	device_code: z.string().regex(/^[a-zA-Z0-9]{40}$/u),
	user_code: z.string().regex(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/u),
	verification_uri: z.url(),
	expires_in: z.literal(600),
	interval: z.literal(5),
});
const tokens = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1),
	token_type: z.literal('DPoP'),
});
function startForm({ target }: FleetFixture): Record<string, string> {
	return {
		client_id: target.ownerFleetCliClientId,
		organization_id: target.organizationId,
		scope: 'fleet:admin offline_access',
		resource: target.centralAdminAudience,
	};
}
function start(
	fixture: FleetFixture,
	extra: Record<string, string> = {},
	headers: Record<string, string> = {},
): Promise<Response> {
	return fetch(fixture.harness.issuer + '/api/auth/device/code', {
		method: 'POST',
		headers: { 'user-agent': 'Fixture CLI', ...headers },
		body: new URLSearchParams({ ...startForm(fixture), ...extra }),
	});
}
interface DeviceFlow {
	readonly code: z.infer<typeof startSchema>;
	readonly key: Awaited<ReturnType<typeof createPersonProofKey>>;
	readonly proof: () => Promise<string>;
	readonly poll: (dpop?: string | null, refreshToken?: string) => Promise<Response>;
	readonly decide: (action: 'approve' | 'deny' | 'lookup') => Promise<Response>;
	readonly read: () => Promise<typeof personCliDeviceCode.$inferSelect | undefined>;
}
async function device(fixture: FleetFixture): Promise<DeviceFlow> {
	const { harness, io, target } = fixture;
	const started = await start(fixture);
	expect(started.status).toBe(200);
	expect(started.headers.get('cache-control')).toBe('no-store');
	expect(started.headers.get('pragma')).toBe('no-cache');
	const code = startSchema.parse(await started.json());
	expect(code.verification_uri).toBe(harness.issuer + '/device');
	const key = await createPersonProofKey(io.crypto);
	const tokenUrl = harness.issuer + '/api/auth/oauth2/token';
	const proof = (): Promise<string> =>
		signTokenEndpointProof(io.crypto, {
			key,
			htu: tokenUrl,
			requestId: io.nextId(),
			issuedAtSeconds: Math.floor(io.now() / 1000),
		});
	async function poll(dpop?: string | null, refreshToken?: string): Promise<Response> {
		const grant = refreshToken
			? { grant_type: 'refresh_token', refresh_token: refreshToken }
			: {
					grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
					device_code: code.device_code,
				};
		return fetch(tokenUrl, {
			method: 'POST',
			headers: dpop === null ? {} : { dpop: dpop ?? (await proof()) },
			body: new URLSearchParams({
				client_id: target.ownerFleetCliClientId,
				resource: target.centralAdminAudience,
				...grant,
			}),
		});
	}
	const decide = (action: 'approve' | 'deny' | 'lookup'): Promise<Response> =>
		harness.auth('/api/auth/cli-device/' + action, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ userCode: code.user_code }),
		});
	const read = async (): Promise<typeof personCliDeviceCode.$inferSelect | undefined> =>
		(
			await harness.database
				.select()
				.from(personCliDeviceCode)
				.where(eq(personCliDeviceCode.deviceCode, code.device_code))
		)[0];
	return { code, proof, poll, decide, read, key };
}

async function expectPollError(response: Response, error: string): Promise<void> {
	expect(response.status).toBe(400);
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(await response.json()).toEqual({ error });
}

it('polls with fresh proofs, backs off and redeems once even after invalid proofs and a race', async () => {
	const fixture = await setupFleetCli();
	try {
		const flow = await device(fixture);
		const replay = await flow.proof();
		expect(decodeJwt(replay)).toMatchObject({
			htm: 'POST',
			htu: fixture.harness.issuer + '/api/auth/oauth2/token',
		});
		await expectPollError(await flow.poll(replay), 'authorization_pending');
		await expectPollError(await flow.poll(), 'slow_down');
		expect((await flow.read())?.pollingInterval).toBe(10000);
		await fixture.setTime(initialTime + 10000);
		await expectPollError(await flow.poll(), 'authorization_pending');
		expect((await flow.decide('approve')).status).toBe(200);
		const approved = await flow.read();
		expect(approved?.status).toBe('approved');
		await expectPollError(await flow.poll(null), 'invalid_dpop_proof');
		await expectPollError(await flow.poll('invalid'), 'invalid_dpop_proof');
		await expectPollError(await flow.poll(replay), 'invalid_dpop_proof');
		expect(await flow.read()).toEqual(approved);
		const replies = await Promise.all([flow.poll(), flow.poll(), flow.poll()]);
		expect(replies.map((reply) => reply.status).toSorted((left, right) => left - right)).toEqual([
			200, 400, 400,
		]);
		await Promise.all(
			replies.map(async (reply) => {
				if (reply.ok) tokens.parse(await reply.json());
				else await expectPollError(reply, 'invalid_grant');
			}),
		);
		expect((await flow.read())?.status).toBe('redeemed');
		await expectPollError(await flow.poll(), 'invalid_grant');
	} finally {
		await fixture.harness.close();
	}
});

it('refuses extra fields and credentials at start and rejects collisions on either device table', async () => {
	const fixture = await setupFleetCli(machineLogin);
	try {
		expect(await exerciseDeviceCodeConstraints(fixture.harness.database)).toEqual([
			true,
			true,
			true,
			true,
		]);
		const invalidFields: Record<string, string>[] = [
			{ machine_id: fixture.io.nextId() },
			{ machine_label: 'Test' },
			{ unexpected: 'value' },
		];
		await Promise.all([
			...invalidFields.map(async (extra) =>
				expectPollError(await start(fixture, extra), 'invalid_request'),
			),
			...['authorization', 'cookie', 'dpop'].map(async (header) =>
				expectPollError(await start(fixture, {}, { [header]: 'unexpected' }), 'invalid_request'),
			),
		]);
	} finally {
		await fixture.harness.close();
	}
});

it('refuses a changed organization, denied approval and expired authorization without issuing tokens', async () => {
	const fixture = await setupFleetCli();
	const { harness, target } = fixture;
	try {
		const other = await peoplePost(harness, 'create', {
			name: 'Second organization',
			slug: 'second',
		});
		const otherId = z.object({ id: z.uuidv7() }).parse(await other.json()).id;
		expect(
			(await peoplePost(harness, 'set-active', { organizationId: target.organizationId })).status,
		).toBe(200);
		const approved = await device(fixture);
		expect((await approved.decide('approve')).status).toBe(200);
		expect((await peoplePost(harness, 'set-active', { organizationId: otherId })).status).toBe(200);
		await expectPollError(await approved.poll(), 'invalid_grant');
		expect((await approved.read())?.status).toBe('approved');
		expect(
			(await peoplePost(harness, 'set-active', { organizationId: target.organizationId })).status,
		).toBe(200);
		const denied = await device(fixture);
		expect((await denied.decide('deny')).status).toBe(200);
		await expectPollError(await denied.poll(), 'access_denied');
		const expired = await device(fixture);
		await fixture.setTime(initialTime + 600000);
		await expectPollError(await expired.poll(), 'expired_token');
	} finally {
		await fixture.harness.close();
	}
});

async function checkIssuedCredentials(
	fixture: FleetFixture,
	flow: DeviceFlow,
	loopbackClaims?: JWTPayload,
): Promise<void> {
	const { io, target, harness } = fixture;
	const result = await flow.poll();
	expect(result.status).toBe(200);
	const first = tokens.parse(await result.json());
	const refresh = await flow.poll(undefined, first.refresh_token);
	expect(refresh.status).toBe(200);
	const second = tokens.parse(await refresh.json());
	expect(second.refresh_token === first.refresh_token).toBe(false);
	const keys = await publicKeys(harness);
	const jkt = await personProofKeyThumbprint(io.crypto, flow.key);
	// The credential names its own login, never the browser session that approved it.
	const redeemed = await flow.read();
	const sid = uuid7Schema.parse(redeemed?.redeemedCliLoginId);
	expect(sid).not.toBe(redeemed?.approverSessionId);
	await Promise.all(
		[first, second].map(async (token) => {
			const verified = await jwtVerify(token.access_token, keys, {
				issuer: harness.issuer,
				audience: target.centralAdminAudience,
				typ: 'at+jwt',
				algorithms: ['EdDSA'],
				currentDate: new Date(io.now()),
			});
			expect(verified.payload).toMatchObject({
				token_profile: 'person-fleet',
				organization_id: target.organizationId,
				client_id: target.ownerFleetCliClientId,
				cnf: { jkt },
				sid,
			});
			if (loopbackClaims !== undefined) {
				// Same owner and controlled clock. Only the token ID, CLI key and login differ.
				expect(verified.payload).toStrictEqual({
					...loopbackClaims,
					jti: expect.any(String),
					cnf: { jkt },
					sid,
				});
				expect(sid).not.toBe(loopbackClaims.sid);
				expect(verified.payload.jti).not.toBe(loopbackClaims.jti);
			}
		}),
	);
	const url =
		harness.issuer + '/api/fleet/organizations/' + target.organizationId + '/ws/cli-token';
	const proof = await signPersonLinkTokenProof(io.crypto, {
		key: flow.key,
		htu: url,
		jti: io.nextId(),
		issuedAtSeconds: Math.floor(io.now() / 1000),
		accessToken: second.access_token,
	});
	const minted = await io.postJson(url, {
		headers: {
			authorization: 'DPoP ' + second.access_token,
			dpop: proof,
			'content-type': 'application/json',
		},
		body: '{}',
	});
	expect(minted.status).toBe(200);
	expect(personLinkTokenAnswerSchema.safeParse(minted.body).success).toBe(true);
}

async function openDeviceBrowser(
	fixture: FleetFixture,
	signal: AbortSignal,
): Promise<Awaited<ReturnType<typeof launchProofBrowser>>> {
	const { harness } = fixture;
	const browser = await launchProofBrowser({
		evidence: await mkdtemp(join(tmpdir(), 'cli-device-login-')),
		origin: harness.issuer,
		scenarioSignal: signal,
	});
	try {
		await installOrganizationBrowserCookie({
			page: browser,
			issuer: harness.issuer,
			cookie: harness.cookie(),
		});
		browser.page.setDefaultTimeout(8000);
		return browser;
	} catch (error) {
		await browser.close();
		throw error;
	}
}

it('matches loopback owner claims on device login and refresh, then mints a CLI link with machine login enabled', async () => {
	const fixture = await setupFleetCli(machineLogin);
	try {
		fixture.harness.centralProvisioning.replyWith('provisioned');
		fixture.harness.centralProvisioning.replyToPushesWith('acknowledge');
		const { target, io, harness } = fixture;
		const loopback = await signInFleetCli({
			target,
			io,
			store: createMemoryProofKeyStore(io.crypto),
		});
		const { payload } = await jwtVerify(loopback.accessToken, await publicKeys(harness), {
			issuer: harness.issuer,
			audience: target.centralAdminAudience,
			typ: 'at+jwt',
			algorithms: ['EdDSA'],
			currentDate: new Date(io.now()),
		});
		expect(payload.permissions).toContain('organization:repairWork');
		const flow = await device(fixture);
		expect((await flow.decide('approve')).status).toBe(200);
		await checkIssuedCredentials(fixture, flow, payload);
	} finally {
		await fixture.harness.close();
	}
});

it.each([false, true])(
	'returns a signed-out visitor to /device after sign-in and approves the terminal code in Chromium (machine login %s)',
	async (enabled) => {
		const fixture = await setupFleetCli(enabled ? machineLogin : undefined);
		const { harness } = fixture;
		try {
			harness.centralProvisioning.replyWith('provisioned');
			harness.centralProvisioning.replyToPushesWith('acknowledge');
			await fixture.setTime(initialTime + 930000);
			const flow = await device(fixture);
			await runProofBrowserScenario(async (signal) => {
				const browser = await launchProofBrowser({
					evidence: await mkdtemp(join(tmpdir(), 'cli-device-sign-in-')),
					origin: harness.issuer,
					scenarioSignal: signal,
				});
				try {
					const { page } = browser;
					page.setDefaultTimeout(8000);
					// Only the outside services are controlled: the challenge widget and Google's own page.
					const captcha = harness.turnstile.issueToken({
						action: 'sign_in_social',
						hostname: new URL(harness.issuer).hostname,
						verdict: 'accepted',
					});
					await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', (route) =>
						route.fulfill({
							contentType: 'application/javascript',
							body: `window.turnstile={render:(_,options)=>{if(options.action==='sign_in_social')options.callback(${JSON.stringify(captcha)});return 'fixture-widget';},reset:()=>{},execute:()=>{}};window.onSignInTurnstileReady();`,
						}),
					);
					await page.route('https://accounts.google.com/**', (route) =>
						route.fulfill({
							status: 302,
							headers: {
								location: harness
									.providerCallback('google', new URL(route.request().url()), ownerEmail, true)
									.toString(),
							},
						}),
					);

					await page.goto(flow.code.verification_uri);
					await page.getByRole('heading', { name: 'Approve a sign-in', exact: true }).waitFor();
					await page
						.getByText(
							'Sign in to Switchboard, and you’ll return right here to enter the code from your terminal.',
							{ exact: true },
						)
						.waitFor();
					const signIn = page.getByRole('link', { name: 'Sign in', exact: true });
					expect(await signIn.getAttribute('href')).toBe('/sign-in?returnTo=%2Fdevice');
					await signIn.click();
					await page.getByRole('button', { name: 'Continue with Google' }).click();

					// Back on `/device` without retyping the address.
					const input = page.locator('#device-code-entry');
					await input.waitFor();
					expect(page.url()).toBe(flow.code.verification_uri);
					await input.fill(flow.code.user_code);
					await page.getByRole('button', { name: 'Continue' }).click();
					await page.locator('#cli-device-approve').click();
					await page.locator('[data-device-page-state="confirm-again"] #step-up').waitFor();
					if (await page.locator('#step-up-passkey').count())
						await page.getByRole('button', { name: 'Use 6-digit code' }).click();
					await page
						.locator('#step-up-app input[name="code"]')
						.fill(await harness.totpAuthenticator.currentCode(ownerEmail));
					await page.getByText('CLI sign-in approved').waitFor();
				} finally {
					await browser.close();
				}
			});
			expect((await flow.read())?.status).toBe('approved');
			await checkIssuedCredentials(fixture, flow);
		} finally {
			await harness.close();
		}
	},
);

it.each([false, true])(
	'requires manual entry, switches organization and confirms a stale factor in Chromium (machine login %s)',
	async (enabled) => {
		const fixture = await setupFleetCli(enabled ? machineLogin : undefined);
		const { harness } = fixture;
		try {
			harness.centralProvisioning.replyWith('provisioned');
			harness.centralProvisioning.replyToPushesWith('acknowledge');
			const other = await peoplePost(harness, 'create', {
				name: 'Second organization',
				slug: 'second',
			});
			const organizationId = z.object({ id: z.uuidv7() }).parse(await other.json()).id;
			expect((await peoplePost(harness, 'set-active', { organizationId })).status).toBe(200);
			await harness.settleDeferredWork();
			await fixture.setTime(initialTime + 930000);
			const flow = await device(fixture);
			const before = await flow.read();
			await runProofBrowserScenario(async (signal) => {
				const browser = await openDeviceBrowser(fixture, signal);
				const { page } = browser;
				try {
					const calls: string[] = [];
					page.on('request', (request) => {
						if (request.url().includes('/api/auth/cli-device/')) calls.push(request.url());
					});
					const { verification_uri, user_code } = flow.code;
					await page.goto(verification_uri + '?user_code=' + user_code);
					if (enabled) {
						await page.locator('[data-device-page-state="expired"]').waitFor();
						expect(await page.locator('body').innerText()).not.toContain('Fixture CLI');
						await page.getByRole('link', { name: 'Enter a different code' }).click();
					}
					const input = page.locator('#device-code-entry');
					expect(await input.inputValue()).toBe('');
					expect(await page.locator('[data-device-page-state="cli-review"]').count()).toBe(0);
					expect(calls).toEqual([]);
					expect(await flow.read()).toEqual(before);
					await page.goto(verification_uri);
					await input.fill(user_code);
					await page.getByRole('button', { name: 'Continue' }).click();
					await page.getByRole('button', { name: 'Switch to Owner organization' }).click();
					const review = await page.locator('[data-device-page-state="cli-review"]').innerText();
					expect(page.url()).toBe(verification_uri);
					expect(review).toContain('Only approve if you just ran codex-router central login');
					expect(review).toContain('Never enter or approve a code someone else sent you.');
					expect(review).toContain('Owner organization');
					expect(review).toContain(user_code);
					expect(review).toContain(
						new Date(fixture.io.now()).toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
					);
					expect(review).toContain('Fixture CLI');
					expect(review).toContain(before?.requestIp ?? 'Not reported');
					const approval = (): ReturnType<typeof page.waitForResponse> =>
						page.waitForResponse((response) => response.url().endsWith('/cli-device/approve'));
					const first = approval();
					await page.locator('#cli-device-approve').click();
					const refusal = await first;
					expect(refusal.status()).toBe(403);
					expect(await refusal.json()).toMatchObject({
						error: 'access_denied',
						reason: { kind: 'secondFactorRequired', withinSeconds: 900 },
					});
					await page.locator('[data-device-page-state="confirm-again"] #step-up').waitFor();
					if (await page.locator('#step-up-passkey').count())
						await page.getByRole('button', { name: 'Use 6-digit code' }).click();
					const retry = approval();
					await page
						.locator('#step-up-app input[name="code"]')
						.fill(await harness.totpAuthenticator.currentCode(ownerEmail));
					expect((await retry).status()).toBe(200);
					await page.getByText('CLI sign-in approved').waitFor();
				} finally {
					await browser.close();
				}
			});
			await checkIssuedCredentials(fixture, flow);
		} finally {
			await harness.close();
		}
	},
);

it('withholds request metadata from a signed-in non-member and refuses both decisions without changing the code', async () => {
	const fixture = await setupFleetCli();
	const { harness, target } = fixture;
	try {
		const flow = await device(fixture);
		const pending = await flow.read();
		expect(pending?.status).toBe('pending');
		expect(pending?.requestUserAgent).toBe('Fixture CLI');

		// An invitation permits social sign-in. It grants no membership until accepted.
		const email = 'invited@example.invalid';
		await inviteLocalPerson({ auth: harness.auth, database: harness.database, email });
		const userId = await signInPeopleBrowser({ harness, email });
		const memberships = await harness.database
			.select({ organizationId: member.organizationId })
			.from(member)
			.where(eq(member.userId, userId));
		expect(memberships).toEqual([]);

		const lookup = await flow.decide('lookup');
		expect(lookup.status).toBe(200);
		expect(await lookup.json()).toStrictEqual({
			kind: 'wrong-organization',
			userCode: flow.code.user_code.replace('-', ''),
			targetOrganizationId: target.organizationId,
			targetOrganizationName: 'another organization',
			canSwitch: false,
		});
		async function expectRefusal(action: 'approve' | 'deny'): Promise<void> {
			const response = await flow.decide(action);
			expect(response.status).toBe(403);
			expect(await response.json()).toStrictEqual({
				error: 'access_denied',
				reason: { kind: 'notMember' },
			});
			expect((await flow.read())?.status).toBe('pending');
		}
		await expectRefusal('approve');
		await expectRefusal('deny');
	} finally {
		await harness.close();
	}
});

async function neverEnrolledDevice(fixture: FleetFixture): Promise<DeviceFlow> {
	const { harness } = fixture;
	const email = 'member@example.invalid';
	// Invitation acceptance requires a second factor. Seed only the membership so the
	// native, verified social session has never completed enrollment.
	await inviteLocalPerson({ auth: harness.auth, database: harness.database, email });
	const userId = await signInPeopleBrowser({ harness, email });
	await harness.database.insert(member).values({
		id: fixture.io.nextId(),
		userId,
		organizationId: fixture.target.organizationId,
		role: 'member',
		createdAt: new Date(initialTime),
	});
	expect(
		(await peoplePost(harness, 'set-active', { organizationId: fixture.target.organizationId }))
			.status,
	).toBe(200);
	const flow = await device(fixture);
	const refusal = await flow.decide('approve');
	expect(refusal.status).toBe(403);
	expect(await refusal.json()).toMatchObject({
		error: 'access_denied',
		reason: { kind: 'secondFactorNotEnrolled' },
	});

	return flow;
}

it('allows denial but refuses approval by a verified member without a factor', async () => {
	const fixture = await setupFleetCli();
	try {
		const flow = await neverEnrolledDevice(fixture);
		expect(await (await flow.decide('lookup')).json()).toMatchObject({
			kind: 'review',
			enrollment: 'never-enrolled',
			recentSecondFactor: false,
		});
		expect(await (await flow.decide('deny')).json()).toEqual({ kind: 'denied' });
		await expectPollError(await flow.poll(), 'access_denied');
	} finally {
		await fixture.harness.close();
	}
});

it.each([false, true])(
	'keeps CLI review out of GET and requires a fresh factor after switching back (machine login %s)',
	async (enabled) => {
		const fixture = await setupFleetCli(enabled ? machineLogin : undefined);
		const { harness, target } = fixture;
		try {
			const other = await peoplePost(harness, 'create', {
				name: 'Second organization',
				slug: 'second',
			});
			const organizationId = z.object({ id: z.uuidv7() }).parse(await other.json()).id;
			expect((await peoplePost(harness, 'set-active', { organizationId })).status).toBe(200);
			await fixture.setTime(initialTime + 930000);
			const flow = await device(fixture);
			const before = await flow.read();
			const page = await harness.auth('/device?user_code=' + flow.code.user_code);
			expect(page.status).toBe(200);
			const html = await page.text();
			expect(html).not.toContain('cli-review');
			expect(html).not.toContain('Fixture CLI');
			expect(html).toContain(
				enabled ? '&quot;refusal&quot;:&quot;expired&quot;' : '&quot;kind&quot;:&quot;enter&quot;',
			);
			expect(await flow.read()).toEqual(before);
			expect(await (await flow.decide('lookup')).json()).toMatchObject({
				kind: 'wrong-organization',
				canSwitch: true,
				targetOrganizationId: target.organizationId,
				targetOrganizationName: 'Owner organization',
			});
			expect((await flow.decide('approve')).status).toBe(403);
			expect(
				(await peoplePost(harness, 'set-active', { organizationId: target.organizationId })).status,
			).toBe(200);
			expect(await (await flow.decide('lookup')).json()).toMatchObject({
				kind: 'review',
				enrollment: 'enrolled',
				recentSecondFactor: false,
				requestUserAgent: 'Fixture CLI',
			});
			const refusal = await flow.decide('approve');
			expect(refusal.status).toBe(403);
			expect(await refusal.json()).toMatchObject({
				error: 'access_denied',
				reason: { kind: 'secondFactorRequired', withinSeconds: 900 },
			});
			expect(await flow.read()).toEqual(before);
			await harness.totpAuthenticator.ensureConfirmed(ownerEmail, harness.auth);
			expect((await flow.decide('approve')).status).toBe(200);
			await checkIssuedCredentials(fixture, flow);
		} finally {
			await harness.close();
		}
	},
);

it('refuses a never-enrolled member at approval and offers Security in Chromium', async () => {
	const fixture = await setupFleetCli();
	try {
		const flow = await neverEnrolledDevice(fixture);
		await runProofBrowserScenario(async (signal) => {
			const browser = await openDeviceBrowser(fixture, signal);
			try {
				const { page } = browser;
				await page.goto(flow.code.verification_uri);
				await page.locator('#device-code-entry').fill(flow.code.user_code);
				await page.getByRole('button', { name: 'Continue' }).click();
				expect(await page.locator('#cli-device-approve').isDisabled()).toBe(true);
				expect(
					await page.getByRole('link', { name: 'Open Account Security' }).getAttribute('href'),
				).toBe('/me');
				await page.locator('#cli-device-deny').click();
				await page.getByText('CLI sign-in denied').waitFor();
			} finally {
				await browser.close();
			}
		});
		await expectPollError(await flow.poll(), 'access_denied');
	} finally {
		await fixture.harness.close();
	}
});

it('rejects ambiguous polls and browser credentials before recording a poll, and fails closed for a disabled client', async () => {
	const fixture = await setupFleetCli();
	const { harness, target } = fixture;
	try {
		const flow = await device(fixture);
		const body = {
			grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
			client_id: target.ownerFleetCliClientId,
			device_code: flow.code.device_code,
			resource: target.centralAdminAudience,
		};
		const duplicate = new URLSearchParams(body);
		duplicate.append('client_id', body.client_id);
		const proof = await flow.proof();
		const url = harness.issuer + '/api/auth/oauth2/token';
		const send = (
			form: URLSearchParams,
			headers: Record<string, string> = {},
			query = '',
		): Promise<Response> =>
			fetch(url + query, { method: 'POST', body: form, headers: { dpop: proof, ...headers } });
		const failures = await Promise.all([
			send(duplicate),
			send(new URLSearchParams({ ...body, grant_type: body.grant_type + ' ' })),
			send(new URLSearchParams({ ...body, resource: 'https://central.example.invalid/other' })),
			send(new URLSearchParams(body), { authorization: 'Bearer unexpected' }),
			send(new URLSearchParams(body), { cookie: 'session=unexpected' }),
			send(new URLSearchParams(body), {}, '?extra=1'),
		]);
		await Promise.all(failures.map((answer) => expectPollError(answer, 'invalid_request')));
		await expectPollError(
			await send(new URLSearchParams(body), { dpop: proof + ',' + proof }),
			'invalid_dpop_proof',
		);
		expect((await flow.read())?.lastPolledAt).toBeNull();
		await expectPollError(await flow.poll(proof), 'authorization_pending');
		await harness.database
			.update(oauthClient)
			.set({ disabled: true })
			.where(eq(oauthClient.clientId, target.ownerFleetCliClientId));
		await expectPollError(await start(fixture), 'invalid_client');
	} finally {
		await harness.close();
	}
});

it('requires a same-origin cookie session for each browser action and keeps manual machine codes on the machine path', async () => {
	const fixture = await setupFleetCli(machineLogin);
	const { harness, target } = fixture;
	try {
		const flow = await device(fixture);
		const attempts = ['lookup', 'approve', 'deny'].flatMap((action) =>
			['wrong-origin', 'authorization', 'signed-out'].map(async (scenario) => {
				const url = harness.issuer + '/api/auth/cli-device/' + action;
				const answer = await fetch(url, {
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						origin:
							scenario === 'wrong-origin'
								? otherOrigin(harness.issuer)
								: new URL(harness.issuer).origin,
						...(scenario === 'signed-out' ? {} : { cookie: harness.cookie() }),
						...(scenario === 'authorization' ? { authorization: 'Bearer unexpected' } : {}),
					},
					body: JSON.stringify({ userCode: flow.code.user_code }),
				});
				await answer.arrayBuffer();
				return {
					action,
					scenario,
					status: answer.status,
					cache: answer.headers.get('cache-control'),
				};
			}),
		);
		for (const result of await Promise.all(attempts)) {
			expect(result.status, result.action + ' ' + result.scenario).toBe(
				result.scenario === 'signed-out' ? 401 : 403,
			);
			expect(result.cache, result.action + ' ' + result.scenario).toBe('no-store');
		}
		expect((await flow.read())?.status).toBe('pending');
		const machine = await fetch(harness.issuer + '/api/auth/device/code', {
			method: 'POST',
			body: new URLSearchParams({
				client_id: machineLogin.routerClientId,
				machine_id: fixture.io.nextId(),
				organization_id: target.organizationId,
				machine_label: 'Fixture machine',
			}),
		});
		expect(machine.status).toBe(200);
		const { user_code } = z.object({ user_code: z.string() }).parse(await machine.json());
		const lookup = await harness.auth('/api/auth/cli-device/lookup', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ userCode: user_code }),
		});
		expect(await lookup.json()).toEqual({ kind: 'machine-device', userCode: user_code });
	} finally {
		await harness.close();
	}
});
