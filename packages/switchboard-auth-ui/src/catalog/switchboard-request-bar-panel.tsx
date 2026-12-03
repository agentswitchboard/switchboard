import {
	reduceProposalState,
	RequestBar,
	TrustedDestructiveConfirmDialog,
	useComposerStream,
	type ComposerStreamSource,
	type ComposerTimerAdapter,
	type ProposalState,
	type TrustedDestructiveTarget,
} from '@agent-collaboration/switchboard-genui';
import type { Spec } from '@json-render/core';
import { CheckCircle2Icon, FolderPlusIcon, ShieldCheckIcon } from 'lucide-react';
import { useCallback, useMemo, useState, type ReactElement } from 'react';

import {
	createSwitchboardRegistry,
	type ComposerApprovalSummaryItem,
} from '../registry/switchboard-registry';
import {
	extractProposalFromSpec,
	matchAuthFastSearchHit,
	type AuthFastSearchContext,
	type AuthFastSearchHit,
} from './auth-fast-search';
import {
	clampComposerContext,
	MAX_COMPOSER_PROMPT_LENGTH,
	truncateComposerText,
	validateSwitchboardSpec,
	type ComposerDestination,
	type ComposerProxyRequest,
	type ComposerViewerRole,
	type KnownPasskeySummary,
	type KnownWorkspaceSummary,
	type SwitchboardProposalPayload,
} from './switchboard-catalog';

export { matchAuthFastSearchHit, type AuthFastSearchContext, type AuthFastSearchHit };

interface ScopedPanelState {
	readonly orgKey: string;
	readonly proposalState: ProposalState<SwitchboardProposalPayload>;
	readonly activeProposalSpec: Spec | null;
	readonly draftBlockedNotice: string | null;
	readonly activeSpecOverride: Spec | null;
}

function createInitialPanelState(orgKey: string): ScopedPanelState {
	return {
		orgKey,
		proposalState: { kind: 'none' },
		activeProposalSpec: null,
		draftBlockedNotice: null,
		activeSpecOverride: null,
	};
}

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

function proposalBadgeFor(
	proposal: { readonly destructive: boolean } | null,
): 'proposal' | 'destructive' | null {
	return proposal === null ? null : proposal.destructive ? 'destructive' : 'proposal';
}

/**
 * Pure Layer 3A Switchboard Auth Request Bar panel (zero direct network/storage globals).
 * Combines 0ms Tier-0 fast-search, Tier-1 validated JSONL streaming via injected `onComposeStream`,
 * closed 5-action registry dispatch, max-1 active proposal guard, and trusted-ID destructive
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
	const { proposalState, activeProposalSpec, draftBlockedNotice, activeSpecOverride } = activePanel;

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

	const handleStreamSpecComplete = useCallback(
		(completedSpec: Spec): void => {
			const incomingProposal = extractProposalFromSpec(completedSpec);
			updateScopedPanel((current) => {
				if (incomingProposal === null) {
					return { ...current, activeSpecOverride: completedSpec };
				}
				const reduced = reduceProposalState(current.proposalState, {
					kind: 'open',
					proposal: incomingProposal,
				});
				if (reduced.blockedByActiveProposal) {
					return {
						...current,
						draftBlockedNotice:
							reduced.blockedReason ??
							'Finish or discard the active draft before opening another proposal.',
					};
				}
				return {
					...current,
					proposalState: reduced.state,
					activeProposalSpec: completedSpec,
					draftBlockedNotice: null,
					activeSpecOverride: completedSpec,
				};
			});
		},
		[updateScopedPanel],
	);

	const stream = useComposerStream({
		orgKey,
		validateSpec: validateSwitchboardSpec,
		openStream,
		onSpecComplete: handleStreamSpecComplete,
		...(streamTimeoutMs === undefined ? {} : { timeoutMs: streamTimeoutMs }),
		...(streamTimer === undefined ? {} : { timer: streamTimer }),
	});
	const {
		dismiss: dismissStream,
		retry: retryStream,
		setLocalSpec,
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
						activeProposalSpec: null,
						activeSpecOverride: null,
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
			let nextProposalState = proposalState;
			if (nextProposalState.kind === 'none') {
				nextProposalState = reduceProposalState(nextProposalState, {
					kind: 'open',
					proposal: {
						proposalId: input.proposalId,
						payload: input.payload,
						advisoryTitle: input.advisoryTitle,
						confirmLabel: input.confirmLabel,
						destructive: input.payload.proposalKind === 'removePasskey',
					},
				}).state;
			} else {
				nextProposalState = reduceProposalState(nextProposalState, {
					kind: 'update',
					payload: input.payload,
				}).state;
			}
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
			const execute = async (): Promise<void> => {
				try {
					await onCommitRemovePasskey(matchedPasskey);
					updateScopedPanel((current) => ({
						...current,
						proposalState: reduceProposalState(current.proposalState, { kind: 'settled' }).state,
						activeProposalSpec: null,
						activeSpecOverride: null,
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
			};
			void execute();
		},
		[dismissStream, knownPasskeys, onCommitRemovePasskey, updateScopedPanel],
	);

	const handleDiscardProposal = useCallback((): void => {
		updateScopedPanel((current) => {
			const showingProposalOnly =
				current.activeProposalSpec === null ||
				current.activeSpecOverride === current.activeProposalSpec;
			return {
				...current,
				proposalState: reduceProposalState(current.proposalState, { kind: 'discard' }).state,
				activeProposalSpec: null,
				draftBlockedNotice: null,
				activeSpecOverride: showingProposalOnly ? null : current.activeSpecOverride,
			};
		});
		if (activeProposalSpec === null || activeSpecOverride === activeProposalSpec) {
			dismissStream();
		}
	}, [activeProposalSpec, activeSpecOverride, dismissStream, updateScopedPanel]);

	const handleSubmitPrompt = useCallback(
		(rawPrompt: string): void => {
			const hit = matchAuthFastSearchHit(rawPrompt, {
				organizationName,
				knownWorkspaces,
				knownPasskeys,
				pendingApprovalCount,
			});
			if (hit !== null) {
				if (hit.kind === 'proposal') {
					const reduced = reduceProposalState(proposalState, {
						kind: 'open',
						proposal: hit.proposal,
					});
					if (reduced.blockedByActiveProposal) {
						updateScopedPanel((current) => ({
							...current,
							draftBlockedNotice:
								reduced.blockedReason ??
								'Finish or discard the active draft before opening another proposal.',
						}));
						return;
					}
					updateScopedPanel((current) => ({
						...current,
						proposalState: reduced.state,
						activeProposalSpec: hit.spec,
						draftBlockedNotice: null,
						activeSpecOverride: hit.spec,
					}));
					setLocalSpec(hit.spec);
					return;
				}
				if (hit.kind === 'destination') {
					onOpenDestination?.(hit.destination);
				}
				updateScopedPanel((current) => ({ ...current, activeSpecOverride: hit.spec }));
				setLocalSpec(hit.spec);
				return;
			}
			submitStreamPrompt(rawPrompt);
		},
		[
			knownPasskeys,
			knownWorkspaces,
			onOpenDestination,
			organizationName,
			pendingApprovalCount,
			proposalState,
			setLocalSpec,
			submitStreamPrompt,
			updateScopedPanel,
		],
	);

	const sharedRegistryCallbacks = useMemo(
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

	const displayedSpec = activeSpecOverride ?? stream.spec;
	const displayedProposalBadge = proposalBadgeFor(
		displayedSpec === null ? null : extractProposalFromSpec(displayedSpec),
	);
	const draftProposalBadge = proposalBadgeFor(
		proposalState.kind === 'none' ? null : proposalState.proposal,
	);

	const composerRegistry = useMemo(
		() =>
			createSwitchboardRegistry({
				...sharedRegistryCallbacks,
				proposalBadge: displayedProposalBadge,
				onClear: (): void => {
					const hasSeparateShowView =
						activeProposalSpec !== null && activeSpecOverride !== activeProposalSpec;
					updateScopedPanel((current) =>
						hasSeparateShowView
							? {
									...current,
									activeSpecOverride: current.activeProposalSpec,
									draftBlockedNotice: null,
								}
							: {
									...current,
									proposalState: reduceProposalState(current.proposalState, { kind: 'discard' })
										.state,
									activeProposalSpec: null,
									activeSpecOverride: null,
									draftBlockedNotice: null,
								},
					);
					dismissStream();
				},
			}),
		[
			activeProposalSpec,
			activeSpecOverride,
			dismissStream,
			displayedProposalBadge,
			sharedRegistryCallbacks,
			updateScopedPanel,
		],
	);

	const draftComposerRegistry = useMemo(
		() =>
			createSwitchboardRegistry({
				...sharedRegistryCallbacks,
				proposalBadge: draftProposalBadge,
				onClear: handleDiscardProposal,
			}),
		[draftProposalBadge, handleDiscardProposal, sharedRegistryCallbacks],
	);

	const quickChips = useMemo(
		() =>
			QUICK_CHIP_SPECS.map((chip) => ({
				id: chip.id,
				label: chip.label,
				icon: chipIconFor(chip.id),
				onSelect: (): void => handleSubmitPrompt(chip.prompt),
			})),
		[handleSubmitPrompt],
	);

	const trustedPasskeyTargets: readonly TrustedDestructiveTarget[] = useMemo(
		() =>
			knownPasskeys.map((pk) => ({
				id: pk.id,
				displayName: pk.label,
				consequence:
					'Removing this passkey immediately revokes it for sign-in and cannot be undone.',
			})),
		[knownPasskeys],
	);

	const confirmingPasskeyId =
		proposalState.kind === 'confirming' &&
		proposalState.proposal.payload.proposalKind === 'removePasskey'
			? proposalState.proposal.payload.passkeyId
			: null;

	const activeDraftSpec = proposalState.kind !== 'none' ? activeProposalSpec : null;
	const activeSpecComposed =
		(stream.phase === 'ready' || stream.phase === 'clarified') &&
		displayedSpec !== null &&
		displayedSpec === stream.spec;

	return (
		<>
			<RequestBar
				activeSpec={displayedSpec}
				activeSpecComposed={activeSpecComposed}
				activeDraftSpec={activeDraftSpec}
				validateSpec={validateSwitchboardSpec}
				registry={composerRegistry.registry}
				activeDraftRegistry={draftComposerRegistry.registry}
				actionHandlers={composerRegistry.actionHandlers}
				activeDraftActionHandlers={{
					...draftComposerRegistry.actionHandlers,
					'composer.clear': handleDiscardProposal,
				}}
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
						activeSpecOverride: current.activeProposalSpec,
						draftBlockedNotice: null,
					}));
					dismissStream();
				}}
				draftBlockedNotice={draftBlockedNotice}
				onDismissDraftBlockedNotice={(): void => {
					updateScopedPanel((current) => ({ ...current, draftBlockedNotice: null }));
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
