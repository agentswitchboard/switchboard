import { vaultAdminActions } from '@agent-collaboration/tool-access/contracts';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import {
	epochMillisecondsSchema,
	uuid7Schema,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import type {
	SignInDatabaseFactory,
	SignInStoreResult,
} from '#sign-in-core/storage/models/sign-in-database';
import { signInAudit } from '#sign-in-core/storage/sign-in-schema';
import { availableStoreValue, readStoreValue } from '#sign-in-core/storage/store-query-results';

const mintKind = 'vault-admin-operator-mint';
const mintRowSchema = z
	.strictObject({
		id: z.string(),
		kind: z.literal(mintKind),
		organizationId: uuid7Schema.nullable(),
		actorUserId: uuid7Schema,
		requestId: uuid7Schema,
		phase: z.literal('minted'),
		changeKind: z.enum(vaultAdminActions),
		targetId: z.url({ protocol: /^https$/ }),
		at: epochMillisecondsSchema,
	})
	.refine(
		(row) =>
			row.id === mintId(row.requestId) &&
			(row.changeKind === 'can_retire_root') === (row.organizationId === null),
	);

type MintRow = z.infer<typeof mintRowSchema>;
interface OperatorMint {
	readonly jti: string;
	readonly personId: string;
	readonly organizationId: string | null;
	readonly action: MintRow['changeKind'];
	readonly audience: string;
}
export interface OperatorTokenAuditRecords {
	readonly recordMint: (record: OperatorMint) => Promise<SignInStoreResult<void>>;
	readonly readByJti: (jti: string) => Promise<SignInStoreResult<MintRow | null>>;
}

function mintId(jti: string): string {
	return `${jti}:${mintKind}`;
}

export function createOperatorTokenAudit(props: {
	readonly openDatabase: SignInDatabaseFactory;
	readonly platform: SignInPlatform;
}): OperatorTokenAuditRecords {
	return {
		async recordMint(record): Promise<SignInStoreResult<void>> {
			const id = mintId(record.jti);
			const [written] = await props
				.openDatabase()
				.insert(signInAudit)
				.values({
					id,
					kind: mintKind,
					organizationId: record.organizationId,
					actorUserId: record.personId,
					requestId: record.jti,
					phase: 'minted',
					changeKind: record.action,
					targetId: record.audience,
					at: props.platform.clock.now(),
				})
				.returning({ id: signInAudit.id });
			return written?.id === id
				? availableStoreValue(undefined)
				: { kind: 'store-unavailable', reason: 'database-error' };
		},
		readByJti(jti): Promise<SignInStoreResult<MintRow | null>> {
			return readStoreValue(
				async () =>
					(
						await props
							.openDatabase()
							.select()
							.from(signInAudit)
							.where(eq(signInAudit.id, mintId(jti)))
							.limit(1)
					)[0] ?? null,
				mintRowSchema.nullable(),
			);
		},
	};
}
