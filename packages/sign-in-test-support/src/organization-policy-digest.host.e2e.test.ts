import {
	createOrganizationPolicyDigestOperations,
	fleetPermissionPolicyDigest,
	organization,
	organizationAuthorizationRevisions as fence,
} from '@agent-collaboration/sign-in-core';
import {
	createProviderRequestState,
	createSignInProvider,
} from '@agent-collaboration/sign-in-core/better-auth';
import { eq, ne } from 'drizzle-orm';
import { decodeJwt } from 'jose';
import type { WorkerOptions } from 'miniflare';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	controlledSignInClock,
	controlledSignInIds,
} from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { mintedToken, mintWebToken } from '#sign-in-test-support/test-fixtures/direct-person-link';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import {
	ensureLocalOwnerOrganization,
	inviteLocalPerson,
} from '#sign-in-test-support/test-fixtures/local-owner-organization';
import {
	peoplePost,
	signInConfirmedPeopleBrowser,
} from '#sign-in-test-support/test-fixtures/people-browser-login';

useControlledSignInClock();
type Harness = Awaited<ReturnType<typeof startLocalAuthHarness>>;
type Operations = ReturnType<typeof createOrganizationPolicyDigestOperations>;

// A direct Miniflare RPC blocks the Node event loop that answers Central requests.
// Enter workerd asynchronously for the push, using the harness's private caller slot.
const operatorCaller = {
	config: {
		name: 'policy-digest-caller',
		compatibilityDate: '2026-08-15',
		manifest: {
			mainModule: 'caller.mjs',
			modules: {
				'caller.mjs': {
					type: 'esm',
					contents:
						'export default { async fetch(request, env) { return Response.json(await env.SIGN_IN.advanceOrganizationPolicyDigest()); } };',
				},
			},
		},
		env: { SIGN_IN: { type: 'worker', worker: 'sign-in', exportName: 'AgentClientManagement' } },
	},
} satisfies WorkerOptions;

const ids = z.array(z.uuidv7());
const digestResult = z.strictObject({
	targetPolicyDigest: z.string(),
	settingUpOrganizationIds: ids,
	missingFenceOrganizationIds: ids,
	orphanActiveFenceOrganizationIds: ids,
});
const advancement = digestResult.extend({
	advancedOrganizationIds: ids,
	drainedOrganizationIds: ids,
	stillPendingOrganizationIds: ids,
	failed: z.array(z.strictObject({ organizationId: z.uuidv7(), reason: z.string() })),
});
const completeness = digestResult.extend({
	totalActiveOrganizations: z.int(),
	totalReadyOrganizations: z.int(),
	matchingAndAcknowledged: z.int(),
	mismatchedDigestOrganizationIds: ids,
	unacknowledgedReadyOrganizationIds: ids,
});

async function hostOperations(harness: Harness): Promise<Operations> {
	if (harness.signInHost === 'cloudflare') {
		const bindings = await harness.miniflare.getBindings<{ readonly SIGN_IN: Operations }>(
			'gateway-one',
		);
		return bindings.SIGN_IN;
	}
	const configuration = harness.providerConfiguration;
	if (!configuration) throw new Error('Node provider configuration unavailable');
	return createOrganizationPolicyDigestOperations({
		...configuration,
		openDatabase: () => harness.database,
		native: () =>
			createSignInProvider({
				...configuration,
				authority: { kind: 'public' },
				requestState: createProviderRequestState(),
			}).api,
	});
}

async function advanceThroughWorker(harness: Harness): Promise<unknown> {
	const caller = await harness.miniflare.getWorker(operatorCaller.config.name);
	const response = await caller.fetch(harness.issuer);
	expect(response.status).toBe(200);
	return response.json();
}

async function expectNoPublicOperatorRoutes(harness: Harness): Promise<void> {
	const paths = [
		'/advanceOrganizationPolicyDigest',
		'/api/auth/advanceOrganizationPolicyDigest',
		'/api/auth/advance-organization-policy-digest',
		'/rpc/advanceOrganizationPolicyDigest',
		'/verifyOrganizationPolicyDigestCompleteness',
		'/api/auth/verify-organization-policy-digest-completeness',
	];
	const statuses = await Promise.all(
		paths.map(async (path) => {
			const response = await harness.auth(path, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{}',
			});
			return response.status;
		}),
	);
	expect(statuses).toEqual([404, 404, 404, 404, 404, 404]);
}

async function seedOldPolicy(harness: Harness, organizationId: string): Promise<void> {
	const db = harness.database;
	const now = controlledSignInClock.now();
	const old = {
		// The 13-grant policy immediately before organization:repairWork.
		permissionPolicyDigest: '400908eedfbfa65a63633f953eb4fea781cd3be8e20080ce2be61b44a20e9839',
		revision: 1,
		acknowledgedRevision: 1,
		acknowledgedAt: now,
	};
	await db.update(fence).set(old).where(eq(fence.id, organizationId));
	// Include the terminal rows in the inventory so only the state guard protects them.
	const terminal = (['stopped', 'deleted'] as const).map((state) => ({
		id: controlledSignInIds.nextId(),
		state,
	}));
	await db.insert(organization).values(
		terminal.map(({ id }) => ({
			id,
			name: id,
			slug: id,
			createdAt: new Date(now),
			fleetState: 'ready',
		})),
	);
	await db.insert(fence).values(
		terminal.map((row) => ({
			...row,
			...old,
			nextAttemptAt: now,
			createdAt: now,
			updatedAt: now,
		})),
	);
}

it('restores authenticated web issuance only after advancing the active policy and delivering revision two', async () => {
	const harness = await startLocalAuthHarness({
		turnstileSecret: 'published-test',
		...(process.env.SIGN_IN_TEST_HOST === 'node' ? {} : { signInKeysCaller: operatorCaller }),
	});
	try {
		harness.centralProvisioning.replyWith('provisioned');
		const operations = await hostOperations(harness);
		const ownerId = await signInConfirmedPeopleBrowser({ harness, email: 'owner@example.invalid' });
		const organizationId = await ensureLocalOwnerOrganization(harness);
		const ownerCookie = harness.cookie();
		const mint = (cookie: string): ReturnType<typeof mintWebToken> =>
			mintWebToken({ issuer: harness.issuer, organizationId, cookie });
		// Establish that both sessions can mint before isolating the mismatch.
		expect((await mint(ownerCookie)).status).toBe(200);
		const email = 'member@example.invalid';
		const invitationId = await inviteLocalPerson({
			auth: harness.auth,
			database: harness.database,
			email,
		});
		const memberId = await signInConfirmedPeopleBrowser({ harness, email });
		expect((await peoplePost(harness, 'accept-invitation', { invitationId })).status).toBe(200);
		const memberCookie = harness.cookie();
		expect((await mint(memberCookie)).status).toBe(200);
		await harness.settleDeferredWork();
		await seedOldPolicy(harness, organizationId);
		const terminalRows = async (): Promise<(typeof fence.$inferSelect)[]> =>
			harness.database.select().from(fence).where(ne(fence.id, organizationId)).orderBy(fence.id);
		const before = await terminalRows();
		expect(before).toHaveLength(2);
		if (harness.signInHost === 'cloudflare') await expectNoPublicOperatorRoutes(harness);
		for (const refused of [await mint(ownerCookie), await mint(memberCookie)]) {
			expect(refused.status).toBe(503);
			expect(refused.body).toEqual({ error: 'authorization-unavailable' });
		}
		const pushes = harness.centralProvisioning.pushes;
		const start = pushes.length;
		const complete = {
			targetPolicyDigest: fleetPermissionPolicyDigest,
			totalActiveOrganizations: 1,
			totalReadyOrganizations: 1,
			matchingAndAcknowledged: 1,
			settingUpOrganizationIds: [],
			missingFenceOrganizationIds: [],
			orphanActiveFenceOrganizationIds: [],
			mismatchedDigestOrganizationIds: [],
			unacknowledgedReadyOrganizationIds: [],
		};
		expect(
			completeness.parse(await operations.verifyOrganizationPolicyDigestCompleteness()),
		).toEqual({
			...complete,
			matchingAndAcknowledged: 0,
			mismatchedDigestOrganizationIds: [organizationId],
		});
		expect(pushes).toHaveLength(start);
		const unchanged = {
			targetPolicyDigest: fleetPermissionPolicyDigest,
			advancedOrganizationIds: [],
			drainedOrganizationIds: [],
			settingUpOrganizationIds: [],
			missingFenceOrganizationIds: [],
			orphanActiveFenceOrganizationIds: [],
			stillPendingOrganizationIds: [],
			failed: [],
		};
		const first =
			harness.signInHost === 'cloudflare'
				? await advanceThroughWorker(harness)
				: await operations.advanceOrganizationPolicyDigest();
		expect(advancement.parse(first)).toEqual({
			...unchanged,
			advancedOrganizationIds: [organizationId],
			drainedOrganizationIds: [organizationId],
		});
		expect(pushes.slice(start)).toEqual([
			{
				kind: 'organization',
				organizationId,
				revision: 2,
				state: 'active',
				permissionPolicyDigest: fleetPermissionPolicyDigest,
			},
		]);
		expect(await terminalRows()).toEqual(before);
		expect(advancement.parse(await operations.advanceOrganizationPolicyDigest())).toEqual(
			unchanged,
		);
		expect(
			completeness.parse(await operations.verifyOrganizationPolicyDigestCompleteness()),
		).toEqual(complete);
		expect(pushes).toHaveLength(start + 1);
		expect(await terminalRows()).toEqual(before);
		expect(
			await harness.database.select().from(fence).where(eq(fence.id, organizationId)),
		).toMatchObject([
			{ revision: 2, acknowledgedRevision: 2, permissionPolicyDigest: fleetPermissionPolicyDigest },
		]);
		const advancedPolicy = {
			organization_id: organizationId,
			organization_revision: 2,
			permission_policy_digest: fleetPermissionPolicyDigest,
		};
		const restored = await mint(ownerCookie);
		expect(restored.status).toBe(200);
		const ownerClaims = decodeJwt(mintedToken(restored).token);
		expect(ownerClaims).toMatchObject({ ...advancedPolicy, sub: ownerId });
		expect(ownerClaims.permissions).toContain('organization:repairWork');
		const memberToken = await mint(memberCookie);
		expect(memberToken.status).toBe(200);
		expect(decodeJwt(mintedToken(memberToken).token)).toMatchObject({
			...advancedPolicy,
			sub: memberId,
			permissions: [],
		});
	} finally {
		await harness.close();
	}
});

it('advances 105 setting-up organizations in one operator call and leaves the next call idle', async () => {
	const harness = await startLocalAuthHarness();
	try {
		const now = controlledSignInClock.now();
		// Keep fixture inserts below D1's parameter limit too.
		const groups = Array.from({ length: 15 }, () =>
			Array.from({ length: 7 }, () => controlledSignInIds.nextId()),
		);
		const organizationIds = groups.flat().toSorted();
		await Promise.all(
			groups.map(async (group) => {
				await harness.database.insert(organization).values(
					group.map((id) => ({
						id,
						name: id,
						slug: id,
						createdAt: new Date(now),
						fleetState: 'settingUp',
					})),
				);
				await harness.database.insert(fence).values(
					group.map((id): typeof fence.$inferInsert => ({
						id,
						state: 'active',
						revision: 1,
						acknowledgedRevision: 1,
						permissionPolicyDigest: 'a'.repeat(64),
						nextAttemptAt: now,
						createdAt: now,
						updatedAt: now,
					})),
				);
			}),
		);
		const operations = await hostOperations(harness);
		const idle = {
			targetPolicyDigest: fleetPermissionPolicyDigest,
			advancedOrganizationIds: [],
			drainedOrganizationIds: [],
			settingUpOrganizationIds: organizationIds,
			missingFenceOrganizationIds: [],
			orphanActiveFenceOrganizationIds: [],
			stillPendingOrganizationIds: [],
			failed: [],
		};
		expect(advancement.parse(await operations.advanceOrganizationPolicyDigest())).toEqual({
			...idle,
			advancedOrganizationIds: organizationIds,
		});
		expect(
			completeness.parse(await operations.verifyOrganizationPolicyDigestCompleteness()),
		).toEqual({
			targetPolicyDigest: fleetPermissionPolicyDigest,
			totalActiveOrganizations: 105,
			totalReadyOrganizations: 0,
			matchingAndAcknowledged: 0,
			settingUpOrganizationIds: organizationIds,
			missingFenceOrganizationIds: [],
			orphanActiveFenceOrganizationIds: [],
			mismatchedDigestOrganizationIds: [],
			unacknowledgedReadyOrganizationIds: [],
		});
		expect(advancement.parse(await operations.advanceOrganizationPolicyDigest())).toEqual(idle);
		expect(
			await harness.database
				.select({
					id: fence.id,
					revision: fence.revision,
					acknowledgedRevision: fence.acknowledgedRevision,
				})
				.from(fence)
				.orderBy(fence.id),
		).toEqual(organizationIds.map((id) => ({ id, revision: 2, acknowledgedRevision: 1 })));
		expect(harness.centralProvisioning.pushes).toEqual([]);
	} finally {
		await harness.close();
	}
});
