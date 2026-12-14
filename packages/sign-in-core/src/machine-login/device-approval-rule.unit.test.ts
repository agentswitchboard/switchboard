import { expect, it } from 'vitest';

import {
	decideDeviceApproval,
	type DeviceApprovalDecision,
} from '#sign-in-core/machine-login/device-approval-rule';

const approver = '019a3dce-2000-7000-8000-0000000000a1';
const now = 1_800_000_000_000;
const code = {
	userId: approver,
	status: 'pending',
	expiresAt: new Date(now + 1),
	decisionClaim: null,
};

const otherPerson = '019a3dce-2000-7000-8000-0000000000a2';
const codeCases = ['pending', 'approved', 'denied'].flatMap((status) =>
	[approver, otherPerson, null].flatMap((userId) =>
		[-1, 0, 1].map((expiryOffset) => ({ status, userId, expiryOffset })),
	),
);
const validDenyAges = [0, 900_001, 3_599_999, 3_600_000];
const authorityCases = [true, false].flatMap((permitted) =>
	[true, false].flatMap((claimed) =>
		[null, -1, ...validDenyAges, 3_600_001].map((confirmationAge) => ({
			permitted,
			claimed,
			confirmationAge,
		})),
	),
);
const decisionCases = codeCases.flatMap((codeCase) =>
	authorityCases.map((authority) => ({ ...codeCase, ...authority })),
);

it.each(decisionCases)(
	'decides $status, user $userId, expiry offset $expiryOffset, permitted $permitted, claimed $claimed, factor age $confirmationAge',
	({ status, userId, expiryOffset, permitted, claimed, confirmationAge }): void => {
		const facts = {
			approver,
			now,
			permitted,
			code: {
				userId,
				status,
				expiresAt: new Date(now + expiryOffset),
				decisionClaim: claimed ? 'fixture' : null,
			},
			secondFactorAt: confirmationAge === null ? null : now - confirmationAge,
		};
		for (const action of ['approve', 'deny'] as const) {
			// The first matching row owns the refusal when several conditions hold.
			const refusalPrecedence = [
				{ applies: !permitted || userId === otherPerson, reason: { kind: 'notPermitted' } },
				{ applies: expiryOffset !== 1, reason: { kind: 'expired' } },
				{ applies: userId === null, reason: { kind: 'deviceNotVerified' } },
				{
					applies: status === 'denied' || (status === 'approved' && action === 'deny'),
					reason: { kind: 'alreadyDecided' },
				},
				{ applies: action === 'deny' && claimed, reason: { kind: 'alreadyDeciding' } },
				{
					applies: action === 'deny' && !validDenyAges.includes(confirmationAge ?? -1),
					reason: { kind: 'secondFactorRequired', withinSeconds: 3_600 },
				},
			] satisfies readonly {
				readonly applies: boolean;
				readonly reason: Extract<DeviceApprovalDecision, { kind: 'refuse' }>['reason'];
			}[];
			const refusal = refusalPrecedence.find(({ applies }) => applies);
			expect(decideDeviceApproval({ ...facts, action }), action).toEqual(
				refusal === undefined ? { kind: action } : { kind: 'refuse', reason: refusal.reason },
			);
		}
	},
);

it('delegates the first-approval factor exception to Central and enforces the factor window for deny', (): void => {
	expect(
		decideDeviceApproval({
			action: 'approve',
			code,
			approver,
			permitted: true,
			secondFactorAt: null,
			now,
		}),
	).toEqual({ kind: 'approve' });
	expect(
		decideDeviceApproval({
			action: 'deny',
			code,
			approver,
			permitted: true,
			secondFactorAt: now - 3_600_000,
			now,
		}),
	).toEqual({ kind: 'deny' });
	expect(
		decideDeviceApproval({
			action: 'deny',
			code,
			approver,
			permitted: true,
			secondFactorAt: now - 3_600_001,
			now,
		}),
	).toEqual({ kind: 'refuse', reason: { kind: 'secondFactorRequired', withinSeconds: 3_600 } });
	expect(
		decideDeviceApproval({
			action: 'deny',
			code,
			approver,
			permitted: true,
			secondFactorAt: null,
			now,
		}),
	).toEqual({ kind: 'refuse', reason: { kind: 'secondFactorRequired', withinSeconds: 3_600 } });
});

it('refuses changes without the live approver or after expiry and lets only approve replay an approval', (): void => {
	const facts = { code, approver, permitted: true, secondFactorAt: now, now };
	expect(decideDeviceApproval({ ...facts, action: 'deny', permitted: false })).toEqual({
		kind: 'refuse',
		reason: { kind: 'notPermitted' },
	});
	expect(
		decideDeviceApproval({ ...facts, action: 'deny', code: { ...code, userId: 'someone-else' } }),
	).toEqual({ kind: 'refuse', reason: { kind: 'notPermitted' } });
	expect(
		decideDeviceApproval({
			...facts,
			action: 'approve',
			code: { ...code, expiresAt: new Date(now) },
		}),
	).toEqual({ kind: 'refuse', reason: { kind: 'expired' } });
	const approved = { ...code, status: 'approved' };
	expect(decideDeviceApproval({ ...facts, action: 'approve', code: approved })).toEqual({
		kind: 'approve',
	});
	expect(decideDeviceApproval({ ...facts, action: 'deny', code: approved })).toEqual({
		kind: 'refuse',
		reason: { kind: 'alreadyDecided' },
	});
});
