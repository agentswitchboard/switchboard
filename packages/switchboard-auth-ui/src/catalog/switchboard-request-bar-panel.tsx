import {
	DetailDrawerHost,
	reduceProposalState,
	RequestBar,
	TrustedDestructiveConfirmDialog,
	useComposerStream,
	type ComposerStreamSource,
	type ComposerTimerAdapter,
	type TrustedDestructiveTarget,
} from '@agent-collaboration/switchboard-genui';
import { CheckCircle2Icon, FolderPlusIcon, ShieldCheckIcon } from 'lucide-react';
import { useCallback, useMemo, useState, type ReactElement } from 'react';

import {
	SwitchboardComposedViewRenderer,
	SwitchboardDetailDrawerRenderer,
	type ComposerApprovalSummaryItem,
	type SwitchboardComposerCallbacks,
} from '../registry/switchboard-registry';
import {
	extractProposalFromView,
	matchAuthFastSearchHit,
	type AuthFastSearchContext,
	type AuthFastSearchHit,
} from './auth-fast-search';
import {
	applyCompletedStreamView,
	applyDrawerEscalation,
	applyFastSearchHit,
	buildTrustedPasskeyTargets,
	classifySwitchboardViewPhase,
	createInitialPanelState,
	proposalBadgeFor,
	type ScopedPanelState,
} from './request-bar-panel-state';
import {
	clampComposerContext,
	createSwitchboardViewStreamAssembler,
	MAX_COMPOSER_PROMPT_LENGTH,
	SwitchboardStreamFrameSchema,
	truncateComposerText,
	validateSwitchboardComposedView,
	type ComposerDestination,
	type ComposerProxyRequest,
	type ComposerViewerRole,
	type EditableProposalSection,
	type KnownPasskeySummary,
	type KnownWorkspaceSummary,
	type SwitchboardComposedView,
	type SwitchboardDetailDrawerView,
	type SwitchboardProposalPayload,
	type SwitchboardStreamFrame,
} from './switchboard-catalog';

export { matchAuthFastSearchHit, type AuthFastSearchContext, type AuthFastSearchHit };

export interface SwitchboardRequestBarPanelProps {
	readonly orgKey: string;
	readonly destination: ComposerDestination;
	readonly organizationName: string;
	readonly viewerRole: ComposerViewerRole;
	readonly knownWorkspaces: readonly KnownWorkspaceSummary[];
	readonly knownPasskeys: readonly KnownPasskeySummary[];
	readonly pendingApprovalCount: number;
	readonly pendingApprovals?: readonly ComposerApprovalSummaryItem[];
	readonly query?: string;
	readonly onQueryChange?: (nextQuery: string) => void;
	readonly onComposeStream: (
		request: ComposerProxyRequest,
		signal: AbortSignal,
	) => Promise<ComposerStreamSource>;
	readonly onOpenDestination?: (destination: ComposerDestination) => void;
	readonly onCommitCreateWorkspace: (input: {
		readonly name: string;
		readonly description: string;
	}) => Promise<void> | void;
	readonly onCommitRemovePasskey: (passkey: KnownPasskeySummary) => Promise<void> | void;
	readonly createSubmissionId?: () => string;
	readonly streamTimeoutMs?: number;
	readonly streamTimer?: ComposerTimerAdapter;
}

const QUICK_CHIP_SPECS = [
	{ id: 'show-approvals', label: 'Approvals', prompt: 'pending approvals' },
	{ id: 'propose-workspace', label: 'New workspace', prompt: 'create workspace' },
	{ id: 'open-security', label: 'Security', prompt: 'security' },
] as const;

function chipIconFor(id: (typeof QUICK_CHIP_SPECS)[number]['id']): ReactElement {
	if (id === 'show-approvals') return <CheckCircle2Icon className="size-3.5" aria-hidden="true" />;
	if (id === 'propose-workspace') return <FolderPlusIcon className="size-3.5" aria-hidden="true" />;
	return <ShieldCheckIcon className="size-3.5" aria-hidden="true" />;
}

/**
 * Pure Layer 3A Switchboard Auth Request Bar panel (zero direct network/storage globals).
 * Combines 0ms Tier-0 fast-search, Tier-1 validated typed NDJSON streaming via injected
 * `onComposeStream`, exhaustive TypeScript rendering, max-1 `DetailDrawerHost` with
 * inspect-to-escalate handoff, max-1 active proposal guard, and trusted-ID destructive
 * `AlertDialog` confirmation for `removePasskey`.
 */
export function SwitchboardRequestBarPanel({
	orgKey,
	destination,
	organizationName,
	viewerRole,
	knownWorkspaces,
	knownPasskeys,
	pendingApprovalCount,
	pendingApprovals = [],
	query,
	onQueryChange,
	onComposeStream,
	onOpenDestination,
	onCommitCreateWorkspace,
	onCommitRemovePasskey,
	createSubmissionId = (): string => globalThis.crypto.randomUUID(),
	streamTimeoutMs,
	streamTimer,
}: SwitchboardRequestBarPanelProps): ReactElement {
	const [scopedPanel, setScopedPanel] = useState<ScopedPanelState>(() =>
		createInitialPanelState(orgKey),
	);

	if (scopedPanel.orgKey !== orgKey) {
		setScopedPanel(createInitialPanelState(orgKey));
	}
	const activePanel = scopedPanel.orgKey === orgKey ? scopedPanel : createInitialPanelState(orgKey);
	const {
		proposalState,
		activeProposalView,
		activeDetailDrawer,
		draftBlockedNotice,
		activeViewOverride,
	} = activePanel;

	const updateScopedPanel = useCallback(
		(updater: (current: ScopedPanelState) => ScopedPanelState): void => {
			setScopedPanel((prev) => {
				const baseline = prev.orgKey === orgKey ? prev : createInitialPanelState(orgKey);
				return updater(baseline);
			});
		},
		[orgKey],
	);

	const activeProposalKind =
		proposalState.kind === 'none' ? null : proposalState.proposal.payload.proposalKind;

	const openStream = useCallback(
		async (prompt: string, signal: AbortSignal): Promise<ComposerStreamSource> => {
			const clamped = clampComposerContext({
				organizationName,
				knownWorkspaces,
				knownPasskeys,
				pendingApprovalCount,
			});
			const payload: ComposerProxyRequest = {
				submissionId: createSubmissionId(),
				prompt: truncateComposerText(prompt.trim(), MAX_COMPOSER_PROMPT_LENGTH),
				destination,
				organizationName: clamped.organizationName,
				viewerRole,
				activeProposalKind,
				knownWorkspaces: [...clamped.knownWorkspaces],
				knownPasskeys: [...clamped.knownPasskeys],
				pendingApprovalCount: clamped.pendingApprovalCount,
			};
			return await onComposeStream(payload, signal);
		},
		[
			activeProposalKind,
			createSubmissionId,
			destination,
			knownPasskeys,
			knownWorkspaces,
			onComposeStream,
			organizationName,
			pendingApprovalCount,
			viewerRole,
		],
	);

	const handleStreamViewProgress = useCallback(
		(partialView: SwitchboardComposedView): void => {
			if (partialView.mode === 'detail-drawer') {
				updateScopedPanel((current) => ({ ...current, activeDetailDrawer: partialView }));
			}
		},
		[updateScopedPanel],
	);

	const handleStreamViewComplete = useCallback(
		(completedView: SwitchboardComposedView): void => {
			updateScopedPanel((current) => applyCompletedStreamView(current, completedView));
		},
		[updateScopedPanel],
	);

	const stream = useComposerStream<SwitchboardComposedView, SwitchboardStreamFrame>({
		orgKey,
		frameSchema: SwitchboardStreamFrameSchema,
		createAssembler: createSwitchboardViewStreamAssembler,
		validateView: validateSwitchboardComposedView,
		openStream,
		classifyViewPhase: classifySwitchboardViewPhase,
		onViewProgress: handleStreamViewProgress,
		onViewComplete: handleStreamViewComplete,
		...(streamTimeoutMs === undefined ? {} : { timeoutMs: streamTimeoutMs }),
		...(streamTimer === undefined ? {} : { timer: streamTimer }),
	});
	const {
		dismiss: dismissStream,
		retry: retryStream,
		setLocalView,
		submitPrompt: submitStreamPrompt,
	} = stream;

	const runCreateWorkspaceCommit = useCallback(
		(
			payload: Extract<SwitchboardProposalPayload, { readonly proposalKind: 'createWorkspace' }>,
		): void => {
			void (async (): Promise<void> => {
				try {
					await onCommitCreateWorkspace({ name: payload.name, description: payload.description });
					updateScopedPanel((current) => ({
						...current,
						proposalState: reduceProposalState(current.proposalState, { kind: 'settled' }).state,
						activeProposalView: null,
						activeViewOverride: null,
					}));
					dismissStream();
				} catch (error) {
					const reason =
						error instanceof Error ? error.message : 'Workspace creation failed. Please retry.';
					updateScopedPanel((current) => ({
						...current,
						proposalState: reduceProposalState(current.proposalState, {
							kind: 'failed',
							reason,
						}).state,
					}));
				}
			})();
		},
		[dismissStream, onCommitCreateWorkspace, updateScopedPanel],
	);

	const handleSubmitProposal = useCallback(
		(input: {
			readonly proposalId: string;
			readonly payload: SwitchboardProposalPayload;
			readonly advisoryTitle: string;
			readonly confirmLabel: string;
		}): void => {
			const nextProposalState =
				proposalState.kind === 'none'
					? reduceProposalState(proposalState, {
							kind: 'open',
							proposal: {
								proposalId: input.proposalId,
								payload: input.payload,
								advisoryTitle: input.advisoryTitle,
								confirmLabel: input.confirmLabel,
								destructive: input.payload.proposalKind === 'removePasskey',
							},
						}).state
					: reduceProposalState(proposalState, { kind: 'update', payload: input.payload }).state;
			const submitted = reduceProposalState(nextProposalState, { kind: 'submit' }).state;
			updateScopedPanel((current) => ({ ...current, proposalState: submitted }));
			if (
				submitted.kind === 'submitting' &&
				submitted.proposal.payload.proposalKind === 'createWorkspace'
			) {
				runCreateWorkspaceCommit(submitted.proposal.payload);
			}
		},
		[proposalState, runCreateWorkspaceCommit, updateScopedPanel],
	);

	const handleConfirmDestructive = useCallback(
		(trustedTarget: TrustedDestructiveTarget): void => {
			updateScopedPanel((current) => ({
				...current,
				proposalState: reduceProposalState(current.proposalState, {
					kind: 'confirm-destructive',
				}).state,
			}));
			const matchedPasskey = knownPasskeys.find((pk) => pk.id === trustedTarget.id);
			if (matchedPasskey === undefined) {
				updateScopedPanel((current) => ({
					...current,
					proposalState: reduceProposalState(current.proposalState, {
						kind: 'failed',
						reason: 'Passkey is no longer present in trusted account records.',
					}).state,
				}));
				return;
			}
			void (async (): Promise<void> => {
				try {
					await onCommitRemovePasskey(matchedPasskey);
					updateScopedPanel((current) => ({
						...current,
						proposalState: reduceProposalState(current.proposalState, { kind: 'settled' }).state,
						activeProposalView: null,
						activeViewOverride: null,
					}));
					dismissStream();
				} catch (error) {
					const reason =
						error instanceof Error ? error.message : 'Passkey removal failed. Please retry.';
					updateScopedPanel((current) => ({
						...current,
						proposalState: reduceProposalState(current.proposalState, {
							kind: 'failed',
							reason,
						}).state,
					}));
				}
			})();
		},
		[dismissStream, knownPasskeys, onCommitRemovePasskey, updateScopedPanel],
	);

	const handleDiscardProposal = useCallback((): void => {
		updateScopedPanel((current) => {
			const showingProposalOnly =
				current.activeProposalView === null ||
				current.activeViewOverride === current.activeProposalView;
			return {
				...current,
				proposalState: reduceProposalState(current.proposalState, { kind: 'discard' }).state,
				activeProposalView: null,
				draftBlockedNotice: null,
				activeViewOverride: showingProposalOnly ? null : current.activeViewOverride,
			};
		});
		if (activeProposalView === null || activeViewOverride === activeProposalView) {
			dismissStream();
		}
	}, [activeProposalView, activeViewOverride, dismissStream, updateScopedPanel]);

	const handleEscalateFromDrawer = useCallback(
		(section: EditableProposalSection): void => {
			const outcome = applyDrawerEscalation(activePanel, section);
			updateScopedPanel(() => outcome.nextState);
			if (outcome.openedView !== null) {
				setLocalView(outcome.openedView);
			}
		},
		[activePanel, setLocalView, updateScopedPanel],
	);

	const handleSubmitPrompt = useCallback(
		(rawPrompt: string): void => {
			const hit = matchAuthFastSearchHit(rawPrompt, {
				organizationName,
				knownWorkspaces,
				knownPasskeys,
				pendingApprovalCount,
			});
			if (hit === null) {
				submitStreamPrompt(rawPrompt);
				return;
			}
			if (hit.kind === 'destination') {
				onOpenDestination?.(hit.destination);
			}
			const applied = applyFastSearchHit(activePanel, hit);
			updateScopedPanel(() => applied.nextState);
			if (applied.dismissStream) {
				dismissStream();
			} else if (applied.localView !== null) {
				setLocalView(applied.localView);
			}
		},
		[
			activePanel,
			dismissStream,
			knownPasskeys,
			knownWorkspaces,
			onOpenDestination,
			organizationName,
			pendingApprovalCount,
			setLocalView,
			submitStreamPrompt,
			updateScopedPanel,
		],
	);

	const sharedCallbacks = useMemo(
		() => ({
			onClarify: submitStreamPrompt,
			onDiscardProposal: handleDiscardProposal,
			onSubmitProposal: handleSubmitProposal,
			onUpdateProposalPayload: (payload: SwitchboardProposalPayload): void => {
				updateScopedPanel((current) => ({
					...current,
					proposalState: reduceProposalState(current.proposalState, {
						kind: 'update',
						payload,
					}).state,
				}));
			},
			...(onOpenDestination === undefined ? {} : { onOpenDestination }),
			organizationName,
			knownWorkspaces,
			knownPasskeys,
			pendingApprovals,
			activeProposalPayload: proposalState.kind === 'none' ? null : proposalState.proposal.payload,
			activeProposalError: proposalState.kind === 'failed-retryable' ? proposalState.reason : null,
			activeProposalSubmitting: proposalState.kind === 'submitting',
		}),
		[
			handleDiscardProposal,
			handleSubmitProposal,
			knownPasskeys,
			knownWorkspaces,
			onOpenDestination,
			organizationName,
			pendingApprovals,
			proposalState,
			submitStreamPrompt,
			updateScopedPanel,
		],
	);

	const rawDisplayedView = activeViewOverride ?? stream.view;
	const inlineDisplayedView = rawDisplayedView?.mode === 'detail-drawer' ? null : rawDisplayedView;
	const displayedProposalBadge = proposalBadgeFor(
		inlineDisplayedView === null ? null : extractProposalFromView(inlineDisplayedView),
	);
	const draftProposalBadge = proposalBadgeFor(
		proposalState.kind === 'none' ? null : proposalState.proposal,
	);

	const mainCallbacks: SwitchboardComposerCallbacks = useMemo(
		() => ({
			...sharedCallbacks,
			proposalBadge: displayedProposalBadge,
			onClear: (): void => {
				const hasSeparateShowView =
					activeProposalView !== null && activeViewOverride !== activeProposalView;
				updateScopedPanel((current) =>
					hasSeparateShowView
						? {
								...current,
								activeViewOverride: current.activeProposalView,
								draftBlockedNotice: null,
							}
						: {
								...current,
								proposalState: reduceProposalState(current.proposalState, { kind: 'discard' })
									.state,
								activeProposalView: null,
								activeViewOverride: null,
								draftBlockedNotice: null,
							},
				);
				dismissStream();
			},
		}),
		[
			activeProposalView,
			activeViewOverride,
			dismissStream,
			displayedProposalBadge,
			sharedCallbacks,
			updateScopedPanel,
		],
	);

	const draftCallbacks: SwitchboardComposerCallbacks = useMemo(
		() => ({
			...sharedCallbacks,
			proposalBadge: draftProposalBadge,
			onClear: handleDiscardProposal,
		}),
		[draftProposalBadge, handleDiscardProposal, sharedCallbacks],
	);

	const quickChips = useMemo(
		() =>
			QUICK_CHIP_SPECS.map((chip) => ({
				id: chip.id,
				label: chip.label,
				icon: chipIconFor(chip.id),
				onSelect: (): void => {
					handleSubmitPrompt(chip.prompt);
				},
			})),
		[handleSubmitPrompt],
	);

	const trustedPasskeyTargets = useMemo(
		() => buildTrustedPasskeyTargets(knownPasskeys),
		[knownPasskeys],
	);
	const confirmingPasskeyId =
		proposalState.kind === 'confirming' &&
		proposalState.proposal.payload.proposalKind === 'removePasskey'
			? proposalState.proposal.payload.passkeyId
			: null;
	const activeDraftView = proposalState.kind !== 'none' ? activeProposalView : null;
	const activeViewComposed =
		(stream.phase === 'ready' || stream.phase === 'clarified') &&
		inlineDisplayedView !== null &&
		inlineDisplayedView === stream.view;

	return (
		<>
			<RequestBar<SwitchboardComposedView>
				activeView={inlineDisplayedView}
				activeViewComposed={activeViewComposed}
				activeDraftView={activeDraftView}
				validateView={validateSwitchboardComposedView}
				renderView={(view) => (
					<SwitchboardComposedViewRenderer view={view} callbacks={mainCallbacks} />
				)}
				renderDraftView={(view) => (
					<SwitchboardComposedViewRenderer view={view} callbacks={draftCallbacks} />
				)}
				quickChips={quickChips}
				placeholder="Filter or ask Switchboard…"
				{...(query === undefined ? {} : { query })}
				{...(onQueryChange === undefined ? {} : { onQueryChange })}
				onSubmitPrompt={handleSubmitPrompt}
				streamPhase={stream.phase}
				streamError={stream.error}
				onRetryStream={retryStream}
				onDismissStream={(): void => {
					updateScopedPanel((current) => ({
						...current,
						activeViewOverride: current.activeProposalView,
						draftBlockedNotice: null,
					}));
					dismissStream();
				}}
				draftBlockedNotice={draftBlockedNotice}
				onDismissDraftBlockedNotice={(): void => {
					updateScopedPanel((current) => ({ ...current, draftBlockedNotice: null }));
				}}
			/>

			<DetailDrawerHost<SwitchboardDetailDrawerView>
				activeItem={activeDetailDrawer}
				getTitle={(drawerView) => drawerView.title}
				getDescription={(drawerView) => drawerView.subtitle}
				getSize={(drawerView) => drawerView.size}
				renderBody={(drawerView) => (
					<SwitchboardDetailDrawerRenderer view={drawerView} callbacks={mainCallbacks} />
				)}
				getEscalateAction={(drawerView) =>
					drawerView.escalateProposal === null
						? null
						: {
								label: drawerView.escalateProposal.confirmLabel,
								destructive: drawerView.escalateProposal.payload.proposalKind === 'removePasskey',
								onEscalate: (): void => {
									if (drawerView.escalateProposal !== null) {
										handleEscalateFromDrawer(drawerView.escalateProposal);
									}
								},
							}
				}
				onClose={(): void => {
					updateScopedPanel((current) => ({ ...current, activeDetailDrawer: null }));
				}}
			/>

			<TrustedDestructiveConfirmDialog
				open={confirmingPasskeyId !== null}
				targetId={confirmingPasskeyId}
				trustedTargets={trustedPasskeyTargets}
				actionHeading="Remove passkey"
				defaultConsequence="Removing this passkey immediately revokes it for sign-in and cannot be undone."
				confirmActionLabel="Remove passkey"
				targetIdLabel="Passkey ID"
				submitting={proposalState.kind === 'submitting'}
				onCancel={(): void => {
					updateScopedPanel((current) => ({
						...current,
						proposalState: reduceProposalState(current.proposalState, {
							kind: 'cancel-destructive',
						}).state,
					}));
				}}
				onConfirm={handleConfirmDestructive}
			/>
		</>
	);
}
