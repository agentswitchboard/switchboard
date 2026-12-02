import { expect, it, vi } from 'vitest';

import { decideAndValidateMachineGrant } from '#sign-in-core/better-auth/machine-token-contributor';
import { epochMillisecondsSchema, uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import {
	machineTokenDecisionSchema,
	unavailableMachineLoginDecisions,
	type MachineLoginDecisions,
} from '#sign-in-core/machine-login/machine-login-contracts';
import { disableMachineEnrollmentClient } from '#sign-in-core/storage/machine-client-store';

vi.mock('#sign-in-core/storage/machine-client-store', () => ({
	disableMachineEnrollmentClient: vi.fn(async () => 'disabled'),
}));

const family = {
	organizationId: uuid7Schema.parse('019a3dce-2000-7000-8000-000000000001'),
	enrollmentId: uuid7Schema.parse('019a3dce-2000-7000-8000-000000000002'),
};
const now = 1_800_000_000;
const machineId = uuid7Schema.parse('019a3dce-2000-7000-8000-000000000003');
const invalidDecision = {
	statusCode: 503,
	body: { error: 'temporarily_unavailable' },
	headers: { 'retry-after': '5' },
};

function login(
	decideMachineToken: MachineLoginDecisions['decideMachineToken'],
): Parameters<typeof decideAndValidateMachineGrant>[0]['login'] {
	return {
		decisions: { ...unavailableMachineLoginDecisions, decideMachineToken },
		openDatabase: () => {
			throw new Error('Unexpected database access');
		},
		platform: {
			clock: { now: () => epochMillisecondsSchema.parse(now * 1000) },
			ids: { nextId: () => machineId },
			crypto: globalThis.crypto,
			runAtomically: async () => {
				throw new Error('Unexpected atomic write');
			},
		},
	};
}

it.each([
	{ offset: 2, valid: true },
	{ offset: 10, valid: false },
	{ offset: -61, valid: false },
])(
	'classifies a Central grant at clock offset $offset',
	async ({ offset, valid }): Promise<void> => {
		const decide = vi.fn<MachineLoginDecisions['decideMachineToken']>(async () => ({
			kind: 'answered',
			decision: machineTokenDecisionSchema.parse({
				result: 'grant',
				machineId,
				enrollmentId: family.enrollmentId,
				decidedAt: now + offset,
				grantExpiresAt: now + offset + 3600,
			}),
		}));
		const result = decideAndValidateMachineGrant({ login: login(decide), family });
		if (valid)
			await expect(result).resolves.toMatchObject({
				state: { kind: 'granted', decidedAt: now + offset },
			});
		else await expect(result).rejects.toMatchObject(invalidDecision);
		expect(decide).toHaveBeenCalledWith({ ...family, clientId: family.enrollmentId });
	},
);

it('keeps an unavailable Central reply retryable and preserves the family', async (): Promise<void> => {
	const onRefused = vi.fn(async () => {});
	await expect(
		decideAndValidateMachineGrant({
			login: login(unavailableMachineLoginDecisions.decideMachineToken),
			family,
			onRefused,
		}),
	).rejects.toMatchObject(invalidDecision);
	expect(onRefused).not.toHaveBeenCalled();
});

it.each(['enrollmentNotActive', 'superseded', 'idleExpired', 'wrongClient'] as const)(
	'preserves Central’s %s refusal and disables only a revoked client',
	async (kind): Promise<void> => {
		vi.mocked(disableMachineEnrollmentClient).mockClear();
		const onRefused = vi.fn(async () => {});
		await expect(
			decideAndValidateMachineGrant({
				login: login(async () => ({
					kind: 'answered',
					decision: { result: 'refuse', reason: { kind } },
				})),
				family,
				onRefused,
			}),
		).rejects.toMatchObject({
			statusCode: 400,
			body: { error: 'invalid_grant', reason: { kind } },
		});
		expect(onRefused).toHaveBeenCalledOnce();
		expect(disableMachineEnrollmentClient).toHaveBeenCalledTimes(kind === 'wrongClient' ? 0 : 1);
	},
);
