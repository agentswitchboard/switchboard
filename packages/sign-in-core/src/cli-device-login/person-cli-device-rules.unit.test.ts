import { expect, it } from 'vitest';

import {
	decidePersonCliDeviceApproval,
	decidePersonCliDevicePoll,
	generatePersonCliDeviceCode,
	generatePersonCliUserCode,
	sanitizeRequestUserAgent,
} from '#sign-in-core/cli-device-login/person-cli-device-rules';
import { epochMillisecondsSchema } from '#sign-in-core/contracts/sign-in-platform';

const organizationId = '019a3dce-2000-7000-8000-000000000001';
const now = epochMillisecondsSchema.parse(2000000);
const valid = {
	action: 'approve',
	record: { status: 'pending', expiresAt: new Date(now + 1), organizationId },
	now,
	activeOrganizationId: organizationId,
	isMemberOfTargetOrg: true,
	enrollment: { kind: 'enrolled', setAt: null },
	confirmation: { kind: 'confirmed', at: now, method: 'app' },
} as const;
it.each([
	[-1, false],
	[0, true],
	[900000, true],
	[900001, false],
] as const)('checks factor age %i ms inclusively with no future tolerance', (age, allowed) => {
	const decision = decidePersonCliDeviceApproval({
		...valid,
		confirmation: { ...valid.confirmation, at: epochMillisecondsSchema.parse(now - age) },
	});
	expect(decision).toEqual(
		allowed
			? { kind: 'approve' }
			: { kind: 'refuse', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } },
	);
});
it('never treats a confirmation as enrollment or requires a factor to deny', () => {
	const props = { ...valid, enrollment: { kind: 'never-enrolled' } } as const;
	expect(decidePersonCliDeviceApproval(props)).toEqual({
		kind: 'refuse',
		reason: { kind: 'secondFactorNotEnrolled' },
	});
	expect(decidePersonCliDeviceApproval({ ...props, action: 'deny' })).toEqual({ kind: 'deny' });
});
it('expires pending and approved codes at the deadline and admits polls at the interval boundary', () => {
	const record = { ...valid.record, pollingInterval: 5000, lastPolledAt: new Date(now - 5000) };
	expect(decidePersonCliDevicePoll({ record, now })).toEqual({ kind: 'pending' });
	expect(decidePersonCliDevicePoll({ record, now: now - 1 })).toEqual({
		kind: 'slow-down',
		nextIntervalMs: 10000,
	});
	for (const status of ['pending', 'approved'] as const)
		expect(decidePersonCliDevicePoll({ record: { ...record, status }, now: now + 1 })).toEqual({
			kind: 'refuse',
			error: 'expired_token',
		});
});
it('resamples rejected bytes and maps the entire 32-symbol user alphabet without bias', () => {
	let first = true;
	expect(
		generatePersonCliDeviceCode({
			getRandomValues(bytes) {
				bytes.fill(first ? 248 : 247);
				first = false;
				return bytes;
			},
		}),
	).toBe('9'.repeat(40));
	expect(
		generatePersonCliUserCode({
			getRandomValues(bytes) {
				bytes.set([0, 31, 32, 63, 64, 95, 224, 255]);
				return bytes;
			},
		}),
	).toBe('A9A9A9A9');
});
it('bounds and cleans the request description', () => {
	expect(sanitizeRequestUserAgent(' \n\t ')).toBeNull();
	expect(sanitizeRequestUserAgent('  term\ninal\u007f ')).toBe('terminal');
	expect(sanitizeRequestUserAgent('a'.repeat(300))).toHaveLength(256);
});
