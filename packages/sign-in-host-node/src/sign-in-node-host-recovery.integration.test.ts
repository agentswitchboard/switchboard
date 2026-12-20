import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	encodeSigningBytes,
	epochMillisecondsSchema,
	identifyKek,
	requestDigest,
	runtimeSlotsSchema,
} from '@agent-collaboration/sign-in-core';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { loadSignInSettings } from '#sign-in-host-node/cli/load-sign-in-settings';
import { createNodeSignInPqCrypto } from '#sign-in-host-node/pq-crypto-adapter';
import {
	startNodeSignInHost,
	openNodeSignInRecoveryBootstrap,
} from '#sign-in-host-node/sign-in-node-host';
import {
	signInRunnerSettings,
	fixtureSecrets,
} from '#sign-in-host-node/test-fixtures/sign-in-runner-settings';

const id = (ordinal: number): string =>
	'019f0000-0000-7000-8000-' + String(ordinal).padStart(12, '0');
const clock = { now: () => epochMillisecondsSchema.parse(1893456000000) };

it.each(['absent', 'malformed'] as const)(
	'persists a signed rotation across restart and fences with both slots %s',
	async (condition) => {
		const root = await mkdtemp(join(tmpdir(), 'node-recovery-'));
		try {
			const configPath = join(root, 'host.jsonc');
			const secretsFile = join(root, 'secrets.json');
			const config = signInRunnerSettings({ root });
			const pqCrypto = createNodeSignInPqCrypto();
			const operator = await pqCrypto.importMlDsa65Seed(new Uint8Array(32).fill(7));
			const pin = {
				keyId: id(30),
				publicKeyB64url: encodeSigningBytes(await pqCrypto.deriveMlDsa65PublicKey(operator)),
			};
			const slotA = fixtureSecrets.keyWrapKekSlotA;
			const slotB = {
				kek_id: id(31),
				generation: 2,
				key_b64url: encodeSigningBytes(new Uint8Array(32).fill(3)),
			};
			async function signed(
				action: string,
				payload: Record<string, unknown> = {},
			): Promise<{ action: string; payload: unknown; auth: unknown }> {
				const body = {
					action,
					domain: 'sign-in',
					environment: 'test',
					issuedAtMs: clock.now(),
					expiresAtMs: clock.now() + 60000,
					opId: payload.opId ?? id(99),
					targetId: config.dbIdentity,
					signerKeyId: pin.keyId,
					payloadSha512: await requestDigest(pqCrypto, payload),
				};
				const bytes = new TextEncoder().encode(
					'switchboard/recovery-auth/v1\0' + JSON.stringify(body, Object.keys(body).toSorted()),
				);
				return {
					action,
					payload,
					auth: {
						...body,
						signatureB64url: encodeSigningBytes(await pqCrypto.signMlDsa65(operator, bytes)),
					},
				};
			}
			await writeFile(configPath, JSON.stringify({ ...config, secretsFile }));
			await writeFile(
				secretsFile,
				JSON.stringify({ ...fixtureSecrets, recoveryOperatorPublicKeys: [pin] }),
				{ mode: 0o600 },
			);
			const loaded = await loadSignInSettings(configPath);
			if (loaded.kind !== 'loaded') throw new Error('Settings refused');
			const started = await startNodeSignInHost({ settings: loaded.settings, clock });
			if (started.kind !== 'started') throw new Error(started.reason);
			const { host } = started;
			try {
				expect(
					await host.signingKeyRecovery({ action: 'status', payload: {}, auth: null }),
				).toEqual({ kind: 'guard-rejected', reason: 'unauthorized-recovery-operator' });
				expect((await host.signingKeyAdmin.initializeEmptyStore({ opId: id(32) })).kind).toBe(
					'committed',
				);
				const initial = z
					.object({ rotationId: z.uuidv7(), authorizedWriteSlot: z.literal('slotA') })
					.parse(await host.signingKeyRecovery(await signed('status')));
				expect(
					await host.signingKeyRecovery(
						await signed('beginPrepare', {
							opId: id(33),
							predecessorOperationId: initial.rotationId,
							identity: await identifyKek('slotB', slotB, pqCrypto),
						}),
					),
				).toMatchObject({ kind: 'committed', result: { phase: 'prepared' } });
				expect(() => host.reloadSigningSlots({ keyWrapKeks: [slotA] })).toThrow(/slotA.*slotB/u);
				host.reloadSigningSlots({ slotA, slotB });
				const runtimeSlotProbeProof = runtimeSlotsSchema.parse(
					await host.signingKeyRecovery(await signed('runtimeSlotIdentity')),
				);
				expect(runtimeSlotProbeProof.slotB).toMatchObject({
					kind: 'present',
					identity: { kekId: slotB.kek_id },
				});
				expect(
					await host.signingKeyRecovery(
						await signed('promoteWriter', {
							opId: id(34),
							predecessorOperationId: id(33),
							deploymentSingleVersionProof: { singleVersion: true, versionId: 'node-fixture' },
							runtimeSlotProbeProof,
						}),
					),
				).toMatchObject({ kind: 'committed', result: { phase: 'promoted' } });
				expect(await host.signingKeyRecovery(await signed('status'))).toMatchObject({
					authorizedWriteSlot: 'slotB',
					authorizedWriteGeneration: 2,
				});
			} finally {
				await host.close();
			}

			const bootstrap = {
				stateDirectory: config.stateDirectory,
				dbIdentity: config.dbIdentity,
				clock,
				recoveryOperatorPublicKeys: [pin],
				slots: condition === 'absent' ? {} : { slotA: '{', slotB: 'invalid' },
			};
			const legacy = { ...bootstrap, keyWrapKeks: [slotA] };
			await expect(openNodeSignInRecoveryBootstrap(legacy)).rejects.toThrow(/slotA.*slotB/u);
			const recovery = await openNodeSignInRecoveryBootstrap(bootstrap);
			try {
				expect(await recovery.dispatch(await signed('status'))).toMatchObject({
					dualSlotPhase: 'promoted',
					rotationId: id(34),
					authorizedWriteGeneration: 2,
				});
				const runtimeSlotProbeProof = runtimeSlotsSchema.parse(
					await recovery.dispatch(await signed('runtimeSlotIdentity')),
				);
				expect(runtimeSlotProbeProof).toMatchObject({
					slotA: { kind: condition },
					slotB: { kind: condition },
				});
				expect(
					await recovery.dispatch(
						await signed('enterRecoveryFence', {
							opId: id(35),
							predecessorOperationId: id(34),
							slotLossAssessment: { kind: 'both' },
							externalRecoveryEpoch: 1,
							runtimeSlotProbeProof,
						}),
					),
				).toMatchObject({ kind: 'committed', result: { phase: 'recoveryFenced' } });
				expect(await recovery.dispatch(await signed('status'))).toMatchObject({
					dualSlotPhase: 'recoveryFenced',
					rotationId: id(35),
				});
			} finally {
				recovery.close();
			}
			const reopened = await openNodeSignInRecoveryBootstrap({
				...bootstrap,
				reSign: async () => {
					throw new Error('provider unavailable');
				},
			});
			try {
				expect(await reopened.dispatch(await signed('status'))).toMatchObject({
					dualSlotPhase: 'recoveryFenced',
					rotationId: id(35),
				});
				await expect(
					reopened.dispatch(await signed('reSignOrganizationsForKeyChange', { mode: 'recovery' })),
				).resolves.toEqual({ kind: 'guard-rejected', reason: 'invalid-request' });
			} finally {
				reopened.close();
			}
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	},
);
