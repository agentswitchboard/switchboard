import { z } from 'zod';

import type { SignInDeadline } from '#sign-in-core/contracts/sign-in-platform';
import {
	renewOrganizationStampForUse,
	type OrganizationStampRenewal,
	type OrganizationStampRenewalProps,
} from '#sign-in-core/organizations/organization-stamp-renewal';
import type { SignInStoreFailure } from '#sign-in-core/storage/models/sign-in-database';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';
import type {
	StampedOrganization,
	OrganizationMembershipRecords,
} from '#sign-in-core/storage/organization-membership-store';

export const keyChangeSchema = z.strictObject({
	mode: z.enum(['routine-retire', 'recovery']).optional(),
	retiredKeyMaxStatementExpEpochSeconds: z.int().nonnegative().optional(),
});
export type OrganizationKeyChangeOptions = z.infer<typeof keyChangeSchema>;
export type OrganizationKeyChangeResult =
	| {
			readonly kind: 'terminal-stopped-or-deleted';
			readonly organizationId: OrganizationId;
			readonly state: 'stopped' | 'deleted';
	  }
	| {
			readonly kind: 'statement-expired' | 'stale-setting-up';
			readonly organizationId: OrganizationId;
	  }
	| { readonly kind: 'current-key'; readonly organizationId: OrganizationId }
	| {
			readonly kind: 'unfinished';
			readonly organizationId: OrganizationId;
			readonly renewal: OrganizationStampRenewal;
	  };
export type OrganizationKeyChangeRun =
	| {
			readonly kind: 'complete' | 'unfinished';
			readonly staleSettingUpOrganizationIds: readonly OrganizationId[];
			readonly organizations: readonly OrganizationKeyChangeResult[];
	  }
	| SignInStoreFailure;

/** A stamp in doubt under the old key is settled first, then re-signed under the current one. */
const maximumKeyChangeRounds = 2;

export function classifyStampedOrganization(
	row: StampedOrganization,
	current: string,
	options: OrganizationKeyChangeOptions & { nowSec: number },
): OrganizationKeyChangeResult | null {
	const { id: organizationId, revisionState: state } = row;
	if (state === 'stopped' || state === 'deleted')
		return { kind: 'terminal-stopped-or-deleted', state, organizationId };
	if (row.fleetStampSent === null && row.fleetStampSigningKeyId === current)
		return { kind: 'current-key', organizationId };
	if (options.mode === 'recovery' && row.fleetState === 'settingUp')
		return { kind: 'stale-setting-up', organizationId };
	if (
		options.mode !== 'recovery' &&
		options.retiredKeyMaxStatementExpEpochSeconds !== undefined &&
		options.nowSec >= options.retiredKeyMaxStatementExpEpochSeconds + 30
	)
		return { kind: 'statement-expired', organizationId };
	if (row.fleetState === 'settingUp')
		return { kind: 'unfinished', organizationId, renewal: { kind: 'not-ready' } };
	return null;
}

export async function reSignOrganizationsForKeyChange(
	props: Omit<OrganizationStampRenewalProps, 'organizationId' | 'deadline'> & {
		readonly organizations: Pick<OrganizationMembershipRecords, 'stampedOrganizationRecords'>;
		/** One deadline per guard run, as on the request path (D7). */
		readonly startDeadline: () => SignInDeadline;
	},
	options: OrganizationKeyChangeOptions = {},
): Promise<OrganizationKeyChangeRun> {
	const stamped = await props.organizations.stampedOrganizationRecords();
	if (stamped.kind === 'store-unavailable') return stamped;
	const organizations = await Promise.all(
		stamped.value.map(async (row): Promise<OrganizationKeyChangeResult> => {
			const { id: organizationId } = row;
			const status = classifyStampedOrganization(row, props.currentSigningKeyId, {
				...options,
				nowSec: Math.floor(props.clock.now() / 1000),
			});
			if (status) return status;
			let renewal: OrganizationStampRenewal = { kind: 'current' };
			for (let round = 0; round < maximumKeyChangeRounds; round += 1) {
				// oxlint-disable-next-line no-await-in-loop -- the second round needs the first settled.
				const deadline = props.startDeadline();
				try {
					renewal = (
						await renewOrganizationStampForUse({
							...props,
							organizationId,
							deadline: deadline.signal,
						})
					).renewal;
				} finally {
					deadline.cancel();
				}
				// oxlint-disable-next-line no-await-in-loop -- the record decides whether to go again.
				const record = await props.stamps.readStampRecord(organizationId);
				if (record.kind === 'store-unavailable')
					return { kind: 'unfinished', organizationId, renewal: record };
				const value = record.value;
				if (value?.sent === null && value.confirmed?.signingKeyId === props.currentSigningKeyId)
					return { kind: 'current-key', organizationId };
				if (renewal.kind !== 'renewed') break;
			}
			return { kind: 'unfinished', organizationId, renewal };
		}),
	);
	return {
		kind: organizations.some((item) => item.kind === 'unfinished') ? 'unfinished' : 'complete',
		organizations,
		staleSettingUpOrganizationIds: organizations
			.filter((item) => item.kind === 'stale-setting-up')
			.map((item) => item.organizationId),
	};
}
