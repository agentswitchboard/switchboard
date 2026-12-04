import { Alert, AlertDescription, AlertTitle } from '@agent-collaboration/switchboard-ui/ui/alert';
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@agent-collaboration/switchboard-ui/ui/alert-dialog';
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
 * `AlertDialog`. By contract it accepts only a target ID and trusted client records — never
 * an LLM-supplied title — and fails closed when the target ID is absent from `trustedTargets`.
 */
export function TrustedDestructiveConfirmDialog<TTarget extends TrustedDestructiveTarget>({
	open,
	targetId,
	trustedTargets,
	actionHeading,
	defaultConsequence,
	confirmActionLabel,
	cancelActionLabel = 'Cancel',
	targetIdLabel = 'Target ID',
	submitting = false,
	onCancel,
	onConfirm,
}: TrustedDestructiveConfirmDialogProps<TTarget>): ReactElement {
	const resolution = resolveTrustedTargetById(targetId, trustedTargets);

	return (
		<AlertDialog
			open={open}
			onOpenChange={(nextOpen): void => {
				if (!nextOpen) {
					onCancel();
				}
			}}
		>
			<AlertDialogContent data-sb-view="trusted-destructive-dialog">
				<AlertDialogHeader>
					<AlertDialogTitle>{actionHeading}</AlertDialogTitle>
					<AlertDialogDescription>
						{resolution.found
							? (resolution.target.consequence ?? defaultConsequence)
							: 'This target could not be verified in your trusted account records.'}
					</AlertDialogDescription>
				</AlertDialogHeader>

				{resolution.found ? (
					<div className="flex flex-col gap-2 rounded-lg border border-border-subtle bg-muted/50 p-3.5 text-sm">
						<div className="flex flex-col gap-0.5">
							<span className="text-xs font-medium text-muted-foreground">Target</span>
							<span className="font-semibold text-foreground">{resolution.target.displayName}</span>
						</div>
						<div className="flex flex-col gap-0.5">
							<span className="text-xs font-medium text-muted-foreground">{targetIdLabel}</span>
							<code className="font-mono text-xs text-foreground">{resolution.target.id}</code>
						</div>
					</div>
				) : (
					<Alert variant="destructive">
						<AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
						<div>
							<AlertTitle>Unverified target blocked</AlertTitle>
							<AlertDescription>
								{resolution.requestedId.length > 0
									? `No trusted record matches ID "${resolution.requestedId}". Confirmation is disabled.`
									: 'No target ID was provided. Confirmation is disabled.'}
							</AlertDescription>
						</div>
					</Alert>
				)}

				<AlertDialogFooter>
					<AlertDialogCancel onClick={onCancel}>{cancelActionLabel}</AlertDialogCancel>
					<AlertDialogAction
						disabled={!resolution.found || submitting}
						onClick={(): void => {
							if (resolution.found) {
								onConfirm(resolution.target);
							}
						}}
					>
						<AlertTriangleIcon aria-hidden="true" />
						<span>{confirmActionLabel}</span>
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
