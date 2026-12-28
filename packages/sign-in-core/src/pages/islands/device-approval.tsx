/** @jsxImportSource react */
import {
	ApprovalsHomeView,
	DeviceApprovedCard,
	DeviceDecisionMessageCard,
	MachineLoginApprovalCard,
} from '@agent-collaboration/switchboard-auth-ui/approvals';
import { Card } from '@agent-collaboration/switchboard-ui';
import { useMemo, useSyncExternalStore, useRef, useState, type ReactElement } from 'react';

import type { DeviceApprovalPageState } from '#sign-in-core/contracts/device-approval-state';
import { deviceContinuationSignInLocation } from '#sign-in-core/contracts/device-continuation';
import { formatDeviceUserCode } from '#sign-in-core/machine-login/device-user-code';
import {
	deviceDeniedCopy,
	deviceRefusalCopy,
	type DeviceOutcomeCopy,
} from '#sign-in-core/pages/device-approval-copy';
import { DeferredStepUpConfirmation as StepUpConfirmation } from '#sign-in-core/pages/islands/deferred-step-up';
import {
	listActiveOrganizationWorkspaces,
	type ActiveWorkspaceListing,
} from '#sign-in-core/pages/islands/device-approval-workspaces';
import {
	deviceDecisionOutcome,
	type DeviceDecisionOutcome,
} from '#sign-in-core/pages/islands/device-decision-outcome';
import {
	createOrganizationAdminLink,
	type PersonLinkCallPorts,
} from '#sign-in-core/pages/islands/organization-admin-calls';

import { createIslandStore } from './island-subscriptions';
import { ManualDeviceEntry } from './manual-device-entry';

type Decision = 'approve' | 'deny';
type ReviewPhase =
	| { readonly kind: 'ready' }
	| { readonly kind: 'sending'; readonly decision: Decision }
	| {
			readonly kind: 'confirming';
			readonly decision: Decision;
			readonly outcome: Extract<DeviceDecisionOutcome, { kind: 'approved' | 'denied' }>;
	  }
	| {
			readonly kind: 'outcome';
			readonly decision: Decision;
			readonly outcome: DeviceDecisionOutcome;
	  };

export type DeviceApprovalMode =
	| { readonly kind: 'fallback' }
	| {
			readonly kind: 'interactive';
			/** The person's own link to central, which lists the workspaces to pick from. */
			readonly personLink: PersonLinkCallPorts;
			readonly onNavigateMachineCode?: (userCode: string) => void;
			readonly onSessionEnded: (path: string) => void;
			/** Sign-in's passkey confirmation, offered when the decision needs a recent factor. */
			readonly confirmPasskey?: () => Promise<boolean>;
			readonly verifyAppCode?: (code: string) => Promise<boolean>;
			readonly verifyRecoveryCode?: (code: string) => Promise<boolean>;
	  };

type ReviewState = Extract<DeviceApprovalPageState, { kind: 'review' | 'recovering' }>;
type WorkspaceChoices = { readonly kind: 'loading' } | ActiveWorkspaceListing;

async function defaultVerifyFactor(path: string, code: string): Promise<boolean> {
	try {
		const response = await fetch(path, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ code }),
		});
		return response.ok;
	} catch {
		return false;
	}
}

export function DeviceApproval(props: {
	readonly appOrigin?: string;
	readonly state: DeviceApprovalPageState;
	readonly organizationName?: string;
	readonly mode: DeviceApprovalMode;
}): ReactElement {
	const { state } = props;
	switch (state.kind) {
		case 'enter':
			if (props.mode.kind === 'interactive')
				return (
					<ManualDeviceEntry
						state={state}
						organizationName={props.organizationName ?? 'Switchboard'}
						mode={props.mode}
					/>
				);
			return (
				<ApprovalsHomeView
					organizationName={props.organizationName ?? 'Switchboard'}
					canApproveMachines={state.canApproveMachines ?? true}
					pendingLogins={state.pending}
					viewMarker="device-approval"
				/>
			);
		case 'review':
		case 'recovering':
			return (
				<ReviewDeviceApproval
					mode={props.mode}
					state={state}
					{...(props.appOrigin === undefined ? {} : { appOrigin: props.appOrigin })}
				/>
			);
		case 'approved':
			return (
				<DeviceApprovedCard
					label={state.machineLabel}
					organization={state.organizationName}
					{...(props.appOrigin === undefined
						? {}
						: { approvalsHref: props.appOrigin + '/approvals' })}
				/>
			);
		case 'refused':
			return (
				<DeviceDecisionMessage
					copy={deviceRefusalCopy[state.refusal]}
					state={state.refusal}
					retryHref={`/device?user_code=${encodeURIComponent(state.userCode)}`}
				/>
			);
		default:
			return state satisfies never;
	}
}

function useWorkspaceChoices(state: ReviewState, mode: DeviceApprovalMode): WorkspaceChoices {
	const organizationId = state.kind === 'review' ? state.organizationId : null;
	const personLink = mode.kind === 'interactive' ? mode.personLink : null;
	const choices = useMemo(
		() =>
			createIslandStore<WorkspaceChoices>({ kind: 'loading' }, (publish) => {
				if (organizationId === null || personLink === null) return (): void => {};

				const link = createOrganizationAdminLink({ organizationId, ports: personLink });
				void listActiveOrganizationWorkspaces({ link, nextId: personLink.nextId })
					.catch((): ActiveWorkspaceListing => ({ kind: 'unavailable' }))
					.then((listing): void => {
						link.close();
						publish(listing);
					});
				return (): void => {
					link.close();
				};
			}),
		[organizationId, personLink],
	);
	return useSyncExternalStore(choices.subscribe, choices.getSnapshot, choices.getSnapshot);
}

function ReviewDeviceApproval(props: {
	readonly appOrigin?: string;
	readonly state: ReviewState;
	readonly mode: DeviceApprovalMode;
}): ReactElement {
	const [selected, setSelected] = useState<readonly string[]>([]);
	const [phase, setPhase] = useState<ReviewPhase>({ kind: 'ready' });
	const pending = useRef(false);
	const { state, mode } = props;
	const choices = useWorkspaceChoices(state, mode);

	async function submit(decision: Decision, confirmInCard = false): Promise<void> {
		if (mode.kind !== 'interactive' || pending.current) return;
		pending.current = true;
		setPhase({ kind: 'sending', decision });
		let outcome: DeviceDecisionOutcome;
		try {
			const response = await fetch(`/api/auth/machine-login/${decision}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					userCode: state.userCode,
					...(decision === 'approve'
						? {
								allowedWorkspaces: state.kind === 'recovering' ? state.allowedWorkspaces : selected,
							}
						: {}),
				}),
			});
			outcome = deviceDecisionOutcome(decision, response.status, await response.json());
		} catch {
			outcome = { kind: 'refused', refusal: 'unavailable' };
		}
		pending.current = false;
		if (outcome.kind === 'signed-out') {
			mode.onSessionEnded(`/device?user_code=${encodeURIComponent(state.userCode)}`);
			return;
		}
		if (confirmInCard && (outcome.kind === 'approved' || outcome.kind === 'denied')) {
			setPhase({ kind: 'confirming', decision, outcome });
		} else {
			setPhase({ kind: 'outcome', decision, outcome });
		}
	}

	if (phase.kind === 'outcome') {
		const { decision, outcome } = phase;
		switch (outcome.kind) {
			case 'approved':
				return (
					<DeviceApprovedCard
						label={outcome.label}
						organization={state.organizationName}
						workspaceCount={outcome.allowedWorkspaces.length}
						{...(props.appOrigin === undefined
							? {}
							: { approvalsHref: props.appOrigin + '/approvals' })}
					/>
				);
			case 'denied':
				return <DeviceDecisionMessage state="denied" copy={deviceDeniedCopy} />;
			case 'refused':
				return (
					<DeviceDecisionMessage
						state={outcome.refusal}
						copy={deviceRefusalCopy[outcome.refusal]}
						onRetry={(): void => {
							void submit(decision);
						}}
					/>
				);
			case 'confirm-again': {
				const confirmPasskey = mode.kind === 'interactive' ? mode.confirmPasskey : undefined;
				const verifyAppCode =
					mode.kind === 'interactive' && mode.verifyAppCode !== undefined
						? mode.verifyAppCode
						: (code: string): Promise<boolean> =>
								defaultVerifyFactor('/api/auth/two-factor/verify-totp', code);
				const verifyRecoveryCode =
					mode.kind === 'interactive' && mode.verifyRecoveryCode !== undefined
						? mode.verifyRecoveryCode
						: (code: string): Promise<boolean> =>
								defaultVerifyFactor('/api/auth/two-factor/verify-backup-code', code);
				return (
					<Card padding="md" data-device-page-state="confirm-again">
						<StepUpConfirmation
							heading="Confirm it's you"
							description={`${decision === 'approve' ? 'Approve' : 'Deny'} this login after confirming.`}
							verify={(factor): Promise<boolean> =>
								factor.factor === 'app'
									? verifyAppCode(factor.code)
									: verifyRecoveryCode(factor.code)
							}
							{...(confirmPasskey === undefined ? {} : { confirmPasskey })}
							finish={(confirmed): void => {
								if (confirmed) {
									void submit(decision);
								} else {
									setPhase({ kind: 'ready' });
								}
							}}
						/>
					</Card>
				);
			}
			case 'signed-out':
				return (
					<DeviceDecisionMessageCard
						state="signed-out"
						title="Session ended"
						message="Your session ended."
						tone="destructive"
						actionLabel="Sign in"
						actionHref={deviceContinuationSignInLocation(state.userCode)}
					/>
				);
			default:
				return outcome satisfies never;
		}
	}

	const disabled = mode.kind !== 'interactive' || phase.kind === 'sending';
	const listedWorkspaces =
		state.kind === 'review' && choices.kind === 'listed'
			? choices.workspaces.map((ws) => ({
					id: ws.workspaceId,
					name: ws.name,
					description: ws.description,
				}))
			: [];

	return (
		<MachineLoginApprovalCard
			{...(props.appOrigin === undefined
				? {}
				: { workspacesHref: props.appOrigin + '/organization-admin' })}
			userCode={formatDeviceUserCode(state.userCode)}
			machineLabel={state.machineLabel}
			organizationName={state.organizationName}
			status={phase.kind === 'confirming' ? phase.outcome.kind : 'waiting'}
			recovering={state.kind === 'recovering'}
			workspaces={listedWorkspaces}
			workspacesLoading={state.kind === 'review' && choices.kind === 'loading'}
			workspacesUnavailable={state.kind === 'review' && choices.kind === 'unavailable'}
			selectedWorkspaceIds={selected}
			onToggleWorkspace={(workspaceId, checked): void => {
				setSelected((current) =>
					checked ? [...current, workspaceId] : current.filter((id) => id !== workspaceId),
				);
			}}
			disabled={disabled}
			approveDisabled={state.kind === 'review' && choices.kind !== 'listed'}
			approveLabel={state.kind === 'recovering' ? 'Retry approval' : 'Approve'}
			showDeny={state.kind === 'review'}
			viewMarker="device-approval"
			devicePageState={state.kind}
			onCollapseComplete={
				phase.kind === 'confirming'
					? (): void => {
							setPhase({ kind: 'outcome', decision: phase.decision, outcome: phase.outcome });
						}
					: undefined
			}
			onApprove={(): void => {
				void submit('approve', true);
			}}
			onDeny={(): void => {
				void submit('deny', true);
			}}
		/>
	);
}

function DeviceDecisionMessage(props: {
	readonly state: string;
	readonly copy: DeviceOutcomeCopy;
	readonly retryHref?: string;
	readonly onRetry?: () => void;
}): ReactElement {
	const { action } = props.copy;
	return (
		<DeviceDecisionMessageCard
			state={props.state}
			title={props.copy.title}
			message={props.copy.message}
			tone={props.state === 'denied' ? 'info' : 'destructive'}
			actionLabel={action.label}
			{...(action.kind === 'retry' && props.onRetry !== undefined
				? { onAction: props.onRetry }
				: { actionHref: action.kind === 'link' ? action.href : (props.retryHref ?? '/device') })}
		/>
	);
}
