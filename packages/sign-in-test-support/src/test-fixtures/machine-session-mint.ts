import {
	epochMillisecondsSchema,
	mcpSessionTokenPath,
	uuid7Schema,
} from '@agent-collaboration/sign-in-core';
import {
	decideDeviceLoginSchema,
	decideMachineTokenSchema,
	machineTokenResponseSchema,
} from '@agent-collaboration/sign-in-core/better-auth';
import { decodeJwt } from 'jose';
import { expect } from 'vitest';
import { z } from 'zod';

import {
	controlledSignInClock,
	controlledSignInIds,
} from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import {
	sendExactly,
	type MintAnswer,
} from '#sign-in-test-support/test-fixtures/direct-person-link';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';

const routerClientId = uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000f2');
const machineAudience = 'https://central.example.invalid/machine';

/** What the controlled central answers every enrollment decision until it is told otherwise. */
type EnrollmentAnswer =
	| { readonly kind: 'grant'; readonly lifetimeSeconds: number }
	| { readonly kind: 'refuse'; readonly reason: 'enrollmentNotActive' }
	| { readonly kind: 'unavailable' };

export interface EnrolledMachine {
	readonly machineId: string;
	readonly enrollmentId: string;
	readonly accessToken: string;
}

export interface MachineSessionMintFixture {
	readonly harness: Awaited<ReturnType<typeof startLocalAuthHarness>>;
	readonly organizationId: string;
	/** The body every mint sends. */
	readonly session: { readonly centralSessionId: string; readonly routerRunId: string };
	readonly now: () => number;
	readonly advanceClock: (seconds: number) => Promise<void>;
	readonly decideWith: (answer: EnrollmentAnswer) => void;
	/** How many enrollment decisions central has been asked for. */
	readonly decisions: () => number;
	/** A real device login, approved by the owner, from an address of its own. */
	readonly enroll: () => Promise<EnrolledMachine>;
	/** A mint from the harness's current address, with exactly these headers. */
	readonly mint: (
		machine: EnrolledMachine,
		request: {
			readonly workspaceId: string;
			readonly organizationId?: string;
			readonly headers?: Readonly<Record<string, string>>;
		},
	) => Promise<MintAnswer>;
}

export async function setupMachineSessionMint(): Promise<MachineSessionMintFixture> {
	let milliseconds = Number(controlledSignInClock.now());
	let answer: EnrollmentAnswer = { kind: 'grant', lifetimeSeconds: 3600 };
	let decisions = 0;
	const machinesByEnrollment = new Map<string, string>();
	const harness = await startLocalAuthHarness({
		turnstileSecret: 'published-test',
		authenticatorClock: { now: () => epochMillisecondsSchema.parse(milliseconds) },
		machineLogin: { routerClientId, machineAudience },
		machineDecisions: async (request): Promise<Response> => {
			const input: unknown = await request.json();
			if (new URL(request.url).pathname === '/internal/device-login-decisions') {
				const approval = decideDeviceLoginSchema.parse(input);
				const enrollmentId = controlledSignInIds.nextId();
				machinesByEnrollment.set(enrollmentId, approval.machineId);
				return Response.json({
					result: 'approved',
					enrollmentId,
					label: approval.label,
					allowedWorkspaces: approval.allowedWorkspaces,
				});
			}
			const { enrollmentId } = decideMachineTokenSchema.parse(input);
			decisions += 1;
			if (answer.kind === 'unavailable') return new Response(null, { status: 503 });
			if (answer.kind === 'refuse')
				return Response.json({ result: 'refuse', reason: { kind: answer.reason } });
			const decidedAt = Math.floor(milliseconds / 1000);
			return Response.json({
				result: 'grant',
				machineId: machinesByEnrollment.get(enrollmentId),
				enrollmentId,
				decidedAt,
				grantExpiresAt: decidedAt + answer.lifetimeSeconds,
			});
		},
	});
	try {
		harness.centralProvisioning.replyWith('provisioned');
		harness.centralProvisioning.replyToPushesWith('acknowledge');
		const organizationId = z
			.object({ organization_id: z.uuidv7() })
			.parse(decodeJwt(await harness.ownerToken())).organization_id;
		await harness.settleDeferredWork();
		const session = {
			centralSessionId: controlledSignInIds.nextId(),
			routerRunId: controlledSignInIds.nextId(),
		};
		const postForm = (
			machineId: string,
			path: string,
			form: Readonly<Record<string, string>>,
		): Promise<Response> =>
			harness.authAsBrowser(machineId, path, {
				method: 'POST',
				headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: '' },
				body: new URLSearchParams(form),
			});
		return {
			harness,
			organizationId,
			session,
			now: () => milliseconds,
			async advanceClock(seconds): Promise<void> {
				milliseconds += seconds * 1000;
				const moved = await harness.auth('/__auth-proof/set-clock', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ milliseconds }),
				});
				expect(moved.status).toBe(200);
			},
			decideWith(next): void {
				answer = next;
			},
			decisions: () => decisions,
			async enroll(): Promise<EnrolledMachine> {
				const machineId = controlledSignInIds.nextId();
				const started = await postForm(machineId, '/api/auth/device/code', {
					client_id: routerClientId,
					machine_id: machineId,
					machine_label: 'Session proof device',
					organization_id: organizationId,
				});
				expect(started.status).toBe(200);
				const device = z
					.object({ user_code: z.string(), device_code: z.string() })
					.parse(await started.json());
				const page = await harness.authAsBrowser(
					machineId,
					`/device?user_code=${encodeURIComponent(device.user_code)}`,
				);
				expect(page.status).toBe(200);
				const approved = await harness.authAsBrowser(machineId, '/api/auth/machine-login/approve', {
					method: 'POST',
					headers: { 'content-type': 'application/json', origin: harness.issuer },
					body: JSON.stringify({ userCode: device.user_code, allowedWorkspaces: [] }),
				});
				expect(approved.status).toBe(200);
				const granted = await postForm(machineId, '/api/auth/oauth2/token', {
					grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
					client_id: routerClientId,
					device_code: device.device_code,
				});
				expect(granted.status).toBe(200);
				const tokens = machineTokenResponseSchema.parse(await granted.json());
				return {
					machineId,
					enrollmentId: tokens.machine_client_id,
					accessToken: tokens.access_token,
				};
			},
			// `fetch` would add `Sec-Fetch-Mode`, which this route refuses as a browser's.
			mint: async (machine, request) =>
				sendExactly({
					url: new URL(
						mcpSessionTokenPath({
							organizationId: request.organizationId ?? organizationId,
							workspaceId: request.workspaceId,
						}),
						harness.issuer,
					),
					method: 'POST',
					headers: {
						authorization: `Bearer ${machine.accessToken}`,
						'content-type': 'application/json',
						...request.headers,
					},
					body: JSON.stringify(session),
				}),
		};
	} catch (error) {
		await harness.close();
		throw error;
	}
}
