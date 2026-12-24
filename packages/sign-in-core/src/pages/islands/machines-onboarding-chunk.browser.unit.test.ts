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

const pasteUri = 'https://Sign-In.example:443/auth?state=%2f';

it.each([
	{
		method: 'setupToken',
		tag: 'setup_token',
		authorizationUri: null,
		label: 'Setup token',
		swap: false,
	},
	{
		method: 'browserCodePaste',
		tag: 'browser_code_paste',
		authorizationUri: pasteUri,
		label: 'Browser authorization code',
		swap: false,
	},
	{
		method: 'browserCodePaste',
		tag: 'browser_code_paste',
		authorizationUri: pasteUri,
		label: 'Browser authorization code',
		swap: true,
	},
] as const)(
	'opens the envelope only for an authenticated $method challenge (address swapped=$swap)',
	async ({ method, tag, authorizationUri, label, swap }): Promise<void> => {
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
				method: tag,
				authorizationUri,
				algorithm: ONBOARDING_ENVELOPE_ALGORITHM_V2,
			} as const;
			const transcript = buildChallengeTranscriptV2(context, kem.publicKey);
			const challenge = {
				...context,
				kind: 'sealedMachineHandoff',
				method,
				authorizationUri: swap ? 'https://other.example/auth' : authorizationUri,
				ephemeralMlKem768EkB64: base64(kem.publicKey),
				mlDsa65SignatureB64: base64(ml_dsa65.sign(transcript, signing.secretKey)),
			};
			const status = { result: 'status', ceremonyId, expiresAtMs, lastErrorCode: null };
			let relayed = false;
			let pendingReads = 0;
			let relayedReads = 0;
			const start = expiresAtMs - 60000;
			let clock = start;
			const central = scriptedCentral({
				reply: ({ call, body }) => {
					if (call !== 'machineOnboarding') throw new Error('Unexpected call');
					if (body.operation === 'begin')
						return {
							kind: 'answer',
							body: { ...status, state: 'pendingChallenge', challenge: null },
						};
					if (body.operation === 'submitEnvelope') {
						relayed = true;
						return {
							kind: 'answer',
							body: { ...status, state: 'envelopeRelayed', challenge: null },
						};
					}
					if (body.operation !== 'readStatus') throw new Error('Unexpected onboarding operation');
					if (relayed)
						return {
							kind: 'answer',
							body: {
								...status,
								state: ++relayedReads === 13 ? 'completed' : 'envelopeRelayed',
								challenge: null,
							},
						};
					pendingReads++;
					if (pendingReads === 3) return { kind: 'close', code: 4104 };
					return {
						kind: 'answer',
						body:
							pendingReads === 13
								? { ...status, state: 'challengeReady', challenge }
								: { ...status, state: 'pendingChallenge', challenge: null },
					};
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
					now: () => clock,
					pollIntervalMs: (index: number): number => {
						clock += index < 10 ? 500 : 1000;
						return 0;
					},
					nextId: central.ports.nextId,
					confirmSecondFactor: async () => true,
					onClose: vi.fn(),
					onCompleted,
				}),
			);
			await page.getByLabelText('Profile label').fill('Build');
			await page.getByLabelText('Method').selectOptions(method);
			await page.getByRole('button', { name: 'Start onboarding' }).click();
			const signIn = page.getByRole('link', { name: 'Open sign-in page' });
			if (swap) {
				await expect.element(page.getByText(/signing key could not be verified/u)).toBeVisible();
				expect(
					page.getByRole('dialog').element().querySelector('a[href],input[name="secret"]'),
				).toBeNull();
				expect(central.sent[0]?.body).toMatchObject({
					operation: 'begin',
					method: 'browserCodePaste',
				});
				expect(central.sent.some(({ body }) => body.operation === 'submitEnvelope')).toBe(false);
				expect(onCompleted).not.toHaveBeenCalled();
				return;
			}
			const input = page.getByLabelText(label, { exact: true });
			await expect.element(input).toBeVisible();
			await expect.element(input).toHaveAttribute('type', 'password');
			if (authorizationUri !== null) {
				await expect.element(signIn).toBeVisible();
				expect(signIn.element().getAttribute('href')).toBe(authorizationUri);
			}
			expect(pendingReads).toBe(13);
			expect(clock - start).toBe(8000);
			expect(central.sent[0]?.body).toMatchObject({
				operation: 'begin',
				machineId,
				harness: 'claude',
				method,
				profileLabel: 'Build',
			});
			const secret = authorizationUri === null ? 'synthetic-π-token' : 'synthetic-paste-code';
			await input.fill(secret);
			await page.getByRole('button', { name: 'Seal & send to Mac' }).click();
			await expect.poll(() => central.sent.at(-1)?.body.operation).toBe('submitEnvelope');
			expect(onCompleted).not.toHaveBeenCalled();
			expect(
				page.getByRole('dialog').element().querySelector('input[name="secret"],a[href]'),
			).toBeNull();
			expect(JSON.stringify(central.sent)).not.toContain(secret);
			const submit = harnessAccountsCalls.machineOnboarding.body.parse(central.sent.at(-1)?.body);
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
			expect(relayedReads).toBe(13);
			expect(clock - start).toBe(16000);
			expect(central.sent.map((request) => request.body.operation)).toEqual([
				'begin',
				...Array<string>(13).fill('readStatus'),
				'submitEnvelope',
				...Array<string>(13).fill('readStatus'),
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
	},
);

it.each(['swap', 'close'] as const)(
	'protects a pending signed setup token on %s',
	async (action): Promise<void> => {
		const { default: MachinesOnboardingChunk } = await import('./machines-onboarding-chunk');
		const { ml_dsa65 } = await import('@noble/post-quantum/ml-dsa.js');
		const { ml_kem768 } = await import('@noble/post-quantum/ml-kem.js');
		const {
			buildChallengeTranscriptV2,
			deriveMachineSigningKid,
			ONBOARDING_ENVELOPE_ALGORITHM_V2,
		} = await import('./pq-handoff-crypto');
		const machineId = '019a3dce-2000-7000-8000-0000000000b2';
		const ceremonyId = '019a3dce-2000-7000-8000-0000000000c2';
		const enrollmentId = firstOperationId;
		const expiresAtMs = 1_900_000_000_000;
		const signedPrompt = async (): Promise<{
			key: import('#sign-in-core/person-link/person-link-calls').MachineHandoffPublicKeyWire;
			challenge: import('#sign-in-core/person-link/person-link-calls').OnboardingChallengeWire;
		}> => {
			const signing = ml_dsa65.keygen();
			const kem = ml_kem768.keygen();
			const kid = await deriveMachineSigningKid(signing.publicKey, crypto.subtle);
			const context = {
				machineId,
				ceremonyId,
				expiresAtMs,
				kid,
				harness: 'claude',
				method: 'setup_token',
				authorizationUri: null,
				algorithm: ONBOARDING_ENVELOPE_ALGORITHM_V2,
			} as const;
			const transcript = buildChallengeTranscriptV2(context, kem.publicKey);
			const signature = ml_dsa65.sign(transcript, signing.secretKey);
			expect(ml_dsa65.verify(signature, transcript, signing.publicKey)).toBe(true);
			return {
				key: { kid, enrollmentId, mlDsa65PublicKeyB64: base64(signing.publicKey) },
				challenge: {
					...context,
					kind: 'sealedMachineHandoff',
					method: 'setupToken',
					ephemeralMlKem768EkB64: base64(kem.publicKey),
					mlDsa65SignatureB64: base64(signature),
				},
			};
		};
		const first = await signedPrompt();
		const observed = action === 'swap' ? await signedPrompt() : first;
		const central = scriptedCentral({
			reply: ({ body }) => ({
				kind: 'answer',
				body: {
					result: 'status',
					ceremonyId,
					expiresAtMs,
					lastErrorCode: null,
					state: body.operation === 'cancel' ? 'cancelled' : 'challengeReady',
					challenge: body.operation === 'cancel' ? null : observed.challenge,
				},
			}),
		});
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
		const container = document.body.appendChild(document.createElement('div'));
		const root = createRoot(container);
		const onClose = vi.fn();
		function show(): void {
			root.render(
				createElement(MachinesOnboardingChunk, {
					machineId,
					machineLabel: 'Studio',
					enrollmentId,
					initialHarness: 'claude',
					link,
					readLink: link,
					nextId: central.ports.nextId,
					now: () => expiresAtMs - 60000,
					handoffKey: first.key,
					onClose,
					confirmSecondFactor: async () => true,
					onCompleted: vi.fn(),
				}),
			);
		}
		try {
			show();
			await page.getByLabelText('Profile label').fill('Build');
			await page.getByLabelText('Method').selectOptions('setupToken');
			await page.getByRole('button', { name: 'Start onboarding' }).click();
			if (action === 'swap') {
				await expect.element(page.getByText(/signing key could not be verified/u)).toBeVisible();
				expect(document.querySelector('input[type="password"]')).toBeNull();
				expect(central.sent.map((call) => call.body.operation)).toEqual(['begin']);
			} else {
				await expect.element(page.getByLabelText('Setup token', { exact: true })).toBeVisible();
				await page.getByRole('button', { name: 'Close', exact: true }).click();
				await expect.poll(() => central.sent.length).toBe(2);
				expect(central.sent[1]?.body).toEqual({
					operation: 'cancel',
					operationId: expect.any(String),
					ceremonyId,
				});
				expect(onClose).toHaveBeenCalledTimes(1);
			}
			expect(central.sent.some((call) => call.body.operation === 'submitEnvelope')).toBe(false);
		} finally {
			root.unmount();
			container.remove();
			link.close();
		}
	},
);
