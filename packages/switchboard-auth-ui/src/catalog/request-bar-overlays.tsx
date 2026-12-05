import {
	DetailDrawerHost,
	TrustedDestructiveConfirmDialog,
	type RequestBarQuickChip,
	type TrustedDestructiveTarget,
} from '@agent-collaboration/switchboard-genui';
import { CheckCircle2Icon, FolderPlusIcon, ShieldCheckIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import {
	SwitchboardDetailDrawerRenderer,
	SwitchboardProgressiveDrawerBody,
	type SwitchboardComposerCallbacks,
} from '../registry/switchboard-registry';
import type { ActiveDetailDrawerState } from './request-bar-panel-state';
import type { EditableProposalSection } from './switchboard-catalog';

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

export function buildRequestBarQuickChips(
	onSubmitPrompt: (prompt: string) => void,
): readonly RequestBarQuickChip[] {
	return QUICK_CHIP_SPECS.map((chip) => ({
		id: chip.id,
		label: chip.label,
		icon: chipIconFor(chip.id),
		onSelect: (): void => {
			onSubmitPrompt(chip.prompt);
		},
	}));
}

type VisibleDrawerItem = Exclude<ActiveDetailDrawerState, { readonly kind: 'none' }>;

export interface RequestBarOverlaysProps {
	readonly activeDetailDrawer: ActiveDetailDrawerState;
	readonly mainCallbacks: SwitchboardComposerCallbacks;
	readonly onEscalateFromDrawer: (section: EditableProposalSection) => void;
	readonly onCloseDrawer: () => void;
	readonly confirmingPasskeyId: string | null;
	readonly trustedPasskeyTargets: readonly TrustedDestructiveTarget[];
	readonly proposalSubmitting: boolean;
	readonly onCancelDestructive: () => void;
	readonly onConfirmDestructive: (target: TrustedDestructiveTarget) => void;
}

/**
 * Renders the max-1 responsive `DetailDrawerHost` (read-only progressive streaming +
 * post-validation escalation handoff) and the trusted-ID destructive confirmation dialog.
 */
export function RequestBarOverlays({
	activeDetailDrawer,
	mainCallbacks,
	onEscalateFromDrawer,
	onCloseDrawer,
	confirmingPasskeyId,
	trustedPasskeyTargets,
	proposalSubmitting,
	onCancelDestructive,
	onConfirmDestructive,
}: RequestBarOverlaysProps): ReactElement {
	const visibleDrawerItem: VisibleDrawerItem | null =
		activeDetailDrawer.kind === 'none' ? null : activeDetailDrawer;

	return (
		<>
			<DetailDrawerHost<VisibleDrawerItem>
				activeItem={visibleDrawerItem}
				getTitle={(item) => (item.kind === 'stream-loading' ? item.title : item.view.title)}
				getDescription={(item) =>
					item.kind === 'stream-loading' ? item.subtitle : item.view.subtitle
				}
				getSize={(item) => (item.kind === 'stream-loading' ? item.size : item.view.size)}
				renderBody={(item) =>
					item.kind === 'stream-loading' ? (
						<SwitchboardProgressiveDrawerBody sections={item.sections} callbacks={mainCallbacks} />
					) : (
						<SwitchboardDetailDrawerRenderer view={item.view} callbacks={mainCallbacks} />
					)
				}
				getEscalateAction={(item) => {
					if (item.kind === 'stream-loading' || item.view.escalateProposal === null) {
						return null;
					}
					const proposal = item.view.escalateProposal;
					return {
						label: proposal.confirmLabel,
						destructive: proposal.payload.proposalKind === 'removePasskey',
						onEscalate: (): void => {
							onEscalateFromDrawer(proposal);
						},
					};
				}}
				onClose={onCloseDrawer}
			/>

			<TrustedDestructiveConfirmDialog
				open={confirmingPasskeyId !== null}
				targetId={confirmingPasskeyId}
				trustedTargets={trustedPasskeyTargets}
				actionHeading="Remove passkey"
				defaultConsequence="Removing this passkey immediately revokes it for sign-in and cannot be undone."
				confirmActionLabel="Remove passkey"
				targetIdLabel="Passkey ID"
				submitting={proposalSubmitting}
				onCancel={onCancelDestructive}
				onConfirm={onConfirmDestructive}
			/>
		</>
	);
}
