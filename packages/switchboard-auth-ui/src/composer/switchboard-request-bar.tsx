import {
	DetailDrawerHost,
	matchPromptToLocalIntent,
	RequestBar,
	type LocalComposerIntent,
} from '@agent-collaboration/switchboard-genui';
import { useCallback, useMemo, type ReactElement } from 'react';

import {
	buildLocalComposedView,
	buildProposalView,
	buildEditableProposalFromSection,
} from '../catalog/auth-fast-search';
import {
	validateSwitchboardComposedView,
	type ComposerDestination,
	type SwitchboardComposedView,
	type SwitchboardDetailDrawerView,
} from '../catalog/switchboard-catalog';
import {
	SwitchboardComposedViewRenderer,
	SwitchboardDetailDrawerRenderer,
	type SwitchboardComposerCallbacks,
} from '../registry/switchboard-registry';

export interface SwitchboardRequestBarProps {
	readonly organizationName: string;
	readonly pendingApprovalCount: number;
	readonly activeView: SwitchboardComposedView | null;
	readonly query?: string;
	readonly onQueryChange?: (nextQuery: string) => void;
	readonly onViewChange: (view: SwitchboardComposedView | null) => void;
	readonly onIntentTriggered?: (intent: LocalComposerIntent) => void;
	readonly onClarify: (refinedPrompt: string) => void;
	readonly onDiscardProposal: (proposalId: string) => void;
	readonly onSubmitWorkspace: (input: {
		readonly proposalId: string;
		readonly name: string;
		readonly description: string;
	}) => void;
	readonly onOpenDestination?: (destination: ComposerDestination) => void;
}

export function SwitchboardRequestBar({
	organizationName,
	pendingApprovalCount,
	activeView,
	query,
	onQueryChange,
	onViewChange,
	onIntentTriggered,
	onClarify,
	onDiscardProposal,
	onSubmitWorkspace,
	onOpenDestination,
}: SwitchboardRequestBarProps): ReactElement {
	const callbacks: SwitchboardComposerCallbacks = useMemo(
		() => ({
			onClear: (): void => {
				onViewChange(null);
			},
			onClarify,
			onDiscardProposal,
			onSubmitProposal: (input): void => {
				if (input.payload.proposalKind === 'createWorkspace') {
					onSubmitWorkspace({
						proposalId: input.proposalId,
						name: input.payload.name,
						description: input.payload.description,
					});
				}
			},
			...(onOpenDestination === undefined ? {} : { onOpenDestination }),
		}),
		[onClarify, onDiscardProposal, onOpenDestination, onSubmitWorkspace, onViewChange],
	);

	const runIntent = useCallback(
		(intent: LocalComposerIntent): void => {
			onIntentTriggered?.(intent);
			onViewChange(
				buildLocalComposedView(intent, {
					organizationName,
					pendingApprovalCount,
				}),
			);
		},
		[onIntentTriggered, onViewChange, organizationName, pendingApprovalCount],
	);

	const quickChips = useMemo(
		() => [
			{
				id: 'show-approvals',
				label: 'Pending approvals',
				onSelect: (): void => {
					runIntent('show-approvals');
				},
			},
			{
				id: 'propose-workspace',
				label: 'Create workspace',
				onSelect: (): void => {
					runIntent('propose-workspace');
				},
			},
			{
				id: 'clarify-machines',
				label: 'Quick actions',
				onSelect: (): void => {
					runIntent('clarify-machines');
				},
			},
		],
		[runIntent],
	);

	const validatedActive = useMemo(
		() => (activeView === null ? null : validateSwitchboardComposedView(activeView)),
		[activeView],
	);
	const activeDrawer: SwitchboardDetailDrawerView | null =
		validatedActive?.kind === 'valid' && validatedActive.view.mode === 'detail-drawer'
			? validatedActive.view
			: null;
	const inlineView = activeDrawer === null ? activeView : null;

	return (
		<>
			<RequestBar<SwitchboardComposedView>
				activeView={inlineView}
				validateView={validateSwitchboardComposedView}
				renderView={(view) => <SwitchboardComposedViewRenderer view={view} callbacks={callbacks} />}
				quickChips={quickChips}
				placeholder="Filter approvals or ask Switchboard…"
				{...(query === undefined ? {} : { query })}
				{...(onQueryChange === undefined ? {} : { onQueryChange })}
				onSubmitPrompt={(prompt): void => {
					runIntent(matchPromptToLocalIntent(prompt));
				}}
			/>
			<DetailDrawerHost<SwitchboardDetailDrawerView>
				activeItem={activeDrawer}
				getTitle={(drawerView) => drawerView.title}
				getDescription={(drawerView) => drawerView.subtitle}
				getSize={(drawerView) => drawerView.size}
				renderBody={(drawerView) => (
					<SwitchboardDetailDrawerRenderer view={drawerView} callbacks={callbacks} />
				)}
				getEscalateAction={(drawerView) =>
					drawerView.escalateProposal === null
						? null
						: {
								label: drawerView.escalateProposal.confirmLabel,
								destructive: drawerView.escalateProposal.payload.proposalKind === 'removePasskey',
								onEscalate: (): void => {
									if (drawerView.escalateProposal !== null) {
										const proposal = buildEditableProposalFromSection(
											drawerView.escalateProposal,
											'drawer-escalate',
										);
										onViewChange(buildProposalView(proposal, null));
									}
								},
							}
				}
				onClose={(): void => {
					onViewChange(null);
				}}
			/>
		</>
	);
}
