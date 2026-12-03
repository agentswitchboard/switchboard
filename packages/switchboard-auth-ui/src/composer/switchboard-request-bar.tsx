import {
	buildLocalComposedSpec,
	matchPromptToLocalIntent,
	RequestBar,
	type LocalComposerIntent,
} from '@agent-collaboration/switchboard-genui';
import type { Spec } from '@json-render/core';
import { useCallback, useMemo, type ReactElement } from 'react';

import { validateSwitchboardSpec, type ComposerDestination } from '../catalog/switchboard-catalog';
import { createSwitchboardRegistry } from '../registry/switchboard-registry';

export interface SwitchboardRequestBarProps {
	readonly organizationName: string;
	readonly pendingApprovalCount: number;
	readonly activeSpec: Spec | null;
	readonly query?: string;
	readonly onQueryChange?: (nextQuery: string) => void;
	readonly onSpecChange: (spec: Spec | null) => void;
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
	activeSpec,
	query,
	onQueryChange,
	onSpecChange,
	onIntentTriggered,
	onClarify,
	onDiscardProposal,
	onSubmitWorkspace,
	onOpenDestination,
}: SwitchboardRequestBarProps): ReactElement {
	const composerRegistry = useMemo(
		() =>
			createSwitchboardRegistry({
				onClear: (): void => {
					onSpecChange(null);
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
		[onClarify, onDiscardProposal, onOpenDestination, onSpecChange, onSubmitWorkspace],
	);

	const runIntent = useCallback(
		(intent: LocalComposerIntent): void => {
			onIntentTriggered?.(intent);
			onSpecChange(
				buildLocalComposedSpec(intent, {
					organizationName,
					pendingApprovalCount,
				}),
			);
		},
		[onIntentTriggered, onSpecChange, organizationName, pendingApprovalCount],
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

	return (
		<RequestBar
			activeSpec={activeSpec}
			validateSpec={validateSwitchboardSpec}
			registry={composerRegistry.registry}
			actionHandlers={composerRegistry.actionHandlers}
			quickChips={quickChips}
			placeholder="Filter approvals or ask Switchboard…"
			{...(query === undefined ? {} : { query })}
			{...(onQueryChange === undefined ? {} : { onQueryChange })}
			onSubmitPrompt={(prompt): void => {
				runIntent(matchPromptToLocalIntent(prompt));
			}}
		/>
	);
}
