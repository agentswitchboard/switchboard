import { z } from 'zod';

import type { SignInDeadline } from '#sign-in-core/contracts/sign-in-platform';
import {
	readCentralStamp,
	reprovisionFresh,
} from '#sign-in-core/organizations/organization-central-recovery';
import {
	readOrganizationStatementFacts,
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

type KeyChangeProps = Omit<OrganizationStampRenewalProps, 'organizationId' | 'deadline'> & {
	readonly organizations: Pick<OrganizationMembershipRecords, 'stampedOrganizationRecords'>;
	readonly startDeadline: () => SignInDeadline;
};

// Only recovery may settle an expired send. Recheck expiry after the ordinary guard
// returns and let the store compare the exact sent bytes again when writing.
async function settleExpiredSend(
	props: OrganizationStampRenewalProps,
): Promise<OrganizationStampRenewal> {
	const { stamps, organizationId, clock } = props;
	const record = await stamps.readStampRecord(organizationId);
	if (record.kind === 'store-unavailable') return record;
	const statement = record.value?.sent;
	if (!statement || record.value?.fleetState !== 'ready') return { kind: 'contended' };
	let sent;
	try {
		sent = await readOrganizationStatementFacts(props.crypto, statement);
	} catch {
		return { kind: 'sent-expired' };
	}
	if (sent.expiresAt > Math.floor(clock.now() / 1000)) return { kind: 'contended' };
	const read = await readCentralStamp(props);
	if (read.kind === 'timeout' || read.kind === 'unavailable')
		return { kind: 'unanswered', reason: read.kind };
	const input = { organizationId, statement, now: clock.now() };
	const result =
		read.kind === 'current' && read.stamp.digest === sent.digest
			? await stamps.confirmSentStamp({ ...input, stamp: read.stamp })
			: await stamps.recordStampTry({
					...input,
					outcome: 'refused-stale',
					settlement:
						read.kind === 'none'
							? { kind: 'forget-central' }
							: { kind: 'adopt-central', stamp: read.stamp },
				});
	if (result.kind === 'store-unavailable') return result;
	if (!result.value) return { kind: 'contended' };
	if (read.kind === 'none') return reprovisionFresh(props);
	return { kind: 'renewed' };
}

async function renewForKeyChange(
	props: KeyChangeProps,
	organizationId: OrganizationId,
	recovery: boolean,
	rounds: number,
): Promise<OrganizationKeyChangeResult> {
	const deadline = props.startDeadline();
	const attempt = { ...props, organizationId, deadline: deadline.signal };
	let renewal: OrganizationStampRenewal;
	let settled = false;
	try {
		renewal = (await renewOrganizationStampForUse(attempt)).renewal;
		if (recovery && renewal.kind === 'sent-expired') {
			renewal = await settleExpiredSend(attempt);
			if (renewal.kind === 'unanswered') return { kind: 'unfinished', organizationId, renewal };
			settled = renewal.kind === 'renewed';
		}
	} finally {
		deadline.cancel();
	}
	const record = await props.stamps.readStampRecord(organizationId);
	if (record.kind === 'store-unavailable')
		return { kind: 'unfinished', organizationId, renewal: record };
	if (
		!settled &&
		record.value?.sent === null &&
		record.value.confirmed?.signingKeyId === props.currentSigningKeyId
	)
		return { kind: 'current-key', organizationId };
	if (renewal.kind === 'renewed' && rounds > 1)
		return renewForKeyChange(props, organizationId, recovery, rounds - 1);
	return { kind: 'unfinished', organizationId, renewal };
}

export async function reSignOrganizationsForKeyChange(
	props: KeyChangeProps,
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
			const recovery = options.mode === 'recovery';
			return renewForKeyChange(
				props,
				organizationId,
				recovery,
				recovery ? maximumKeyChangeRounds + 1 : maximumKeyChangeRounds,
			);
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
