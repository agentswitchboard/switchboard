import {
	epochMillisecondsSchema,
	unwrapAndDeriveSignInKey,
	type SigningCustody,
	type SigningKeyRow,
	type CustodySnapshot,
} from '@agent-collaboration/sign-in-core';

import { issued } from '#sign-in-test-support/signing-keys/profile-examples';
import {
	dbIdentity,
	readingKeys,
	pqCrypto,
	wrap,
} from '#sign-in-test-support/signing-keys/signing-fixtures';
export const platform = { clock: { now: () => epochMillisecondsSchema.parse(issued * 1000) } };
export async function unitCustody(): Promise<
	SigningCustody & { key: SigningKeyRow; state: NonNullable<CustodySnapshot['state']> }
> {
	const readable = await readingKeys();
	const sealed = await wrap(new Uint8Array(32).fill(2));
	const key: SigningKeyRow = {
		...sealed.row,
		slot: 'active',
		createdAt: 0,
		activatedAt: 0,
		revokedAt: null,
		retiredAt: null,
		maxStatementExpEpochSeconds: 0,
		maxOtherExpEpochSeconds: 0,
		statementReSignVerifiedAt: null,
	};
	const state: NonNullable<CustodySnapshot['state']> = {
		id: 1,
		dbIdentity,
		lifecycleMode: 'normal',
		restoreEpoch: 0,
		keySetGeneration: 1,
		minKekGeneration: 1,
		recoveryAttemptCount: 0,
		updatedAt: 0,
		recoveryStagedKid: null,
		fencedAt: null,
	};
	return {
		key,
		state,
		expectedDbIdentity: dbIdentity,
		readFreshCustodySnapshot: async () => ({ keys: [{ ...key }], state: { ...state } }),
		unwrap: (row) =>
			unwrapAndDeriveSignInKey({ row, pqCrypto, ...readable, expectedDbIdentity: dbIdentity }),
		advanceWatermark: async () => true,
	};
}
