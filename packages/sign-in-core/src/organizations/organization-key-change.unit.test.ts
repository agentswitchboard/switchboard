import { expect, it } from 'vitest';

import { classifyStampedOrganization } from '#sign-in-core/organizations/organization-key-change';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const id = organizationIdSchema.parse('019f0000-0000-7000-8000-000000000001');
const pending = {
	id,
	fleetState: 'settingUp' as const,
	fleetStampSent: 'sent',
	fleetStampSigningKeyId: 'old',
	revisionState: null,
};
it('holds a stamped setup until expiry during routine retirement and reports it separately during recovery', () => {
	const options = { retiredKeyMaxStatementExpEpochSeconds: 100, nowSec: 129 };
	expect(classifyStampedOrganization(pending, 'new', options)?.kind).toBe('unfinished');
	expect(classifyStampedOrganization(pending, 'new', { ...options, nowSec: 130 })?.kind).toBe(
		'statement-expired',
	);
	expect(classifyStampedOrganization(pending, 'new', { ...options, mode: 'recovery' })?.kind).toBe(
		'stale-setting-up',
	);
	expect(
		classifyStampedOrganization({ ...pending, fleetState: 'ready' }, 'new', {
			...options,
			mode: 'recovery',
			nowSec: 130,
		}),
	).toBeNull();
	expect(
		classifyStampedOrganization(
			{ ...pending, fleetStampSent: null, fleetStampSigningKeyId: 'new' },
			'new',
			options,
		)?.kind,
	).toBe('current-key');
});
it.each(['stopped', 'deleted'] as const)(
	'satisfies a stored %s fence even with a stamp in doubt',
	(revisionState) => {
		expect(
			classifyStampedOrganization({ ...pending, revisionState }, 'new', { nowSec: 1 }),
		).toEqual({ kind: 'terminal-stopped-or-deleted', state: revisionState, organizationId: id });
	},
);
