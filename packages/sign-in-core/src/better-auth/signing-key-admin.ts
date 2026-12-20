import { sql } from 'drizzle-orm';
import { z } from 'zod';

import { createOrganizationKeyChangeResign } from '#sign-in-core/better-auth/organization-fleet-call-guard';
import type { SignInHttpConfiguration } from '#sign-in-core/better-auth/sign-in-http-handler';
import { type SignInPlatform, uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import {
	keyChangeSchema,
	type OrganizationKeyChangeOptions,
	type OrganizationKeyChangeRun,
} from '#sign-in-core/organizations/organization-key-change';
import {
	verifyRecoveryOperator,
	kekTransitionSchema,
	type VerifiedRecoveryAuthorization,
	type RecoveryOperatorKeys,
	requestDigest,
	sameKek,
	type RuntimeSlots,
	type KekTransition,
	type RotationOutcome,
	type ActiveKekState,
	operationReceiptSchema,
	sealSignInSigningSeed,
	rewrapSignInSigningSeed,
	type CustodyOutcome,
	type LifecycleInputs,
	type CustodySnapshot,
	type SigningKeyRow,
} from '#sign-in-core/signing-keys/index';
import {
	signInSigningKeyOperations as operations,
	signInKekRotationOperations as rotations,
	signInKekGenerationReservations as quotas,
} from '#sign-in-core/storage/sign-in-signing-key-schema';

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
const replace = guarded.extend({ failedStagedKid: id });
type Replace = z.infer<typeof replace>;
type SealRequest =
	| ({ kind: 'replaceRecoveryStage' } & Replace)
	| ({ kind: 'stageRecoveryReplacement' } & Guarded)
	| ({ kind: 'genesis' } & Request)
	| ({ kind: 'stage' } & Guarded)
	| ({ kind: 'beginRecovery' } & Recovery)
	| ({ kind: 'rewrap' } & Target);

type KeyStatus = { readonly kekId: string | null; readonly kekGeneration: number | null } & Pick<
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
	readonly dualSlotPhase: ActiveKekState['phase'] | 'uninitialized';
	readonly rotationId: string | null;
	readonly authorizedWriteSlot: string | null;
	readonly authorizedWriteKekId: string | null;
	readonly authorizedWriteGeneration: number | null;
	readonly envelopesByKekGeneration: Readonly<Record<string, number>>;
	readonly runtimeSlots: RuntimeSlots;
	readonly expectedDbIdentity: string;
	readonly state: CustodySnapshot['state'];
	readonly keys: readonly KeyStatus[];
}
export interface SignInSigningKeyAdmin {
	status(): Promise<SigningStatus>;
	runtimeSlotIdentity(): Promise<RuntimeSlots>;
	transition(input: KekTransition): Promise<RotationOutcome>;
	stageRecoveryReplacement(input: Guarded): Promise<CustodyOutcome>;
	replaceRecoveryStage(input: Replace): Promise<CustodyOutcome>;
	initializeEmptyStore(input: Request): Promise<CustodyOutcome>;
	stage(input: Guarded): Promise<CustodyOutcome>;
	activate(input: Staged): Promise<CustodyOutcome>;
	revoke(input: Target): Promise<CustodyOutcome>;
	retire(input: Target): Promise<CustodyOutcome>;
	rewrap(input: Target): Promise<CustodyOutcome>;
	fenceOldDatabase(input: Guarded): Promise<CustodyOutcome>;
	beginRecovery(input: Recovery): Promise<CustodyOutcome>;
	completeRecovery(input: Staged): Promise<CustodyOutcome>;
	reSignOrganizationsForKeyChange(
		options?: OrganizationKeyChangeOptions,
	): Promise<OrganizationKeyChangeRun>;
}
export type SigningAdminConfig = Pick<
	SignInHttpConfiguration,
	'signingKeys' | 'pqCrypto' | 'openFreshPrimaryDatabase'
> & { platform: Pick<SignInPlatform, 'log' | 'ids' | 'clock'> };
export function createSignInSigningKeyAdmin(
	config: SignInHttpConfiguration,
): SignInSigningKeyAdmin {
	return signingAdmin(config, createOrganizationKeyChangeResign(config));
}
function signingAdmin(
	config: SigningAdminConfig,
	reSign: ReturnType<typeof createOrganizationKeyChangeResign>,
	authorization?: VerifiedRecoveryAuthorization,
): SignInSigningKeyAdmin {
	const { signingKeys: custody, pqCrypto, platform } = config;
	const { kekStore } = custody;
	const { expectedDbIdentity } = custody;

	async function run<TRequest extends Request>(
		operation: keyof LifecycleInputs,
		schema: z.ZodType<TRequest>,
		raw: TRequest,
		perform: (args: TRequest) => Promise<CustodyOutcome>,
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
	async function lifecycle<TRequest extends Guarded>(
		operationKind: 'activate' | 'retire' | 'revoke' | 'completeRecovery' | 'fenceOldDatabase',
		input: TRequest,
		perform: (
			bound: TRequest & {
				rotationId?: string;
				adminRequestFingerprint: string;
				payloadDigest: string;
			},
		) => Promise<CustodyOutcome>,
	): Promise<CustodyOutcome> {
		const ledger = await kekStore.readDualSlotState();
		const rotationId = ledger.phase === 'uninitialized' ? null : ledger.operationId;
		const kid = 'kid' in input ? input.kid : 'stagedKid' in input ? input.stagedKid : null;
		const adminRequestFingerprint = await requestDigest(pqCrypto, {
			operationKind,
			rotationId,
			dbIdentity: expectedDbIdentity,
			keySetGeneration: input.expectedGen,
			kid,
			sourceKekId: null,
			destKekId: null,
			destKekFingerprint: null,
		});
		return perform({
			...input,
			...(rotationId ? { rotationId } : {}),
			adminRequestFingerprint,
			payloadDigest:
				authorization?.envelope.payloadSha512 ?? (await requestDigest(pqCrypto, input)),
		});
	}
	async function seal(op: SealRequest): Promise<CustodyOutcome> {
		let ledger = await kekStore.readDualSlotState();
		if (op.kind === 'genesis' && ledger.phase === 'uninitialized') {
			const initialized = await kekStore.initializeDualSlot(platform.ids.nextId());
			if (initialized.kind === 'guard-rejected') return initialized;
			ledger = await kekStore.readDualSlotState();
		}
		if (op.kind === 'stageRecoveryReplacement') {
			const plan = ledger.phase === 'recoveryFenced' ? ledger.recovery : null;
			if (
				!plan ||
				!['writer', 'both', 'secondary'].includes(plan.loss) ||
				(!plan.bound && plan.loss !== 'secondary')
			)
				return { kind: 'guard-rejected', reason: 'stale-or-ineligible' };
		}
		if (ledger.phase === 'uninitialized')
			return { kind: 'guard-rejected', reason: 'UnauthorizedWriter' };
		const dest = ledger.writeIdentity;
		const recoverySealing =
			op.kind === 'stageRecoveryReplacement' ||
			op.kind === 'replaceRecoveryStage' ||
			op.kind === 'beginRecovery' ||
			(op.kind === 'rewrap' && ledger.phase === 'recoveryFenced');
		if (recoverySealing && authorization === undefined)
			return { kind: 'guard-rejected', reason: 'unauthorized-recovery-operator' };
		const kid =
			op.kind === 'rewrap'
				? op.kid
				: op.kind === 'replaceRecoveryStage'
					? op.failedStagedKid
					: null;
		const row = kid
			? (await custody.readFreshCustodySnapshot()).keys.find((key) => key.kid === kid)
			: undefined;
		const payloadDigest =
			authorization?.envelope.payloadSha512 ?? (await requestDigest(pqCrypto, op));
		const prior = await custody.readOperation(op.opId);
		const sourceKekId = prior
			? (z.object({ sourceKekId: id.nullable().optional() }).parse(JSON.parse(prior.resultJson))
					.sourceKekId ?? null)
			: (row?.kekId ?? null);
		const rotationId = ledger.operationId;
		const adminRequestFingerprint = await requestDigest(pqCrypto, {
			operationKind: op.kind,
			// Genesis identifies the database, even when the original wrapping key has retired.
			rotationId: op.kind === 'genesis' ? null : rotationId,
			dbIdentity: expectedDbIdentity,
			keySetGeneration: 'expectedGen' in op ? op.expectedGen : null,
			kid,
			sourceKekId,
			destKekId: op.kind === 'genesis' ? null : dest.kekId,
			destKekFingerprint: op.kind === 'genesis' ? null : dest.fingerprintB64url,
		});
		if (prior) {
			if (
				prior.operationKind !== op.kind ||
				prior.requestFingerprint !== payloadDigest ||
				prior.adminRequestFingerprint !== adminRequestFingerprint
			)
				return { kind: 'operation-id-reused' };
			const result = operationReceiptSchema.parse(JSON.parse(prior.resultJson));
			return 'kid' in result ? { kind: 'acknowledged-prior', result } : { kind: 'failed' };
		}
		const bindings = await kekStore.bindings();
		const writer = bindings[dest.slot];
		if (writer.kind !== 'present') return { kind: 'guard-rejected', reason: 'StaleDeployment' };
		if (!sameKek(writer.identity, dest))
			return { kind: 'guard-rejected', reason: 'MaterialIdentityMismatch' };
		const authorizedWriteSlot = writer.entry;
		const bound = {
			opId: op.opId,
			rotationId,
			adminRequestFingerprint,
			payloadDigest,
			sourceKekId,
			...(recoverySealing && authorization ? { recoveryAuthorization: authorization } : {}),
		};
		if (op.kind === 'rewrap') {
			if (!row?.wrappedSeedB64url) return { kind: 'guard-rejected', reason: 'stale-or-ineligible' };
			const rewrapped = await rewrapSignInSigningSeed({
				pqCrypto,
				bindings,
				authorizedWriteSlot,
				readableIdentities: [dest, ...(ledger.secondaryIdentity ? [ledger.secondaryIdentity] : [])],
				expectedDbIdentity,
				row,
			});
			if (!rewrapped.ok) return { kind: 'guard-rejected', reason: 'unverified-key' };
			return custody.rewrap({
				...bound,
				expectedGen: op.expectedGen,
				expectedOldEnvelope: row.wrappedSeedB64url,
				sealedSeed: rewrapped.sealedSeed,
			});
		}
		const sealedSeed = await sealSignInSigningSeed({
			pqCrypto,
			authorizedWriteSlot,
			dbIdentity: expectedDbIdentity,
			kid: platform.ids.nextId(),
		});
		const common = { ...bound, sealedSeed };
		switch (op.kind) {
			case 'genesis':
				return custody.genesis(common);
			case 'stageRecoveryReplacement':
				return custody.stageRecoveryReplacement({ ...common, expectedGen: op.expectedGen });
			case 'replaceRecoveryStage':
				return custody.replaceRecoveryStage({
					...common,
					expectedGen: op.expectedGen,
					failedStagedKid: op.failedStagedKid,
				});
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
		runtimeSlotIdentity: () => kekStore.runtimeSlotIdentity(),
		transition: (input) => kekStore.transition(input),
		stageRecoveryReplacement: (input) =>
			run('stageRecoveryReplacement', guarded, input, (args) =>
				seal({ ...args, kind: 'stageRecoveryReplacement' }),
			),
		replaceRecoveryStage: (input) =>
			run('replaceRecoveryStage', replace, input, (args) =>
				seal({ ...args, kind: 'replaceRecoveryStage' }),
			),
		async status() {
			const ledger = await kekStore.readDualSlotState();
			const writer = ledger.phase === 'uninitialized' ? null : ledger.writeIdentity;
			const generations = new Map(
				(await config.openFreshPrimaryDatabase().select().from(quotas)).map((reservation) => [
					reservation.kekId,
					reservation.kekGeneration,
				]),
			);
			const { state, keys } = await custody.readFreshCustodySnapshot();
			platform.log({ kind: 'signing-key-operation', operation: 'status', outcome: 'read' });
			return {
				initialized: state !== null,
				dualSlotPhase: ledger.phase,
				rotationId: ledger.phase === 'uninitialized' ? null : ledger.operationId,
				authorizedWriteSlot: writer?.slot ?? null,
				authorizedWriteKekId: writer?.kekId ?? null,
				authorizedWriteGeneration: writer?.generation ?? null,
				runtimeSlots: await kekStore.runtimeSlotIdentity(),
				envelopesByKekGeneration: Object.fromEntries(
					Array.from(generations, ([kekId, generation]) => [
						generation,
						keys.filter((key) => key.kekId === kekId).length,
					]),
				),
				expectedDbIdentity,
				state,
				keys: keys.map(
					({
						kid,
						kekId,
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
						kekId,
						kekGeneration: kekId ? (generations.get(kekId) ?? null) : null,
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
			run('completeRecovery', staged, input, (args) =>
				lifecycle('completeRecovery', args, custody.completeRecovery),
			),
		activate: (input: Staged) =>
			run('activate', staged, input, (args) => lifecycle('activate', args, custody.activate)),
		fenceOldDatabase: (input: Guarded) =>
			run('fenceOldDatabase', guarded, input, (args) =>
				lifecycle('fenceOldDatabase', args, custody.fenceOldDatabase),
			),
		retire: (input: Target) =>
			run('retire', target, input, (args) => lifecycle('retire', args, custody.retire)),
		revoke: (input: Target) =>
			run('revoke', target, input, (args) => lifecycle('revoke', args, custody.revoke)),
		async reSignOrganizationsForKeyChange(
			options?: OrganizationKeyChangeOptions,
		): Promise<OrganizationKeyChangeRun> {
			try {
				const result = await reSign(options);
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

export interface SigningRecoveryBootstrap extends SigningAdminConfig {
	readonly recoveryOperatorPublicKeys: RecoveryOperatorKeys;
	readonly reSign: ReturnType<typeof createOrganizationKeyChangeResign>;
}
export async function dispatchSigningRecovery(
	config: SigningRecoveryBootstrap,
	call: { action: string; payload: unknown; auth: unknown },
): Promise<unknown> {
	const { pqCrypto, signingKeys, platform } = config;
	const { expectedDbIdentity } = signingKeys;
	const grant = await verifyRecoveryOperator(
		{
			expectedDbIdentity,
			pqCrypto,
			now: () => platform.clock.now(),
			recoveryOperatorPublicKeys: config.recoveryOperatorPublicKeys,
		},
		call,
	);
	if (!grant) return { kind: 'guard-rejected', reason: 'unauthorized-recovery-operator' };
	const admin = signingAdmin(config, config.reSign, grant);
	const input = call.payload;
	try {
		switch (call.action) {
			case 'status':
				return await admin.status();
			case 'runtimeSlotIdentity':
				return await admin.runtimeSlotIdentity();
			case 'initializeEmptyStore':
				return await admin.initializeEmptyStore(request.parse(input));
			case 'stage':
				return await admin.stage(guarded.parse(input));
			case 'stageRecoveryReplacement':
				return await admin.stageRecoveryReplacement(guarded.parse(input));
			case 'replaceRecoveryStage':
				return await admin.replaceRecoveryStage(replace.parse(input));
			case 'beginRecovery':
				return await admin.beginRecovery(recovery.parse(input));
			case 'completeRecovery':
				return await admin.completeRecovery(staged.parse(input));
			case 'activate':
				return await admin.activate(staged.parse(input));
			case 'revoke':
				return await admin.revoke(target.parse(input));
			case 'retire':
				return await admin.retire(target.parse(input));
			case 'rewrap':
				return await admin.rewrap(target.parse(input));
			case 'fenceOldDatabase':
				return await admin.fenceOldDatabase(guarded.parse(input));
			case 'reSignOrganizationsForKeyChange': {
				const options = keyChangeSchema.parse(input);
				const db = config.openFreshPrimaryDatabase();
				const now = platform.clock.now();
				const fingerprint = await requestDigest(pqCrypto, {
					action: call.action,
					expectedDbIdentity,
					options,
				});
				const opId = grant.envelope.opId;
				// The external reconciliation can span many commits. Consume its authorization before dispatch.
				const claim = await db
					.insert(operations)
					.select(
						sql`SELECT ${opId},${platform.ids.nextId()},${call.action},${fingerprint},NULL,'{}',${now} WHERE NOT EXISTS(SELECT 1 FROM ${operations} WHERE op_id=${opId}) AND NOT EXISTS(SELECT 1 FROM ${rotations} WHERE op_id=${opId})`,
					)
					.returning({ id: operations.opId });
				if (claim.length !== 1) return { kind: 'operation-id-reused' };
				return await admin.reSignOrganizationsForKeyChange(options);
			}
			case 'transition':
				return await admin.transition(kekTransitionSchema.parse(input));
			default: {
				const kind =
					call.action === 'initializeDualSlot'
						? 'initialize'
						: call.action === 'completeDualSlotRecovery'
							? 'completeRecovery'
							: call.action;
				const body = z.record(z.string(), z.unknown()).parse(input);
				if ('kind' in body) return { kind: 'guard-rejected', reason: 'invalid-request' };
				return await admin.transition(kekTransitionSchema.parse({ ...body, kind }));
			}
		}
	} catch {
		return { kind: 'guard-rejected', reason: 'invalid-request' };
	}
}
