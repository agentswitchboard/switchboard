import { Alert, AlertDescription, AlertTitle } from '@agent-collaboration/switchboard-ui/ui/alert';
import { ArmedActionButton } from '@agent-collaboration/switchboard-ui/ui/armed-action-button';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { CheckCircle2Icon, RefreshCwIcon, KeyRoundIcon } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

import { KeyGenerationRow, RetireGenerationButton } from './key-generation-row';
import {
	assertNever,
	evaluateRetireEligibility,
	evaluateRewrapEligibility,
	evaluateRotateEligibility,
	idleKeyOperation,
	isKeyLifecycleBusy,
	sortKeyGenerations,
	type KeyLifecycleAuthority,
	type KeyLifecycleOperationState,
	type KeyLifecycleViewState,
} from './key-lifecycle-model';
import {
	KeyLifecycleStatusCard,
	RotateKeyButton,
	KeyScopeHeading,
	RefreshKeyStatus,
} from './key-lifecycle-status-card';
import {
	SigningKeyPanelContent,
	type SigningKeyLifecyclePanelProps,
} from './signing-key-panel-content';
export type KeyLifecyclePanelProps =
	| EncryptionKeyLifecyclePanelProps
	| SigningKeyLifecyclePanelProps;
export interface EncryptionKeyLifecyclePanelProps {
	readonly mode?: 'encryption';
	readonly title?: string;
	readonly description?: string;
	readonly view: KeyLifecycleViewState;
	readonly authority: KeyLifecycleAuthority;
	readonly operation?: KeyLifecycleOperationState;
	readonly stepUpSlot?: ReactNode;
	readonly armDelayMs?: number;
	readonly onRefresh?: () => void;
	readonly onRequestStepUp?: () => void;
	readonly onInitialize?: () => void;
	readonly onRotate?: () => void;
	readonly onRewrap?: (generationId: string) => void;
	readonly onRetire?: (generationId: string) => void;
}

function AuthorityNotice({
	authority,
	stepUpSlot,
	onRequestStepUp,
}: Pick<
	EncryptionKeyLifecyclePanelProps,
	'authority' | 'stepUpSlot' | 'onRequestStepUp'
>): ReactElement {
	switch (authority.kind) {
		case 'can_manage':
			return <>{stepUpSlot}</>;
		case 'read_only':
			return (
				<Alert variant="info">
					<div>
						<AlertTitle>Read-only access</AlertTitle>
						<AlertDescription>{authority.reason}</AlertDescription>
					</div>
				</Alert>
			);
		case 'step_up_required':
			return (
				<>
					<Alert variant="warning">
						<div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3">
							<div>
								<AlertTitle>Verification required</AlertTitle>
								<AlertDescription>{authority.reason}</AlertDescription>
							</div>
							{onRequestStepUp ? (
								<Button type="button" size="sm" onClick={onRequestStepUp}>
									<KeyRoundIcon className="size-3.5" aria-hidden="true" />
									{authority.actionLabel ?? 'Verify with passkey'}
								</Button>
							) : null}
						</div>
					</Alert>
					{stepUpSlot}
				</>
			);
		default:
			return assertNever(authority);
	}
}

function RetryOperation({
	view,
	authority,
	operation,
	armDelayMs,
	onInitialize,
	onRotate,
	onRewrap,
	onRetire,
}: EncryptionKeyLifecyclePanelProps): ReactElement | null {
	if (authority.kind !== 'can_manage' || operation?.kind !== 'failed' || !operation.retryAction)
		return null;
	const action = operation.retryAction;
	switch (action) {
		case 'initialize':
			if (view.kind !== 'uninitialized' || !onInitialize) return null;
			return (
				<ArmedActionButton
					label="Retry"
					icon={<RefreshCwIcon className="size-3.5" aria-hidden="true" />}
					armedLabel="Confirm initialize"
					confirmedLabel="Initialized"
					{...(armDelayMs === undefined ? {} : { armDelayMs })}
					onConfirm={onInitialize}
				/>
			);
		case 'rotate':
			if (
				view.kind !== 'ready' ||
				!onRotate ||
				!evaluateRotateEligibility(view.summary, authority, operation).allowed
			)
				return null;
			return (
				<RotateKeyButton
					summary={view.summary}
					label="Retry"
					operation={operation}
					disabled={false}
					{...(armDelayMs === undefined ? {} : { armDelayMs })}
					onRotate={onRotate}
				/>
			);
		case 'rewrap':
		case 'retire': {
			if (view.kind !== 'ready') return null;
			const { activeGenerationId, generations } = view.summary;
			const generation = generations.find((item) => item.generationId === operation.generationId);
			if (!generation) return null;
			if (action === 'rewrap') {
				if (
					!onRewrap ||
					!evaluateRewrapEligibility(generation, activeGenerationId, authority, operation).allowed
				)
					return null;
				return (
					<Button
						type="button"
						variant="secondary"
						size="sm"
						onClick={(): void => onRewrap(generation.generationId)}
					>
						<RefreshCwIcon className="size-3.5" aria-hidden="true" />
						Retry
					</Button>
				);
			}
			if (
				!onRetire ||
				!evaluateRetireEligibility(generation, activeGenerationId, authority, operation).allowed
			)
				return null;
			return (
				<RetireGenerationButton
					generation={generation}
					{...(armDelayMs === undefined ? {} : { armDelayMs })}
					label="Retry"
					onRetire={onRetire}
				/>
			);
		}
		default:
			return assertNever(action);
	}
}

function OperationFeedback(props: EncryptionKeyLifecyclePanelProps): ReactElement | null {
	const { operation } = props;
	if (!operation) return null;
	switch (operation.kind) {
		case 'succeeded':
			return (
				<Alert role="status" variant="positive">
					<CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-positive" aria-hidden="true" />
					{operation.summary}
				</Alert>
			);
		case 'failed':
			return (
				<Alert variant="destructive">
					<div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3">
						<div>
							<AlertTitle>Key operation failed</AlertTitle>
							<AlertDescription>{operation.message}</AlertDescription>
						</div>
						<RetryOperation {...props} />
					</div>
				</Alert>
			);
		case 'idle':
		case 'initializing':
		case 'rotating':
		case 'rewrapping':
		case 'retiring':
			return null;
		default:
			return assertNever(operation);
	}
}

function KeyLifecycleContent(props: EncryptionKeyLifecyclePanelProps): ReactElement {
	const {
		view,
		authority,
		operation = idleKeyOperation,
		armDelayMs,
		onInitialize,
		onRotate,
		onRefresh,
		onRetire,
		onRewrap,
	} = props;
	switch (view.kind) {
		case 'loading':
			return (
				<div
					role="status"
					aria-label="Loading encryption key status"
					className="flex flex-col gap-4"
				>
					<Card padding="md">
						<Skeleton size="block" />
					</Card>
					<Card padding="md">
						<Skeleton size="block" />
					</Card>
				</div>
			);
		case 'unavailable':
			return (
				<Alert variant="destructive">
					<div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
						<AlertDescription>{view.message}</AlertDescription>
						{onRefresh ? (
							<Button type="button" variant="secondary" size="sm" onClick={onRefresh}>
								<RefreshCwIcon className="size-3.5" aria-hidden="true" />
								Retry
							</Button>
						) : null}
					</div>
				</Alert>
			);
		case 'uninitialized':
			return (
				<>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<KeyScopeHeading scope={view.scope} />
						<RefreshKeyStatus onRefresh={onRefresh} />
					</div>
					<Card padding="md">
						<div className="flex flex-col gap-4">
							<div className="flex flex-col gap-1.5">
								<h3 className="text-sm font-semibold text-foreground">
									No encryption key configured
								</h3>
								<p className="text-sm text-muted-foreground">
									{view.setupDescription ??
										'Initialize a server-managed encryption key generation for this scope. New records will be wrapped automatically; raw key material never enters the browser.'}
								</p>
							</div>
							<div className="min-w-0 max-w-full">
								<Badge>
									<span className="wrap-anywhere whitespace-normal">{view.custodySummary}</span>
								</Badge>
							</div>
							<AuthorityNotice {...props} />
							<OperationFeedback {...props} />
							<div>
								<ArmedActionButton
									label="Initialize key"
									armedIcon={<KeyRoundIcon className="size-3.5" aria-hidden="true" />}
									icon={<KeyRoundIcon className="size-3.5" aria-hidden="true" />}
									armedLabel="Confirm initialize"
									pendingLabel="Initializing…"
									confirmedLabel="Initialized"
									{...(armDelayMs === undefined ? {} : { armDelayMs })}
									disabled={
										authority.kind !== 'can_manage' ||
										isKeyLifecycleBusy(operation) ||
										!onInitialize
									}
									pending={operation.kind === 'initializing'}
									onConfirm={(): void => onInitialize?.()}
								/>
							</div>
						</div>
					</Card>
				</>
			);
		case 'ready': {
			const { summary } = view;
			const generations = sortKeyGenerations(summary.generations);
			return (
				<>
					<KeyLifecycleStatusCard
						summary={summary}
						authority={authority}
						operation={operation}
						{...(armDelayMs === undefined ? {} : { armDelayMs })}
						onRefresh={onRefresh}
						onRotate={onRotate}
					/>
					<AuthorityNotice {...props} />
					<OperationFeedback {...props} />
					<section className="flex min-w-0 flex-col gap-3">
						<div className="flex items-center gap-2">
							<h3 className="text-sm font-semibold text-foreground">Key generations</h3>
							<Badge>{generations.length}</Badge>
						</div>
						<Card padding="md">
							{generations.length === 0 ? (
								<p className="text-sm text-muted-foreground">No key generations recorded yet.</p>
							) : (
								<ul aria-label="Key generations" className="divide-y divide-border-subtle">
									{generations.map((generation) => (
										<KeyGenerationRow
											key={generation.generationId}
											generation={generation}
											activeGenerationId={summary.activeGenerationId}
											authority={authority}
											operation={operation}
											{...(armDelayMs === undefined ? {} : { armDelayMs })}
											onRewrap={onRewrap}
											onRetire={onRetire}
										/>
									))}
								</ul>
							)}
						</Card>
					</section>
				</>
			);
		}
		default:
			return assertNever(view);
	}
}

export function KeyLifecyclePanel(props: KeyLifecyclePanelProps): ReactElement {
	if (props.mode === 'signing') return <SigningKeyPanelContent {...props} />;
	const { view } = props;
	const scope =
		view.kind === 'ready' ? view.summary.scope : view.kind === 'uninitialized' ? view.scope : null;
	return (
		<section className="flex min-w-0 flex-col gap-5 wrap-anywhere">
			<div className="flex flex-col gap-1">
				<h2 className="text-xl font-semibold tracking-tight text-foreground">
					{props.title ?? 'Encryption keys'}
				</h2>
				<p className="text-sm text-muted-foreground">
					{props.description ??
						'Manage key generations, on-demand rotation, and retirement readiness. Key material stays on the server and is never shown in the browser.'}
				</p>
			</div>
			<KeyLifecycleContent key={scope?.identifier ?? scope?.label} {...props} />
		</section>
	);
}
