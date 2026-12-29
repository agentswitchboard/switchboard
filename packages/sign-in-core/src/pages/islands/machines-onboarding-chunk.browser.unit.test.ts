import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { it, expect, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { harnessAccountsCalls } from '#sign-in-core/person-link/harness-accounts-wire';

import { createOrganizationAdminLink } from './organization-admin-calls';
import {
	organizationId,
	firstOperationId,
	scriptedCentral,
	signedDevicePrompt,
} from './organization-admin-test-harness';

function base64(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes));
}

async function startOnboarding(
	method: 'setupToken' | 'browserCodePaste' | 'deviceCode' | 'nativeApiKey',
): Promise<void> {
	await page.getByLabelText('Profile label').fill('Build');
	await page.getByLabelText('Method').selectOptions(method);
	await page.getByRole('button', { name: 'Start onboarding' }).click();
}

function returnToPage(): void {
	const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
	try {
		document.dispatchEvent(new Event('visibilitychange'));
	} finally {
		visibility.mockRestore();
	}
}
const checkNow = (): ReturnType<typeof page.getByRole> =>
	page.getByRole('button', { name: 'Check now' });
const closeDrawer = (): Promise<void> =>
	page.getByRole('button', { name: 'Close', exact: true }).click();

it.each([
	['pendingChallenge', 'Check now'],
	['challengeReady', 'I’ve signed in'],
	['envelopeRelayed', 'Check result'],
] as const)(
	'keeps focus on %s through two keyboard checks',
	async (state, action): Promise<void> => {
		const { default: MachinesOnboardingChunk } = await import('./machines-onboarding-chunk');
		const { challenge, handoffKey } = await signedDevicePrompt('DEVICE-42');
		const { machineId, ceremonyId, expiresAtMs } = challenge;
		let now = expiresAtMs - 60000;
		const hold = Promise.withResolvers<void>();
		const central = scriptedCentral({
			reply: () => ({
				kind: 'answer',
				body: {
					result: 'status',
					state,
					ceremonyId,
					expiresAtMs,
					challenge: state === 'challengeReady' ? challenge : null,
					lastErrorCode: null,
				},
			}),
			holdReply: ({ body }) => (body.operation === 'readStatus' ? hold.promise : undefined),
		});
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
		const container = document.body.appendChild(document.createElement('div'));
		const root = createRoot(container);
		try {
			root.render(
				createElement(MachinesOnboardingChunk, {
					machineId,
					machineLabel: 'Studio',
					enrollmentId: firstOperationId,
					initialHarness: 'codex',
					handoffKey,
					link,
					readLink: link,
					nextId: central.ports.nextId,
					now: () => now,
					onClose: vi.fn(),
					confirmSecondFactor: async () => true,
					onCompleted: vi.fn(),
				}),
			);
			await startOnboarding('deviceCode');
			const check = page.getByRole('button', { name: action });
			await expect.element(check).toBeVisible();
			const button = check.element();
			const lostFocus = vi.fn();
			button.focus();
			button.addEventListener('blur', lostFocus);
			await userEvent.keyboard('{Enter}');
			await expect.element(check).toHaveAttribute('aria-disabled', 'true');
			await expect.poll((): string => getComputedStyle(button).opacity).toBe('0.45');
			expect(document.activeElement).toBe(button);
			await userEvent.keyboard('{Enter}');
			hold.resolve();
			await expect.element(page.getByText(/Not ready yet\. Checked at/u)).toBeVisible();
			await link.renewLink();
			expect(central.sent.map(({ body }) => body.operation)).toEqual(['begin', 'readStatus']);
			expect(document.activeElement).toBe(button);
			now += 1000;
			await userEvent.keyboard('{Enter}');
			const time = new Date(now).toLocaleTimeString(undefined, { timeStyle: 'medium' });
			await expect
				.element(page.getByText(`Not ready yet. Checked at ${time}.`, { exact: true }))
				.toBeVisible();
			expect(central.sent.map(({ body }) => body.operation)).toEqual([
				'begin',
				'readStatus',
				'readStatus',
			]);
			expect(document.activeElement).toBe(button);
			expect(lostFocus).not.toHaveBeenCalled();
		} finally {
			hold.resolve();
			root.unmount();
			container.remove();
			link.close();
		}
	},
);

const insecureUri = 'http://sign-in.example/auth';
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
	{
		method: 'browserCodePaste',
		tag: 'browser_code_paste',
		authorizationUri: insecureUri,
		label: 'Browser authorization code',
		swap: false,
	},
] as const)(
	'opens the envelope only for an authenticated $method challenge (address swapped=$swap) %#',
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
		const firstCheck = Promise.withResolvers<void>();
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
			const signature = ml_dsa65.sign(transcript, signing.secretKey);
			expect(ml_dsa65.verify(signature, transcript, signing.publicKey)).toBe(true);
			const challenge = {
				...context,
				kind: 'sealedMachineHandoff',
				method,
				authorizationUri: swap ? 'https://other.example/auth' : authorizationUri,
				ephemeralMlKem768EkB64: base64(kem.publicKey),
				mlDsa65SignatureB64: base64(signature),
			};
			const status = { result: 'status', ceremonyId, expiresAtMs, lastErrorCode: null };
			let relayed = false;
			let pendingReads = 0;
			let relayedReads = 0;
			let clock = expiresAtMs - 121000;
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
			const central = scriptedCentral({
				reply: ({ call, body }) => {
					if (call !== 'machineOnboarding') throw new Error('Unexpected call');
					if (body.operation === 'begin' && authorizationUri === insecureUri)
						return { kind: 'answer', body: { ...status, state: 'challengeReady', challenge } };
					if (body.operation === 'begin')
						return {
							kind: 'answer',
							body: { ...status, state: 'pendingChallenge', challenge: null },
						};
					if (body.operation === 'cancel')
						return {
							kind: 'answer',
							body: { ...status, state: 'cancelled', challenge: null },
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
								state: ++relayedReads === 2 ? 'completed' : 'envelopeRelayed',
								challenge: null,
							},
						};
					pendingReads++;

					return {
						kind: 'answer',
						body:
							pendingReads === 2
								? { ...status, state: 'challengeReady', challenge }
								: { ...status, state: 'pendingChallenge', challenge: null },
					};
				},
				holdReply: ({ body }) =>
					body.operation === 'readStatus' && pendingReads === 1
						? firstCheck.promise
						: body.operation === 'submitEnvelope' || body.operation === 'cancel'
							? acknowledge.promise
							: undefined,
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
					nextId: central.ports.nextId,
					confirmSecondFactor: async () => true,
					onClose: vi.fn(),
					onCompleted,
				}),
			);
			await startOnboarding(method);
			if (authorizationUri !== insecureUri) {
				await expect.element(checkNow()).toBeVisible();
				const button = checkNow().element();
				if (!(button instanceof HTMLButtonElement)) throw new Error('Missing check button');
				button.click();
				button.click();
				returnToPage();
				await expect.element(page.getByText('Checking…')).toBeVisible();
				await expect.element(checkNow()).toHaveAttribute('aria-disabled', 'true');
				await expect.poll(() => pendingReads).toBe(1);
				returnToPage();
				firstCheck.resolve();
				await expect.element(page.getByText(/Not ready yet\. Checked at/u)).toBeVisible();
				await link.renewLink();
				expect(central.sent.map(({ body }) => body.operation)).toEqual(['begin', 'readStatus']);
				expect(central.sent[1]?.body).toEqual({ operation: 'readStatus', ceremonyId });
				await checkNow().click();
			}
			const signIn = page.getByRole('link', { name: 'Open sign-in page' });
			if (swap || authorizationUri === insecureUri) {
				const message = swap
					? /signing key could not be verified/u
					: 'The sign-in address from this Mac could not be verified. Start onboarding again.';
				await expect.element(page.getByText(message)).toBeVisible();
				expect(
					page.getByRole('dialog').element().querySelector('a[href],input[name="secret"]'),
				).toBeNull();
				expect(central.sent[0]?.body).toMatchObject({
					operation: 'begin',
					method: 'browserCodePaste',
				});
				// The failure must be visible even while Central holds the cancel reply.
				acknowledge.resolve();
				await link.renewLink();
				expect(central.sent.map(({ body }) => body.operation)).toEqual([
					'begin',
					...(swap ? ['readStatus', 'readStatus'] : []),
					'cancel',
				]);
				expect(central.sent.at(-1)?.body).toEqual({
					operation: 'cancel',
					ceremonyId,
					operationId: expect.any(String),
				});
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
			await expect.element(authorizationUri === null ? input : signIn).toHaveFocus();
			const cancel = page.getByRole('button', { name: 'Cancel' }).element();
			cancel.focus();
			const lostFocus = vi.fn();
			cancel.addEventListener('blur', lostFocus);
			await expect.element(page.getByText('Expires in 3m')).toBeVisible();
			const tick = async (): Promise<void> => {
				clock += 1000;
				await vi.advanceTimersByTimeAsync(1000);
				expect(document.activeElement).toBe(cancel);
			};
			await tick();
			await tick();
			await tick();
			await expect.element(page.getByText('Expires in 2m')).toBeVisible();
			expect(lostFocus).not.toHaveBeenCalled();
			expect(pendingReads).toBe(2);
			expect(central.sent[0]?.body).toMatchObject({
				operation: 'begin',
				machineId,
				harness: 'claude',
				method,
				profileLabel: 'Build',
			});
			const secret = authorizationUri === null ? 'synthetic-π-token' : 'synthetic-paste-code';
			await input.fill(secret);
			returnToPage();
			await link.renewLink();
			expect(pendingReads).toBe(2);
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
			const checkResult = page.getByRole('button', { name: 'Check result' });
			await expect.element(checkResult).toBeVisible();
			expect(relayedReads).toBe(0);
			returnToPage();
			await expect.element(page.getByText(/Not ready yet\. Checked at/u)).toBeVisible();
			expect(relayedReads).toBe(1);
			await checkResult.click();
			await expect
				.element(page.getByText('"Build" (Claude Code) is ready on Lab Mac.', { exact: true }))
				.toBeVisible();
			await expect.element(page.getByRole('button', { name: 'Done' })).toHaveFocus();
			expect(onCompleted).toHaveBeenCalledTimes(1);
			returnToPage();
			await link.renewLink();
			expect(relayedReads).toBe(2);
			expect(central.sent.map((request) => request.body.operation)).toEqual([
				'begin',
				'readStatus',
				'readStatus',
				'submitEnvelope',
				'readStatus',
				'readStatus',
			]);
			expect(violations).toEqual([]);
			expect(errors).not.toHaveBeenCalled();
		} finally {
			firstCheck.resolve();
			acknowledge.resolve();
			root.unmount();
			link?.close();
			container.remove();
			document.removeEventListener('securitypolicyviolation', recordViolation);
			errors.mockRestore();
			vi.useRealTimers();
		}
	},
);

it.each([
	[
		'label_in_use',
		'Another account on this Mac already has this label. Start again with a different one.',
	],
	[
		'future_failure',
		'Onboarding failed on this Mac. Check the account and try again. Code: future_failure',
	],
	[null, 'Onboarding failed on this Mac. Check the account and try again.'],
] as const)(
	'explains a terminal Mac failure without cancelling it (%s)',
	async (lastErrorCode, message): Promise<void> => {
		const { default: MachinesOnboardingChunk } = await import('./machines-onboarding-chunk');
		const central = scriptedCentral({
			reply: () => ({
				kind: 'answer',
				body: {
					result: 'status',
					ceremonyId: firstOperationId,
					state: 'failed',
					challenge: null,
					expiresAtMs: 1_900_000_000_000,
					lastErrorCode,
				},
			}),
		});
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
		const container = document.body.appendChild(document.createElement('div'));
		const root = createRoot(container);
		try {
			root.render(
				createElement(MachinesOnboardingChunk, {
					machineId: '019a3dce-2000-7000-8000-0000000000b2',
					machineLabel: 'Studio',
					enrollmentId: firstOperationId,
					initialHarness: 'claude',
					link,
					readLink: link,
					nextId: central.ports.nextId,
					now: () => 1_899_999_940_000,
					handoffKey: {
						enrollmentId: firstOperationId,
						kid: 'mldsa65-sha512-' + 'a'.repeat(32),
						mlDsa65PublicKeyB64: btoa('A'.repeat(1952)),
					},
					onClose: vi.fn(),
					confirmSecondFactor: async () => true,
					onCompleted: vi.fn(),
				}),
			);
			await startOnboarding('setupToken');
			await expect.element(page.getByText(message, { exact: true })).toBeVisible();
			await link.renewLink();
			expect(central.sent.map(({ body }) => body.operation)).toEqual(['begin']);
		} finally {
			root.unmount();
			container.remove();
			link.close();
		}
	},
);

it.each([
	'swap',
	'close requesting',
	'close',
	'retry',
	'declined cancel',
	'status loss',
	'seal failure',
	'close submitting',
	'close result',
] as const)(
	'protects the signed prompt and sends only the expected operations on %s',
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
		const method = action === 'retry' ? 'nativeApiKey' : 'setupToken';
		const retryId = '019a3dce-2000-7000-8000-0000000000c3';
		const enrollmentId = firstOperationId;
		const expiresAtMs = 1_900_000_000_000;
		const signedPrompt = async (
			promptId: string,
		): Promise<{
			key: import('#sign-in-core/person-link/person-link-calls').MachineHandoffPublicKeyWire;
			challenge: import('#sign-in-core/person-link/person-link-calls').OnboardingChallengeWire;
		}> => {
			const signing = ml_dsa65.keygen();
			const kem = ml_kem768.keygen();
			const kid = await deriveMachineSigningKid(signing.publicKey, crypto.subtle);
			const context = {
				machineId,
				ceremonyId: promptId,
				expiresAtMs,
				kid,
				harness: 'claude',
				method: method === 'nativeApiKey' ? 'native_api_key' : 'setup_token',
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
					method,
					ephemeralMlKem768EkB64: base64(kem.publicKey),
					mlDsa65SignatureB64: base64(signature),
				},
			};
		};
		const enrolled = await signedPrompt(action === 'retry' ? retryId : ceremonyId);
		const initial =
			action === 'swap' || action === 'retry' || action === 'declined cancel'
				? await signedPrompt(ceremonyId)
				: enrolled;
		const submitted = Promise.withResolvers<void>();
		let reads = 0;
		const status = { result: 'status', ceremonyId, expiresAtMs, lastErrorCode: null };
		let openId: string | undefined;
		let starts = 0;
		const central = scriptedCentral({
			reply: ({ body }) => {
				if (body.operation === 'readStatus') {
					if (++reads === 1) return { kind: 'close', code: 4104 };
					return {
						kind: 'answer',
						body: { ...status, state: 'challengeReady', challenge: enrolled.challenge },
					};
				}
				if (body.operation === 'submitEnvelope')
					return { kind: 'answer', body: { ...status, state: 'envelopeRelayed', challenge: null } };
				if (body.operation === 'cancel') {
					if (action === 'declined cancel')
						return {
							kind: 'answer',
							body: {
								result: 'refused',
								reason: { kind: 'secondFactorRequired', withinSeconds: 300 },
							},
						};
					if (body.ceremonyId !== openId) throw new Error('Wrong ceremony cancelled');
					openId = undefined;
					return { kind: 'answer', body: { ...status, state: 'cancelled', challenge: null } };
				}
				if (body.operation !== 'begin') throw new Error('Unexpected onboarding operation');
				if (openId)
					return {
						kind: 'answer',
						body: { result: 'refused', reason: { kind: 'ceremonyAlreadyActive' } },
					};
				starts++;
				openId = starts === 1 ? ceremonyId : retryId;
				if (action === 'status loss')
					return {
						kind: 'answer',
						body: { ...status, state: 'pendingChallenge', challenge: null },
					};
				return {
					kind: 'answer',
					body: {
						...status,
						ceremonyId: openId,
						state: 'challengeReady',
						challenge: starts === 1 ? initial.challenge : enrolled.challenge,
					},
				};
			},
			holdReply: ({ body }) =>
				body.operation === 'submitEnvelope' ||
				(action === 'close requesting' && body.operation === 'begin')
					? submitted.promise
					: undefined,
		});
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
		const container = document.body.appendChild(document.createElement('div'));
		const root = createRoot(container);
		const onClose = vi.fn();
		const confirmSecondFactor = vi.fn(async (): Promise<boolean> => true);
		function show(): void {
			root.render(
				createElement(MachinesOnboardingChunk, {
					machineId,
					machineLabel: 'Studio',
					enrollmentId,
					initialHarness: 'codex',
					link,
					readLink: link,
					nextId: central.ports.nextId,
					now: () => expiresAtMs - 60000,
					handoffKey: enrolled.key,
					onClose,
					confirmSecondFactor,
					onCompleted: vi.fn(),
				}),
			);
		}
		try {
			show();
			const harness = page.getByRole('combobox', { name: 'Harness', exact: true });
			await harness.selectOptions('claude');
			await startOnboarding(method);
			const prompt = page.getByLabelText(method === 'nativeApiKey' ? 'API key' : 'Setup token', {
				exact: true,
			});
			const operations = (): unknown[] => central.sent.map(({ body }) => body.operation);
			if (action === 'close requesting') {
				await expect.poll(operations).toEqual(['begin']);
				await closeDrawer();
				expect(onClose).toHaveBeenCalledTimes(1);
				expect(operations()).toEqual(['begin']);
				submitted.resolve();
				await expect.poll(operations).toEqual(['begin', 'cancel']);
				expect(central.sent[1]?.body).toEqual({
					operation: 'cancel',
					operationId: expect.any(String),
					ceremonyId,
				});
				return;
			}
			if (action === 'status loss') {
				await expect.element(checkNow()).toBeVisible();
				returnToPage();
				await expect.element(page.getByText('Could not check. Try again.')).toBeVisible();
				expect(operations()).toEqual(['begin', 'readStatus']);
				await checkNow().click();
				await expect.element(prompt).toBeVisible();
				expect(operations()).toEqual(['begin', 'readStatus', 'readStatus']);
				return;
			}
			if (
				action === 'close submitting' ||
				action === 'close result' ||
				action === 'seal failure' ||
				action === 'close'
			) {
				await expect.element(prompt).toBeVisible();
				expect(operations()).toEqual(['begin']);
				if (action === 'close') {
					await closeDrawer();
				} else {
					const secret = action === 'seal failure' ? 'x'.repeat(65537) : 'synthetic-token';
					await prompt.fill(secret);
					await page.getByRole('button', { name: 'Seal & send to Mac' }).click();
					if (action === 'seal failure') {
						await expect
							.element(
								page.getByText('Could not seal the secret for this Mac. Start onboarding again.'),
							)
							.toBeVisible();
						expect(document.querySelector('input[name="secret"]')).toBeNull();
					} else {
						await expect.poll(operations).toEqual(['begin', 'submitEnvelope']);
						if (action === 'close result') {
							submitted.resolve();
							await expect
								.element(page.getByRole('button', { name: 'Check result' }))
								.toBeVisible();
						} else await expect.element(page.getByText(/Sending the sealed secret/u)).toBeVisible();
						await closeDrawer();
						submitted.resolve();
						await link.renewLink();
						expect(onClose).toHaveBeenCalledTimes(1);
						expect(operations()).toEqual(['begin', 'submitEnvelope']);
						return;
					}
				}
			} else {
				await expect.element(page.getByText(/signing key could not be verified/u)).toBeVisible();
				expect(document.querySelector('input[type="password"]')).toBeNull();
				await expect.poll(operations).toEqual(['begin', 'cancel']);
				if (action === 'swap') await closeDrawer();
				else {
					await expect.element(harness).toHaveValue('claude');
					await expect.element(page.getByLabelText('Method')).toHaveValue(method);
					await expect.element(page.getByLabelText('Profile label')).toHaveValue('Build');
					await page.getByRole('button', { name: 'Start onboarding' }).click();
					if (action === 'retry') {
						await expect.element(prompt).toBeVisible();
						await expect.element(prompt).toHaveFocus();
					} else
						await expect
							.element(
								page.getByText(
									'A sign-in for this harness is already open on this Mac. Finish it there, or wait up to 15 minutes for it to close by itself.',
								),
							)
							.toBeVisible();
					expect(central.sent[2]?.body).toMatchObject({
						harness: 'claude',
						method,
						profileLabel: 'Build',
					});
				}
			}
			await link.renewLink();
			expect(operations()).toEqual([
				'begin',
				'cancel',
				...(action === 'retry' || action === 'declined cancel' ? ['begin'] : []),
			]);
			expect(central.sent[1]?.body).toEqual({
				operation: 'cancel',
				operationId: expect.any(String),
				ceremonyId,
			});
			if (action === 'close' || action === 'swap') expect(onClose).toHaveBeenCalledTimes(1);
			expect(confirmSecondFactor).not.toHaveBeenCalled();
			expect(central.sent.some((call) => call.body.operation === 'submitEnvelope')).toBe(false);
		} finally {
			submitted.resolve();
			root.unmount();
			container.remove();
			link.close();
		}
	},
);

it.each(['expired device', 'bad signature', 'close preparing'] as const)(
	'checks a signed device code on demand: %s',
	async (scenario): Promise<void> => {
		const { default: MachinesOnboardingChunk } = await import('./machines-onboarding-chunk');
		const { challenge, handoffKey } = await signedDevicePrompt('DEVICE-42');
		const { machineId, ceremonyId, expiresAtMs } = challenge;
		let now = expiresAtMs - 60000;
		const status = { result: 'status', ceremonyId, expiresAtMs, lastErrorCode: null };
		let reads = 0;
		const central = scriptedCentral({
			reply: ({ body }) => {
				if (body.operation === 'cancel')
					return { kind: 'answer', body: { ...status, state: 'cancelled', challenge: null } };
				if (body.operation === 'readStatus') {
					if (++reads === 1)
						return {
							kind: 'answer',
							body: {
								...status,
								state: 'challengeReady',
								challenge: { ...challenge, userCode: 'REPLACEMENT' },
							},
						};
					return { kind: 'answer', body: { ...status, state: 'completed', challenge: null } };
				}
				if (scenario === 'close preparing')
					return {
						kind: 'answer',
						body: { ...status, state: 'pendingChallenge', challenge: null },
					};
				return {
					kind: 'answer',
					body: {
						...status,
						state: 'challengeReady',
						challenge:
							scenario === 'bad signature'
								? { ...challenge, mlDsa65SignatureB64: base64(new Uint8Array(3309)) }
								: challenge,
					},
				};
			},
		});
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
		const container = document.body.appendChild(document.createElement('div'));
		const root = createRoot(container);
		const onCompleted = vi.fn();
		try {
			root.render(
				createElement(MachinesOnboardingChunk, {
					machineId,
					machineLabel: 'Studio',
					enrollmentId: firstOperationId,
					initialHarness: 'codex',
					handoffKey,
					link,
					readLink: link,
					nextId: central.ports.nextId,
					now: () => now,
					onClose: vi.fn(),
					confirmSecondFactor: async () => true,
					onCompleted,
				}),
			);
			await startOnboarding('deviceCode');
			if (scenario === 'expired device') {
				await expect.element(page.getByText('DEVICE-42', { exact: true })).toBeVisible();
				now = expiresAtMs + 1;
				returnToPage();
				await expect.element(page.getByText('Challenge expired')).toBeVisible();
				await expect.element(page.getByText(/Not ready yet\. Checked at/u)).toBeVisible();
				await expect.element(page.getByText('DEVICE-42', { exact: true })).toBeVisible();
				expect(reads).toBe(1);
				await page.getByRole('button', { name: 'I’ve signed in' }).click();
				await expect.element(page.getByText('"Build" (Codex) is ready on Studio.')).toBeVisible();
				await expect.element(page.getByRole('button', { name: 'Done' })).toHaveFocus();
				expect(onCompleted).toHaveBeenCalledTimes(1);
				expect(central.sent.map(({ body }) => body.operation)).toEqual([
					'begin',
					'readStatus',
					'readStatus',
				]);
			} else {
				if (scenario === 'close preparing') {
					await expect.element(checkNow()).toBeVisible();
					await closeDrawer();
				} else {
					await expect
						.element(
							page.getByText('Signed device-code verification failed. Do not enter this code.'),
						)
						.toBeVisible();
					expect(document.body.textContent).not.toContain('DEVICE-42');
				}
				await link.renewLink();
				expect(central.sent.map(({ body }) => body.operation)).toEqual(['begin', 'cancel']);
				expect(central.sent[1]?.body.ceremonyId).toBe(ceremonyId);
			}
		} finally {
			root.unmount();
			container.remove();
			link.close();
		}
	},
);
