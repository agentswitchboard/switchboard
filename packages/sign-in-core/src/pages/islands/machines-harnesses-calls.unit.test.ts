import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { expect, it, vi } from 'vitest';

import {
	loadMachineHarnessSnapshots,
	setMachineProfilePolicyWithStepUp,
} from './machines-harnesses-calls';
import { verifyAndPrepareOnboardingChallenge } from './machines-onboarding-chunk';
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
it('authenticates both signed prompts against the pinned enrollment before displaying them', async (): Promise<void> => {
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
it('prepares read-only local and vault instructions without creating a secret prompt', async (): Promise<void> => {
	const input = { ...target, handoffKey: null };
	expect(
		await verifyAndPrepareOnboardingChallenge({
			...input,
			challenge: { kind: 'localCliInstruction', commandHint: 'login' },
		}),
	).toMatchObject({ kind: 'awaitingLocalCli', commandHint: 'login' });
	expect(
		await verifyAndPrepareOnboardingChallenge({
			...input,
			challenge: { kind: 'cloudVaultBind', vaultAccountId: 'vault' },
		}),
	).toMatchObject({ kind: 'awaitingCloudVaultBind', vaultAccountId: 'vault' });
});
it('loads all pages and retries only the requested policy field with the same operation after confirmation', async (): Promise<void> => {
	const cursor = {
		machineId: organizationId,
		harness: 'claude',
		scopeKey: 'personal:' + organizationId,
	};
	const row = {
		...cursor,
		enrollmentId: firstOperationId,
		observedAtMs: 1,
		routerRunId: organizationId,
		handoffKey: null,
		profiles: [],
		snapshotRevision: '1',
		exhaustion: {
			exhaustionEpisodeStateTag: 'available',
			usableCount: 0,
			blockedCount: 0,
			blockedWithCreditsCount: 0,
			earliestResetAtMs: null,
			timeUntilEarliestResetMs: null,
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
	expect(result.snapshotsByMachineId[organizationId]?.[0]?.exhaustion.exhaustionEpisodeState).toBe(
		'available',
	);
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
