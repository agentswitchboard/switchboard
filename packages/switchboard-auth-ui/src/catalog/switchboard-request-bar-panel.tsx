import {
	reduceProposalState,
	RequestBar,
	useComposerStream,
	type ComposerStreamSource,
	type ComposerTimerAdapter,
	type TrustedDestructiveTarget,
} from '@agent-collaboration/switchboard-genui';
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	type ReactElement,
	type ReactNode,
	type RefObject,
} from 'react';

import {
	SwitchboardComposedViewRenderer,
	type ComposedSurfaceFooterAction,
	type ComposerApprovalSummaryItem,
	type SwitchboardComposerCallbacks,
} from '../registry/switchboard-registry';
import {
	extractProposalFromView,
	matchAuthFastSearchHit,
	type AuthFastSearchContext,
	type AuthFastSearchHit,
} from './auth-fast-search';
import { buildRequestBarQuickChips, RequestBarOverlays } from './request-bar-overlays';
import { RequestBarPageStage } from './request-bar-page-stage';
import {
	applyCommittedProposalSettlement,
	applyCompletedStreamView,
	applyDrawerEscalation,
	applyFastSearchHit,
	applyInlineClear,
	applyProgressiveStreamView,
	applyProposalDiscard,
	applyReturnToPage,
	buildTrustedPasskeyTargets,
	classifySwitchboardViewPhase,
	clearStreamOwnedDrawer,
	createInitialPanelState,
	preparePanelForNewStream,
	proposalBadgeFor,
	resolveInlineDestinationCta,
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
	type SwitchboardProgressiveView,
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
	/** Phone layout hint forwarded to the Request Bar. */
	readonly isPhone?: boolean;
	/** Observes Request Bar engagement (the page beneath is dimmed while engaged). */
	readonly onEngagedChange?: (engaged: boolean) => void;
	/**
	 * Page content rendered beneath the Request Bar. While engaged it is dimmed, blurred and inert,
	 * and a click on it (or Escape) returns to the page.
	 */
	readonly pageContent?: ReactNode;
	/** The Request Bar's input, so the shell's top-bar `⌘K` control can focus it. */
	readonly requestBarInputRef?: RefObject<HTMLInputElement | null>;
}

const OPEN_MODAL_SURFACE_SELECTOR = '[role="dialog"], [role="alertdialog"]';

const COMPOSER_DESTINATION_PAGE_NAMES: Readonly<Record<ComposerDestination, string>> = {
	approvals: 'Approvals',
	workspaces: 'Workspaces',
	people: 'People',
	security: 'Security',
};

function composerDestinationPageName(destination: ComposerDestination): string {
	return COMPOSER_DESTINATION_PAGE_NAMES[destination];
}

/**
 * Pure Layer 3A Switchboard Auth Request Bar panel (zero direct network/storage globals).
 * Combines 0ms Tier-0 fast-search, Tier-1 validated typed NDJSON streaming via injected
 * `onComposeStream`, exhaustive TypeScript rendering, max-1 `DetailDrawerHost` with
 * read-only progressive streaming + post-validation inspect-to-escalate handoff, max-1 active
 * proposal guard, and trusted-ID destructive `AlertDialog` confirmation for `removePasskey`.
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
	isPhone,
	onEngagedChange,
	pageContent,
	requestBarInputRef,
}: SwitchboardRequestBarPanelProps): ReactElement {
	const [scopedPanel, setScopedPanel] = useState<ScopedPanelState>(() =>
		createInitialPanelState(orgKey),
	);

	if (scopedPanel.orgKey !== orgKey) {
		setScopedPanel(createInitialPanelState(orgKey));
	}
	// Monotonic org epoch: advances before paint on every orgKey change (including A -> B -> A)
	// and on unmount, so a delayed commit from an earlier org scope never settles the current
	// scope's draft or dismisses its stream (R3 P2-2, R4 P2-1).
	const orgEpochRef = useRef(0);
	useLayoutEffect(() => {
		orgEpochRef.current += 1;
		return (): void => {
			orgEpochRef.current += 1;
		};
	}, [orgKey]);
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
		(partialView: SwitchboardProgressiveView): void => {
			updateScopedPanel((current) => applyProgressiveStreamView(current, partialView));
		},
		[updateScopedPanel],
	);

	const handleStreamViewComplete = useCallback(
		(completedView: SwitchboardComposedView): void => {
			updateScopedPanel((current) => applyCompletedStreamView(current, completedView));
		},
		[updateScopedPanel],
	);

	const handleStreamViewError = useCallback((): void => {
		updateScopedPanel((current) => clearStreamOwnedDrawer(current));
	}, [updateScopedPanel]);

	const stream = useComposerStream<
		SwitchboardComposedView,
		SwitchboardStreamFrame,
		SwitchboardProgressiveView
	>({
		orgKey,
		frameSchema: SwitchboardStreamFrameSchema,
		createAssembler: createSwitchboardViewStreamAssembler,
		validateView: validateSwitchboardComposedView,
		openStream,
		classifyViewPhase: classifySwitchboardViewPhase,
		onViewProgress: handleStreamViewProgress,
		onViewComplete: handleStreamViewComplete,
		onViewError: handleStreamViewError,
		...(streamTimeoutMs === undefined ? {} : { timeoutMs: streamTimeoutMs }),
		...(streamTimer === undefined ? {} : { timer: streamTimer }),
	});
	const {
		dismiss: dismissStream,
		retry: retryStream,
		setLocalView,
		submitPrompt: submitStreamPromptRaw,
	} = stream;

	const startStreamPrompt = useCallback(
		(prompt: string): void => {
			updateScopedPanel((current) => preparePanelForNewStream(current));
			submitStreamPromptRaw(prompt);
		},
		[submitStreamPromptRaw, updateScopedPanel],
	);

	const handleRetryStream = useCallback((): void => {
		updateScopedPanel((current) => preparePanelForNewStream(current));
		retryStream();
	}, [retryStream, updateScopedPanel]);

	const runCreateWorkspaceCommit = useCallback(
		(
			payload: Extract<SwitchboardProposalPayload, { readonly proposalKind: 'createWorkspace' }>,
		): void => {
			const submittedOrgEpoch = orgEpochRef.current;
			void (async (): Promise<void> => {
				try {
					await onCommitCreateWorkspace({ name: payload.name, description: payload.description });
					if (orgEpochRef.current !== submittedOrgEpoch) return;
					updateScopedPanel(applyCommittedProposalSettlement);
					dismissStream();
				} catch (error) {
					if (orgEpochRef.current !== submittedOrgEpoch) return;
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
			const submittedOrgEpoch = orgEpochRef.current;
			void (async (): Promise<void> => {
				try {
					await onCommitRemovePasskey(matchedPasskey);
					if (orgEpochRef.current !== submittedOrgEpoch) return;
					updateScopedPanel(applyCommittedProposalSettlement);
					dismissStream();
				} catch (error) {
					if (orgEpochRef.current !== submittedOrgEpoch) return;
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
		const willDismissStream =
			activeProposalView === null || activeViewOverride === activeProposalView;
		updateScopedPanel(applyProposalDiscard);
		if (willDismissStream) {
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

	const handleCloseDrawer = useCallback((): void => {
		const isStreamOwned =
			activeDetailDrawer.kind === 'stream-loading' || activeDetailDrawer.kind === 'stream-ready';
		updateScopedPanel((current) => ({
			...current,
			activeDetailDrawer: { kind: 'none' },
		}));
		if (isStreamOwned) {
			dismissStream();
		}
	}, [activeDetailDrawer.kind, dismissStream, updateScopedPanel]);

	const handleSubmitPrompt = useCallback(
		(rawPrompt: string): void => {
			const hit = matchAuthFastSearchHit(rawPrompt, {
				organizationName,
				knownWorkspaces,
				knownPasskeys,
				pendingApprovalCount,
			});
			if (hit === null) {
				startStreamPrompt(rawPrompt);
				return;
			}
			// Destination hits preview inline; navigation waits for the explicit `Open … page` CTA.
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
			organizationName,
			pendingApprovalCount,
			setLocalView,
			startStreamPrompt,
			updateScopedPanel,
		],
	);

	const sharedCallbacks = useMemo(
		() => ({
			onClarify: startStreamPrompt,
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
			startStreamPrompt,
			updateScopedPanel,
		],
	);

	// While streaming, expose ONLY read-only progressive `show` views inline (P1-1 + P2-1).
	const progressiveInlineShowView = useMemo<SwitchboardComposedView | null>(
		() =>
			stream.phase === 'streaming' &&
			stream.partialView?.mode === 'show' &&
			stream.partialView.sections.length > 0
				? {
						mode: 'show',
						title: stream.partialView.title,
						subtitle: stream.partialView.subtitle,
						sections: [...stream.partialView.sections],
					}
				: null,
		[stream.partialView, stream.phase],
	);

	// Completed proposals mount ONLY when admitted by the reducer into `activeViewOverride`/`activeProposalView` (R2 P1-2).
	const admissibleStreamFallback =
		stream.view !== null && stream.view.mode !== 'propose' && stream.view.mode !== 'detail-drawer'
			? stream.view
			: null;
	const rawDisplayedView =
		progressiveInlineShowView ?? activeViewOverride ?? admissibleStreamFallback;
	const inlineDisplayedView = rawDisplayedView?.mode === 'detail-drawer' ? null : rawDisplayedView;
	const displayedProposalBadge = proposalBadgeFor(
		inlineDisplayedView === null ? null : extractProposalFromView(inlineDisplayedView),
	);
	const draftProposalBadge = proposalBadgeFor(
		proposalState.kind === 'none' ? null : proposalState.proposal,
	);

	const inlineCtaDestination = resolveInlineDestinationCta(activePanel, inlineDisplayedView);
	const footerAction = useMemo<ComposedSurfaceFooterAction | null>(
		() =>
			inlineCtaDestination === null || onOpenDestination === undefined
				? null
				: {
						label: `Open ${composerDestinationPageName(inlineCtaDestination)} page`,
						onSelect: (): void => {
							onOpenDestination(inlineCtaDestination);
						},
					},
		[inlineCtaDestination, onOpenDestination],
	);

	const mainCallbacks: SwitchboardComposerCallbacks = useMemo(
		() => ({
			...sharedCallbacks,
			proposalBadge: displayedProposalBadge,
			footerAction,
			onClear: (): void => {
				const closingNonDraftSurface =
					activeProposalView !== null &&
					(progressiveInlineShowView !== null || inlineDisplayedView !== activeProposalView);
				updateScopedPanel((current) => applyInlineClear(current, closingNonDraftSurface));
				dismissStream();
			},
		}),
		[
			activeProposalView,
			dismissStream,
			displayedProposalBadge,
			footerAction,
			inlineDisplayedView,
			progressiveInlineShowView,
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
		() => buildRequestBarQuickChips(handleSubmitPrompt),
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

	const handleDismissStream = useCallback((): void => {
		updateScopedPanel((current) => ({
			...clearStreamOwnedDrawer(current),
			activeViewOverride: current.activeProposalView,
			draftBlockedNotice: null,
		}));
		dismissStream();
	}, [dismissStream, updateScopedPanel]);

	const handleReturnToPage = useCallback((): void => {
		updateScopedPanel(applyReturnToPage);
		dismissStream();
	}, [dismissStream, updateScopedPanel]);

	// Engaged: the Request Bar owns attention (streaming, a mounted inline view or draft, an error
	// or notice). The page beneath dims and a click on it, or Escape, returns to the page. A draft
	// the person already returned from stays open and preserved without dimming the page again.
	const barHasAttention =
		stream.phase === 'streaming' ||
		inlineDisplayedView !== null ||
		activeDraftView !== null ||
		stream.error !== null ||
		draftBlockedNotice !== null;
	const showsOnlyReturnedDraft =
		stream.phase !== 'streaming' &&
		stream.error === null &&
		draftBlockedNotice === null &&
		activePanel.pageReturnedDraftView !== null &&
		inlineDisplayedView === activePanel.pageReturnedDraftView &&
		(activeDraftView === null || activeDraftView === activePanel.pageReturnedDraftView);
	const engaged = barHasAttention && !showsOnlyReturnedDraft;

	useEffect((): void => {
		onEngagedChange?.(engaged);
	}, [engaged, onEngagedChange]);

	useEffect((): (() => void) | undefined => {
		if (!engaged) {
			return undefined;
		}
		const handleKeyDown = (event: KeyboardEvent): void => {
			if (event.key !== 'Escape' || event.defaultPrevented) {
				return;
			}
			// An open drawer or dialog owns Escape (DetailDrawerHost abort + focus restore, AlertDialog).
			if (document.querySelector(OPEN_MODAL_SURFACE_SELECTOR) !== null) {
				return;
			}
			handleReturnToPage();
		};
		window.addEventListener('keydown', handleKeyDown);
		return (): void => {
			window.removeEventListener('keydown', handleKeyDown);
		};
	}, [engaged, handleReturnToPage]);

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
				onRetryStream={handleRetryStream}
				onDismissStream={handleDismissStream}
				{...(isPhone === undefined ? {} : { isPhone })}
				{...(requestBarInputRef === undefined ? {} : { inputRef: requestBarInputRef })}
				draftBlockedNotice={draftBlockedNotice}
				onDismissDraftBlockedNotice={(): void => {
					updateScopedPanel((current) => ({ ...current, draftBlockedNotice: null }));
				}}
			/>

			<RequestBarOverlays
				activeDetailDrawer={activeDetailDrawer}
				mainCallbacks={mainCallbacks}
				onEscalateFromDrawer={handleEscalateFromDrawer}
				onCloseDrawer={handleCloseDrawer}
				confirmingPasskeyId={confirmingPasskeyId}
				trustedPasskeyTargets={trustedPasskeyTargets}
				proposalSubmitting={proposalState.kind === 'submitting'}
				onCancelDestructive={(): void => {
					updateScopedPanel((current) => ({
						...current,
						proposalState: reduceProposalState(current.proposalState, {
							kind: 'cancel-destructive',
						}).state,
					}));
				}}
				onConfirmDestructive={handleConfirmDestructive}
			/>

			{pageContent === undefined ? null : (
				<RequestBarPageStage engaged={engaged} onReturnToPage={handleReturnToPage}>
					{pageContent}
				</RequestBarPageStage>
			)}
		</>
	);
}
