import { epochMillisecondsSchema, signInSchema } from '@agent-collaboration/sign-in-core';
import { formatShortId } from '@agent-collaboration/switchboard-auth-ui';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { useCentralProcessTeardown } from '#sign-in-test-support/test-fixtures/b2e/central-control-process';
import type { JointFixture } from '#sign-in-test-support/test-fixtures/b2e/joint-fixture';
import {
	jointSelected,
	startSelectedJoint,
} from '#sign-in-test-support/test-fixtures/b2e/joint-selection';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { startOrganizationAdminBrowser } from '#sign-in-test-support/test-fixtures/organization-admin-page-driver';
import { signInConfirmedPeopleBrowser } from '#sign-in-test-support/test-fixtures/people-browser-login';

useControlledSignInClock();
useCentralProcessTeardown();
type Harness = Awaited<ReturnType<typeof startLocalAuthHarness>>;
const ownerEmail = 'owner@example.invalid';

/** Central's own records and workspaces for one organization, read from its rows. */
const observedSchema = z.looseObject({
	records: z.array(
		z.looseObject({
			kind: z.string(),
			requestId: z.string(),
			targetId: z.string(),
			createdAtMillis: z.number(),
		}),
	),
	workspaces: z.array(z.strictObject({ workspaceId: z.string(), name: z.string() })),
});

interface OwnerAtCentral {
	readonly joint: JointFixture;
	readonly ownerId: string;
	readonly organizationId: string;
	readonly cookie: string;
	readonly observe: () => Promise<z.infer<typeof observedSchema>>;
}

/** The owner signs in, creates the organization (stamped at real central) and bootstraps. */
async function ownerAtCentral(): Promise<OwnerAtCentral> {
	const now = controlledSignInClock.now();
	const joint = await startSelectedJoint({
		authenticatorClock: { now: () => epochMillisecondsSchema.parse(now) },
	});
	try {
		const { harness } = joint;
		const ownerId = await signInConfirmedPeopleBrowser({ harness, email: ownerEmail });
		const organizationId = await ensureLocalOwnerOrganization({
			auth: harness.auth,
			database: harness.database,
		});
		const bootstrap = await harness.auth('/api/auth/owner/bootstrap', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{}',
		});
		expect(bootstrap.status).toBe(200);
		// The organization's and owner's floors reach central through the after-response drain.
		await harness.settleDeferredWork();
		return {
			joint,
			ownerId,
			organizationId,
			cookie: harness.cookie(),
			observe: async () => observedSchema.parse(await joint.observe(organizationId)),
		};
	} catch (error) {
		await joint.close();
		throw error;
	}
}

const uuidV7Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const operationOf = z.object({
	operationId: z.string().optional(),
	workspaceId: z.string().optional(),
});

// The delivered island in real Chromium against real central (B2e): it mints a web token at
// sign-in and dials central's /ws/web directly for each person link. The
// line format for origins central cannot be made to produce here (automatic, machine allowance)
// and a `nameInUse` whose lookup finds another name are proven by the island's unit tests.
describe.runIf(jointSelected)('organization admin page against real central', () => {
	it("renders central's own change records with their origins: the stamp by sign-in, the create by the owner under workspace:create; every link is minted at sign-in and opened on central's /ws/web from the page's Origin", async (): Promise<void> => {
		// Arrange
		const owner = await ownerAtCentral();
		const browser = await startOrganizationAdminBrowser({
			harness: owner.joint.harness,
			cookie: owner.cookie,
		});
		try {
			const passagesBefore = owner.joint.publicLink.passages.length;
			const page = await browser.openPage();
			expect(await page.submitCreate({ name: 'research' })).toBe('Workspace created.');
			// Act: the reloaded page's lines.
			const lines = await page.changeRecordLines();
			// Assert: exactly central's records, each on its line.
			const observed = await owner.observe();
			const line = (kind: string): string => {
				const record = observed.records.find((candidate) => candidate.kind === kind);
				if (record === undefined) throw new Error(`Central recorded no ${kind}`);
				return `${new Date(record.createdAtMillis).toISOString()} ${kind} ${record.targetId}`;
			};
			expect(lines).toHaveLength(observed.records.length);
			expect(lines).toContain(`${line('organizationProvisioned')} by sign-in`);
			expect(lines).toContain(`${line('workspaceCreated')} by ${owner.ownerId} (workspace:create)`);
			const researchWorkspace = observed.workspaces.find((entry) => entry.name === 'research');
			if (researchWorkspace === undefined)
				throw new Error('Central recorded no research workspace');
			expect(await page.workspaceLines()).toEqual([
				`research (active)${formatShortId(researchWorkspace.workspaceId)}`,
			]);
			// The browser's own path: a same-origin POST to the web mint, then central's /ws/web with
			// the two subprotocol entries and the issuer's Origin, through nothing of sign-in's.
			const centralWeb = `${owner.joint.publicLink.webSocketOrigin}/v1/organizations/${owner.organizationId}/ws/web`;
			expect(page.links()).toBeGreaterThan(0);
			expect(new Set(page.linkUrls)).toEqual(new Set([centralWeb]));
			expect(page.mints.map(({ status }) => status)).toEqual(page.linkUrls.map(() => 200));
			const passages = owner.joint.publicLink.passages.slice(passagesBefore);
			expect(passages).toHaveLength(page.links());
			for (const passage of passages)
				expect(passage).toMatchObject({
					route: 'web',
					origins: [new URL(owner.joint.harness.issuer).origin],
					subprotocols: ['switchboard.v1', 'bearer.<token>'],
					status: 101,
					bearerClaims: { token_profile: 'person-ws-web', sub: owner.ownerId },
				});
		} finally {
			await browser.close();
			await owner.joint.close();
		}
	});

	it('the served page reports a create; a duplicate name on a new page shows the nameInUse words after one lookup of its own operation, and the next try applies under a fresh operation ID', async (): Promise<void> => {
		// Arrange
		const owner = await ownerAtCentral();
		const browser = await startOrganizationAdminBrowser({
			harness: owner.joint.harness,
			cookie: owner.cookie,
		});
		try {
			const first = await browser.openPage();
			const second = await browser.openPage();
			const loadCalls = second.calls.length;
			// Act: the delivered island, its form and its person links.
			const created = await first.submitCreate({ name: 'research' });
			const duplicate = await second.submitCreate({ name: 'Research' });
			const retried = await second.submitCreate({ name: 'development' });
			// Assert: what the person reads.
			expect(created).toBe('Workspace created.');
			expect(first.reloads()).toBe(1);
			expect(duplicate).toBe('A workspace with that name already exists.');
			expect(retried).toBe('Workspace created.');
			// One lookup, at the refused operation's own ID; then a fresh operation ID.
			const sent = second.calls
				.slice(loadCalls)
				.filter(
					({ call }) =>
						call === 'createOrganizationWorkspace' || call === 'lookupOrganizationWorkspace',
				)
				.slice(0, 3)
				.map(({ call, body }) => ({ call, body: operationOf.parse(body) }));
			const [duplicateCreate, ownLookup, freshCreate] = sent;
			expect(sent.map(({ call }) => call)).toEqual([
				'createOrganizationWorkspace',
				'lookupOrganizationWorkspace',
				'createOrganizationWorkspace',
			]);
			expect(ownLookup?.body.workspaceId).toBe(duplicateCreate?.body.operationId);
			expect(freshCreate?.body.operationId).toMatch(uuidV7Pattern);
			expect(freshCreate?.body.operationId).not.toBe(duplicateCreate?.body.operationId);
			// Central holds exactly the two workspaces, each with its one workspaceCreated record.
			const observed = await owner.observe();
			expect(observed.workspaces.map(({ name }) => name).toSorted()).toEqual([
				'development',
				'research',
			]);
			expect(observed.records.filter(({ kind }) => kind === 'workspaceCreated')).toHaveLength(2);
		} finally {
			await browser.close();
			await owner.joint.close();
		}
	});

	it('without a session the page sends the browser to sign-in and no person link reaches central', async (): Promise<void> => {
		// Arrange
		const owner = await ownerAtCentral();
		const { harness, publicLink } = owner.joint;
		try {
			const linksBefore = publicLink.passages.length;
			// Act
			const pageWithoutSession = await harness.auth('/organization-admin', {
				headers: { cookie: '' },
				redirect: 'manual',
			});
			// Assert
			expect(pageWithoutSession.status).toBe(303);
			expect(new URL(pageWithoutSession.headers.get('location') ?? 'invalid:').pathname).toBe(
				'/sign-in',
			);
			expect(publicLink.passages.slice(linksBefore)).toEqual([]);
			expect((await owner.observe()).workspaces).toEqual([]);
		} finally {
			await owner.joint.close();
		}
	});
});

/** The owner signs in, creates the organization and runs the bootstrap; no central is needed. */
async function bootstrapped(): Promise<Harness> {
	const harness = await startLocalAuthHarness({ turnstileSecret: 'published-test' });
	try {
		await signInConfirmedPeopleBrowser({ harness, email: ownerEmail });
		await ensureLocalOwnerOrganization({ auth: harness.auth, database: harness.database });
		const bootstrap = await harness.auth('/api/auth/owner/bootstrap', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{}',
		});
		expect(bootstrap.status).toBe(200);
		return harness;
	} catch (error) {
		await harness.close();
		throw error;
	}
}

async function systemClients(harness: Harness): Promise<unknown> {
	const { oauthClient, oauthClientResource } = signInSchema;
	const clients = await harness.database
		.select({
			clientId: oauthClient.clientId,
			redirectUris: oauthClient.redirectUris,
			scopes: oauthClient.scopes,
			applicationType: oauthClient.applicationType,
			tokenEndpointAuthMethod: oauthClient.tokenEndpointAuthMethod,
			requirePKCE: oauthClient.requirePKCE,
			skipConsent: oauthClient.skipConsent,
			grantTypes: oauthClient.grantTypes,
		})
		.from(oauthClient);
	// The link row names the resource by its identifier.
	const links = await harness.database
		.select({ clientId: oauthClientResource.clientId, identifier: oauthClientResource.resourceId })
		.from(oauthClientResource);
	return {
		clients: clients.toSorted((left, right) => left.clientId.localeCompare(right.clientId)),
		links: links.toSorted((left, right) => left.clientId.localeCompare(right.clientId)),
	};
}

it('organization admin: the owner bootstrap creates the admin page and fleet CLI clients next to the unchanged management CLI client, keeps all three under concurrent repeats after creation, and fails closed on a different one', async () => {
	// Arrange: setup already ran the bootstrap once.
	const harness = await bootstrapped();
	const bootstrap = (): Promise<Response> =>
		harness.auth('/api/auth/owner/bootstrap', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{}',
		});
	try {
		const first = await systemClients(harness);
		// Act: a repeat, then two concurrent repeats; both clients already exist (not cold-creation racing).
		const repeated = await bootstrap();
		const concurrent = await Promise.all([bootstrap(), bootstrap()]);
		const afterRepeats = await systemClients(harness);
		await harness.database
			.update(signInSchema.oauthClient)
			.set({ redirectUris: JSON.stringify(['https://elsewhere.example.invalid/callback']) })
			.where(eq(signInSchema.oauthClient.clientId, 'admin-page-local'));
		const incompatible = await bootstrap();
		const incompatibleBody: unknown = await incompatible.json();
		const afterIncompatible = await systemClients(harness);
		// The fleet CLI client with a grant its profile does not name is refused too.
		await harness.database
			.update(signInSchema.oauthClient)
			.set({
				redirectUris: JSON.stringify([`${harness.issuer}/organization-admin/callback`]),
			})
			.where(eq(signInSchema.oauthClient.clientId, 'admin-page-local'));
		await harness.database
			.update(signInSchema.oauthClient)
			.set({
				grantTypes: JSON.stringify(['authorization_code', 'refresh_token', 'client_credentials']),
			})
			.where(eq(signInSchema.oauthClient.clientId, 'owner-fleet-cli-local'));
		const extraGrant = await bootstrap();
		const extraGrantBody: unknown = await extraGrant.json();
		// Assert: the CLI profile exactly as before B2, and the admin page's own profile.
		expect(first).toEqual({
			clients: [
				{
					clientId: 'admin-page-local',
					redirectUris: JSON.stringify([`${harness.issuer}/organization-admin/callback`]),
					scopes: JSON.stringify(['fleet:admin']),
					applicationType: 'native',
					tokenEndpointAuthMethod: 'none',
					requirePKCE: true,
					skipConsent: true,
					grantTypes: JSON.stringify(['authorization_code']),
				},
				{
					clientId: 'owner-cli-local',
					redirectUris: JSON.stringify(['http://127.0.0.1/callback']),
					scopes: JSON.stringify(['tool-portal:management']),
					applicationType: 'native',
					tokenEndpointAuthMethod: 'none',
					requirePKCE: true,
					skipConsent: true,
					grantTypes: JSON.stringify(['authorization_code']),
				},
				{
					clientId: 'owner-fleet-cli-local',
					redirectUris: JSON.stringify(['http://127.0.0.1/callback']),
					scopes: JSON.stringify(['fleet:admin', 'offline_access']),
					applicationType: 'native',
					tokenEndpointAuthMethod: 'none',
					requirePKCE: true,
					skipConsent: true,
					grantTypes: JSON.stringify(['authorization_code', 'refresh_token']),
				},
			],
			links: [
				{ clientId: 'admin-page-local', identifier: 'https://central.example.invalid/admin' },
				{ clientId: 'owner-cli-local', identifier: expect.stringMatching(/management$/u) },
				{ clientId: 'owner-fleet-cli-local', identifier: 'https://central.example.invalid/admin' },
			],
		});
		expect(repeated.status).toBe(200);
		expect(concurrent.map((response) => response.status)).toEqual([200, 200]);
		expect(afterRepeats).toEqual(first);
		// A different admin client is neither reused nor rewritten.
		expect([incompatible.status, incompatibleBody]).toEqual([503, { kind: 'incomplete' }]);
		expect([extraGrant.status, extraGrantBody]).toEqual([503, { kind: 'incomplete' }]);
		expect(afterIncompatible).toMatchObject({
			clients: [
				{
					clientId: 'admin-page-local',
					redirectUris: JSON.stringify(['https://elsewhere.example.invalid/callback']),
				},
				expect.objectContaining({ clientId: 'owner-cli-local' }),
				expect.objectContaining({ clientId: 'owner-fleet-cli-local' }),
			],
		});
	} finally {
		await harness.close();
	}
});
