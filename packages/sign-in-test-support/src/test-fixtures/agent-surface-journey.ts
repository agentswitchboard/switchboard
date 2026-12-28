import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { personLinkCalls, type PersonSeatedActor } from '@agent-collaboration/sign-in-core';
import { expect, vi } from 'vitest';
import { z } from 'zod';

import {
	jointArtifactsDirectory,
	jointCentralCheckoutDirectory,
	jointCentralNode,
} from '#sign-in-test-support/test-fixtures/b2e/joint-central-pins';
import type { JointFixture } from '#sign-in-test-support/test-fixtures/b2e/joint-fixture';
import { startJointNode } from '#sign-in-test-support/test-fixtures/b2e/joint-node-central';
import { startJointWorkerd } from '#sign-in-test-support/test-fixtures/b2e/joint-workerd-central';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import * as localAuth from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { withNativeBrowserCleanup } from '#sign-in-test-support/test-fixtures/native-browser-cleanup';
import { installOrganizationBrowserCookie } from '#sign-in-test-support/test-fixtures/organization-browser-transport';
import {
	launchProofBrowser,
	type PlaywrightBrowserPage,
} from '#sign-in-test-support/test-fixtures/playwright-browser';
import {
	startScriptedModelUpstream,
	type ScriptedModel,
} from '#sign-in-test-support/test-fixtures/scripted-model-upstream';
import {
	startStandInCentralApprovals,
	type StandInCallResult,
} from '#sign-in-test-support/test-fixtures/stand-in-central-approvals';

export type JourneyHost = 'node' | 'cloudflare';
type Harness = Awaited<ReturnType<typeof localAuth.startLocalAuthHarness>>;

interface JourneyServer {
	readonly harness: Harness;
	readonly centralCalls?: readonly { readonly call: string }[];
	readonly centralViolations?: readonly string[];
	readonly close: () => Promise<void>;
	readonly workspaceNames: (organizationId: string) => Promise<readonly string[] | null>;
}
const snapshotSchema = z.object({ workspaces: z.array(z.object({ name: z.string() })) });

async function startCentralJourney(
	host: JourneyHost,
	model: ScriptedModel,
	signal: AbortSignal,
): Promise<JourneyServer> {
	// The two B2e factories own Central setup but do not expose the optional composer binding.
	// Add it only at fixture construction, retaining the real host, DB, link and Central observation.
	const start = localAuth.startLocalAuthHarness;
	const configure = vi.spyOn(localAuth, 'startLocalAuthHarness').mockImplementationOnce((options) =>
		start({
			turnstileSecret: 'published-test',
			...options,
			host,
			composerProxy: model.target,
			startupSignal: signal,
		}),
	);
	const authenticatorClock = controlledSignInClock;
	let joint: JointFixture;
	try {
		joint =
			host === 'node'
				? await startJointNode({
						authenticatorClock,
						artifactsDirectory: jointArtifactsDirectory() ?? '',
					})
				: await startJointWorkerd({
						authenticatorClock,
						checkoutDirectory: jointCentralCheckoutDirectory() ?? '',
						node: jointCentralNode() ?? '',
					});
	} finally {
		configure.mockRestore();
	}
	return {
		harness: joint.harness,
		close: () => joint.close(),
		workspaceNames: async (organizationId) =>
			snapshotSchema.parse(await joint.observe(organizationId)).workspaces.map((row) => row.name),
	};
}

export const boardWorkspaceId = '019f0000-0000-7000-8000-000000000010';
export const launchThreadId = '019f0000-0000-7000-8000-000000000011';
export const stagingThreadId = '019f0000-0000-7000-8000-000000000012';
export const studioAgent = {
	actorId: '019f0000-0000-7000-8000-000000000021',
	displayName: 'Release coordinator',
	machineId: '019f0000-0000-7000-8000-0000000000a1',
	sessionId: '5d2f8c1e-4b7a-4e7f-9c1d-2a3b4c5d6e7f',
	sessionLiveness: 'active',
} as const;
export const laptopAgent = {
	actorId: '019f0000-0000-7000-8000-000000000022',
	displayName: 'Staging operator',
	machineId: '019f0000-0000-7000-8000-0000000000a2',
	sessionId: '6e3f9c1e-4b7a-4e7f-9c1d-2a3b4c5d6e8a',
	sessionLiveness: 'offline',
} as const;

function seatedActor(agent: typeof studioAgent | typeof laptopAgent): PersonSeatedActor {
	const { machineId, sessionId } = agent;
	return { ...agent, identity: { kind: 'agentSession', session: { machineId, sessionId } } };
}

const launchPost = {
	workspaceId: boardWorkspaceId,
	threadId: launchThreadId,
	postId: '019f0000-0000-7000-8000-000000000013',
	authorActorId: '019f0000-0000-7000-8000-000000000014',
	authorIdentity: { kind: 'person', personId: '019f0000-0000-7000-8000-000000000015' },
	body: 'Please review the checklist.',
	createdAtMs: 1_790_000_000_000,
};

function answerBoardRead(call: string, body: unknown): StandInCallResult {
	switch (call) {
		case 'readOrganizationChangeRecords':
			personLinkCalls[call].body.parse(body);
			return {
				kind: 'handled',
				body: personLinkCalls[call].answer.parse({ result: 'records', records: [], next: null }),
			};
		case 'listOrganizationMachines':
			personLinkCalls[call].body.parse(body);
			return {
				kind: 'handled',
				body: personLinkCalls[call].answer.parse({
					machines: [
						{
							machineId: studioAgent.machineId,
							enrollmentId: '019f0000-0000-7000-8000-0000000000b1',
							enrollmentGeneration: 1,
							label: 'Desk Mac',
							state: 'active',
							presence: { kind: 'connected', connectedSinceMillis: launchPost.createdAtMs },
							allowedWorkspaces: [],
							createdAtMillis: launchPost.createdAtMs,
							updatedAtMillis: launchPost.createdAtMs,
						},
						{
							machineId: laptopAgent.machineId,
							enrollmentId: '019f0000-0000-7000-8000-0000000000b2',
							enrollmentGeneration: 1,
							label: 'Mac Studio',
							state: 'active',
							presence: { kind: 'offline', lastSeenAtMillis: launchPost.createdAtMs },
							allowedWorkspaces: [],
							createdAtMillis: launchPost.createdAtMs,
							updatedAtMillis: launchPost.createdAtMs,
						},
					],
					next: null,
				}),
			};
		case 'listOrganizationWorkspaces':
			personLinkCalls[call].body.parse(body);
			return {
				kind: 'handled',
				body: personLinkCalls[call].answer.parse({
					workspaces: [
						{
							workspace: {
								workspaceId: boardWorkspaceId,
								name: 'default-test',
								description: 'Test boards',
								state: 'active',
							},
							callerMembership: 'activeManager',
						},
					],
					next: null,
				}),
			};
		case 'listWorkspaceThreads': {
			const { workspaceId } = personLinkCalls[call].body.parse(body);
			if (workspaceId !== boardWorkspaceId) throw new Error('Unexpected Boards workspace');
			return {
				kind: 'handled',
				body: personLinkCalls[call].answer.parse({
					threads: [
						{
							workspaceId,
							threadId: launchThreadId,
							title: 'Launch checklist',
							state: 'active',
							postCount: 1,
							lastActivityAtMs: launchPost.createdAtMs,
							lastPostAtMs: launchPost.createdAtMs,
							lastPostPreview: launchPost.body,
							seatedActors: [seatedActor(studioAgent)],
						},
						{
							workspaceId,
							threadId: stagingThreadId,
							title: 'Staging rollout',
							state: 'active',
							postCount: 0,
							lastActivityAtMs: launchPost.createdAtMs - 1,
							lastPostAtMs: null,
							lastPostPreview: null,
							seatedActors: [seatedActor(laptopAgent), seatedActor(studioAgent)],
						},
					],
					next: null,
				}),
			};
		}
		case 'fetchPersonInbox':
			personLinkCalls[call].body.parse(body);
			return {
				kind: 'handled',
				body: personLinkCalls[call].answer.parse({
					items: [{ ...launchPost, read: false }],
					next: null,
				}),
			};
		case 'listThreadPosts': {
			const { workspaceId, threadId } = personLinkCalls[call].body.parse(body);
			if (workspaceId !== boardWorkspaceId || ![launchThreadId, stagingThreadId].includes(threadId))
				throw new Error('Unexpected Boards thread');
			return {
				kind: 'handled',
				body: personLinkCalls[call].answer.parse({
					posts:
						threadId === launchThreadId
							? [{ ...launchPost, addressees: ['019f0000-0000-7000-8000-000000000016'] }]
							: [],
					actors: [],
					nextCursor: null,
				}),
			};
		}
		default:
			return { kind: 'fallthrough' };
	}
}

type WorkspaceCreate = z.infer<typeof personLinkCalls.createOrganizationWorkspace.body>;

export interface WorkspaceRecovery {
	readonly calls: readonly WorkspaceCreate[];
	readonly passageCounts: readonly number[];
	readonly created: ReadonlyMap<string, WorkspaceCreate>;
	readonly onCreate: (
		body: unknown,
		dropConnection: () => void,
		passageCount: number,
	) => StandInCallResult;
}

export function dropFirstWorkspaceReply(): WorkspaceRecovery {
	const calls: WorkspaceCreate[] = [];
	const passageCounts: number[] = [];
	const created = new Map<string, WorkspaceCreate>();
	return {
		calls,
		passageCounts,
		created,
		onCreate(body, dropConnection, passageCount) {
			const request = personLinkCalls.createOrganizationWorkspace.body.parse(body);
			calls.push(request);
			passageCounts.push(passageCount);
			const saved = created.get(request.operationId);
			if (!saved) created.set(request.operationId, request);
			if (calls.length === 1) {
				dropConnection();
				return { kind: 'dropped' };
			}
			const { operationId, name, description } = saved ?? request;
			return {
				kind: 'handled',
				body: personLinkCalls.createOrganizationWorkspace.answer.parse({
					result: 'created',
					workspace: { workspaceId: operationId, name, description, state: 'active' },
				}),
			};
		},
	};
}

type PortalApprovalsOf = NonNullable<
	Parameters<typeof startStandInCentralApprovals>[0]['portalApprovals']
>;

async function startLocalJourney(
	host: JourneyHost,
	model: ScriptedModel,
	signal: AbortSignal,
	recovery: WorkspaceRecovery | undefined,
	portalApprovals: PortalApprovalsOf | undefined,
): Promise<JourneyServer> {
	const central = await startStandInCentralApprovals({
		views: [],
		...(portalApprovals === undefined ? {} : { portalApprovals }),
		endedAt: '2030-01-01T00:00:00Z',
		onCall: ({ call, body, dropConnection }): StandInCallResult => {
			if (call === 'createOrganizationWorkspace' && recovery)
				return recovery.onCreate(body, dropConnection, central.passages.length);
			return answerBoardRead(call, body);
		},
	});
	try {
		const harness = await localAuth.startLocalAuthHarness({
			host,
			turnstileSecret: 'published-test',
			issuerHostname: 'localhost',
			composerProxy: model.target,
			centralWebSocketOrigin: central.webSocketOrigin,
			startupSignal: signal,
		});
		return {
			harness,
			centralViolations: central.violations,
			centralCalls: central.calls,
			close: () =>
				withNativeBrowserCleanup(
					() => harness.close(),
					() => central.close(),
				),
			workspaceNames: async () => {
				// Non-commit journeys must never attempt a create. Real rows require the B2e pairing.
				expect(
					central.calls.filter((call) => call.call === 'createOrganizationWorkspace'),
				).toHaveLength(0);
				return null;
			},
		};
	} catch (error) {
		await central.close();
		throw error;
	}
}

export async function withAgentJourney(props: {
	readonly host: JourneyHost;
	readonly signal: AbortSignal;
	readonly realCentral: boolean;
	readonly recovery?: WorkspaceRecovery;
	readonly portalApprovals?: PortalApprovalsOf;
	readonly width: number;
	readonly height: number;
	readonly prepare: (harness: Harness, model: ScriptedModel) => Promise<string>;
	readonly observe: (
		proof: PlaywrightBrowserPage,
		model: ScriptedModel,
		workspaceNames: () => Promise<readonly string[] | null>,
	) => Promise<void>;
}): Promise<void> {
	const { host, signal, width, height } = props;
	const model = await startScriptedModelUpstream();
	let server: JourneyServer | undefined;
	try {
		server = props.realCentral
			? await startCentralJourney(host, model, signal)
			: await startLocalJourney(host, model, signal, props.recovery, props.portalApprovals);
		const { harness, workspaceNames } = server;
		expect(harness.signInHost).toBe(host);
		const organizationId = await props.prepare(harness, model);
		if (props.realCentral || props.recovery) {
			const bootstrap = await harness.auth('/api/auth/owner/bootstrap', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{}',
			});
			expect(bootstrap.status).toBe(200);
			await harness.settleDeferredWork();
		}
		const evidence = await mkdtemp(path.join(tmpdir(), 'agent-surface-'));
		const proof = await launchProofBrowser({
			evidence,
			origin: harness.issuer,
			width,
			scenarioSignal: signal,
		});
		try {
			const { page } = proof;
			page.setDefaultTimeout(10_000);
			await page.setViewportSize({ width, height });
			await page.clock.install({ time: controlledSignInClock.now() });
			const errors: string[] = [];
			const expectedNetworkErrors: number[] = [];
			page.on('pageerror', (error) => errors.push(error.message));
			page.on('response', (response) => {
				if (
					new URL(response.url()).pathname === '/api/ui/compose' &&
					[429, 502].includes(response.status())
				)
					expectedNetworkErrors.push(response.status());
			});
			page.on('console', (message) => {
				if (message.type() !== 'error') return;
				// Chromium itself reports deliberately refused HTTP requests. Match the exact route and status once.
				const index = expectedNetworkErrors.findIndex(
					(status) =>
						message.location().url === harness.issuer + '/api/ui/compose' &&
						message
							.text()
							.startsWith(
								`Failed to load resource: the server responded with a status of ${status}`,
							),
				);
				if (index >= 0) expectedNetworkErrors.splice(index, 1);
				else errors.push(message.text());
			});
			await page.addInitScript(() =>
				document.addEventListener('securitypolicyviolation', (event) =>
					console.error(`CSP violation: ${event.effectiveDirective}:${event.blockedURI}`),
				),
			);
			await installOrganizationBrowserCookie({
				page: proof,
				issuer: harness.issuer,
				cookie: harness.cookie(),
			});
			await page.goto(harness.issuer + '/me');
			await props.observe(proof, model, () => workspaceNames(organizationId));
			if (server.centralCalls) {
				expect(
					server.centralCalls.filter(
						({ call }) => call === 'postToThread' || call === 'sendPersonDirectNudge',
					),
				).toEqual([]);
			}
			if (server.centralViolations) expect(server.centralViolations).toEqual([]);
			expect(model.violations).toEqual([]);
			expect(errors).toEqual([]);
		} finally {
			await proof.close();
		}
		await rm(evidence, { recursive: true, force: true });
	} finally {
		await withNativeBrowserCleanup(
			() => model.close(),
			async () => {
				await server?.close();
			},
		);
	}
}
