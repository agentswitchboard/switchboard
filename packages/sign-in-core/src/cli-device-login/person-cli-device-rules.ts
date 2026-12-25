import {
	PERSON_CLI_DEVICE_CODE_LENGTH,
	PERSON_CLI_DEVICE_USER_CODE_LENGTH,
	PERSON_CLI_DEVICE_USER_CODE_ALPHABET,
	PERSON_CLI_DEVICE_USER_AGENT_MAX_LENGTH,
	PERSON_CLI_DEVICE_SLOW_DOWN_INCREMENT_SECONDS,
	type CliDeviceRefusalReason,
} from '#sign-in-core/cli-device-login/person-cli-device-contracts';
import {
	uuid7Schema,
	type EpochMilliseconds,
	type SignInCrypto,
} from '#sign-in-core/contracts/sign-in-platform';
import {
	decideRecentSecondFactor,
	secondFactorWindowSeconds,
	type SecondFactorEnrollment,
	type SecondFactorConfirmation,
} from '#sign-in-core/second-factors/second-factor-step-up';
import type { personCliDeviceCode } from '#sign-in-core/storage/sign-in-schema';

type RandomSource = Pick<SignInCrypto, 'getRandomValues'>;
type DeviceRecord = typeof personCliDeviceCode.$inferSelect;
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export function generatePersonCliDeviceCode(crypto: RandomSource): string {
	let result = '';
	while (result.length < PERSON_CLI_DEVICE_CODE_LENGTH) {
		const bytes = crypto.getRandomValues(
			new Uint8Array(PERSON_CLI_DEVICE_CODE_LENGTH - result.length),
		);
		for (const byte of bytes) if (byte < 248) result += alphabet.charAt(byte % alphabet.length);
	}
	return result;
}
export function generatePersonCliUserCode(crypto: RandomSource): string {
	return Array.from(
		crypto.getRandomValues(new Uint8Array(PERSON_CLI_DEVICE_USER_CODE_LENGTH)),
		(byte) => PERSON_CLI_DEVICE_USER_CODE_ALPHABET.charAt(byte & 31),
	).join('');
}
export function sanitizeRequestUserAgent(raw: string | null): string | null {
	const cleaned = raw?.replace(/\p{Cc}/gu, '').trim();
	return cleaned ? cleaned.slice(0, PERSON_CLI_DEVICE_USER_AGENT_MAX_LENGTH) : null;
}
export function hasRecentCliConfirmation(
	now: EpochMilliseconds,
	confirmation: SecondFactorConfirmation,
): boolean {
	return (
		confirmation.kind === 'confirmed' &&
		now >= confirmation.at &&
		decideRecentSecondFactor({ now, confirmation }).kind === 'confirmed'
	);
}
export function decidePersonCliDeviceApproval(props: {
	readonly action: 'approve' | 'deny';
	readonly record: Pick<DeviceRecord, 'expiresAt' | 'status' | 'organizationId'>;
	readonly now: EpochMilliseconds;
	readonly activeOrganizationId: string | null;
	readonly isMemberOfTargetOrg: boolean;
	readonly enrollment: SecondFactorEnrollment;
	readonly confirmation: SecondFactorConfirmation;
}): { kind: 'approve' } | { kind: 'deny' } | { kind: 'refuse'; reason: CliDeviceRefusalReason } {
	const { record, now } = props;
	if (record.expiresAt.getTime() <= now) return { kind: 'refuse', reason: { kind: 'expired' } };
	if (record.status !== 'pending') return { kind: 'refuse', reason: { kind: 'alreadyDecided' } };
	if (!props.isMemberOfTargetOrg) return { kind: 'refuse', reason: { kind: 'notMember' } };
	if (props.activeOrganizationId !== record.organizationId)
		return {
			kind: 'refuse',
			reason: {
				kind: 'wrongOrganization',
				targetOrganizationId: uuid7Schema.parse(record.organizationId),
			},
		};
	if (props.action === 'deny') return { kind: 'deny' };
	if (props.enrollment.kind === 'never-enrolled')
		return { kind: 'refuse', reason: { kind: 'secondFactorNotEnrolled' } };
	if (!hasRecentCliConfirmation(now, props.confirmation))
		return {
			kind: 'refuse',
			reason: { kind: 'secondFactorRequired', withinSeconds: secondFactorWindowSeconds },
		};
	return { kind: 'approve' };
}
export function decidePersonCliDevicePoll({
	record,
	now,
}: {
	readonly record: Pick<
		DeviceRecord,
		'status' | 'expiresAt' | 'lastPolledAt' | 'pollingInterval'
	> | null;
	readonly now: number;
}):
	| { kind: 'refuse'; error: 'invalid_grant' | 'access_denied' | 'expired_token' }
	| { kind: 'slow-down'; nextIntervalMs: number }
	| { kind: 'pending' }
	| { kind: 'redeem' } {
	if (record === null || record.status === 'redeemed')
		return { kind: 'refuse', error: 'invalid_grant' };
	if (record.status === 'denied') return { kind: 'refuse', error: 'access_denied' };
	if (record.expiresAt.getTime() <= now) return { kind: 'refuse', error: 'expired_token' };
	if (record.status === 'approved') return { kind: 'redeem' };
	if (record.status !== 'pending') return { kind: 'refuse', error: 'invalid_grant' };
	if (record.lastPolledAt !== null && now - record.lastPolledAt.getTime() < record.pollingInterval)
		return {
			kind: 'slow-down',
			nextIntervalMs: record.pollingInterval + PERSON_CLI_DEVICE_SLOW_DOWN_INCREMENT_SECONDS * 1000,
		};
	return { kind: 'pending' };
}
