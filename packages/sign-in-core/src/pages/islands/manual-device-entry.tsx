/** @jsxImportSource react */
import {
	ApprovalsHomeView,
	CliDeviceLoginApprovalCard,
	CliDeviceWrongOrganizationCard,
	CliDeviceApprovedCard,
	DeviceDecisionMessageCard,
} from '@agent-collaboration/switchboard-auth-ui/approvals';
import { Card } from '@agent-collaboration/switchboard-ui';
import { useState, useRef, type ReactElement } from 'react';

import {
	cliDeviceLookupResultSchema,
	cliDeviceRefusalReasonSchema,
	cliDeviceApproveResultSchema,
	cliDeviceDenyResultSchema,
	type CliDeviceLookupResult,
} from '#sign-in-core/cli-device-login/person-cli-device-contracts';
import type { DeviceApprovalPageState } from '#sign-in-core/contracts/device-approval-state';
import { formatDeviceUserCode } from '#sign-in-core/machine-login/device-user-code';
import { verifySecondFactor } from '#sign-in-core/pages/islands/browser-second-factor';
import { DeferredStepUpConfirmation as StepUpConfirmation } from '#sign-in-core/pages/islands/deferred-step-up';
import type { DeviceApprovalMode } from '#sign-in-core/pages/islands/device-approval';

type Review = Extract<CliDeviceLookupResult, { kind: 'review' }>;
type EntryView =
	| { kind: 'enter' }
	| Exclude<CliDeviceLookupResult, { kind: 'machine-device' }>
	| { kind: 'step-up'; review: Review }
	| { kind: 'approved'; userCode: string; organizationName: string }
	| { kind: 'denied' }
	| { kind: 'expired' | 'unavailable' };

async function post(path: string, body: Record<string, string>): Promise<Response> {
	return fetch('/api/auth/' + path, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
}

export function ManualDeviceEntry(props: {
	readonly state: Extract<DeviceApprovalPageState, { kind: 'enter' }>;
	readonly mode: Extract<DeviceApprovalMode, { kind: 'interactive' }>;
	readonly organizationName: string;
	readonly approvalsHref: string;
}): ReactElement {
	const { mode, state } = props;
	const [view, setView] = useState<EntryView>({ kind: 'enter' });
	const [busy, setBusy] = useState(false);
	const [switchError, setSwitchError] = useState<string | null>(null);
	const pending = useRef(false);
	function enter(): void {
		setSwitchError(null);
		setView({ kind: 'enter' });
	}
	async function send(
		action: 'lookup' | 'approve' | 'deny',
		userCode: string,
		organizationId?: string,
	): Promise<void> {
		if (pending.current) return;
		pending.current = true;
		setBusy(true);
		setSwitchError(null);
		try {
			if (organizationId !== undefined) {
				const switched = await post('organization/set-active', { organizationId });
				if (switched.status === 401) return mode.onSessionEnded('/device');
				if (!switched.ok) {
					setSwitchError('Could not switch organizations. Try again.');
					return;
				}
			}
			const response = await post('cli-device/' + action, { userCode });
			if (response.status === 401) return mode.onSessionEnded('/device');
			const body: unknown = await response.json();
			if (response.status === 403 && view.kind === 'review' && action === 'approve') {
				const reason = cliDeviceRefusalReasonSchema.safeParse(
					body && typeof body === 'object' && 'reason' in body ? body.reason : null,
				);
				if (reason.success && reason.data.kind === 'secondFactorRequired') {
					setView({ kind: 'step-up', review: view });
					return;
				}
				if (reason.success && reason.data.kind === 'secondFactorNotEnrolled') {
					setView({ ...view, enrollment: 'never-enrolled' });
					return;
				}
			}
			if (response.status !== 200) {
				setView({
					kind: response.status === 400 || response.status === 409 ? 'expired' : 'unavailable',
				});
				return;
			}
			if (action === 'lookup') {
				const result = cliDeviceLookupResultSchema.parse(body);
				if (result.kind === 'machine-device') {
					if (mode.onNavigateMachineCode) mode.onNavigateMachineCode(result.userCode);
					else setView({ kind: 'unavailable' });
				} else setView(result);
			} else if (action === 'approve') setView(cliDeviceApproveResultSchema.parse(body));
			else setView(cliDeviceDenyResultSchema.parse(body));
		} catch {
			setView({ kind: 'unavailable' });
		} finally {
			pending.current = false;
			setBusy(false);
		}
	}
	switch (view.kind) {
		case 'enter':
			return (
				<ApprovalsHomeView
					organizationName={props.organizationName}
					canApproveMachines={state.canApproveMachines ?? true}
					pendingLogins={state.pending}
					viewMarker="device-approval"
					showManualCodeEntry
					codeEntryLabel="Code shown in your terminal or machine"
					codeEntryPending={busy}
					onSubmitCode={(userCode) => {
						void send('lookup', userCode);
					}}
				/>
			);
		case 'wrong-organization':
			return (
				<CliDeviceWrongOrganizationCard
					userCode={formatDeviceUserCode(view.userCode)}
					activeOrganizationName={props.organizationName}
					targetOrganizationName={view.targetOrganizationName}
					canSwitch={view.canSwitch}
					switching={busy}
					switchError={switchError}
					onSwitchOrganization={() => {
						void send('lookup', view.userCode, view.targetOrganizationId);
					}}
					onEnterDifferentCode={enter}
				/>
			);
		case 'review':
			return (
				<CliDeviceLoginApprovalCard
					userCode={formatDeviceUserCode(view.userCode)}
					organizationName={view.organizationName}
					startedAtLabel={
						new Date(view.startedAtMs).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
					}
					requestIp={view.requestIp}
					requestUserAgent={view.requestUserAgent}
					secondFactorEnrolled={view.enrollment === 'enrolled'}
					status="waiting"
					disabled={busy}
					onApprove={() => {
						void send('approve', view.userCode);
					}}
					onDeny={() => {
						void send('deny', view.userCode);
					}}
				/>
			);
		case 'step-up':
			return (
				<Card padding="md" data-device-page-state="confirm-again">
					<StepUpConfirmation
						heading="Confirm it's you"
						description="Confirm to approve this CLI sign-in."
						{...(mode.confirmPasskey ? { confirmPasskey: mode.confirmPasskey } : {})}
						verify={(factor) =>
							factor.factor === 'app' && mode.verifyAppCode
								? mode.verifyAppCode(factor.code)
								: factor.factor === 'recovery' && mode.verifyRecoveryCode
									? mode.verifyRecoveryCode(factor.code)
									: verifySecondFactor(factor)
						}
						finish={(confirmed) => {
							if (confirmed) {
								void send('approve', view.review.userCode);
							} else setView(view.review);
						}}
					/>
				</Card>
			);
		case 'approved':
			return (
				<CliDeviceApprovedCard
					organizationName={view.organizationName}
					userCode={formatDeviceUserCode(view.userCode)}
					approvalsHref={props.approvalsHref}
				/>
			);
		case 'denied':
			return (
				<DeviceDecisionMessageCard
					state="denied"
					title="CLI sign-in denied"
					message="The CLI won't be signed in. You can close this page."
					tone="info"
					actionLabel="Enter a different code"
					onAction={enter}
				/>
			);
		case 'expired':
		case 'unavailable':
			return (
				<DeviceDecisionMessageCard
					state={view.kind}
					title={view.kind === 'expired' ? "This code can't be used" : 'Sign-in is unavailable'}
					message={
						view.kind === 'expired'
							? 'Check the code or start sign-in again.'
							: 'Try again shortly.'
					}
					tone="destructive"
					actionLabel="Enter a different code"
					onAction={enter}
				/>
			);
		default:
			return view satisfies never;
	}
}
