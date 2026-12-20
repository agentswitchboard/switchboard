import { it, expect } from 'vitest';
import { z } from 'zod';

import { startCustodyHost } from '#sign-in-test-support/signing-keys/custody-host';
import { signRecoveryCall } from '#sign-in-test-support/signing-keys/recovery-operator';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import { invokeRecovery } from '#sign-in-test-support/test-fixtures/signing-key-fixture';

it.each(['node', 'workerd'] as const)(
	'enforces planned rotation, intact loss, interrupted restore, stamped reconciliation and release on %s',
	async (leg) => {
		const host = await startCustodyHost(leg);
		try {
			const run = async (
				history: 'planned' | 'intact' | 'restore' | 'release' | 'staleControl' | 'reconciliation',
			): Promise<void> => {
				expect(await host.run({ kind: 'dual-slot', history })).toBe(history);
			};
			await run('planned');
			await run('intact');
			await run('restore');
			if (leg === 'workerd') await run('staleControl');
			await run('release');
			await run('reconciliation');
		} finally {
			await host.close();
		}
	},
);
it('authenticates both pins on the private Worker with no providers, one malformed slot and one missing slot', async () => {
	const host = await startCustodyHost('workerd');
	try {
		const runtime = host.recoveryRuntime;
		if (!runtime) throw new Error('Expected the workerd fixture');
		const targetId = '019f0000-0000-7000-8000-000000000010';
		const now = controlledSignInClock.now();
		const slots = {
			slotA: { kind: 'malformed', reason: 'Invalid signing KEK slot' },
			slotB: { kind: 'absent' },
		};
		const denied = { kind: 'guard-rejected', reason: 'unauthorized-recovery-operator' };
		expect(await invokeRecovery(runtime, 'status', {}, targetId, now, null)).toEqual(denied);
		expect(await invokeRecovery(runtime, 'runtimeSlotIdentity', {}, targetId)).toEqual(slots);
		const auth = signRecoveryCall({ action: 'status', payload: {}, targetId, now, index: 1 });
		expect(await invokeRecovery(runtime, 'status', {}, targetId, now, auth)).toMatchObject({
			initialized: false,
			runtimeSlots: slots,
		});
		expect(
			await invokeRecovery(
				runtime,
				'fenceOldDatabase',
				{ expectedGen: 1, opId: auth.opId },
				targetId,
				now,
				auth,
			),
		).toEqual(denied);
		expect(await host.run({ kind: 'dual-slot', history: 'planned' })).toBe('planned');
		const fence = { expectedGen: 1, opId: auth.opId };
		expect(await invokeRecovery(runtime, 'fenceOldDatabase', fence, targetId)).toMatchObject({
			kind: 'committed',
			result: { oldDbIdentity: targetId },
		});
		expect(await invokeRecovery(runtime, 'fenceOldDatabase', fence, targetId)).toMatchObject({
			kind: 'acknowledged-prior',
		});
		expect(
			await invokeRecovery(runtime, 'fenceOldDatabase', { ...fence, expectedGen: 2 }, targetId),
		).toEqual({ kind: 'operation-id-reused' });
		expect(await invokeRecovery(runtime, 'status', {}, targetId)).toMatchObject({
			state: { lifecycleMode: 'fenced' },
		});
	} finally {
		await host.close();
	}
});

it.each(['node', 'workerd'] as const)(
	'recovers an empty replacement store and retained writers on %s',
	async (leg) => {
		const host = await startCustodyHost(leg);
		try {
			const run = async (
				history: 'bootstrap' | 'retained' | 'promotedRestore' | 'restoreOnly',
			): Promise<void> => {
				expect(await host.run({ kind: 'dual-slot', history })).toBe(history);
			};
			await run('bootstrap');
			await run('retained');
			await run('promotedRestore');
			await run('restoreOnly');
		} finally {
			await host.close();
		}
	},
);

it.each(['node', 'workerd'] as const)(
	'settles expired sends only during authorized recovery on %s',
	async (leg) => {
		const host = await startCustodyHost(leg);
		try {
			expect(await host.run({ kind: 'dual-slot', history: 'expired' })).toBe('expired');
		} finally {
			await host.close();
		}
	},
);

it('re-signs a stale ready organization on the private Worker without OAuth or provider credentials', async () => {
	const host = await startCustodyHost('workerd', { organizationRecovery: true });
	try {
		const runtime = host.recoveryRuntime;
		if (!runtime) throw new Error('Expected workerd');
		const target = '019f0000-0000-7000-8000-000000000010';
		const organizationId = '019f0000-0000-7000-8000-000000000011';
		const genesis = await invokeRecovery(
			runtime,
			'initializeEmptyStore',
			{ opId: '019f0000-0000-7000-8000-000000000012' },
			target,
		);
		const {
			result: { kid },
		} = z
			.object({ kind: z.literal('committed'), result: z.object({ kid: z.uuidv7() }) })
			.parse(genesis);
		const db = await runtime.getD1Database('DB', 'custody');
		await db
			.prepare(
				"INSERT INTO organization(id,name,slug,createdAt,fleetState,fleetStampSigningKeyId,fleetStampDigest,fleetStampExpiresAt) VALUES(?,?,?,?,'ready','retired',?,?)",
			)
			.bind(organizationId, 'Example', 'example', controlledSignInClock.now(), 'a'.repeat(64), 100)
			.run();
		expect(
			await invokeRecovery(
				runtime,
				'reSignOrganizationsForKeyChange',
				{ mode: 'recovery' },
				target,
			),
		).toEqual({
			kind: 'complete',
			organizations: [{ kind: 'current-key', organizationId }],
			staleSettingUpOrganizationIds: [],
		});
		expect(
			await db
				.prepare('SELECT fleetStampSigningKeyId,fleetStampSent FROM organization WHERE id=?')
				.bind(organizationId)
				.first(),
		).toEqual({ fleetStampSigningKeyId: kid, fleetStampSent: null });
	} finally {
		await host.close();
	}
});
