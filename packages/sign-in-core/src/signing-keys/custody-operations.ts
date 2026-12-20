import { z } from 'zod';

import type { SealedSignInSeed } from '#sign-in-core/signing-keys/envelope-v1';
import type {
	signInSigningKeys,
	signInSigningKeyState,
} from '#sign-in-core/storage/sign-in-signing-key-schema';

export type SigningKeyRow = typeof signInSigningKeys.$inferSelect;
export interface CustodySnapshot {
	readonly state: typeof signInSigningKeyState.$inferSelect | null;
	readonly keys: readonly SigningKeyRow[];
}
interface Request {
	readonly adminRequestFingerprint?: string;
	readonly opId: string;
}
interface Guarded extends Request {
	readonly expectedGen: number;
}
interface Sealed {
	readonly sealedSeed: SealedSignInSeed;
}
interface Target {
	readonly kid: string;
}
interface Staged {
	readonly stagedKid: string;
}
export interface LifecycleInputs {
	genesis: Request & Sealed;
	stage: Guarded & Sealed;
	activate: Guarded & Staged;
	retire: Guarded & Target;
	revoke: Guarded & Target;
	rewrap: Guarded & Sealed & { readonly expectedOldEnvelope: string };
	fenceOldDatabase: Guarded;
	beginRecovery: Guarded & Sealed & { readonly attestedOldRestoreEpoch: number };
	completeRecovery: Guarded & Staged;
}
export type LifecycleOperation = {
	[Kind in keyof LifecycleInputs]: { kind: Kind } & LifecycleInputs[Kind];
}[keyof LifecycleInputs];
const counter = z.int().nonnegative();
const receiptSchema = z.strictObject({
	oldDbIdentity: z.uuidv7(),
	fencedAt: counter,
	lastRestoreEpoch: counter,
	lastKeySetGeneration: counter,
});
export type FencedDatabaseReceipt = z.infer<typeof receiptSchema>;
export const operationReceiptSchema = z.union([receiptSchema, z.strictObject({ kid: z.uuidv7() })]);
export type OperationReceipt = z.infer<typeof operationReceiptSchema>;
export type CustodyOutcome =
	| { kind: 'committed' | 'acknowledged-prior'; result: OperationReceipt }
	| { kind: 'already-staged'; kid: string }
	| { kind: 'operation-id-reused' | 'failed' }
	| {
			kind: 'guard-rejected';
			reason:
				| 'RotationBusy'
				| 'stale-or-ineligible'
				| 'invalid-sealed-seed'
				| 'invalid-request'
				| 'unverified-key';
	  };
export type WatermarkTrack = 'statement' | 'other';
export interface WatermarkInput {
	readonly kid: string;
	readonly track: WatermarkTrack;
	readonly exp: number;
}
export function liveKey(row: SigningKeyRow): boolean {
	return row.slot === 'staged' || row.slot === 'active' || row.slot === 'grace';
}
export function operationKid(op: LifecycleOperation): string | null {
	switch (op.kind) {
		case 'genesis':
		case 'stage':
		case 'beginRecovery':
		case 'rewrap':
			return op.sealedSeed.row.kid;
		case 'activate':
		case 'completeRecovery':
			return op.stagedKid;
		case 'retire':
		case 'revoke':
			return op.kid;
		case 'fenceOldDatabase':
			return null;
		default:
			return op satisfies never;
	}
}
