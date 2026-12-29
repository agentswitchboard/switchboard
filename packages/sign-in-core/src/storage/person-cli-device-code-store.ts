import { and, eq, gt, sql } from 'drizzle-orm';

import {
	PERSON_CLI_DEVICE_EXPIRES_IN_SECONDS,
	PERSON_CLI_DEVICE_POLL_INTERVAL_SECONDS,
	PERSON_CLI_DEVICE_SCOPE,
} from '#sign-in-core/cli-device-login/person-cli-device-contracts';
import {
	generatePersonCliDeviceCode,
	generatePersonCliUserCode,
} from '#sign-in-core/cli-device-login/person-cli-device-rules';
import type { SignInPlatform } from '#sign-in-core/contracts/sign-in-platform';
import type { SignInDatabaseFactory } from '#sign-in-core/storage/models/sign-in-database';
import { personCliDeviceCode as codes } from '#sign-in-core/storage/sign-in-schema';
type DeviceRecord = typeof codes.$inferSelect;
interface DeviceWrite {
	readonly openDatabase: SignInDatabaseFactory;
	readonly id: string;
	readonly now: number;
}

function isCodeConflict(error: unknown): boolean {
	let current = error;
	while (current instanceof Error) {
		if (
			/UNIQUE constraint failed: personCliDeviceCode\.(?:userCode|deviceCode)/u.test(
				current.message,
			)
		)
			return true;
		current = current.cause;
	}
	return false;
}

export async function insertPersonCliDeviceCodeUnique(
	props: {
		readonly openDatabase: SignInDatabaseFactory;
		readonly platform: Pick<SignInPlatform, 'clock' | 'ids' | 'crypto'>;
		readonly request: Pick<
			DeviceRecord,
			'clientId' | 'organizationId' | 'resource' | 'requestIp' | 'requestUserAgent'
		>;
	},
	attempt = 1,
): Promise<Pick<DeviceRecord, 'userCode' | 'deviceCode'>> {
	const { platform } = props;
	const now = platform.clock.now();
	const pair = {
		deviceCode: generatePersonCliDeviceCode(platform.crypto),
		userCode: generatePersonCliUserCode(platform.crypto),
	};
	try {
		await props
			.openDatabase()
			.insert(codes)
			.values({
				...props.request,
				...pair,
				id: platform.ids.nextId(),
				scope: PERSON_CLI_DEVICE_SCOPE,
				status: 'pending',
				createdAt: new Date(now),
				updatedAt: new Date(now),
				expiresAt: new Date(now + PERSON_CLI_DEVICE_EXPIRES_IN_SECONDS * 1000),
				pollingInterval: PERSON_CLI_DEVICE_POLL_INTERVAL_SECONDS * 1000,
			});
		return pair;
	} catch (error) {
		if (attempt >= 5 || !isCodeConflict(error)) throw error;
		return insertPersonCliDeviceCodeUnique(props, attempt + 1);
	}
}
export async function readPersonCliDeviceCodeByUserCode(
	openDatabase: SignInDatabaseFactory,
	userCode: string,
): Promise<DeviceRecord | null> {
	const [row] = await openDatabase()
		.select()
		.from(codes)
		.where(eq(codes.userCode, userCode))
		.limit(1);
	return row ?? null;
}
export async function readPersonCliDeviceCodeByDeviceCode(
	openDatabase: SignInDatabaseFactory,
	deviceCode: string,
): Promise<DeviceRecord | null> {
	const [row] = await openDatabase()
		.select()
		.from(codes)
		.where(eq(codes.deviceCode, deviceCode))
		.limit(1);
	return row ?? null;
}
export async function decidePersonCliDeviceCodeAtomically(
	props: DeviceWrite & {
		readonly status: 'approved' | 'denied';
		readonly userId: string;
		readonly approverSessionId: string;
	},
): Promise<DeviceRecord | null> {
	const now = new Date(props.now);
	const [row] = await props
		.openDatabase()
		.update(codes)
		.set({
			status: props.status,
			userId: props.userId,
			approverSessionId: props.approverSessionId,
			updatedAt: now,
		})
		.where(and(eq(codes.id, props.id), eq(codes.status, 'pending'), gt(codes.expiresAt, now)))
		.returning();
	return row ?? null;
}
export async function recordPersonCliDevicePoll(
	props: DeviceWrite & { readonly nextPollingIntervalMs?: number },
): Promise<void> {
	const now = new Date(props.now);
	await props
		.openDatabase()
		.update(codes)
		.set({
			lastPolledAt: now,
			updatedAt: now,
			...(props.nextPollingIntervalMs === undefined
				? {}
				: { pollingInterval: sql`max(${codes.pollingInterval},${props.nextPollingIntervalMs})` }),
		})
		.where(and(eq(codes.id, props.id), eq(codes.status, 'pending')));
}
export async function redeemPersonCliDeviceCodeAtomically(
	props: DeviceWrite & { readonly clientId: string },
): Promise<DeviceRecord | null> {
	const now = new Date(props.now);
	const [row] = await props
		.openDatabase()
		.update(codes)
		.set({ status: 'redeemed', updatedAt: now })
		.where(
			and(
				eq(codes.id, props.id),
				eq(codes.clientId, props.clientId),
				eq(codes.status, 'approved'),
				gt(codes.expiresAt, now),
			),
		)
		.returning();
	return row ?? null;
}
