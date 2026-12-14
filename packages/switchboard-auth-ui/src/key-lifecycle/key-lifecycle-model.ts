import { z } from 'zod';

z.config({ jitless: true });

export const keyGenerationStatusSchema = z.enum([
	'active',
	'draining',
	'ready_to_retire',
	'retired',
]);
export type KeyGenerationStatus = z.infer<typeof keyGenerationStatusSchema>;

const label = z.string().min(1);
const recordCount = z.number().int().nonnegative();

export const keyGenerationSummarySchema = z.strictObject({
	generationId: label,
	generationNumber: z.number().int().positive(),
	status: keyGenerationStatusSchema,
	custodyLabel: label,
	rootKeyRef: label,
	wrappedRecords: recordCount,
	rewrappedRecords: recordCount,
	createdAtLabel: label,
	retiredAtLabel: label.nullable(),
	retirementBlocker: label.nullable(),
});
export type KeyGenerationSummary = z.infer<typeof keyGenerationSummarySchema>;

export const keyLifecycleScopeSchema = z.strictObject({ label, identifier: label.nullable() });
export type KeyLifecycleScope = z.infer<typeof keyLifecycleScopeSchema>;

export const keyLifecycleSummarySchema = z.strictObject({
	scope: keyLifecycleScopeSchema,
	activeGenerationId: label.nullable(),
	custodySummary: label,
	lastUpdatedLabel: label,
	generations: z.array(keyGenerationSummarySchema),
});
export type KeyLifecycleSummary = z.infer<typeof keyLifecycleSummarySchema>;

export type KeyLifecycleAuthority =
	| { readonly kind: 'can_manage' }
	| { readonly kind: 'step_up_required'; readonly reason: string; readonly actionLabel?: string }
	| { readonly kind: 'read_only'; readonly reason: string };

export type KeyLifecycleOperationState =
	| { readonly kind: 'idle' }
	| { readonly kind: 'initializing' }
	| { readonly kind: 'rotating' }
	| { readonly kind: 'rewrapping'; readonly generationId: string; readonly batchNote?: string }
	| { readonly kind: 'retiring'; readonly generationId: string }
	| { readonly kind: 'succeeded'; readonly summary: string }
	| {
			readonly kind: 'failed';
			readonly message: string;
			readonly retryAction?: 'initialize' | 'rotate' | 'rewrap' | 'retire';
			readonly generationId?: string;
	  };

export const idleKeyOperation: KeyLifecycleOperationState = { kind: 'idle' };

export type KeyLifecycleViewState =
	| { readonly kind: 'loading' }
	| { readonly kind: 'unavailable'; readonly message: string }
	| {
			readonly kind: 'uninitialized';
			readonly scope: KeyLifecycleScope;
			readonly custodySummary: string;
			readonly setupDescription?: string;
	  }
	| { readonly kind: 'ready'; readonly summary: KeyLifecycleSummary };

export type KeyLifecycleActionEligibility =
	| { readonly allowed: true }
	| { readonly allowed: false; readonly reason: string };

export function assertNever(_value: never): never {
	throw new Error('Unexpected key lifecycle state.');
}

export function isKeyLifecycleBusy(operation: KeyLifecycleOperationState): boolean {
	switch (operation.kind) {
		case 'initializing':
		case 'rotating':
		case 'rewrapping':
		case 'retiring':
			return true;
		case 'idle':
		case 'failed':
		case 'succeeded':
			return false;
		default:
			return assertNever(operation);
	}
}

export function sortKeyGenerations(
	generations: readonly KeyGenerationSummary[],
): readonly KeyGenerationSummary[] {
	return generations.toSorted((left: KeyGenerationSummary, right: KeyGenerationSummary): number => {
		if (left.generationNumber !== right.generationNumber)
			return right.generationNumber - left.generationNumber;
		if (left.generationId === right.generationId) return 0;
		return left.generationId < right.generationId ? -1 : 1;
	});
}

export function computeRewrapProgress(
	generation: Pick<KeyGenerationSummary, 'wrappedRecords' | 'rewrappedRecords'>,
): {
	readonly totalRecords: number;
	readonly completedRecords: number;
	readonly remainingRecords: number;
	readonly percent: number;
} {
	const { wrappedRecords: remainingRecords, rewrappedRecords: completedRecords } = generation;
	const totalRecords = remainingRecords + completedRecords;
	const percent =
		totalRecords === 0
			? 100
			: Math.min(100, Math.max(0, Math.round((completedRecords / totalRecords) * 100)));
	return { totalRecords, completedRecords, remainingRecords, percent };
}

function evaluateManagementAccess(
	authority: KeyLifecycleAuthority,
	operation: KeyLifecycleOperationState,
): KeyLifecycleActionEligibility {
	if (authority.kind !== 'can_manage') return { allowed: false, reason: authority.reason };
	if (isKeyLifecycleBusy(operation))
		return { allowed: false, reason: 'Wait for the current key operation to finish.' };
	return { allowed: true };
}

export function findActiveGeneration(
	summary: KeyLifecycleSummary,
): KeyGenerationSummary | undefined {
	return summary.generations.find(
		(generation: KeyGenerationSummary): boolean =>
			generation.generationId === summary.activeGenerationId && generation.status === 'active',
	);
}

export function evaluateRotateEligibility(
	summary: KeyLifecycleSummary,
	authority: KeyLifecycleAuthority,
	operation: KeyLifecycleOperationState,
): KeyLifecycleActionEligibility {
	const access = evaluateManagementAccess(authority, operation);
	if (!access.allowed) return access;
	if (!findActiveGeneration(summary))
		return { allowed: false, reason: 'No active key generation is available to rotate.' };
	return { allowed: true };
}

type GenerationActionArgs = [
	generation: KeyGenerationSummary,
	activeGenerationId: string | null,
	authority: KeyLifecycleAuthority,
	operation: KeyLifecycleOperationState,
];

export function evaluateRewrapEligibility(
	...[generation, activeGenerationId, authority, operation]: GenerationActionArgs
): KeyLifecycleActionEligibility {
	const access = evaluateManagementAccess(authority, operation);
	if (!access.allowed) return access;
	if (generation.generationId === activeGenerationId || generation.status === 'active')
		return { allowed: false, reason: 'Active generation does not need re-wrapping.' };
	if (generation.status === 'retired')
		return { allowed: false, reason: 'Retired generation has no wrapped records.' };
	if (generation.wrappedRecords === 0)
		return { allowed: false, reason: 'No records remain on this generation.' };
	if (generation.status !== 'draining')
		return { allowed: false, reason: 'Only draining generations can run a re-wrap sweep.' };
	return { allowed: true };
}

export function evaluateRetireEligibility(
	...[generation, activeGenerationId, authority, operation]: GenerationActionArgs
): KeyLifecycleActionEligibility {
	const access = evaluateManagementAccess(authority, operation);
	if (!access.allowed) return access;
	if (generation.status === 'active' || generation.generationId === activeGenerationId)
		return {
			allowed: false,
			reason: 'Active generation cannot be retired. Rotate to a new generation first.',
		};
	if (generation.status === 'retired') return { allowed: false, reason: 'Already retired.' };
	if (generation.wrappedRecords > 0 || generation.status === 'draining')
		return {
			allowed: false,
			reason: `${generation.wrappedRecords} ${generation.wrappedRecords === 1 ? 'record still uses' : 'records still use'} this generation. Run on-demand re-wrap first.`,
		};
	if (generation.retirementBlocker !== null)
		return { allowed: false, reason: generation.retirementBlocker };
	return { allowed: true };
}
