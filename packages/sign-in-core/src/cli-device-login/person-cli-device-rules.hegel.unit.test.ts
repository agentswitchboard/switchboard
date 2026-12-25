import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import {
	decidePersonCliDeviceApproval,
	decidePersonCliDevicePoll,
} from '#sign-in-core/cli-device-login/person-cli-device-rules';
import { epochMillisecondsSchema } from '#sign-in-core/contracts/sign-in-platform';

const settings = { testCases: 100, derandomize: true, database: hegel.Database.disabled };

it('checks CLI approval at the deadline, across all decision states, organizations and factor ages', () => {
	const reached = new Map<string, number>();
	hegel.test((trial) => {
		const now = epochMillisecondsSchema.parse(
			trial.draw(generators.integers({ minValue: 2000000, maxValue: 2000000000 })),
		);
		const delta = trial.draw(generators.integers({ minValue: 1, maxValue: 900000 }));

		const method = trial.draw(generators.sampledFrom(['app', 'recoveryCode', 'passkey'] as const));
		const organizationId = '019a3dce-2000-7000-8000-000000000001';
		const record = {
			status: 'pending',
			expiresAt: new Date(now + delta),
			organizationId,
		} as const;
		const valid = {
			action: 'approve',
			record,
			now,
			activeOrganizationId: organizationId,
			isMemberOfTargetOrg: true,
			enrollment: { kind: 'enrolled', setAt: null },
			confirmation: { kind: 'confirmed', at: epochMillisecondsSchema.parse(now - delta), method },
		} as const;
		function approval(
			expected: string,
			change: Partial<Parameters<typeof decidePersonCliDeviceApproval>[0]>,
		): void {
			const result = decidePersonCliDeviceApproval({ ...valid, ...change });
			const outcome = result.kind === 'refuse' ? result.reason.kind : result.kind;
			expect(outcome).toBe(expected);
			let branch: string = outcome;
			if (outcome === 'alreadyDecided') branch += ':' + change.record?.status;
			if (outcome === 'expired')
				branch += change.record?.expiresAt.getTime() === now ? ':at-deadline' : ':past';
			if (outcome === 'wrongOrganization') {
				expect(result).toEqual({
					kind: 'refuse',
					reason: { kind: 'wrongOrganization', targetOrganizationId: organizationId },
				});
				branch += change.activeOrganizationId === null ? ':none' : ':other';
			}
			reached.set(branch, (reached.get(branch) ?? 0) + 1);
		}
		approval('approve', {});
		approval('approve', {
			confirmation: { ...valid.confirmation, at: epochMillisecondsSchema.parse(now - 900000) },
		});
		approval('expired', { record: { ...record, expiresAt: new Date(now - delta) } });
		approval('expired', { record: { ...record, expiresAt: new Date(now) } });
		for (const status of ['approved', 'denied', 'redeemed'] as const)
			approval('alreadyDecided', { record: { ...record, status } });
		approval('notMember', { isMemberOfTargetOrg: false });
		approval('wrongOrganization', { activeOrganizationId: null });
		approval('wrongOrganization', { activeOrganizationId: '019a3dce-2000-7000-8000-000000000002' });
		approval('deny', { action: 'deny', enrollment: { kind: 'never-enrolled' } });
		approval('secondFactorNotEnrolled', { enrollment: { kind: 'never-enrolled' } });
		approval('secondFactorRequired', { confirmation: { kind: 'unconfirmed' } });
		for (const age of [-delta, 900000 + delta])
			approval('secondFactorRequired', {
				confirmation: { ...valid.confirmation, at: epochMillisecondsSchema.parse(now - age) },
			});
	}, settings);
	expect(Object.fromEntries(reached)).toEqual({
		approve: 200,
		'expired:past': 100,
		'expired:at-deadline': 100,
		'alreadyDecided:approved': 100,
		'alreadyDecided:denied': 100,
		'alreadyDecided:redeemed': 100,
		notMember: 100,
		'wrongOrganization:none': 100,
		'wrongOrganization:other': 100,
		deny: 100,
		secondFactorNotEnrolled: 100,
		secondFactorRequired: 300,
	});
});

it('checks CLI polling outcomes and growing backoff across generated deadlines and intervals', () => {
	const reached = new Map<string, number>();
	hegel.test((trial) => {
		const now = epochMillisecondsSchema.parse(
			trial.draw(generators.integers({ minValue: 2000000, maxValue: 2000000000 })),
		);
		const delta = trial.draw(generators.integers({ minValue: 1, maxValue: 900000 }));

		const pollingInterval = trial.draw(generators.integers({ minValue: 1, maxValue: 60 })) * 5000;
		const record = {
			status: 'pending',
			expiresAt: new Date(now + delta),
			lastPolledAt: null,
			pollingInterval,
		} as const;
		function poll(
			expected: string,
			input: Parameters<typeof decidePersonCliDevicePoll>[0]['record'],
		): void {
			const result = decidePersonCliDevicePoll({ record: input, now });
			const outcome = result.kind === 'refuse' ? result.error : result.kind;
			expect(outcome).toBe(expected);
			if (result.kind === 'slow-down' && input)
				expect(result.nextIntervalMs).toBe(input.pollingInterval + 5000);
			reached.set(outcome, (reached.get(outcome) ?? 0) + 1);
		}
		poll('invalid_grant', null);
		poll('invalid_grant', { ...record, status: 'redeemed' });
		poll('access_denied', { ...record, status: 'denied' });
		poll('expired_token', { ...record, expiresAt: new Date(now) });
		poll('pending', record);
		poll('pending', { ...record, lastPolledAt: new Date(now - pollingInterval) });
		poll('redeem', { ...record, status: 'approved' });
		for (const interval of [pollingInterval, pollingInterval + 5000])
			poll('slow-down', {
				...record,
				pollingInterval: interval,
				lastPolledAt: new Date(now - (delta % interval)),
			});
	}, settings);
	expect(Object.fromEntries(reached)).toEqual({
		invalid_grant: 200,
		access_denied: 100,
		expired_token: 100,
		pending: 200,
		redeem: 100,
		'slow-down': 200,
	});
});
