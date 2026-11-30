import {
	stagingVerificationOwnerSessionPath,
	uuid7Schema,
} from '@agent-collaboration/sign-in-core';
import {
	decideDeviceLoginSchema,
	stagingVerificationOwnerSessionSchema,
} from '@agent-collaboration/sign-in-core/better-auth';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import {
	mintedToken,
	mintWebToken,
	sendExactly,
	type MintAnswer,
} from '#sign-in-test-support/test-fixtures/direct-person-link';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';

useControlledSignInClock();

/*
 * The Tier-1 staging verification entry on the real host (workerd or Node, by SIGN_IN_TEST_HOST):
 * a bearer-secret caller with no browser gets the owner a real native session, and that cookie
 * then passes the real organization creation step-up, the real web person-link mint and the real
 * machine approval, against the stand-in central that provisions and decides.
 */

const stagingSecret = 'staging-verification-secret-'.repeat(2);
const routerClientId = uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000c1');
const machineId = '019a3dce-2000-7000-8000-0000000000c2';
const enrollmentId = '019a3dce-2000-7000-8000-0000000000c3';
const workspaceId = '019a3dce-2000-7000-8000-0000000000c4';
const deviceStartSchema = z.object({ device_code: z.string(), user_code: z.string() });

/** The cookie pairs a client sends back from an answer's Set-Cookie lines. */
function cookieFrom(answer: MintAnswer): string {
	return answer.headers
		.getSetCookie()
		.map((line) => line.split(';')[0])
		.join('; ');
}

it('issues a session whose cookie creates the organization, mints a web token and approves a machine', async (): Promise<void> => {
	// Arrange: the entry offered, and a central that provisions and approves.
	const approvals: z.infer<typeof decideDeviceLoginSchema>[] = [];
	const harness = await startLocalAuthHarness({
		turnstileSecret: 'published-test',
		stagingVerificationSecret: stagingSecret,
		machineLogin: { routerClientId, machineAudience: 'https://central.example.invalid/machine' },
		async machineDecisions(request): Promise<Response> {
			const approval = decideDeviceLoginSchema.parse(await request.json());
			approvals.push(approval);
			return Response.json({
				result: 'approved',
				enrollmentId,
				label: approval.label,
				allowedWorkspaces: approval.allowedWorkspaces,
			});
		},
	});
	try {
		harness.centralProvisioning.replyWith('provisioned');
		harness.centralProvisioning.replyToPushesWith('acknowledge');
		const issueSession = (): Promise<MintAnswer> =>
			sendExactly({
				url: new URL(stagingVerificationOwnerSessionPath, harness.issuer),
				method: 'POST',
				headers: { authorization: `Bearer ${stagingSecret}`, 'content-type': 'application/json' },
				body: '{}',
			});
		const send = (props: {
			readonly method: 'GET' | 'POST';
			readonly path: string;
			readonly cookie: string;
			readonly body?: unknown;
		}): Promise<MintAnswer> =>
			sendExactly({
				url: new URL(props.path, harness.issuer),
				method: props.method,
				headers: {
					cookie: props.cookie,
					...(props.method === 'POST'
						? { origin: harness.issuer, 'content-type': 'application/json' }
						: {}),
				},
				body: props.body === undefined ? null : JSON.stringify(props.body),
			});

		// Act 1: the entry, then the real organization creation with its cookie.
		const first = await issueSession();
		const created = await send({
			method: 'POST',
			path: '/api/auth/organization/create',
			cookie: cookieFrom(first),
			body: { name: 'Staging Verification', slug: 'staging-verification' },
		});
		await harness.settleDeferredWork();
		const again = await issueSession();
		const cookie = cookieFrom(again);

		// Assert 1: no organization at first; the created one is the next session's active one.
		expect(first.status).toBe(200);
		expect(stagingVerificationOwnerSessionSchema.parse(first.body).organizationId).toBeNull();
		expect(created.status).toBe(200);
		const organizationId = z.object({ id: z.uuidv7() }).parse(created.body).id;
		expect(stagingVerificationOwnerSessionSchema.parse(again.body).organizationId).toBe(
			organizationId,
		);

		// Act 2: the web person-link mint, exactly as the admin page's island sends it.
		const minted = await mintWebToken({ issuer: harness.issuer, organizationId, cookie });

		// Assert 2: a 60 s web token for that organization, carrying the entry's confirmation.
		const token = mintedToken(minted);
		const claims = z
			.object({
				organization_id: z.string(),
				second_factor_method: z.literal('app'),
				second_factor_at: z.number(),
			})
			.parse(JSON.parse(Buffer.from(token.token.split('.')[1] ?? '', 'base64url').toString()));
		expect(claims.organization_id).toBe(organizationId);
		expect(claims.second_factor_at).toBe(Math.floor(controlledSignInClock.now() / 1000));

		// Act 3: a Mac asks to log in; the cookie reviews and approves it on the real routes.
		const started = await harness.auth('/api/auth/device/code', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: '' },
			body: new URLSearchParams({
				client_id: routerClientId,
				machine_id: machineId,
				machine_label: 'Staging Mac',
				organization_id: organizationId,
			}),
		});
		const code = deviceStartSchema.parse(await started.json());
		const review = await send({
			method: 'GET',
			path: `/device?user_code=${encodeURIComponent(code.user_code)}`,
			cookie,
		});
		const approval = await send({
			method: 'POST',
			path: '/api/auth/machine-login/approve',
			cookie,
			body: { userCode: code.user_code, allowedWorkspaces: [workspaceId] },
		});

		// Assert 3: approved by central, which was told the owner and the entry's fresh factor.
		expect(started.status).toBe(200);
		expect(review.status).toBe(200);
		expect(approval.status).toBe(200);
		expect(approval.body).toEqual({
			enrollmentId,
			label: 'Staging Mac',
			allowedWorkspaces: [workspaceId],
		});
		expect(approvals).toHaveLength(1);
		expect(approvals[0]).toMatchObject({
			organizationId,
			approver: stagingVerificationOwnerSessionSchema.parse(again.body).userId,
			machineId,
			approverSecondFactorAt: Math.floor(controlledSignInClock.now() / 1000),
		});
	} finally {
		await harness.close();
	}
});

it('is an ordinary unoffered route on a host without the staging secret', async (): Promise<void> => {
	const harness = await startLocalAuthHarness({ turnstileSecret: 'published-test' });
	try {
		const answer = await sendExactly({
			url: new URL(stagingVerificationOwnerSessionPath, harness.issuer),
			method: 'POST',
			headers: { authorization: `Bearer ${stagingSecret}`, 'content-type': 'application/json' },
			body: '{}',
		});
		expect(answer.status).toBe(404);
		expect(answer.body).toEqual({ error: 'not-found' });
		expect(answer.headers.getSetCookie()).toEqual([]);
	} finally {
		await harness.close();
	}
});

it.runIf(process.env.SIGN_IN_TEST_HOST !== 'node')(
	'leaves the entry unoffered when the Worker binding is not text, and serves every other request',
	async (): Promise<void> => {
		// Arrange: the entry enabled, but STAGING_VERIFICATION_SECRET bound as JSON.
		const harness = await startLocalAuthHarness({
			turnstileSecret: 'published-test',
			stagingVerificationSecret: { kind: 'non-text', value: 12_345 },
		});
		try {
			// Act
			const entry = await sendExactly({
				url: new URL(stagingVerificationOwnerSessionPath, harness.issuer),
				method: 'POST',
				headers: { authorization: `Bearer ${stagingSecret}`, 'content-type': 'application/json' },
				body: '{}',
			});
			const keys = await harness.auth('/api/auth/jwks');
			const signInPage = await harness.auth('/sign-in');

			// Assert: the entry is the generic 404; the Worker's other routes answer as usual.
			expect(entry.status).toBe(404);
			expect(entry.body).toEqual({ error: 'not-found' });
			expect(keys.status).toBe(200);
			expect(z.object({ keys: z.array(z.unknown()).min(1) }).parse(await keys.json())).toBeTruthy();
			expect(signInPage.status).toBe(200);
		} finally {
			await harness.close();
		}
	},
);
