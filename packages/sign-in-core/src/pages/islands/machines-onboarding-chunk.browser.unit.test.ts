import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { it, expect, vi } from 'vitest';
import { page } from 'vitest/browser';

import { harnessAccountsCalls } from '#sign-in-core/person-link/harness-accounts-wire';

import { createOrganizationAdminLink } from './organization-admin-calls';
import {
	organizationId,
	firstOperationId,
	scriptedCentral,
} from './organization-admin-test-harness';

function base64(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes));
}

it('seals a setup token for the signing Mac and completes only after the submitted v2 envelope opens', async (): Promise<void> => {
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	const errors = vi.spyOn(console, 'error');
	const violations: string[] = [];
	const recordViolation = (event: SecurityPolicyViolationEvent): void => {
		violations.push(event.effectiveDirective);
	};
	document.addEventListener('securitypolicyviolation', recordViolation);
	const acknowledge = Promise.withResolvers<void>();
	let link: ReturnType<typeof createOrganizationAdminLink> | undefined;
	try {
		const { default: MachinesOnboardingChunk } = await import('./machines-onboarding-chunk');
		const { ml_dsa65 } = await import('@noble/post-quantum/ml-dsa.js');
		const { ml_kem768 } = await import('@noble/post-quantum/ml-kem.js');
		const {
			buildChallengeTranscriptV2,
			buildEnvelopeAadV2,
			buildAeadKeyInfoV2,
			deriveAeadKeyBytesV2,
			deriveMachineSigningKid,
			decodeStrictBase64,
			ONBOARDING_ENVELOPE_ALGORITHM_V2,
		} = await import('./pq-handoff-crypto');
		const signing = ml_dsa65.keygen();
		const kem = ml_kem768.keygen();
		const { subtle } = crypto;
		const kid = await deriveMachineSigningKid(signing.publicKey, subtle);
		const machineId = '019a3dce-2000-7000-8000-0000000000b1';
		const ceremonyId = '019a3dce-2000-7000-8000-0000000000c1';
		const expiresAtMs = 1_900_000_000_000;
		const context = {
			machineId,
			ceremonyId,
			expiresAtMs,
			kid,
			harness: 'claude',
			method: 'setup_token',
			algorithm: ONBOARDING_ENVELOPE_ALGORITHM_V2,
		} as const;
		const transcript = buildChallengeTranscriptV2(context, kem.publicKey);
		const challenge = {
			...context,
			kind: 'sealedMachineHandoff',
			method: 'setupToken',
			ephemeralMlKem768EkB64: base64(kem.publicKey),
			mlDsa65SignatureB64: base64(ml_dsa65.sign(transcript, signing.secretKey)),
		};
		const status = { result: 'status', ceremonyId, expiresAtMs, lastErrorCode: null };
		const central = scriptedCentral({
			reply: ({ call, body }) => {
				if (call !== 'machineOnboarding') throw new Error('Unexpected call');
				if (body.operation === 'begin')
					return { kind: 'answer', body: { ...status, state: 'challengeReady', challenge } };
				if (body.operation === 'submitEnvelope')
					return { kind: 'answer', body: { ...status, state: 'completed', challenge: null } };
				throw new Error('Unexpected onboarding operation');
			},
			holdReply: ({ body }) =>
				body.operation === 'submitEnvelope' ? acknowledge.promise : undefined,
		});
		link = createOrganizationAdminLink({ organizationId, ports: central.ports });
		const onCompleted = vi.fn();
		root.render(
			createElement(MachinesOnboardingChunk, {
				machineId,
				machineLabel: 'Lab Mac',
				enrollmentId: firstOperationId,
				initialHarness: 'claude',
				handoffKey: {
					kid,
					enrollmentId: firstOperationId,
					mlDsa65PublicKeyB64: base64(signing.publicKey),
				},
				link,
				readLink: link,
				now: () => expiresAtMs - 60000,
				nextId: central.ports.nextId,
				confirmSecondFactor: async () => true,
				onClose: vi.fn(),
				onCompleted,
			}),
		);
		await page.getByLabelText('Profile label').fill('Build');
		await page.getByLabelText('Method').selectOptions('setupToken');
		await page.getByRole('button', { name: 'Start onboarding' }).click();
		const input = page.getByLabelText('Setup token', { exact: true });
		await expect.element(input).toBeVisible();
		await expect.element(input).toHaveAttribute('type', 'password');
		expect(central.sent[0]?.body).toMatchObject({
			operation: 'begin',
			machineId,
			harness: 'claude',
			method: 'setupToken',
			profileLabel: 'Build',
		});
		const secret = 'synthetic-π-token';
		await input.fill(secret);
		await page.getByRole('button', { name: 'Seal & send to Mac' }).click();
		await expect.poll(() => central.sent.length).toBe(2);
		expect(onCompleted).not.toHaveBeenCalled();
		expect(JSON.stringify(central.sent)).not.toContain(secret);
		const submit = harnessAccountsCalls.machineOnboarding.body.parse(central.sent[1]?.body);
		if (submit.operation !== 'submitEnvelope') throw new Error('Expected an envelope submission');
		const { envelope } = submit;
		expect(envelope.ceremonyId).toBe(ceremonyId);
		expect(envelope.algorithm).toBe(ONBOARDING_ENVELOPE_ALGORITHM_V2);
		const ciphertext = decodeStrictBase64(envelope.kemCiphertextB64, 1088);
		const sharedSecret = ml_kem768.decapsulate(ciphertext, kem.secretKey);
		const keyBytes = await deriveAeadKeyBytesV2({
			subtle,
			sharedSecret,
			challengeTranscript: transcript,
			keyInfo: buildAeadKeyInfoV2(context, ciphertext),
		});
		const key = await subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
		sharedSecret.fill(0);
		keyBytes.fill(0);
		const plaintext = await subtle.decrypt(
			{
				name: 'AES-GCM',
				iv: decodeStrictBase64(envelope.nonceB64, 12),
				additionalData: buildEnvelopeAadV2(context, kem.publicKey, ciphertext),
				tagLength: 128,
			},
			key,
			decodeStrictBase64(envelope.aeadCiphertextB64, 65552),
		);
		expect(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)).toBe(secret);
		acknowledge.resolve();
		await expect
			.element(page.getByText('"Build" (Claude Code) is ready on Lab Mac.', { exact: true }))
			.toBeVisible();
		expect(onCompleted).toHaveBeenCalledTimes(1);
		expect(central.sent.map((request) => request.body.operation)).toEqual([
			'begin',
			'submitEnvelope',
		]);
		expect(violations).toEqual([]);
		expect(errors).not.toHaveBeenCalled();
	} finally {
		acknowledge.resolve();
		root.unmount();
		link?.close();
		container.remove();
		document.removeEventListener('securitypolicyviolation', recordViolation);
		errors.mockRestore();
	}
});
