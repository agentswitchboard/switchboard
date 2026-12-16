import { DestructiveConfirmDialog } from '@agent-collaboration/switchboard-ui/ui/destructive-confirm-dialog';
import { AlertTriangleIcon } from 'lucide-react';
import type { ReactElement } from 'react';

export interface TrustedDestructiveTarget {
	readonly id: string;
	readonly displayName: string;
	readonly consequence?: string;
}

export type TrustedTargetResolution<TTarget extends TrustedDestructiveTarget> =
	| { readonly found: true; readonly target: TTarget }
	| { readonly found: false; readonly requestedId: string };

/**
 * Resolves a destructive proposal target strictly by exact canonical ID against trusted client
 * state. Never accepts or falls back to model-supplied text.
 */
export function resolveTrustedTargetById<TTarget extends TrustedDestructiveTarget>(
	id: string | null | undefined,
	trustedTargets: readonly TTarget[],
): TrustedTargetResolution<TTarget> {
	if (typeof id !== 'string' || id.length === 0) {
		return { found: false, requestedId: '' };
	}
	const matched = trustedTargets.find((candidate) => candidate.id === id);
	if (matched === undefined) {
		return { found: false, requestedId: id };
	}
	return { found: true, target: matched };
}

export interface TrustedDestructiveConfirmDialogProps<TTarget extends TrustedDestructiveTarget> {
	readonly open: boolean;
	readonly targetId: string | null;
	readonly trustedTargets: readonly TTarget[];
	readonly actionHeading: string;
	readonly consequences?: readonly [string, ...string[]];
	readonly reversibility?: string;
	readonly defaultConsequence: string;
	readonly confirmActionLabel: string;
	readonly cancelActionLabel?: string;
	readonly targetIdLabel?: string;
	readonly submitting?: boolean;
	readonly onCancel: () => void;
	readonly onConfirm: (target: TTarget) => void;
}

/**
 * Generic destructive confirmation dialog backed by `@agent-collaboration/switchboard-ui`
 * `DestructiveConfirmDialog`. By contract it accepts only a target ID and trusted client records — never
 * an LLM-supplied title — and fails closed when the target ID is absent from `trustedTargets`.
 */
export function TrustedDestructiveConfirmDialog<TTarget extends TrustedDestructiveTarget>({
	open,
	targetId,
	trustedTargets,
	actionHeading,
	defaultConsequence,
	consequences,
	reversibility = 'You will need to recreate or re-enroll this resource if you need it again.',
	confirmActionLabel,
	cancelActionLabel = 'Cancel',
	targetIdLabel = 'Target ID',
	submitting = false,
	onCancel,
	onConfirm,
}: TrustedDestructiveConfirmDialogProps<TTarget>): ReactElement {
	const resolution = resolveTrustedTargetById(targetId, trustedTargets);

	const consequence = resolution.found
		? (resolution.target.consequence ?? defaultConsequence)
		: defaultConsequence;
	return (
		<DestructiveConfirmDialog
			open={open}
			onOpenChange={(): void => {}}
			onCancel={onCancel}
			title={actionHeading}
			summary={
				resolution.found
					? 'Check the target before continuing.'
					: 'This target could not be verified in your trusted account records.'
			}
			target={
				resolution.found
					? {
							label: resolution.target.displayName,
							metadata: [{ label: targetIdLabel, value: resolution.target.id, mono: true }],
						}
					: undefined
			}
			consequences={consequences ?? [consequence]}
			reversibility={reversibility}
			blockedNotice={
				resolution.found
					? undefined
					: {
							title: 'Unverified target blocked',
							description:
								resolution.requestedId.length > 0
									? `No trusted record matches ID "${resolution.requestedId}". Confirmation is disabled.`
									: 'No target ID was provided. Confirmation is disabled.',
						}
			}
			confirmIcon={<AlertTriangleIcon aria-hidden="true" />}
			confirmLabel={confirmActionLabel}
			cancelLabel={cancelActionLabel}
			disabled={submitting}
			onConfirm={(): void => {
				if (resolution.found) onConfirm(resolution.target);
			}}
		/>
	);
}
