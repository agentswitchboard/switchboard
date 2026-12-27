import {
	Badge,
	buttonVariants,
	Card,
	ChunkErrorBoundary,
	lazyChunk,
} from '@agent-collaboration/switchboard-ui';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { ArrowRightIcon, CpuIcon } from 'lucide-react';
import { Suspense, useCallback, type ReactElement, type ReactNode } from 'react';

import type { ApprovalDetailsInteraction } from './approval-card-details';
import { formatDisplayIdentifier } from './approval-identifier';
import { m2DecideCallRequestSchema, type M2DecideAnswer } from './approval-schema';
import type { ApprovalWorkbenchItem } from './approvals-workbench-model';
import type { ApprovalsWorkbenchPanelProps } from './approvals-workbench-panel';
import { buildDeviceCodeHref } from './device-code-href';

const loadSessionActionApprovalCard = async (): Promise<{
	default: typeof import('./session-action-approval-card').SessionActionApprovalCard;
}> => ({
	default: (await import('./session-action-approval-card')).SessionActionApprovalCard,
});
const SessionActionApprovalCard = lazyChunk(loadSessionActionApprovalCard);
const loadPortalApprovalCard = async (): Promise<{
	default: typeof import('./portal-approval-card').PortalApprovalCard;
}> => ({
	default: (await import('./portal-approval-card')).PortalApprovalCard,
});
const PortalApprovalCard = lazyChunk(loadPortalApprovalCard);
const loadProviderApprovalCard = async (): Promise<{
	default: typeof import('./approval-cards').ProviderApprovalCard;
}> => ({
	default: (await import('./approval-cards')).ProviderApprovalCard,
});
const ProviderApprovalCard = lazyChunk(loadProviderApprovalCard);
const loadUnknownApprovalCard = async (): Promise<{
	default: typeof import('./unknown-approval-card').UnknownApprovalCard;
}> => ({
	default: (await import('./unknown-approval-card')).UnknownApprovalCard,
});
const UnknownApprovalCard = lazyChunk(loadUnknownApprovalCard);
const loadProviderQuestionCard = async (): Promise<{
	default: typeof import('./provider-question-card').ProviderQuestionCard;
}> => ({
	default: (await import('./provider-question-card')).ProviderQuestionCard,
});
const ProviderQuestionCard = lazyChunk(loadProviderQuestionCard);
const loadProviderToolRequestCard = async (): Promise<{
	default: typeof import('./provider-tool-request-card').ProviderToolRequestCard;
}> => ({
	default: (await import('./provider-tool-request-card')).ProviderToolRequestCard,
});
const ProviderToolRequestCard = lazyChunk(loadProviderToolRequestCard);
const loadSessionJoinApprovalCard = async (): Promise<{
	default: typeof import('./session-join-approval-card').SessionJoinApprovalCard;
}> => ({
	default: (await import('./session-join-approval-card')).SessionJoinApprovalCard,
});
const SessionJoinApprovalCard = lazyChunk(loadSessionJoinApprovalCard);
const cardChunkLoaders: Partial<
	Readonly<Record<ApprovalWorkbenchItem['kind'], () => Promise<unknown>>>
> = {
	sessionAction: loadSessionActionApprovalCard,
	portalToolApproval: loadPortalApprovalCard,
	providerApproval: loadProviderApprovalCard,
	unknownApproval: loadUnknownApprovalCard,
	providerQuestion: loadProviderQuestionCard,
	providerToolRequest: loadProviderToolRequestCard,
	sessionJoin: loadSessionJoinApprovalCard,
};

/**
 * Starts the code of every kind of card in `items` at once. A failure is left to the card, which
 * reports it and offers a retry.
 */
export function preloadApprovalCardChunks(items: readonly ApprovalWorkbenchItem[]): void {
	for (const kind of new Set(items.map((item) => item.kind)))
		void cardChunkLoaders[kind]?.().catch(() => undefined);
}

function LoadingApprovalCard(): ReactElement {
	return (
		<Card padding="md" aria-busy="true" role="status">
			<span className="sr-only">Loading request…</span>
			<Skeleton size="md" />
			<Skeleton size="block" />
			<Skeleton size="row" />
		</Card>
	);
}
/**
 * Waits for the card's code, then says that the card shows. Until the stack has shown its first
 * cards the fallback waits too, so the stack's own skeleton covers them all and they appear at once.
 * After that only the new card shows a placeholder, and the cards on screen stay.
 */
function LazyCard(props: {
	readonly requestId: string;
	readonly onRetry: () => void;
	readonly onReveal: (() => void) | undefined;
	readonly stackShown: boolean;
	readonly children: ReactNode;
}): ReactElement {
	const { onReveal } = props;
	const revealed = useCallback(
		(marker: HTMLElement | null): void => {
			if (marker !== null) onReveal?.();
		},
		[onReveal],
	);
	return (
		<ChunkErrorBoundary resetKey={props.requestId} onRetry={props.onRetry}>
			<Suspense fallback={props.stackShown ? <LoadingApprovalCard /> : props.children}>
				{props.children}
				<span hidden ref={revealed} />
			</Suspense>
		</ChunkErrorBoundary>
	);
}

/** The card of one queue item, whatever kind of request it is. */
export function ApprovalsWorkbenchCard({
	item,
	inbox,
	details,
	selectWorkspace,
	selected,
	phone,
	stackShown,
	onReveal,
}: {
	readonly item: ApprovalWorkbenchItem;
	readonly inbox: ApprovalsWorkbenchPanelProps;
	readonly details: ApprovalDetailsInteraction;
	readonly selectWorkspace: (id: string) => void;
	readonly selected: boolean;
	readonly phone: boolean;
	/** The stack already shows cards, so this one must not hide them while its code loads. */
	readonly stackShown: boolean;
	/** Called when a card replaces its placeholder, which is seldom as tall. */
	readonly onReveal?: (() => void) | undefined;
}): ReactElement | null {
	const { requestId } = item;
	const busy = inbox.busyRequestIds?.has(requestId) === true;
	function decide(answer: M2DecideAnswer): void {
		if (item.status !== 'waiting' || busy) return;
		inbox.onDecide(
			m2DecideCallRequestSchema.parse({
				organizationId: inbox.organizationId,
				requestId,
				operationId: inbox.nextOperationId(),
				answer,
			}),
		);
	}
	const displayMachine =
		item.machineLabel === null ? null : formatDisplayIdentifier(item.machineLabel);
	const providerMetaParts = [
		item.requester ? formatDisplayIdentifier(item.requester) : null,
		item.harness,
		displayMachine,
	].filter(Boolean);
	const providerMetaLine =
		providerMetaParts.length > 0 ? (
			<div className="min-w-0 text-xs wrap-anywhere text-muted-foreground">
				{providerMetaParts.join(' · ')}
			</div>
		) : null;
	const shared = {
		...details,
		surface: 'card',
		keepDecidedExpanded: true,
		collapseDelayMs: inbox.collapseDelayMs,
		onSelectWorkspace: selectWorkspace,
	} satisfies ApprovalDetailsInteraction & { onSelectWorkspace: (id: string) => void };
	switch (item.kind) {
		case 'machineLogin':
			return (
				<Card
					padding="md"
					emphasis="strong"
					data-sb-approval-card={requestId}
					data-sb-approval-kind="machineLogin"
					data-sb-approval-status="waiting"
				>
					<div className="flex flex-col items-start gap-4">
						<div className="flex min-w-0 max-w-full flex-wrap gap-2">
							<Badge variant="neutral">Machine login</Badge>
							{displayMachine === null ? null : (
								<Badge variant="neutral" mono title={item.machineLabel ?? undefined}>
									<CpuIcon className="size-3.5 shrink-0 text-faint-foreground" aria-hidden="true" />
									<span className="truncate">{displayMachine}</span>
								</Badge>
							)}
							<Badge variant="warning" dot>
								Waiting for approval
							</Badge>
						</div>
						<h2 className="text-base font-semibold text-foreground">{item.question}</h2>
						<code className="font-mono text-2xl font-semibold tracking-wider break-all">
							{requestId}
						</code>
						<a
							href={buildDeviceCodeHref(inbox.deviceHref ?? '/device', requestId)}
							className={buttonVariants({ variant: 'default', size: 'sm' })}
						>
							<ArrowRightIcon className="size-3.5" aria-hidden="true" />
							Review
						</a>
					</div>
				</Card>
			);
		case 'providerApproval':
			return (
				<LazyCard
					requestId={requestId}
					onRetry={ProviderApprovalCard.retry}
					onReveal={onReveal}
					stackShown={stackShown}
				>
					<ProviderApprovalCard
						{...shared}
						metaLine={providerMetaLine}
						request={item.request}
						busy={busy}
						onSelectOption={(_id, optionId, effect) =>
							decide({ kind: 'providerApproval', optionId, effect })
						}
					/>
				</LazyCard>
			);
		case 'providerToolRequest':
			return (
				<LazyCard
					requestId={requestId}
					onRetry={ProviderToolRequestCard.retry}
					onReveal={onReveal}
					stackShown={stackShown}
				>
					<ProviderToolRequestCard
						{...shared}
						metaLine={providerMetaLine}
						request={item.request}
						busy={busy}
						onSelectOption={(_id, optionId, effect) =>
							decide({ kind: 'providerToolRequest', optionId, effect })
						}
					/>
				</LazyCard>
			);
		case 'unknownApproval':
			return (
				<LazyCard
					requestId={requestId}
					onRetry={UnknownApprovalCard.retry}
					onReveal={onReveal}
					stackShown={stackShown}
				>
					<UnknownApprovalCard {...shared} metaLine={providerMetaLine} request={item.request} />
				</LazyCard>
			);
		case 'providerQuestion':
			return (
				<LazyCard
					requestId={requestId}
					onRetry={ProviderQuestionCard.retry}
					onReveal={onReveal}
					stackShown={stackShown}
				>
					<ProviderQuestionCard
						{...shared}
						metaLine={providerMetaLine}
						request={item.request}
						busy={busy}
						onSubmit={(_id, values) =>
							decide({ kind: 'providerQuestion', decision: 'submit', values })
						}
						onDecline={() => decide({ kind: 'providerQuestion', decision: 'decline' })}
						{...(inbox.allowAbort === false
							? {}
							: { onAbort: (): void => decide({ kind: 'providerQuestion', decision: 'abort' }) })}
					/>
				</LazyCard>
			);
		case 'sessionAction': {
			const actions = inbox.sessionActions;
			return actions === undefined ? null : (
				<LazyCard
					requestId={requestId}
					onRetry={SessionActionApprovalCard.retry}
					onReveal={onReveal}
					stackShown={stackShown}
				>
					<SessionActionApprovalCard
						{...shared}
						request={item.request}
						busy={actions.busyRequestIds.has(requestId)}
						onDecide={actions.onDecide}
						{...(actions.stepUpMode === undefined ? {} : { stepUpMode: actions.stepUpMode })}
						pendingDecision={
							actions.pendingDecision?.requestId === requestId
								? actions.pendingDecision.decision
								: null
						}
					/>
				</LazyCard>
			);
		}
		case 'portalToolApproval': {
			const portal = inbox.portalApprovals;
			if (portal === undefined) return null;
			return (
				<portal.ArgumentsReader requestId={requestId}>
					{(argumentsState, onRetryArguments) => (
						<LazyCard
							requestId={requestId}
							onRetry={PortalApprovalCard.retry}
							onReveal={onReveal}
							stackShown={stackShown}
						>
							<PortalApprovalCard
								request={item.request}
								argumentsState={argumentsState}
								onRetryArguments={onRetryArguments}
								busy={portal.busyRequestIds.has(requestId)}
								collapseDelayMs={inbox.collapseDelayMs}
								onSelectWorkspace={selectWorkspace}
								onDecide={portal.onDecide}
							/>
						</LazyCard>
					)}
				</portal.ArgumentsReader>
			);
		}
		case 'sessionJoin':
			return inbox.sessionJoins === undefined ? null : (
				<LazyCard
					requestId={requestId}
					onRetry={SessionJoinApprovalCard.retry}
					onReveal={onReveal}
					stackShown={stackShown}
				>
					<SessionJoinApprovalCard
						{...shared}
						request={item.request}
						busy={busy}
						onApprove={inbox.sessionJoins.onApprove}
						onDecline={inbox.sessionJoins.onDecline}
					/>
				</LazyCard>
			);
		case 'external':
			return item.request.renderCard({ focused: selected, isPhone: phone });
		default:
			return item satisfies never;
	}
}
