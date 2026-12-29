// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';

import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
	loadMachineHarnessSnapshots,
	setMachineProfilePolicyWithStepUp,
} from './machines-harnesses-calls';
import MachinesOnboardingChunk, {
	verifyAndPrepareOnboardingChallenge,
} from './machines-onboarding-chunk';
import {
	createOrganizationAdminLink,
	type OrganizationAdminLink,
} from './organization-admin-calls';
import {
	organizationId,
	firstOperationId,
	scriptedCentral,
	signedDevicePrompt,
	element,
	type ScriptedReply,
	secondFactorRequired,
} from './organization-admin-test-harness';
import { createPersonLinkStore } from './person-link-store';
import {
	deriveMachineSigningKid,
	buildChallengeTranscriptV2,
	buildDeviceCodeTranscriptV2,
	ONBOARDING_ENVELOPE_ALGORITHM_V2,
	sealOnboardingSecretForChallengeV2,
} from './pq-handoff-crypto';

beforeEach(() => {
	vi.stubGlobal('crypto', webcrypto);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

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
				weeklyQuotaFloorBps: 10000,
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
	expect(snapshot?.profiles[0]?.weeklyQuotaFloorBps).toBe(10000);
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

const pendingStatus = {
	result: 'status',
	state: 'pendingChallenge',
	ceremonyId: firstOperationId,
	expiresAtMs: 4_000_000_000_000,
	challenge: null,
	lastErrorCode: null,
} as const;

async function click(text: string): Promise<void> {
	const button = Array.from(document.querySelectorAll('button')).find(
		(item) => item.textContent === text,
	);
	if (!button) throw new Error('Missing ' + text);
	await act(async () => button.click());
}

async function mountOnboarding(
	reply: Parameters<typeof scriptedCentral>[0]['reply'],
	prompt: Awaited<ReturnType<typeof signedDevicePrompt>>,
	holdReply?: Parameters<typeof scriptedCentral>[0]['holdReply'],
	readMode: 'direct' | 'checked' = 'direct',
): Promise<{
	central: ReturnType<typeof scriptedCentral>;
	link: OrganizationAdminLink;
	dispose: () => Promise<void>;
}> {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	const central = scriptedCentral({ reply, ...(holdReply ? { holdReply } : {}) });
	const options = { organizationId, ports: central.ports };
	const store = readMode === 'checked' ? createPersonLinkStore(options) : undefined;
	const link = store?.link ?? createOrganizationAdminLink(options);
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	await act(async () =>
		root.render(
			createElement(MachinesOnboardingChunk, {
				machineId: prompt.challenge.machineId,
				machineLabel: 'Studio',
				enrollmentId: firstOperationId,
				initialHarness: 'codex',
				handoffKey: prompt.handoffKey,
				link,
				readLink: store?.checked ?? link,
				now: simulatedTimeMs,
				nextId: central.ports.nextId,
				confirmSecondFactor: async () => true,
				onClose: vi.fn(),
				onCompleted: vi.fn(),
			}),
		),
	);
	element('input[name="label"]', HTMLInputElement).value = 'Lab';
	return {
		central,
		link,
		dispose: async (): Promise<void> => {
			await act(async () => root.unmount());
			link.close();
			container.remove();
		},
	};
}

it.each([
	['pendingChallenge', 'Your Mac is preparing the sign-in.'],
	['challengeReady', 'I’ve signed in'],
	['envelopeRelayed', 'Check result'],
] as const)(
	'makes no Central call in ten minutes of %s',
	async (state, expected): Promise<void> => {
		const prompt = await signedDevicePrompt('DEVICE-42');
		vi.useFakeTimers({
			now: pendingStatus.expiresAtMs - 60_000,
			toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
		});
		const { central, link, dispose } = await mountOnboarding(
			({ body }) => ({
				kind: 'answer',
				body: {
					...pendingStatus,
					state: body.operation === 'readStatus' ? 'completed' : state,
					challenge: state === 'challengeReady' ? prompt.challenge : null,
				},
			}),
			prompt,
		);
		try {
			await click('Start onboarding');
			await vi.waitFor(() => expect(document.body.textContent).toContain(expected));
			await act(async () => {
				await vi.advanceTimersByTimeAsync(600_000);
			});
			await link.renewLink();
			expect(central.sent.map(({ body }) => body.operation)).toEqual(['begin']);
			if (state === 'pendingChallenge') {
				expect(document.body.textContent).toContain('The onboarding session expired.');
				expect(element('input[name="label"]', HTMLInputElement).value).toBe('Lab');
			} else {
				expect(document.body.textContent).toContain(expected);
				if (state === 'challengeReady') {
					expect(document.body.textContent).toContain('Challenge expired');
					await click('I’ve signed in');
					expect(document.body.textContent).toContain('"Lab" (Codex) is ready on Studio.');
					expect(central.sent.map(({ body }) => body.operation)).toEqual(['begin', 'readStatus']);
				}
			}
		} finally {
			await dispose();
		}
	},
);

it('coalesces a click and tab returns, then retries a lost check only on request', async (): Promise<void> => {
	const prompt = await signedDevicePrompt('DEVICE-42');
	vi.useFakeTimers({
		now: pendingStatus.expiresAtMs - 60_000,
		toFake: ['Date', 'setInterval', 'clearInterval'],
	});
	const visibility = vi.spyOn(document, 'visibilityState', 'get');
	const hold = Promise.withResolvers<void>();
	let reads = 0;
	const { central, link, dispose } = await mountOnboarding(
		({ body }) => {
			if (body.operation !== 'readStatus') return { kind: 'answer', body: pendingStatus };
			reads++;
			if (reads === 1) return { kind: 'close', code: 4104 };
			return {
				kind: 'answer',
				body: { ...pendingStatus, state: reads === 2 ? 'pendingChallenge' : 'completed' },
			};
		},
		prompt,
		({ body }) => (body.operation === 'readStatus' ? hold.promise : undefined),
	);
	const changeVisibility = async (state: DocumentVisibilityState): Promise<void> => {
		visibility.mockReturnValue(state);
		await act(async () => {
			document.dispatchEvent(new Event('visibilitychange'));
		});
	};
	try {
		await click('Start onboarding');
		await changeVisibility('hidden');
		expect(central.sent).toHaveLength(1);
		await click('Check now');
		expect(document.body.textContent).toContain('Checking…');
		await click('Check now');
		await changeVisibility('visible');
		await act(async () => {
			hold.resolve();
			await link.renewLink();
		});
		expect(document.body.textContent).toContain('Could not check. Try again.');
		expect(reads).toBe(1);
		await click('Check now');
		expect(document.body.textContent).toContain('Not ready yet. Checked at');
		await changeVisibility('visible');
		expect(document.body.textContent).toContain('"Lab" (Codex) is ready on Studio.');
		await changeVisibility('visible');
		await link.renewLink();
		expect(central.sent.map(({ body }) => body.operation)).toEqual([
			'begin',
			'readStatus',
			'readStatus',
			'readStatus',
		]);
	} finally {
		hold.resolve();
		await dispose();
	}
});

it.each([
	['direct', 'centralFault'],
	['checked', 'centralFault'],
	['direct', 'notPermitted'],
	['checked', 'notPermitted'],
] as const)('handles a %s status refusal of %s', async (readMode, reason): Promise<void> => {
	const prompt = await signedDevicePrompt('DEVICE-42');
	vi.useFakeTimers({
		now: pendingStatus.expiresAtMs - 60_000,
		toFake: ['Date', 'setInterval', 'clearInterval'],
	});
	let reads = 0;
	const { central, link, dispose } = await mountOnboarding(
		({ body }) => {
			if (body.operation !== 'readStatus') return { kind: 'answer', body: pendingStatus };
			if (++reads === 1) return { kind: 'refuse', reason: { kind: reason } };
			return { kind: 'answer', body: { ...pendingStatus, state: 'completed' } };
		},
		prompt,
		undefined,
		readMode,
	);
	try {
		await click('Start onboarding');
		await click('Check now');
		await link.renewLink();
		if (reason === 'centralFault') {
			expect(document.body.textContent).toContain('Could not check. Try again.');
			expect(central.sent.map(({ body }) => body.operation)).toEqual(['begin', 'readStatus']);
			await click('Check now');
			expect(document.body.textContent).toContain('"Lab" (Codex) is ready on Studio.');
			expect(central.sent.map(({ body }) => body.operation)).toEqual([
				'begin',
				'readStatus',
				'readStatus',
			]);
		} else {
			expect(document.body.textContent).toContain(
				'Could not confirm the onboarding result. Check the Mac before trying again.',
			);
			expect(central.sent.map(({ body }) => body.operation)).toEqual([
				'begin',
				'readStatus',
				'cancel',
			]);
			expect(central.sent.at(-1)?.body.ceremonyId).toBe(firstOperationId);
		}
	} finally {
		await dispose();
	}
});

it.each([
	[
		'refusal',
		{ kind: 'answer', body: { result: 'refused', reason: { kind: 'notMachineOwner' } } },
		'Only the Mac owner can onboard an account.',
	],
	[
		'wrong ceremony',
		{ kind: 'answer', body: { ...pendingStatus, ceremonyId: organizationId } },
		'signing key could not be verified',
	],
	['unreadable', { kind: 'answer', body: {} }, 'Could not check. Try again.'],
	['lost link', { kind: 'close', code: 4104 }, 'Could not check. Try again.'],
] as const)(
	'handles a single requested check with %s',
	async (_, reply: ScriptedReply, message): Promise<void> => {
		const prompt = await signedDevicePrompt('DEVICE-42');
		vi.useFakeTimers({
			now: pendingStatus.expiresAtMs - 60_000,
			toFake: ['Date', 'setInterval', 'clearInterval'],
		});
		const { central, link, dispose } = await mountOnboarding(
			({ body }) =>
				body.operation === 'readStatus' ? reply : { kind: 'answer', body: pendingStatus },
			prompt,
		);
		try {
			await click('Start onboarding');
			await click('Check now');
			await link.renewLink();
			expect(document.body.textContent).toContain(message);
			const operations = central.sent.map(({ body }) => body.operation);
			expect(operations).toEqual(
				message === 'Could not check. Try again.'
					? ['begin', 'readStatus']
					: ['begin', 'readStatus', 'cancel'],
			);
		} finally {
			await dispose();
		}
	},
);

it('explains the full reserve range when Central refuses a weekly floor', async () => {
	const central = scriptedCentral({
		reply: () => ({
			kind: 'answer',
			body: { result: 'refused', reason: { kind: 'invalidWeeklyQuotaFloor' } },
		}),
	});
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	try {
		expect(
			await setMachineProfilePolicyWithStepUp({
				link,
				nextId: central.ports.nextId,
				confirmSecondFactor: vi.fn(async () => true),
				machineId: organizationId,
				harness: 'claude',
				profileId: firstOperationId,
				weeklyQuotaFloorBps: 10000,
			}),
		).toEqual({ kind: 'failed', message: 'Choose a weekly reserve from 0% to 100%.' });
	} finally {
		link.close();
	}
});
