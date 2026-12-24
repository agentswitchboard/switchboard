import { it, expect, vi } from 'vitest';

import { createOrganizationAdminLink } from './organization-admin-calls';
import {
	firstOperationId as workspaceId,
	organizationId,
	scriptedCentral,
	secondFactorRequired,
} from './organization-admin-test-harness';
import {
	loadWorkspaceHarnessUsage,
	loadWorkspaceExtensions,
	triggerWorkspaceExtensionsSyncWithStepUp,
	upsertWorkspaceExtensionsBundleWithStepUp,
} from './workspace-harnesses-calls';

const machineId = organizationId;
const cursor = { machineId, harness: 'codex', scopeKey: 'personal:' + workspaceId };
const profile = {
	profileId: organizationId,
	principalSlotId: null,
	label: 'Demo',
	harness: 'codex',
	credentialClass: { kind: 'personal', ownerPersonId: workspaceId },
	adminStatus: 'enabled',
	healthState: 'healthy',
	principalState: 'authenticated',
	runtimeState: 'ready',
	vaultLeaseState: 'unconfigured',
	creditPolicy: 'disallow',
	creditsSummary: { kind: 'none' },
	creditsBlockedByPolicy: false,
	weeklyQuotaFloorBps: 300,
	windows: [],
	ineligibilityReason: null,
	load: {
		activeSessions: 0,
		inFlightReservations: 0,
		fiveMinLoadUnits: 0,
		runRateBpsPerHour: null,
		confidence: 'high',
	},
};
const row = {
	...cursor,
	enrollmentId: workspaceId,
	routerRunId: organizationId,
	snapshotRevision: '1',
	observedAtMs: 10,
	handoffKey: null,
	profiles: [profile],
	exhaustion: {
		exhaustionEpisodeStateTag: 'available',
		earliestResetAtMs: 60010,
		timeUntilEarliestResetMs: 60000,
		usableCount: 1,
		blockedCount: 0,
		blockedWithCreditsCount: 0,
		reasons: [],
	},
};
const commercial = {
	...row,
	harness: 'grok',
	scopeKey: 'org_commercial:' + organizationId,
	profiles: [
		{
			...profile,
			harness: 'grok',
			credentialClass: { kind: 'orgCommercial', organizationId },
			creditsBlockedByPolicy: true,
		},
	],
	exhaustion: {
		...row.exhaustion,
		earliestResetAtMs: 90010,
		timeUntilEarliestResetMs: 90000,
		usableCount: 0,
		blockedCount: 1,
		blockedWithCreditsCount: 1,
	},
};
const skills = [
	{ name: 'review', relativeFiles: [{ path: 'SKILL.md', content: 'Review changes' }] },
];
const bundle = {
	workspaceId,
	bundleRevision: 3,
	digest: 'b'.repeat(128),
	updatedByPersonId: organizationId,
	updatedAt: 2,
	skills,
};
const projection = {
	machineId,
	harness: 'grok',
	workspaceId,
	targetRevision: 3,
	observedRevision: 2,
	observedDigest: 'a'.repeat(128),
	state: 'drifted',
	lastErrorCode: null,
	updatedAt: 3,
};
const workspace = {
	workspaceId,
	workspaceName: 'Testing',
	machineLabelsById: new Map([[machineId, 'Studio']]),
};

it('totals personal and commercial usage across pages in harness order and drops partial reads', async (): Promise<void> => {
	const central = scriptedCentral({
		reply: ({ body }) => ({
			kind: 'answer',
			body: {
				result: 'page',
				snapshots: body.after ? [row] : [commercial],
				next: body.after ? null : cursor,
			},
		}),
	});
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	const input = { link, nextId: central.ports.nextId, workspaceId };
	expect(await loadWorkspaceHarnessUsage(input)).toEqual({
		kind: 'ready',
		summary: {
			workspaceId,
			totalProfiles: 2,
			earliestResetAtMs: 60010,
			timeUntilEarliestResetMs: 60000,
			floorProtectedProfiles: 2,
			usableProfiles: 1,
			blockedProfiles: 1,
			creditsBlockedProfiles: 1,
			personalProfiles: 1,
			orgCommercialProfiles: 1,
			harnesses: [
				{ harness: 'codex', usableCount: 1, totalCount: 1, creditsBlockedCount: 0 },
				{ harness: 'grok', usableCount: 0, totalCount: 1, creditsBlockedCount: 1 },
			],
		},
	});
	expect(central.sent[1]?.body.after).toEqual(cursor);
	expect(
		(await loadWorkspaceHarnessUsage({ ...input, shouldContinue: () => central.sent.length < 3 }))
			.kind,
	).toBe('unavailable');
	expect(central.sent).toHaveLength(3);
	link.close();
});

it('displays each skill’s SHA-512 over its path-sorted files and preserves the received file order', async (): Promise<void> => {
	const sibling = {
		name: 'guide',
		relativeFiles: [
			{ path: 'guide.txt', content: 'Résumé' },
			{ path: 'SKILL.md', content: 'Review changes' },
		],
	};
	const central = scriptedCentral({
		reply: ({ body }) => ({
			kind: 'answer',
			body:
				body.operation === 'readBundle'
					? { result: 'bundle', bundle: { ...bundle, skills: [...skills, sibling] } }
					: { result: 'projections', projections: [], next: null },
		}),
	});
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	try {
		const result = await loadWorkspaceExtensions({ ...workspace, link });
		if (result.kind !== 'ready') throw new Error(result.message);
		expect(result.bundle.sha512Digest).toBe(bundle.digest);
		expect(result.bundle.skills.map((skill) => skill.sha512)).toEqual([
			'5f3b5de9a5f23201a50ef6516aa8988b58dfa5a613f045de27c8f15620d293d4643df9102f959adcda686de73814aaf49cb0fa08334a7f3b0504d228908b646e',
			'1cb8881d4471bea46081d854c8e91453b01ae070d202a2804c694c69c0024db08c6518656a5ed44a6ec0026cafd1d0181709cba8c0db1acd1e793fb6096fbb65',
		]);
		expect(result.skills[1]).toEqual(sibling);
	} finally {
		link.close();
	}
});

it('explains the manager requirement when Central refuses a skills update', async (): Promise<void> => {
	const central = scriptedCentral({
		reply: () => ({
			kind: 'answer',
			body: { result: 'refused', reason: { kind: 'notWorkspaceManager' } },
		}),
	});
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	try {
		expect(
			await upsertWorkspaceExtensionsBundleWithStepUp({
				link,
				nextId: central.ports.nextId,
				confirmSecondFactor: async () => true,
				workspaceId,
				expectedRevision: 2,
				skills,
			}),
		).toEqual({ kind: 'failed', message: 'Only a workspace manager can update skills.' });
		expect(central.sent.map((item) => item.body.operation)).toEqual(['upsertBundle']);
	} finally {
		link.close();
	}
});
it('treats a missing bundle as empty, preserves files and binds projections to individual harnesses', async (): Promise<void> => {
	let exists = false;
	const central = scriptedCentral({
		reply: ({ body }) => ({
			kind: 'answer',
			body:
				body.operation === 'readBundle'
					? exists
						? { result: 'bundle', bundle }
						: { result: 'refused', reason: { kind: 'bundleNotFound' } }
					: { result: 'projections', projections: exists ? [projection] : [], next: null },
		}),
	});
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	expect(await loadWorkspaceExtensions({ ...workspace, link })).toMatchObject({
		kind: 'ready',
		bundle: { revision: 0, sha512Digest: null, skills: [] },
	});
	exists = true;
	expect(await loadWorkspaceExtensions({ ...workspace, link })).toMatchObject({
		kind: 'ready',
		skills,
		bundle: {
			revision: 3,
			sha512Digest: bundle.digest,
			skills: [{ name: 'review', description: 'SKILL.md · 1 file' }],
			projections: [{ machineLabel: 'Studio', harness: 'grok', state: 'drifted', revision: 2 }],
		},
	});
	link.close();
});
it('reuses the exact bundle write after step-up and surfaces a machine-owner refusal on sync', async (): Promise<void> => {
	const central = scriptedCentral({
		reply: ({ body, link }) => ({
			kind: 'answer',
			body:
				link === 1
					? secondFactorRequired
					: body.operation === 'upsertBundle'
						? { result: 'bundle', bundle }
						: { result: 'refused', reason: { kind: 'notMachineOwner' } },
		}),
	});
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	const confirmSecondFactor = vi.fn(async () => true);
	const writer = { link, workspaceId, confirmSecondFactor, nextId: central.ports.nextId };
	expect(
		await upsertWorkspaceExtensionsBundleWithStepUp({ ...writer, expectedRevision: 2, skills }),
	).toEqual({ kind: 'succeeded' });
	expect(central.sent[0]?.body).toEqual(central.sent[1]?.body);
	expect(central.sent[0]?.body).toMatchObject({ expectedRevision: 2, skills });
	expect(confirmSecondFactor).toHaveBeenCalledTimes(1);
	expect(
		await triggerWorkspaceExtensionsSyncWithStepUp({ ...writer, machineId, harness: 'grok' }),
	).toEqual({ kind: 'failed', message: 'Only the Mac owner can sync skills.' });
	expect(central.sent[2]?.body).toMatchObject({
		operation: 'triggerSync',
		machineId,
		harness: 'grok',
	});
	link.close();
});
