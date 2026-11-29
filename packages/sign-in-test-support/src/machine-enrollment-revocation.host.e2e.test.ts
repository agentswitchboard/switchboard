import {
	epochMillisecondsSchema,
	oauthClient,
	uuid7Schema,
} from '@agent-collaboration/sign-in-core';
import {
	machineTokenClaimsSchema,
	machineTokenResponseSchema,
} from '@agent-collaboration/sign-in-core/better-auth';
import {
	createMemoryProofKeyStore,
	refreshFleetCli,
	requireFleetTarget,
	runFleetAdminCommand,
	signInFleetCli,
	type FleetAdminOutcome,
	type FleetCliSession,
} from '@agent-collaboration/sign-in-owner-cli';
import { eq } from 'drizzle-orm';
import { decodeJwt } from 'jose';
import type { WebSocket as WorkerWebSocket } from 'miniflare';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { useCentralProcessTeardown } from '#sign-in-test-support/test-fixtures/b2e/central-control-process';
import { jointCentralPin } from '#sign-in-test-support/test-fixtures/b2e/joint-central-pins';
import {
	jointCentralPublicOrigin,
	type JointFixture,
} from '#sign-in-test-support/test-fixtures/b2e/joint-fixture';
import {
	jointHost,
	jointSelected,
	startSelectedJoint,
} from '#sign-in-test-support/test-fixtures/b2e/joint-selection';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	controlledSignInClock,
	controlledSignInIds,
} from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { fleetCliIoFor } from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';
import { ensureLocalOwnerOrganization } from '#sign-in-test-support/test-fixtures/local-owner-organization';
import { assertMachineDeviceReplayResponse } from '#sign-in-test-support/test-fixtures/machine-device-replay-response';
import { signInConfirmedPeopleBrowser } from '#sign-in-test-support/test-fixtures/people-browser-login';
import { webSignInCrypto } from '#sign-in-test-support/test-fixtures/recording-sign-in-capabilities';

useControlledSignInClock();
// A case whose `finally` never runs leaves its central process running; this file's teardown ends it.
useCentralProcessTeardown();
const ownerEmail = 'owner@example.invalid';
const routerClientId = uuid7Schema.parse('019f0000-0000-7000-8000-00000000d230');
const machineAudience = `${jointCentralPublicOrigin}/machine`;
const machineId = '019f0000-0000-7000-8000-00000000d207';
const pendingMachineId = '019f0000-0000-7000-8000-00000000d208';
/** Central's close code for a link whose enrollment was revoked. */
const revokedLinkCode = 4101;
/** Central accepts a machine token this long past its `exp`. */
const machineTokenSkewSeconds = 60;
/** One second past central's second-factor window for a revocation. */
const pastSecondFactorWindowMs = 901_000;
const welcomeSchema = z.strictObject({
	kind: z.literal('welcome'),
	machineId: z.literal(machineId),
	centralTime: z.iso.datetime({ offset: true }),
	effectiveExpiresAt: z.iso.datetime({ offset: true }),
});
const deviceStartSchema = z.looseObject({ device_code: z.string(), user_code: z.string() });
const approvedSchema = z.strictObject({
	enrollmentId: z.uuidv7(),
	label: z.string(),
	allowedWorkspaces: z.array(z.uuidv7()),
});
const upgradeHeaders = {
	connection: 'Upgrade',
	upgrade: 'websocket',
	'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
	'sec-websocket-version': '13',
};

type LinkEvent =
	| { readonly kind: 'text'; readonly text: string }
	| { readonly kind: 'closed'; readonly code: number };

/** One machine link as the test reads it, whichever runtime carries it. */
interface MachineLink {
	readonly nextText: () => Promise<string>;
	readonly nextCloseCode: () => Promise<number>;
	readonly send: (text: string) => void;
	readonly close: () => void;
}
type MachineLinkAnswer =
	| { readonly kind: 'refused'; readonly status: number }
	| { readonly kind: 'opened'; readonly link: MachineLink };

function linkOf(props: {
	readonly next: () => Promise<LinkEvent>;
	readonly send: (text: string) => void;
	readonly close: () => void;
}): MachineLink {
	return {
		async nextText(): Promise<string> {
			const event = await props.next();
			if (event.kind !== 'text') throw new Error(`Link closed with ${String(event.code)}`);
			return event.text;
		},
		async nextCloseCode(): Promise<number> {
			const event = await props.next();
			if (event.kind !== 'closed') throw new Error(`Expected a close, got ${event.text}`);
			return event.code;
		},
		send: props.send,
		close: props.close,
	};
}

/** workerd pairing: the Mac dials sign-in's link route, which carries it to central over CENTRAL_LINK. */
async function openWorkerdMachineLink(
	joint: JointFixture,
	organizationId: string,
	bearer: string,
): Promise<MachineLinkAnswer> {
	const signIn = await joint.harness.miniflare.getWorker('sign-in');
	const response = await signIn.fetch(
		new URL(`/api/fleet/link/${organizationId}`, joint.harness.issuer).toString(),
		{ headers: { ...upgradeHeaders, authorization: `Bearer ${bearer}` } },
	);
	const socket: WorkerWebSocket | null = response.webSocket;
	if (response.status !== 101 || socket === null) {
		await response.body?.cancel();
		return { kind: 'refused', status: response.status };
	}
	const events: LinkEvent[] = [];
	const waiters: ((event: LinkEvent) => void)[] = [];
	const deliver = (event: LinkEvent): void => {
		const waiter = waiters.shift();
		if (waiter === undefined) events.push(event);
		else waiter(event);
	};
	socket.addEventListener('message', (event): void => {
		if (typeof event.data === 'string') deliver({ kind: 'text', text: event.data });
	});
	socket.addEventListener('close', (event): void => deliver({ kind: 'closed', code: event.code }));
	socket.accept();
	return {
		kind: 'opened',
		link: linkOf({
			next: async (): Promise<LinkEvent> =>
				events.shift() ??
				new Promise<LinkEvent>((resolveEvent): void => {
					waiters.push(resolveEvent);
				}),
			send: (text) => socket.send(text),
			close: () => socket.close(),
		}),
	};
}

/** The person declines the step-up central asks for. */
async function declineSecondFactor(): Promise<boolean> {
	return false;
}

function publicForm(body: Readonly<Record<string, string>>): RequestInit {
	return {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: '' },
		body: new URLSearchParams(body),
	};
}

describe.runIf(jointSelected)(
	`Machine enrollment revocation over the person link, ${jointHost} sign-in + real central at ${jointCentralPin.commit.slice(0, 10)}`,
	() => {
		it("the owner revokes a machine over the person link: central ends its link with 4101 and refuses it after, and sign-in's next refresh disables its client so the one after answers invalid_client", async (): Promise<void> => {
			// Arrange: the owner, the organization and the owner CLI's person-fleet session.
			let now = controlledSignInClock.now();
			const authenticatorClock = { now: () => epochMillisecondsSchema.parse(now) };
			const joint = await startSelectedJoint({
				authenticatorClock,
				machineLogin: { routerClientId, machineAudience },
			});
			const { harness } = joint;
			let link: MachineLink | undefined;
			try {
				await signInConfirmedPeopleBrowser({ harness, email: ownerEmail });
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
				await harness.settleDeferredWork();
				const io = fleetCliIoFor({ harness, cookie: harness.cookie(), now: () => now, sent: [] });
				const target = requireFleetTarget({ ...harness.target, organizationId });
				const store = createMemoryProofKeyStore(webSignInCrypto);
				let session: FleetCliSession = await signInFleetCli({ target, store, io });
				const revoke = async (
					enrollmentId: string,
					confirmSecondFactor: () => Promise<boolean>,
				): Promise<FleetAdminOutcome<'revokeOrganizationMachineEnrollment'>> =>
					runFleetAdminCommand({
						target,
						store,
						session,
						request: {
							call: 'revokeOrganizationMachineEnrollment',
							body: { operationId: controlledSignInIds.nextId(), enrollmentId },
						},
						io,
						confirmSecondFactor,
					});
				const confirmOwnerApp = async (): Promise<boolean> =>
					(await harness.totpAuthenticator.confirmApp(ownerEmail, harness.auth)).ok;

				// Arrange: one machine approved and redeemed through real central; one approved only.
				const approve = async (
					approvedMachineId: string,
				): Promise<{ readonly deviceCode: string; readonly enrollmentId: string }> => {
					const started = await harness.auth(
						'/api/auth/device/code',
						publicForm({
							client_id: routerClientId,
							machine_id: approvedMachineId,
							machine_label: 'Revocation proof Mac',
							organization_id: organizationId,
						}),
					);
					expect(started.status).toBe(200);
					const code = deviceStartSchema.parse(await started.json());
					const page = await harness.auth(
						`/device?user_code=${encodeURIComponent(code.user_code)}`,
					);
					expect(page.status).toBe(200);
					await page.arrayBuffer();
					const approved = await harness.auth('/api/auth/machine-login/approve', {
						method: 'POST',
						headers: { 'content-type': 'application/json', origin: harness.issuer },
						body: JSON.stringify({ userCode: code.user_code, allowedWorkspaces: [] }),
					});
					expect(approved.status).toBe(200);
					return {
						deviceCode: code.device_code,
						enrollmentId: approvedSchema.parse(await approved.json()).enrollmentId,
					};
				};
				const enrolled = await approve(machineId);
				const pending = await approve(pendingMachineId);
				const redeemed = await harness.auth(
					'/api/auth/oauth2/token',
					publicForm({
						grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
						client_id: routerClientId,
						device_code: enrolled.deviceCode,
					}),
				);
				expect(redeemed.status).toBe(200);
				const firstTokens = machineTokenResponseSchema.parse(await redeemed.json());
				expect(firstTokens.machine_client_id).toBe(enrolled.enrollmentId);
				const refresh = (refreshToken: string): Promise<Response> =>
					harness.auth(
						'/api/auth/oauth2/token',
						publicForm({
							grant_type: 'refresh_token',
							client_id: enrolled.enrollmentId,
							refresh_token: refreshToken,
						}),
					);
				// Only workerd central serves a Mac's link to this test: the Tokio launcher listens on its
				// private sign-in socket alone, which serves the person link but no machine link.
				const machineLinks = jointHost === 'cloudflare';
				const openLink = async (bearer: string): Promise<MachineLinkAnswer> =>
					openWorkerdMachineLink(joint, organizationId, bearer);

				// Act + Assert: an enrollment that was approved but never redeemed is not found.
				expect(await revoke(pending.enrollmentId, declineSecondFactor)).toEqual({
					kind: 'answered',
					answer: { result: 'notFound' },
				});

				// Act + Assert: past central's second-factor window, a declined step-up revokes nothing.
				now = epochMillisecondsSchema.parse(now + pastSecondFactorWindowMs);
				await joint.setJointTime(now);
				const refreshedSession = await refreshFleetCli({ target, store, io });
				if (refreshedSession === null) throw new Error('The owner CLI session did not refresh');
				session = refreshedSession;
				expect(await revoke(enrolled.enrollmentId, declineSecondFactor)).toEqual({
					kind: 'not-confirmed',
				});

				// Arrange: the machine refreshes at the new instant and opens its link to central.
				const renewed = await refresh(firstTokens.refresh_token);
				expect(renewed.status).toBe(200);
				const tokens = machineTokenResponseSchema.parse(await renewed.json());
				const claims = machineTokenClaimsSchema.parse(decodeJwt(tokens.access_token));
				if (machineLinks) {
					const opened = await openLink(tokens.access_token);
					if (opened.kind !== 'opened')
						throw new Error(`Machine link refused: ${String(opened.status)}`);
					link = opened.link;
					const welcome = welcomeSchema.parse(JSON.parse(await link.nextText()));
					expect(Date.parse(welcome.effectiveExpiresAt)).toBe(
						Math.min(claims.exp + machineTokenSkewSeconds, claims.grant_expires_at) * 1000,
					);
					link.send('ping');
					expect(await link.nextText()).toBe('pong');
				}

				// Act: the owner confirms the app when central asks, and the CLI's retry revokes.
				const revoked = await revoke(enrolled.enrollmentId, confirmOwnerApp);

				// Assert: central revoked it and ended the open link; a second revoke finds it ended.
				expect(revoked).toEqual({ kind: 'answered', answer: { result: 'revoked' } });
				if (link !== undefined) expect(await link.nextCloseCode()).toBe(revokedLinkCode);
				expect(await revoke(enrolled.enrollmentId, confirmOwnerApp)).toEqual({
					kind: 'answered',
					answer: { result: 'alreadyEnded' },
				});
				if (machineLinks) {
					const rejoined = await openLink(tokens.access_token);
					if (rejoined.kind !== 'opened') throw new Error('Expected a terminal machine link');
					try {
						expect(await rejoined.link.nextCloseCode()).toBe(revokedLinkCode);
					} finally {
						rejoined.link.close();
					}
				}

				// Act + Assert: sign-in's next refresh learns the end from central and disables the client.
				// Central refuses enrollmentNotActive. Sign-in releases exactly the documented 400
				// invalid_grant, which the Router's renewal retires its stored enrollment on.
				const enrollmentEnded = await refresh(tokens.refresh_token);
				expect(enrollmentEnded.status).toBe(400);
				expect(await enrollmentEnded.clone().json()).toEqual({ error: 'invalid_grant' });
				await assertMachineDeviceReplayResponse('refresh-invalid_grant', enrollmentEnded);
				expect(
					await harness.database
						.select({ disabled: oauthClient.disabled })
						.from(oauthClient)
						.where(eq(oauthClient.clientId, enrolled.enrollmentId)),
				).toEqual([{ disabled: true }]);
				await assertMachineDeviceReplayResponse(
					'refresh-invalid_client',
					await refresh(tokens.refresh_token),
				);
			} finally {
				link?.close();
				await joint.close();
			}
		});
	},
);
