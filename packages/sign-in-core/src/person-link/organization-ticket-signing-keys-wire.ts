import '#sign-in-core/person-link/zod-without-jit';
import { z } from 'zod';

const kid = z.string().min(1);
const operationId = z.uuidv7();
const millis = z.number().int();
const optionalTime = millis.nullable();
const lifecycle = z.enum(['staged', 'active', 'grace', 'retired', 'revoked']);
const key = z.strictObject({
	kid,
	algorithm: z.string().min(1),
	lifecycle,
	lifecycleGeneration: z.number().int().nonnegative(),
	stagedAtMs: millis,
	earliestActivateAtMs: optionalTime,
	activatedAtMs: optionalTime,
	gracedAtMs: optionalTime,
	lastIssuedExpiresAtMs: optionalTime,
	earliestRetireAtMs: optionalTime,
	retiredAtMs: optionalTime,
	revokedAtMs: optionalTime,
});
const keyCustodyUnavailableReasonSchema = z.enum([
	'kekUnavailable',
	'staleKekWriter',
	'ledgerUnavailable',
	'cryptoFailure',
]);
export const organizationTicketSigningKeysRefusalSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('notPermitted') }),
	z.strictObject({
		kind: z.literal('freshPasskeyRequired'),
		withinSeconds: z.number().int().positive(),
	}),
	z.strictObject({ kind: z.literal('operationConflict') }),
	z.strictObject({ kind: z.literal('stagedKeyAlreadyExists'), kid }),
	z.strictObject({ kind: z.literal('keyNotFound'), kid }),
	z.strictObject({ kind: z.literal('stageIntervalNotElapsed'), kid, earliestActivateAtMs: millis }),
	z.strictObject({ kind: z.literal('retireWindowNotElapsed'), kid, earliestRetireAtMs: millis }),
	z.strictObject({ kind: z.literal('invalidTransition'), kid, currentLifecycle: lifecycle }),
	z.strictObject({
		kind: z.literal('keyCustodyUnavailable'),
		reason: keyCustodyUnavailableReasonSchema,
	}),
]);
export const organizationTicketSigningKeysRequestSchema = z.discriminatedUnion('operation', [
	z.strictObject({ operation: z.literal('list') }),
	z.strictObject({ operation: z.literal('stage'), operationId }),
	z.strictObject({ operation: z.literal('activate'), operationId, kid }),
	z.strictObject({ operation: z.literal('retire'), operationId, kid }),
	z.strictObject({ operation: z.literal('revoke'), operationId, kid }),
]);
export const organizationTicketSigningKeysReplySchema = z.discriminatedUnion('result', [
	z.strictObject({
		result: z.literal('listed'),
		nowMs: millis,
		stageIntervalMs: millis.nonnegative(),
		retireSkewMs: millis.nonnegative(),
		keys: z.array(key),
	}),
	z.strictObject({ result: z.literal('staged'), key }),
	z.strictObject({ result: z.literal('activated'), key, gracedPreviousKid: kid.nullable() }),
	z.strictObject({ result: z.literal('retired'), key }),
	z.strictObject({ result: z.literal('revoked'), key }),
	z.strictObject({
		result: z.literal('refused'),
		reason: organizationTicketSigningKeysRefusalSchema,
	}),
]);
export const organizationTicketSigningKeysCalls = {
	organizationTicketSigningKeys: {
		body: organizationTicketSigningKeysRequestSchema,
		answer: organizationTicketSigningKeysReplySchema,
	},
};
export type OrganizationTicketSigningKeysRequest = z.infer<
	typeof organizationTicketSigningKeysRequestSchema
>;
export type OrganizationTicketSigningKeysReply = z.infer<
	typeof organizationTicketSigningKeysReplySchema
>;
export type OrganizationTicketSigningKeysRefusal = z.infer<
	typeof organizationTicketSigningKeysRefusalSchema
>;
