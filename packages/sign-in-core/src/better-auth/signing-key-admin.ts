import { z } from 'zod';

import { createOrganizationKeyChangeResign } from '#sign-in-core/better-auth/organization-fleet-call-guard';
import type { SignInHttpConfiguration } from '#sign-in-core/better-auth/sign-in-http-handler';
import { canonicalJson } from '#sign-in-core/contracts/canonical-json';
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import type { OrganizationKeyChangeRun } from '#sign-in-core/organizations/organization-key-change';
import {
	operationReceiptSchema,
	sealSignInSigningSeed,
	rewrapSignInSigningSeed,
	type CustodyOutcome,
	type LifecycleInputs,
	type CustodySnapshot,
	type SigningKeyRow,
} from '#sign-in-core/signing-keys/index';

const id = z.uuidv7().lowercase();
const counter = z.int().nonnegative().lt(Number.MAX_SAFE_INTEGER);
const request = z.strictObject({ opId: id });
const guarded = request.extend({ expectedGen: counter });
const target = guarded.extend({ kid: id });
const staged = guarded.extend({ stagedKid: id });
const recovery = guarded.extend({ attestedOldRestoreEpoch: counter });
type Request = z.infer<typeof request>;
type Guarded = z.infer<typeof guarded>;
type Target = z.infer<typeof target>;
type Staged = z.infer<typeof staged>;
type Recovery = z.infer<typeof recovery>;
type SealRequest =
	| ({ kind: 'genesis' } & Request)
	| ({ kind: 'stage' } & Guarded)
	| ({ kind: 'beginRecovery' } & Recovery)
	| ({ kind: 'rewrap' } & Target);

type KeyStatus = Pick<
	SigningKeyRow,
	| 'kid'
	| 'slot'
	| 'algorithm'
	| 'dbIdentity'
	| 'maxOtherExpEpochSeconds'
	| 'maxStatementExpEpochSeconds'
	| 'statementReSignVerifiedAt'
	| 'createdAt'
	| 'activatedAt'
	| 'retiredAt'
	| 'revokedAt'
>;
interface SigningStatus {
	readonly initialized: boolean;
	readonly expectedDbIdentity: string;
	readonly state: CustodySnapshot['state'];
	readonly keys: readonly KeyStatus[];
}
export interface SignInSigningKeyAdmin {
	status(): Promise<SigningStatus>;
	initializeEmptyStore(input: Request): Promise<CustodyOutcome>;
	stage(input: Guarded): Promise<CustodyOutcome>;
	activate(input: Staged): Promise<CustodyOutcome>;
	revoke(input: Target): Promise<CustodyOutcome>;
	retire(input: Target): Promise<CustodyOutcome>;
	rewrap(input: Target): Promise<CustodyOutcome>;
	fenceOldDatabase(input: Guarded): Promise<CustodyOutcome>;
	beginRecovery(input: Recovery): Promise<CustodyOutcome>;
	completeRecovery(input: Staged): Promise<CustodyOutcome>;
	reSignOrganizationsForKeyChange(): Promise<OrganizationKeyChangeRun>;
}
export function createSignInSigningKeyAdmin(
	config: SignInHttpConfiguration,
): SignInSigningKeyAdmin {
	const { signingKeys: custody, pqCrypto, kekDocument, platform } = config;
	const { expectedDbIdentity } = custody;
	const reSign = createOrganizationKeyChangeResign(config);
	async function run<T extends Request>(
		operation: keyof LifecycleInputs,
		schema: z.ZodType<T>,
		raw: T,
		perform: (args: T) => Promise<CustodyOutcome>,
	): Promise<CustodyOutcome> {
		const input = schema.safeParse(raw);
		let outcome: CustodyOutcome;
		try {
			outcome = input.success
				? await perform(input.data)
				: { kind: 'guard-rejected', reason: 'invalid-request' };
		} catch {
			outcome = { kind: 'failed' };
		}
		const kid =
			'result' in outcome && 'kid' in outcome.result
				? outcome.result.kid
				: 'kid' in outcome
					? outcome.kid
					: undefined;
		platform.log({
			kind: 'signing-key-operation',
			operation,
			outcome: outcome.kind,
			opId: input.success ? uuid7Schema.parse(input.data.opId) : undefined,
			kid: kid === undefined ? undefined : uuid7Schema.parse(kid),
		});
		return outcome;
	}
	async function seal(op: SealRequest): Promise<CustodyOutcome> {
		const body = canonicalJson({
			kind: op.kind,
			expectedDbIdentity,
			expectedGen: 'expectedGen' in op ? op.expectedGen : null,
			attestedOldRestoreEpoch: op.kind === 'beginRecovery' ? op.attestedOldRestoreEpoch : null,
			targetKid: op.kind === 'rewrap' ? op.kid : null,
		});
		const digest = await pqCrypto.sha512(new TextEncoder().encode(body));
		const adminRequestFingerprint = Array.from(digest, (byte) =>
			byte.toString(16).padStart(2, '0'),
		).join('');
		const prior = await custody.readOperation(op.opId);
		if (prior) {
			if (
				prior.operationKind !== op.kind ||
				prior.adminRequestFingerprint !== adminRequestFingerprint
			)
				return { kind: 'operation-id-reused' };
			const result = operationReceiptSchema.parse(JSON.parse(prior.resultJson));
			return 'kid' in result ? { kind: 'acknowledged-prior', result } : { kind: 'failed' };
		}
		if (op.kind === 'rewrap') {
			const snapshot = await custody.readFreshCustodySnapshot();
			const row = snapshot.keys.find((key) => key.kid === op.kid);
			if (!row?.wrappedSeedB64url) return { kind: 'guard-rejected', reason: 'stale-or-ineligible' };
			const rewrapped = await rewrapSignInSigningSeed({
				pqCrypto,
				kekDocument,
				expectedDbIdentity,
				row,
			});
			if (!rewrapped.ok) return { kind: 'guard-rejected', reason: 'unverified-key' };
			return custody.rewrap({
				opId: op.opId,
				expectedGen: op.expectedGen,
				adminRequestFingerprint,
				expectedOldEnvelope: row.wrappedSeedB64url,
				sealedSeed: rewrapped.sealedSeed,
			});
		}
		const sealedSeed = await sealSignInSigningSeed({
			pqCrypto,
			kekDocument,
			dbIdentity: expectedDbIdentity,
			kid: platform.ids.nextId(),
		});
		const common = { opId: op.opId, adminRequestFingerprint, sealedSeed };
		switch (op.kind) {
			case 'genesis':
				return custody.genesis(common);
			case 'stage':
				return custody.stage({ ...common, expectedGen: op.expectedGen });
			case 'beginRecovery':
				return custody.beginRecovery({
					...common,
					expectedGen: op.expectedGen,
					attestedOldRestoreEpoch: op.attestedOldRestoreEpoch,
				});
			default:
				return op satisfies never;
		}
	}
	return {
		async status() {
			const { state, keys } = await custody.readFreshCustodySnapshot();
			platform.log({ kind: 'signing-key-operation', operation: 'status', outcome: 'read' });
			return {
				initialized: state !== null,
				expectedDbIdentity,
				state,
				keys: keys.map(
					({
						kid,
						slot,
						algorithm,
						dbIdentity,
						maxOtherExpEpochSeconds,
						maxStatementExpEpochSeconds,
						statementReSignVerifiedAt,
						createdAt,
						activatedAt,
						retiredAt,
						revokedAt,
					}) => ({
						kid,
						slot,
						algorithm,
						dbIdentity,
						maxOtherExpEpochSeconds,
						maxStatementExpEpochSeconds,
						statementReSignVerifiedAt,
						createdAt,
						activatedAt,
						retiredAt,
						revokedAt,
					}),
				),
			};
		},
		initializeEmptyStore: (input: Request) =>
			run('genesis', request, input, (args) => seal({ ...args, kind: 'genesis' })),
		stage: (input: Guarded) =>
			run('stage', guarded, input, (args) => seal({ ...args, kind: 'stage' })),
		beginRecovery: (input: Recovery) =>
			run('beginRecovery', recovery, input, (args) => seal({ ...args, kind: 'beginRecovery' })),
		rewrap: (input: Target) =>
			run('rewrap', target, input, (args) => seal({ ...args, kind: 'rewrap' })),
		completeRecovery: (input: Staged) =>
			run('completeRecovery', staged, input, custody.completeRecovery),
		activate: (input: Staged) => run('activate', staged, input, custody.activate),
		fenceOldDatabase: (input: Guarded) =>
			run('fenceOldDatabase', guarded, input, custody.fenceOldDatabase),
		retire: (input: Target) => run('retire', target, input, custody.retire),
		revoke: (input: Target) => run('revoke', target, input, custody.revoke),
		async reSignOrganizationsForKeyChange(): Promise<OrganizationKeyChangeRun> {
			try {
				const result = await reSign();
				platform.log({
					kind: 'signing-key-operation',
					operation: 'reSignOrganizationsForKeyChange',
					outcome: 'finished',
				});
				return result;
			} catch (error) {
				platform.log({
					kind: 'signing-key-operation',
					operation: 'reSignOrganizationsForKeyChange',
					outcome: 'failed',
				});
				throw error;
			}
		},
	};
}
