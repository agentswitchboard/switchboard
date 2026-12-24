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
const cursor = { machineId, harness: 'codex' };
const profile = {
	profileId: organizationId,
	principalSlotId: null,
	label: 'Demo',
	harness: 'codex',
	ownerPersonId: workspaceId,
	authMethod: 'oauth',
	extensionDiscoveries: [],
	adminStatus: 'enabled',
	healthState: 'healthy',
	principalState: 'authenticated',
	runtimeState: 'ready',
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
const blockedRow = {
	...row,
	machineId: '019a3dce-2000-7000-8000-0000000000b2',
	harness: 'grok',
	profiles: [
		{
			...profile,
			harness: 'grok',
			authMethod: 'apiKey',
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

it('totals profile usage across pages in harness order and drops partial reads', async (): Promise<void> => {
	const noReset = {
		...row,
		machineId: '019a3dce-2000-7000-8000-0000000000b3',
		profiles: [],
		exhaustion: {
			...row.exhaustion,
			earliestResetAtMs: null,
			timeUntilEarliestResetMs: null,
			usableCount: 0,
		},
	};
	const central = scriptedCentral({
		reply: ({ body }) => ({
			kind: 'answer',
			body: {
				result: 'page',
				snapshots: body.after ? [row, noReset] : [blockedRow],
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
			resetTimesMs: [60010, 90010],
			floorProtectedProfiles: 2,
			usableProfiles: 1,
			blockedProfiles: 1,
			creditsBlockedProfiles: 1,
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

it('displays the server bundle digest and preserves received file order', async (): Promise<void> => {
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
		expect(result.bundle.skills).toEqual([
			{ name: 'review', description: 'SKILL.md · 1 file' },
			{ name: 'guide', description: 'SKILL.md · 2 files' },
		]);
		expect(result.skills[1]).toEqual(sibling);
	} finally {
		link.close();
	}
});

it.each([
	{ issue: 'oversized content', paths: ['large.txt'], content: 'x'.repeat(512 * 1024 + 1) },
	{ issue: 'directory case conflict', paths: ['scripts/run.sh', 'Scripts/other.sh'], content: '#' },
	{ issue: 'file shadowing a directory', paths: ['scripts', 'scripts/run.sh'], content: '#' },
])('refuses $issue locally and saves a correction on the open link', async ({ paths, content }) => {
	const central = scriptedCentral({
		reply: () => ({ kind: 'answer', body: { result: 'bundle', bundle } }),
	});
	const opened = Promise.withResolvers<void>();
	const link = createOrganizationAdminLink({
		organizationId,
		ports: central.ports,
		onStateChange: (state) => {
			if (state === 'open') opened.resolve();
		},
	});
	const writer = {
		link,
		workspaceId,
		nextId: central.ports.nextId,
		confirmSecondFactor: async () => true,
		expectedRevision: 2,
	};
	try {
		link.preconnect();
		await opened.promise;
		const invalid = skills.map((skill) => ({
			...skill,
			relativeFiles: [...skill.relativeFiles, ...paths.map((path) => ({ path, content }))],
		}));
		expect(await upsertWorkspaceExtensionsBundleWithStepUp({ ...writer, skills: invalid })).toEqual(
			{
				kind: 'failed',
				message: 'Check skill names, file paths, and bundle size (512 KiB max).',
			},
		);
		expect(central.sent).toHaveLength(0);
		expect(central.linksClosed).toEqual([]);

		expect(await upsertWorkspaceExtensionsBundleWithStepUp({ ...writer, skills })).toEqual({
			kind: 'succeeded',
		});
		expect(central.linksOpened()).toBe(1);
		expect(central.sent).toHaveLength(1);
		expect(central.sent[0]).toMatchObject({ link: 1, body: { operation: 'upsertBundle', skills } });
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
