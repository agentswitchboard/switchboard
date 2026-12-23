import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
	computeCanonicalIntentDigest,
	parseRootKekRing,
	sealPollCapabilityV2,
	type CanonicalIntent,
	type CentralPollDecisionReply,
	type RootKekRing,
} from '@agent-collaboration/tool-vault-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
	startControlledPortalPeers,
	type CentralPollCall,
	type ControlledPortalPeers,
} from '#worker-host/mcp-portal-worker/controlled-portal-peers-test-fixture';
import {
	portalFrameReader,
	postLegacyInitialize,
	postPortalRequest,
} from '#worker-host/mcp-portal-worker/mcp-portal-wire-test-fixture';
import {
	startPortalHostLeg,
	type PortalHostLeg,
	type PortalHostLegName,
} from '#worker-host/mcp-portal-worker/portal-host-legs-test-fixture';

/** Same portal journeys on workerd (RPC bridge) and Node, with persisted SQLite,
 * controlled Central/upstream peers and a controlled pending start for SSE waits. */

/** Every barrier wait has a labeled failure deadline; the timer is never used as a sleep. */
async function protocolEvent<TValue>(
	promise: Promise<TValue>,
	label: string,
	timeoutMs = 10_000,
): Promise<TValue> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_resolve, reject) => {
				timer = setTimeout(() => reject(new Error(`Protocol deadline: ${label}`)), timeoutMs);
			}),
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

/** Per-test and per-hook bound, so a stalled barrier fails the case instead of the CI job. */
const caseTimeoutMs = 30_000;
const orgId = '01900000-0000-7000-8000-0000000000a0';
const workspaceId = '01900000-0000-7000-8000-00000000f00d';
const alice = '01900000-0000-7000-8000-00000000a11c';
const connectorId = '01900000-0000-7000-8000-00000000c0c0';
const accountId = '01900000-0000-7000-8000-00000000acc1';
const attachmentId = '01900000-0000-7000-8000-0000000a77ac';
const leaseId = '01900000-0000-7000-8000-00000000eeee';
const pinnedHost = 'api.linear.example';
const accessToken = 'dual-host-access-token-sentinel';
const callerToken = 'eyJhbGciOiJFZERTQSJ9.caller-sentinel.sig';
const vaultEnvironment = 'dual-host-test';
const waitIntervalMs = 15_000;

function syntheticKey(seed: number): string {
	const bytes = Buffer.alloc(32);
	for (let index = 0; index < 32; index += 1) bytes[index] = (seed * 31 + index * 7) % 256;
	return bytes.toString('base64url');
}
function rootKeyRingJson(seed: number): string {
	return JSON.stringify({
		activeRootKeyRef: 'root-1',
		keys: [{ rootKeyRef: 'root-1', keyBase64Url: syntheticKey(seed) }],
	});
}
function rootKeyRingFrom(json: string): RootKekRing {
	const parsed = parseRootKekRing(json);
	if (!parsed.ok) throw new Error(parsed.reason);
	return parsed.ring;
}
const rightRing = rootKeyRingJson(1);
const wrongRing = rootKeyRingJson(99);

function operation(sequence: number): string {
	return `01900000-0000-7000-8000-${sequence.toString(16).padStart(12, '0')}`;
}

function intentFor(path: string, args: Record<string, string> = { title: 'Bug' }): CanonicalIntent {
	return {
		workspaceId,
		attachmentId,
		accountId,
		accountGeneration: 1,
		connectorUrl: `https://${pinnedHost}${path}`,
		toolName: 'create_issue',
		canonicalArguments: args,
		backendKind: 'remote_mcp',
	};
}
type PollResponder = (call: CentralPollCall) => CentralPollDecisionReply;

/** digestOf permits a deliberately mismatched intent. */
async function armedResponder(
	nowMs: () => number,
	intent: CanonicalIntent,
	digestOf: CanonicalIntent = intent,
): Promise<PollResponder> {
	const intentDigest = await computeCanonicalIntentDigest(digestOf);
	return (call) => ({
		result: 'armed',
		dispatch: {
			orgId,
			workspaceId: intent.workspaceId,
			operationId: call.operationId,
			dispatchLeaseId: leaseId,
			armedDeadline: new Date(nowMs() + 60_000).toISOString(),
			attachmentId: intent.attachmentId,
			accountId: intent.accountId,
			accountGeneration: intent.accountGeneration,
			connectorUrl: intent.connectorUrl,
			toolName: intent.toolName,
			canonicalArguments: intent.canonicalArguments,
			backendKind: 'remoteMcp',
			intentDigest,
			allowedHosts: [pinnedHost],
		},
	});
}

/** Normalized observations per leg, compared in the parity check at the end. */
const observations = new Map<PortalHostLegName, Record<string, unknown>>();

function errorOf(frame: unknown): unknown {
	return typeof frame === 'object' && frame !== null && 'error' in frame ? frame.error : frame;
}

describe.each<PortalHostLegName>(['workerd', 'node'])(
	'MCP Portal on the %s host leg',
	(legName) => {
		let peers: ControlledPortalPeers;
		const peerNowMs = (): number => peers.clock.nowMs();
		let leg: PortalHostLeg;
		let socketDirectory: string;
		let stateDirectory: string;
		const observed: Record<string, unknown> = {};
		const cleanups: (() => void)[] = [];

		async function planPendingStart(sequence: number, ring: string = rightRing): Promise<string> {
			const operationId = operation(sequence);
			const nowMs = peers.clock.nowMs();
			const sealed = await sealPollCapabilityV2({
				keyRing: rootKeyRingFrom(ring),
				vaultEnvironment,
				nowMs,
				centralExpiresAtMs: nowMs + 900_000,
				payload: {
					orgId,
					workspaceId,
					operationId,
					principal: 'machine:01900000-0000-7000-8000-0000000000aa',
					centralPollToken: `poll-token-${String(sequence)}`,
				},
			});
			if (!sealed.ok) throw new Error(sealed.reason);
			peers.startPlan = {
				kind: 'pending',
				operationId,
				pollCapability: sealed.token,
				expiresAtMs: sealed.expiresAtMs,
			};
			return operationId;
		}

		/** Starts the wait, releases the first interval and returns the live SSE reader. */
		async function openWait(
			id: string,
			signal?: AbortSignal,
		): Promise<ReturnType<typeof portalFrameReader>> {
			// Every wait ends with its test, pass or fail, so no wait outlives it and moves the clock.
			const ownedWait = new AbortController();
			cleanups.push(() => ownedWait.abort());
			const pending = postPortalRequest({
				origin: leg.waitOrigin,
				workspaceId,
				method: 'tools/call',
				query: '?tools=direct',
				bearerToken: callerToken,
				id,
				params: {
					name: 'linear__create_issue',
					arguments: { title: 'Bug' },
					_meta: { progressToken: id },
				},
				signal:
					signal === undefined ? ownedWait.signal : AbortSignal.any([signal, ownedWait.signal]),
			});
			peers.clock.advanceTo(
				await protocolEvent(peers.nextQuietSleep(), `${legName}: ${id} first sleep`),
			);
			const response = await pending;
			expect(response.headers.get('content-type')).toContain('text/event-stream');
			return portalFrameReader(response);
		}

		/** Advances every sleep as it appears and returns the frame answering request `id`. */
		async function finishWait(
			frames: ReturnType<typeof portalFrameReader>,
			id: string,
		): Promise<unknown> {
			let stopped = false;
			cleanups.push(() => {
				stopped = true;
			});
			// The drive outlives the final frame by design (it stops at the next change), so it has no
			// deadline of its own; the frame read it drives does.
			const drive = async (): Promise<void> => {
				const target = await peers.nextQuietSleep();
				if (stopped) return;
				peers.clock.advanceTo(target);
				await drive();
			};
			void drive();
			const readFinal = async (): Promise<unknown> => {
				const frame = await protocolEvent(frames.next(), `${legName}: ${id} next frame`);
				return JSON.stringify(frame).includes(`"id":"${id}"`) ? frame : await readFinal();
			};
			try {
				return await readFinal();
			} finally {
				stopped = true;
				// Close the client stream once its final frame is in, so no wait request outlives it.
				await frames.cancel().catch(() => undefined);
			}
		}

		function pollCount(): number {
			return peers.centralCalls.filter((call) => call.body.call.operation === 'pollDecision')
				.length;
		}
		beforeAll(async () => {
			socketDirectory = await mkdtemp(path.join(tmpdir(), 'portal-peers-'));
			stateDirectory = await mkdtemp(path.join(tmpdir(), `portal-${legName}-state-`));
			peers = await startControlledPortalPeers({
				clockStartMs: Date.parse('2030-01-01T00:00:00Z'),
				socketDirectory,
			});
			peers.dnsAnswers.set(pinnedHost, ['93.184.216.34']);
			leg = await startPortalHostLeg(legName, {
				peers,
				vaultEnvironment,
				rootKeyRingJson: rightRing,
				stateDirectory,
				waitIntervalMs,
			});
			await leg.seedCredential({
				orgId,
				ceremonyId: operation(1),
				personId: alice,
				connectorId,
				accountId,
				material: {
					ownerPersonId: alice,
					providerSubject: 'linear-user-42',
					grantedScopes: ['issues:write'],
					allowedHosts: [pinnedHost],
					tokenType: 'Bearer',
					accessToken,
					refreshToken: null,
					accessExpiresAtMs: null,
				},
				nowMs: peers.clock.nowMs(),
			});
		}, caseTimeoutMs);
		afterAll(async () => {
			observations.set(legName, observed);
			// No open `/sleep` long-poll may outlive the leg: workerd disposal would wait on it.
			peers?.abortPendingSleeps();
			await leg?.close();
			await peers?.close();
			await rm(socketDirectory, { recursive: true, force: true });
			await rm(stateDirectory, { recursive: true, force: true });
		}, caseTimeoutMs);
		beforeEach(() => {
			peers.reset();
		});
		afterEach(async () => {
			for (const cleanup of cleanups.splice(0)) cleanup();
			try {
				await protocolEvent(peers.clock.drained(), `${legName}: afterEach drained`, 10_000);
			} catch (error) {
				// Free the clock for the next case before reporting the stalled teardown.
				peers.abortPendingSleeps();
				throw error;
			}
		}, caseTimeoutMs);
		it(
			'rejects a legacy initialize before the Vault is reached',
			async () => {
				const response = await postLegacyInitialize({
					origin: leg.productionOrigin,
					workspaceId,
					bearerToken: callerToken,
				});
				const body: unknown = await response.json();
				expect(response.status).toBe(400);
				expect(body).toMatchObject({ error: { data: { supported: ['2026-07-28'] } } });
				observed['legacy'] = { status: response.status, error: errorOf(body) };
				expect(peers.centralCalls).toHaveLength(0);
			},
			caseTimeoutMs,
		);
		it(
			'fails closed (B1) on caller-token discovery and starts with no Central or upstream effect',
			async () => {
				const refusals = await Promise.all([
					postPortalRequest({
						origin: leg.productionOrigin,
						workspaceId,
						method: 'tools/list',
						query: '?tools=direct',
						bearerToken: callerToken,
					}),
					postPortalRequest({
						origin: leg.productionOrigin,
						workspaceId,
						method: 'tools/call',
						bearerToken: callerToken,
						params: { name: 'search_tools', arguments: { query: 'issue' } },
					}),
					postPortalRequest({
						origin: leg.productionOrigin,
						workspaceId,
						method: 'tools/call',
						query: '?tools=direct',
						bearerToken: callerToken,
						params: { name: 'linear__create_issue', arguments: { title: 'Bug' } },
					}),
				]);
				const bodies = await Promise.all(refusals.map(async (response) => await response.text()));
				for (const text of bodies) {
					expect(text).not.toContain(callerToken);
					expect(JSON.parse(text)).toMatchObject({
						error: {
							code: -32014,
							data: { code: 'unauthenticated' },
							message: 'MCP Portal caller authentication is not available.',
						},
					});
				}
				const capabilityAsBearer = await postPortalRequest({
					origin: leg.productionOrigin,
					workspaceId,
					method: 'tools/call',
					query: '?tools=direct',
					bearerToken: 'pcv2.cm9vdC0x.not-a-start-credential.x',
					params: { name: 'linear__create_issue', arguments: {} },
				});
				expect(await capabilityAsBearer.json()).toMatchObject({
					error: { code: -32014, message: 'A poll capability cannot list or start tool calls.' },
				});
				observed['b1'] = bodies.map((text) => errorOf(JSON.parse(text)));
				expect(peers.centralCalls).toHaveLength(0);
				expect(peers.upstreamCalls).toHaveLength(0);
			},
			caseTimeoutMs,
		);
		it(
			'streams progress live across a 360s wait, then dispatches the armed call through the real Vault',
			async () => {
				const operationId = await planPendingStart(10);
				const frames = await openWait('wait-360');
				const heartbeats: unknown[] = [];
				const readHeartbeat = async (sequence: number): Promise<void> => {
					if (sequence > 24) return;
					if (sequence > 1) {
						const target = await protocolEvent(
							peers.nextQuietSleep(),
							`${legName}: quiet before heartbeat ${String(sequence)}`,
						);
						peers.clock.advanceTo(target);
					}
					// Lockstep: time moves to heartbeat k + 1 only after heartbeat k was read off the wire,
					// so a response buffered until the end would hang here instead of passing.
					const frame = await protocolEvent(
						frames.next(),
						`${legName}: heartbeat ${String(sequence)} frame`,
					);
					expect(frame).toMatchObject({
						method: 'notifications/progress',
						params: { progressToken: 'wait-360', progress: sequence },
					});
					heartbeats.push(frame);
					await readHeartbeat(sequence + 1);
				};
				await readHeartbeat(1);
				// Quiet point: the 360s tick's poll has been answered and the next sleep registered.
				await protocolEvent(peers.nextQuietSleep(), `${legName}: quiet after 360s`);
				const pollsDuringWait = pollCount();
				expect(pollsDuringWait).toBe(24);
				peers.pollResponder = await armedResponder(peerNowMs, intentFor('/mcp'));
				const finalFrame = await finishWait(frames, 'wait-360');
				expect(finalFrame).toMatchObject({
					id: 'wait-360',
					result: { content: [{ type: 'text', text: 'created LIN-9' }] },
				});
				expect(peers.upstreamCalls).toMatchObject([
					{
						path: '/mcp',
						authorization: `Bearer ${accessToken}`,
						body: `{"id":"${operationId}","jsonrpc":"2.0","method":"tools/call","params":{"arguments":{"title":"Bug"},"name":"create_issue"}}`,
					},
				]);
				const centralBodies = peers.centralCalls.map((call) => call.body);
				expect(peers.centralCalls.every((call) => call.entry === 'private-mcp-portal')).toBe(true);
				expect(centralBodies.at(0)).toEqual({
					organizationId: orgId,
					call: { operation: 'pollDecision', operationId, centralPollToken: 'poll-token-10' },
				});
				expect(centralBodies.at(-1)).toEqual({
					organizationId: orgId,
					call: {
						operation: 'settleOperation',
						operationId,
						dispatchLeaseId: leaseId,
						outcome: {
							kind: 'completed',
							result: { content: [{ type: 'text', text: 'created LIN-9' }] },
						},
					},
				});
				expect(JSON.stringify([heartbeats, finalFrame])).not.toContain(accessToken);
				observed['wait'] = {
					heartbeats: heartbeats.length,
					final: finalFrame,
					upstream: peers.upstreamCalls.map(({ host: _host, ...call }) => call),
					settle: centralBodies.at(-1),
				};
			},
			caseTimeoutMs,
		);
		it.each([
			{
				name: 'a one-byte altered argument (intent digest mismatch)',
				answer: async () =>
					await armedResponder(peerNowMs, intentFor('/mcp', { title: 'Bug!' }), intentFor('/mcp')),
				code: -32012,
				reason: 'dispatch_refused:intent_digest_mismatch',
				settled: 'portalDropped',
				upstream: 0,
			},
			{
				name: 'an upstream redirect',
				answer: async () => await armedResponder(peerNowMs, intentFor('/redirect')),
				code: -32011,
				reason: 'blocked_redirect',
				settled: 'networkError',
				upstream: 1,
			},
			{
				name: 'an oversized upstream answer',
				answer: async () => await armedResponder(peerNowMs, intentFor('/oversized')),
				code: -32011,
				reason: 'response_too_large',
				settled: 'networkError',
				upstream: 1,
			},
			{
				name: 'a declined approval',
				answer: async (): Promise<PollResponder> => (call) => ({
					result: 'notDispatched',
					operationId: call.operationId,
					reason: 'declined',
				}),
				code: -32010,
				reason: 'declined',
				settled: null,
				upstream: 0,
			},
		])(
			'ends the wait on the original stream for $name',
			async ({ name, answer, code, reason, settled, upstream }) => {
				await planPendingStart(20);
				peers.pollResponder = await answer();
				const frames = await openWait('decided');
				const finalFrame = await finishWait(frames, 'decided');
				expect(finalFrame).toMatchObject({ id: 'decided', error: { code, data: { reason } } });
				expect(peers.upstreamCalls).toHaveLength(upstream);
				// The settle Central received, in its `McpSettledAmbiguity` code.
				const settles = peers.centralCalls
					.map((call) => call.body.call)
					.filter((call) => call.operation === 'settleOperation');
				expect(settles.map((call) => call.outcome)).toEqual(
					settled === null ? [] : [{ kind: 'ambiguous', reason: settled }],
				);
				observed[`decided:${name}`] = {
					error: errorOf(finalFrame),
					upstream: peers.upstreamCalls.length,
					settles,
				};
			},
			caseTimeoutMs,
		);
		it(
			'refuses a forged poll capability before Central is reached',
			async () => {
				await planPendingStart(30);
				peers.startPlan = {
					...peers.startPlan,
					pollCapability: 'pcv2.cm9vdC0x.AAAAAAAAAAAAAAAA.AAAA',
				};
				const frames = await openWait('forged');
				expect(await finishWait(frames, 'forged')).toMatchObject({
					id: 'forged',
					error: { code: -32012, data: { reason: 'poll_capability_forged' } },
				});
				expect(pollCount()).toBe(0);
				observed['forged'] = 'poll_capability_forged';
			},
			caseTimeoutMs,
		);
		it(
			'stops polling Central when the caller disconnects mid-wait',
			async () => {
				await planPendingStart(40);
				const disconnect = new AbortController();
				const frames = await openWait('disconnect', disconnect.signal);
				await protocolEvent(frames.next(), `${legName}: disconnect heartbeat 1`);
				peers.clock.advanceTo(
					await protocolEvent(peers.nextQuietSleep(), `${legName}: disconnect quiet 1`),
				);
				await protocolEvent(frames.next(), `${legName}: disconnect heartbeat 2`);
				// Quiet point: this tick's poll is answered and the wait sleeps again before the disconnect.
				await protocolEvent(peers.nextQuietSleep(), `${legName}: disconnect quiet 2`);
				const pollsBefore = pollCount();
				expect(pollsBefore).toBe(2);
				const closedBefore = peers.streamCloseCount();
				disconnect.abort();
				await frames.cancel().catch(() => undefined);
				if (legName === 'node') {
					// Barrier: a live wait always holds one outstanding sleep; this resolves only when the
					// Portal cancelled it, so a Portal that kept waiting would fail here.
					await protocolEvent(peers.clock.drained(), 'node: disconnect drained');
					peers.clock.advanceTo(peers.clock.nowMs() + 600_000);
					expect(pollCount()).toBe(pollsBefore);
				} else {
					// workerd learns of the disconnect when it next writes to the caller's stream, so the
					// test moves at most four ticks until the Portal reports the stream cancelled.
					const streamClosed = peers.waitForStreamCloseAfter(closedBefore);
					for (let probe = 0; probe < 4 && peers.streamCloseCount() === closedBefore; probe += 1) {
						const target = peers.clock.earliestTarget();
						if (target !== null) peers.clock.advanceTo(target);
						const outcome = await protocolEvent(
							Promise.race([
								streamClosed.then(() => 'closed' as const),
								peers.nextQuietSleep().then(() => 'parked' as const),
							]),
							`workerd: disconnect probe ${String(probe + 1)}`,
						);
						if (outcome === 'closed') break;
					}
					expect(peers.streamCloseCount()).toBeGreaterThan(closedBefore);
					await protocolEvent(peers.clock.drained(), 'workerd: disconnect drained');
					const pollsAfterDrain = pollCount();
					expect(pollsAfterDrain).toBeLessThanOrEqual(pollsBefore + 3);
					peers.clock.advanceTo(peers.clock.nowMs() + 600_000);
					expect(pollCount()).toBe(pollsAfterDrain);
					expect(peers.clock.pendingCount).toBe(0);
				}
				observed['disconnect'] = 'stopped';
			},
			caseTimeoutMs,
		);
		it(
			'refuses to unlock after the persisted Vault restarts with the wrong root key',
			async () => {
				peers.abortPendingSleeps();
				await leg.close();
				leg = await startPortalHostLeg(legName, {
					peers,
					vaultEnvironment,
					rootKeyRingJson: wrongRing,
					stateDirectory,
					waitIntervalMs,
				});
				const operationId = await planPendingStart(50, wrongRing);
				peers.pollResponder = await armedResponder(peerNowMs, intentFor('/mcp'));
				const frames = await openWait('wrong-kek');
				const finalFrame = await finishWait(frames, 'wrong-kek');
				expect(finalFrame).toMatchObject({
					id: 'wrong-kek',
					error: {
						code: -32012,
						data: { reason: 'dispatch_refused:credential_org_key_unavailable' },
					},
				});
				expect(peers.upstreamCalls).toHaveLength(0);
				const settles = peers.centralCalls
					.map(({ body }) => body)
					.filter(({ call }) => call.operation === 'settleOperation');
				expect(settles).toEqual([
					{
						organizationId: orgId,
						call: {
							operation: 'settleOperation',
							operationId,
							dispatchLeaseId: leaseId,
							outcome: { kind: 'ambiguous', reason: 'portalDropped' },
						},
					},
				]);
				observed['wrongRootKey'] = { error: errorOf(finalFrame), settles };
			},
			caseTimeoutMs,
		);
	},
);

describe('dual-host parity', () => {
	it(
		'observes identical normalized outcomes on workerd and Node',
		() => {
			const workerd = observations.get('workerd');
			const node = observations.get('node');
			expect(workerd).toBeDefined();
			expect(Object.keys(workerd ?? {}).length).toBeGreaterThanOrEqual(9);
			expect(node).toEqual(workerd);
		},
		caseTimeoutMs,
	);
});
