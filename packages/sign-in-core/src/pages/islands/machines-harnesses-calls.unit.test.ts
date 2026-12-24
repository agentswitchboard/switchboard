import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { expect, it, vi } from 'vitest';

import {
	loadMachineHarnessSnapshots,
	setMachineProfilePolicyWithStepUp,
} from './machines-harnesses-calls';
import {
	onboardingStatusUpdates,
	verifyAndPrepareOnboardingChallenge,
} from './machines-onboarding-chunk';
import { createOrganizationAdminLink } from './organization-admin-calls';
import {
	organizationId,
	firstOperationId,
	scriptedCentral,
	secondFactorRequired,
} from './organization-admin-test-harness';
import {
	deriveMachineSigningKid,
	buildChallengeTranscriptV2,
	buildDeviceCodeTranscriptV2,
	ONBOARDING_ENVELOPE_ALGORITHM_V2,
	sealOnboardingSecretForChallengeV2,
} from './pq-handoff-crypto';

const target = {
	machineId: organizationId,
	enrollmentId: firstOperationId,
	ceremonyId: firstOperationId,
	harness: 'claude',
	expiresAtMs: 3000,
	nowMs: 2000,
} as const;
function b64(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes));
}
it('authenticates both signed prompts against the enrolled Central key before displaying them', async (): Promise<void> => {
	const machine = ml_dsa65.keygen();
	const kid = await deriveMachineSigningKid(machine.publicKey, crypto.subtle);
	const handoffKey = {
		kid,
		enrollmentId: target.enrollmentId,
		mlDsa65PublicKeyB64: b64(machine.publicKey),
	};
	const device = {
		...target,
		kid,
		kind: 'signedDeviceCode',
		verificationUri: 'https://example.invalid/login',
		userCode: 'DEV-CODE',
	} as const;
	const signed = {
		...device,
		mlDsa65SignatureB64: b64(ml_dsa65.sign(buildDeviceCodeTranscriptV2(device), machine.secretKey)),
	};
	const kem = ml_kem768.keygen();
	const context = {
		...target,
		kid,
		method: 'setup_token',
		authorizationUri: null,
		algorithm: ONBOARDING_ENVELOPE_ALGORITHM_V2,
	} as const;
	const sealed = {
		...context,
		kind: 'sealedMachineHandoff',
		method: 'setupToken',
		ephemeralMlKem768EkB64: b64(kem.publicKey),
		mlDsa65SignatureB64: b64(
			ml_dsa65.sign(buildChallengeTranscriptV2(context, kem.publicKey), machine.secretKey),
		),
	} as const;
	for (const challenge of [signed, sealed]) {
		const input = { ...target, handoffKey, challenge };
		const result = await verifyAndPrepareOnboardingChallenge(input);
		expect(result).not.toHaveProperty('authorizationUri');
		expect(result).toMatchObject(
			challenge === signed
				? { kind: 'awaitingDeviceCode', userCode: 'DEV-CODE', expiresInMs: 1000 }
				: { kind: 'awaitingSecretInput', method: 'setupToken', expiresInMs: 1000 },
		);
		for (const patch of [
			{ handoffKey: null },
			{ handoffKey: { ...handoffKey, kid: 'wrong' } },
			{ enrollmentId: 'other' },
			{ machineId: 'other' },
			{ ceremonyId: 'other' },
			{ harness: 'cursor' },
			{ handoffKey: { ...handoffKey, mlDsa65PublicKeyB64: 'bad' } },
			{ challenge: { ...challenge, mlDsa65SignatureB64: b64(new Uint8Array(3309)) } },
		] as const) {
			const refused = await verifyAndPrepareOnboardingChallenge({ ...input, ...patch });
			expect(refused.kind).toBe('failed');
			expect(refused).not.toHaveProperty('userCode');
		}
		expect((await verifyAndPrepareOnboardingChallenge({ ...input, nowMs: 3000 })).kind).toBe(
			'expired',
		);
	}
	expect(
		(
			await verifyAndPrepareOnboardingChallenge({
				...target,
				handoffKey,
				challenge: { ...signed, userCode: 'altered' },
			})
		).kind,
	).toBe('failed');
	expect(
		(
			await verifyAndPrepareOnboardingChallenge({
				...target,
				handoffKey,
				challenge: { ...sealed, method: 'nativeApiKey' },
			})
		).kind,
	).toBe('failed');
	const result = await sealOnboardingSecretForChallengeV2({
		challenge: { ...sealed, method: 'setup_token' },
		expectedMachineId: target.machineId,
		expectedHarness: target.harness,
		expectedCeremonyId: target.ceremonyId,
		nowMs: 2000,
		pinnedMachinePublicKeyB64: handoffKey.mlDsa65PublicKeyB64,
		secret: 'example',
	});
	expect(result).toMatchObject({
		ok: true,
		envelope: { algorithm: context.algorithm, ceremonyId: target.ceremonyId },
	});
});
it.each(['https://Sign-In.example:443/auth?state=%2f', 'http://example.test/auth'])(
	'checks the signed paste address before displaying %s',
	async (authorizationUri): Promise<void> => {
		const machine = ml_dsa65.keygen();
		const kem = ml_kem768.keygen();
		const kid = await deriveMachineSigningKid(machine.publicKey, crypto.subtle);
		const context = {
			...target,
			kid,
			method: 'browser_code_paste',
			authorizationUri,
			algorithm: ONBOARDING_ENVELOPE_ALGORITHM_V2,
		} as const;
		const result = await verifyAndPrepareOnboardingChallenge({
			...target,
			method: 'browserCodePaste',
			handoffKey: {
				kid,
				enrollmentId: target.enrollmentId,
				mlDsa65PublicKeyB64: b64(machine.publicKey),
			},
			challenge: {
				...context,
				kind: 'sealedMachineHandoff',
				method: 'browserCodePaste',
				ephemeralMlKem768EkB64: b64(kem.publicKey),
				mlDsa65SignatureB64: b64(
					ml_dsa65.sign(buildChallengeTranscriptV2(context, kem.publicKey), machine.secretKey),
				),
			},
		});
		if (authorizationUri.startsWith('http:'))
			expect(result).toEqual({
				kind: 'failed',
				message: 'The sign-in address from this Mac could not be verified. Start onboarding again.',
			});
		else
			expect(result).toMatchObject({
				kind: 'awaitingSecretInput',
				method: 'browserCodePaste',
				authorizationUri,
			});
	},
);

it('loads all pages and retries only the requested policy field with the same operation after confirmation', async (): Promise<void> => {
	const cursor = {
		machineId: organizationId,
		harness: 'claude',
	};
	const row = {
		...cursor,
		enrollmentId: firstOperationId,
		observedAtMs: 1,
		routerRunId: organizationId,
		handoffKey: null,
		profiles: [
			{
				profileId: firstOperationId,
				principalSlotId: null,
				principalState: 'authenticated',
				label: 'Team',
				harness: cursor.harness,
				ownerPersonId: organizationId,
				authMethod: 'oauth',
				extensionDiscoveries: [],
				adminStatus: 'enabled',
				healthState: 'healthy',
				runtimeState: 'ready',
				creditPolicy: 'allow',
				creditsSummary: { kind: 'none' },
				creditsBlockedByPolicy: false,
				weeklyQuotaFloorBps: null,
				windows: [
					{
						kind: 'weekly',
						windowMinutes: 10080,
						remainingBps: 1200,
						remainingPercent: 12,
						resetsAtMs: 60001,
						timeUntilResetMs: 60000,
					},
				],
				ineligibilityReason: null,
				load: {
					activeSessions: 0,
					inFlightReservations: 0,
					fiveMinLoadUnits: 0,
					runRateBpsPerHour: null,
					confidence: 'unknown',
				},
			},
		],
		snapshotRevision: '1',
		exhaustion: {
			exhaustionEpisodeStateTag: 'available',
			usableCount: 1,
			blockedCount: 0,
			blockedWithCreditsCount: 0,
			earliestResetAtMs: 60001,
			timeUntilEarliestResetMs: 60000,
			reasons: [],
		},
	};
	const central = scriptedCentral({
		reply: ({ call, body, link }) => ({
			kind: 'answer',
			body:
				call === 'listMachineHarnessSnapshots'
					? { result: 'page', snapshots: body.after ? [row] : [], next: body.after ? null : cursor }
					: link === 1
						? secondFactorRequired
						: { result: 'applied', profileId: firstOperationId },
		}),
	});
	const client = {
		link: createOrganizationAdminLink({ organizationId, ports: central.ports }),
		nextId: central.ports.nextId,
	};
	const result = await loadMachineHarnessSnapshots(client);
	if (result.kind !== 'loaded') throw new Error(result.message);
	const snapshot = result.snapshotsByMachineId[organizationId]?.[0];
	expect(snapshot?.exhaustion).toMatchObject({
		exhaustionEpisodeState: 'available',
		earliestResetAtMs: 60001,
	});
	expect(snapshot?.exhaustion).not.toHaveProperty('timeUntilEarliestResetMs');
	const window = snapshot?.profiles[0]?.windows[0];
	expect(window?.resetsAtMs).toBe(60001);
	expect(window).not.toHaveProperty('timeUntilResetMs');
	const confirmSecondFactor = vi.fn(async () => true);
	expect(
		await setMachineProfilePolicyWithStepUp({
			...client,
			confirmSecondFactor,
			machineId: organizationId,
			harness: 'claude',
			profileId: firstOperationId,
			weeklyQuotaFloorBps: null,
		}),
	).toEqual({ kind: 'applied' });
	expect(confirmSecondFactor).toHaveBeenCalledTimes(1);
	expect(central.sent[2]?.body).toStrictEqual(central.sent[3]?.body);
	expect(central.sent[2]?.body).not.toHaveProperty('creditPolicy');
	expect(central.sent[2]?.body.weeklyQuotaFloorBps).toBeNull();
	client.link.close();
});

it('refuses an HTTP device link even when the pinned machine signed that exact URI', async (): Promise<void> => {
	const machine = ml_dsa65.keygen();
	const kid = await deriveMachineSigningKid(machine.publicKey, crypto.subtle);
	const device = {
		...target,
		kind: 'signedDeviceCode',
		kid,
		verificationUri: 'http://auth.example.invalid/device',
		userCode: 'DEV-CODE',
	} as const;
	const transcript = buildDeviceCodeTranscriptV2(device);
	const signature = ml_dsa65.sign(transcript, machine.secretKey);
	expect(ml_dsa65.verify(signature, transcript, machine.publicKey)).toBe(true);
	const result = await verifyAndPrepareOnboardingChallenge({
		...target,
		handoffKey: {
			kid,
			enrollmentId: target.enrollmentId,
			mlDsa65PublicKeyB64: b64(machine.publicKey),
		},
		challenge: { ...device, mlDsa65SignatureB64: b64(signature) },
	});
	expect(result).toEqual({
		kind: 'failed',
		message: 'Signed device-code verification failed. Do not enter this code.',
	});
});

it.each(['deviceCode', 'setupToken', 'browserCodePaste', 'nativeApiKey'] as const)(
	'rejects unsigned CLI instructions for %s even with an enrolled key',
	async (method): Promise<void> => {
		const handoffKey = {
			kid: 'registered',
			enrollmentId: target.enrollmentId,
			mlDsa65PublicKeyB64: b64(new Uint8Array(1952)),
		};
		const result = await verifyAndPrepareOnboardingChallenge({
			...target,
			method,
			handoffKey,
			challenge: { kind: 'localCliInstruction', commandHint: 'untrusted' },
		});
		expect(result.kind).toBe('failed');
		expect(result).not.toHaveProperty('commandHint');
	},
);

function simulatedTimeMs(): number {
	const clock = vi.getMockedSystemTime();
	if (!clock) throw new Error('Expected a controlled clock');
	return clock.getTime();
}

it.each(['pendingChallenge', 'envelopeRelayed'] as const)(
	'polls %s beyond five seconds and recovers from transient status loss',
	async (state): Promise<void> => {
		vi.useFakeTimers({ now: 0 });
		const initial = {
			result: 'status',
			state,
			ceremonyId: firstOperationId,
			expiresAtMs: 15000,
			challenge: null,
			lastErrorCode: null,
		} as const;
		const central = scriptedCentral({
			reply: () => ({
				kind: 'answer',
				body: {
					...initial,
					state: state === 'pendingChallenge' ? 'challengeReady' : 'completed',
					challenge:
						state === 'pendingChallenge'
							? { kind: 'localCliInstruction', commandHint: 'example login' }
							: null,
				},
			}),
		});
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
		const times: number[] = [];

		const send = vi.spyOn(link, 'sendOnce');
		for (let poll = 1; poll <= 12; poll++) {
			if (poll === 3 || poll === 4 || poll === 5 || poll === 10)
				send.mockResolvedValueOnce({ kind: 'unavailable' });
			else if (poll === 11) send.mockRejectedValueOnce(new Error('transient'));
			else send.mockResolvedValueOnce({ kind: 'answered', answer: initial });
		}
		try {
			const updates = onboardingStatusUpdates({
				initial,
				signal: new AbortController().signal,
				readLink: link,
				now: simulatedTimeMs,
			});
			for (let count = 0; count < 9; count++) {
				const step = updates.next();
				await vi.runAllTimersAsync();
				const entry = await step;
				if (entry.done) throw new Error('Stopped polling before the deadline');
				times.push(simulatedTimeMs());
				if (count === 8)
					expect(entry.value).toMatchObject({
						result: 'status',
						state: state === 'pendingChallenge' ? 'challengeReady' : 'completed',
					});
				else expect(entry.value).toMatchObject(initial);
			}
			expect(times).toEqual([0, 500, 1000, 3000, 3500, 4000, 4500, 7000, 8000]);
			expect(send).toHaveBeenCalledTimes(13);
			expect(central.sent[0]?.body).toEqual({
				operation: 'readStatus',
				ceremonyId: firstOperationId,
			});
		} finally {
			send.mockRestore();
			link.close();
			vi.useRealTimers();
		}
	},
);

it.each([
	['expiry', 1200, 2, 'expired'],
	['four consecutive failures', 20000, 4, 'failed'],
] as const)('stops polling at %s', async (_, expiresAtMs, count, kind): Promise<void> => {
	vi.useFakeTimers({ now: 0 });
	const central = scriptedCentral({
		linkOpens: false,
		reply: () => {
			throw new Error('No open link');
		},
	});
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	const reads = vi.spyOn(link, 'sendOnce');
	try {
		const updates = onboardingStatusUpdates({
			initial: {
				result: 'status',
				state: 'pendingChallenge',
				ceremonyId: firstOperationId,
				expiresAtMs,
				challenge: null,
				lastErrorCode: null,
			},
			readLink: link,
			now: simulatedTimeMs,
			signal: new AbortController().signal,
		});
		await updates.next();
		const terminal = updates.next();
		await vi.runAllTimersAsync();
		expect(await terminal).toMatchObject({ value: { result: 'error', state: { kind } } });
		expect(reads).toHaveBeenCalledTimes(count);
		expect((await updates.next()).done).toBe(true);
	} finally {
		reads.mockRestore();
		link.close();
		vi.useRealTimers();
	}
});
