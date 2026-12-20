import { z } from 'zod';

import {
	keyLifecycleScopeSchema,
	type KeyLifecycleActionEligibility,
	type KeyLifecycleAuthority,
} from './key-lifecycle-model';

const label = z.string().min(1);
const optionalLabel = label.nullable();
export const signingKeyStatusSchema = z.enum(['staged', 'active', 'grace', 'retired', 'revoked']);
export type SigningKeyStatus = z.infer<typeof signingKeyStatusSchema>;
export const signingKeySummarySchema = z.strictObject({
	kid: label,
	shortKid: label,
	algorithm: label,
	status: signingKeyStatusSchema,
	lifecycleGeneration: z.number().int().nonnegative(),
	stagedAtLabel: label,
	stageReady: z.boolean(),
	stageReadyAtLabel: optionalLabel,
	stageRemainingLabel: optionalLabel,
	activatedAtLabel: optionalLabel,
	gracedAtLabel: optionalLabel,
	graceEndsAtLabel: optionalLabel,
	lastIssuedExpiresAtLabel: optionalLabel.optional(),
	earliestRetireAtLabel: optionalLabel.optional(),
	graceRemainingLabel: optionalLabel,
	retireReady: z.boolean(),
	retiredAtLabel: optionalLabel,
	revokedAtLabel: optionalLabel,
});
export type SigningKeySummary = z.infer<typeof signingKeySummarySchema>;
export const signingKeyLifecycleSummarySchema = z.strictObject({
	scope: keyLifecycleScopeSchema,
	activeKid: optionalLabel,
	custodySummary: label,
	lastUpdatedLabel: label,
	keys: z.array(signingKeySummarySchema),
});
export type SigningKeyLifecycleSummary = z.infer<typeof signingKeyLifecycleSummarySchema>;
export type SigningKeyAction =
	| { readonly operation: 'stage' }
	| { readonly operation: 'activate' | 'retire' | 'revoke'; readonly kid: string };
export type SigningKeyOperationState =
	| { readonly kind: 'idle' }
	| { readonly kind: 'staging' }
	| { readonly kind: 'activating' | 'retiring' | 'revoking'; readonly kid: string }
	| { readonly kind: 'succeeded'; readonly summary: string }
	| {
			readonly kind: 'failed';
			readonly message: string;
			readonly remedy?: 'add-passkey';
			readonly retryAction?: SigningKeyAction['operation'];
			readonly kid?: string;
	  };
export type SigningKeyViewState =
	| { readonly kind: 'loading' }
	| { readonly kind: 'forbidden'; readonly message: string }
	| { readonly kind: 'unavailable'; readonly message: string }
	| { readonly kind: 'uninitialized' | 'ready'; readonly summary: SigningKeyLifecycleSummary };

const priority = { active: 0, staged: 1, grace: 2, retired: 3, revoked: 4 } satisfies Record<
	SigningKeyStatus,
	number
>;
export function sortSigningKeys(keys: readonly SigningKeySummary[]): readonly SigningKeySummary[] {
	return keys.toSorted(
		(left, right) =>
			priority[left.status] - priority[right.status] ||
			right.lifecycleGeneration - left.lifecycleGeneration ||
			(left.kid === right.kid ? 0 : left.kid < right.kid ? -1 : 1),
	);
}
export function isSigningKeyBusy(operation: SigningKeyOperationState): boolean {
	return operation.kind !== 'idle' && operation.kind !== 'succeeded' && operation.kind !== 'failed';
}
function eligibility(
	authority: KeyLifecycleAuthority,
	operation: SigningKeyOperationState,
	blocker: string | null,
): KeyLifecycleActionEligibility {
	if (authority.kind !== 'can_manage') return { allowed: false, reason: authority.reason };
	if (isSigningKeyBusy(operation))
		return { allowed: false, reason: 'Wait for the current action to finish.' };
	return blocker === null ? { allowed: true } : { allowed: false, reason: blocker };
}
export function evaluateSigningKeyStageEligibility(
	summary: SigningKeyLifecycleSummary,
	authority: KeyLifecycleAuthority,
	operation: SigningKeyOperationState,
): KeyLifecycleActionEligibility {
	return eligibility(
		authority,
		operation,
		summary.keys.some((key) => key.status === 'staged')
			? 'A staged key is already waiting to be activated.'
			: null,
	);
}
export function evaluateSigningKeyActivateEligibility(
	key: SigningKeySummary,
	authority: KeyLifecycleAuthority,
	operation: SigningKeyOperationState,
): KeyLifecycleActionEligibility {
	return eligibility(
		authority,
		operation,
		key.status !== 'staged'
			? 'Only staged keys can be activated.'
			: key.stageReady
				? null
				: 'Wait until propagation completes before activating.',
	);
}
export function evaluateSigningKeyRetireEligibility(
	key: SigningKeySummary,
	authority: KeyLifecycleAuthority,
	operation: SigningKeyOperationState,
): KeyLifecycleActionEligibility {
	return eligibility(
		authority,
		operation,
		key.status !== 'staged' && key.status !== 'grace'
			? 'Only staged keys and keys in grace can be retired.'
			: key.retireReady
				? null
				: 'Wait until existing signed tickets expire before retiring.',
	);
}
export function evaluateSigningKeyRevokeEligibility(
	key: SigningKeySummary,
	authority: KeyLifecycleAuthority,
	operation: SigningKeyOperationState,
): KeyLifecycleActionEligibility {
	return eligibility(
		authority,
		operation,
		key.status === 'active' || key.status === 'grace'
			? null
			: 'Only active and previous keys can be revoked.',
	);
}
