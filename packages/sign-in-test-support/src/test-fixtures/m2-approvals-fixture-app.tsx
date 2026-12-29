import {
	isTerminalApprovalStatus,
	M2ApprovalsInboxView,
	type ApprovalRequestRecord,
	type M2DecideCallRequest,
} from '@agent-collaboration/switchboard-auth-ui';
import { SwitchboardShell } from '@agent-collaboration/switchboard-ui';
import * as React from 'react';
import { createRoot } from 'react-dom/client';

const INITIAL_REQUESTS: readonly ApprovalRequestRecord[] = [
	{
		kind: 'providerApproval',
		requestId: 'apr-m2-fix-1',
		workspaceId: 'ws-staging',
		workspace: 'staging',
		originKind: 'machine_session',
		machineId: 'mac-studio-01',
		expiresLabel: 'Expires in 45m',
		status: 'waiting',
		offer: {
			title: 'Run staging preview build',
			description: 'Claude Code wants to run the workspace build script.',
			subject: 'pnpm --filter @agent-collaboration/switchboard-ui build',
			options: [
				{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } },
				{
					id: 2,
					label: 'Always allow builds',
					effect: 'allow',
					lasts: { kind: 'keptUntilChanged', kept: 'agentRulesFile' },
				},
				{
					id: 3,
					label: 'Allow (adapter scope)',
					effect: 'allow',
					lasts: { kind: 'notVerified' },
				},
				{ id: 4, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
			],
		},
	},
	{
		kind: 'providerQuestion',
		requestId: 'qst-m2-fix-2',
		workspaceId: 'ws-staging',
		workspace: 'staging',
		originKind: 'switchboard_bot',
		machineId: null,
		expiresLabel: 'Expires in 25m',
		status: 'waiting',
		offer: {
			prompt: 'Confirm staging verification parameters before proceeding',
			fields: [
				{
					kind: 'text',
					fieldId: 1,
					label: 'Release note',
					description: 'Recorded on the staging verification log.',
					required: true,
				},
				{
					kind: 'boolean',
					fieldId: 2,
					label: 'Notify channel',
					description: 'Posts a summary once verification completes.',
					required: true,
				},
				{
					kind: 'singleChoice',
					fieldId: 3,
					label: 'Target lane',
					description: 'Choose which staging lane runs first.',
					required: true,
					options: [
						{ optionId: 1, label: 'Canary' },
						{ optionId: 2, label: 'Full' },
					],
				},
			],
		},
	},
	{
		kind: 'providerApproval',
		requestId: 'apr-m2-fix-3',
		workspaceId: 'ws-staging',
		workspace: 'staging',
		originKind: 'machine_session',
		machineId: 'mac-studio-01',
		expiresLabel: 'Expires in 15m',
		status: 'waiting',
		offer: {
			title: 'Start a review session',
			subject: 'workspace:staging / review-session',
			options: [
				{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } },
				{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
			],
		},
	},
	{
		kind: 'providerApproval',
		requestId: 'apr-m2-fix-4',
		workspaceId: 'ws-prod',
		workspace: 'production-ops',
		originKind: 'machine_session',
		machineId: 'mbp-m4-work',
		expiresLabel: 'Expired 10m ago',
		status: 'expired',
		offer: {
			title: 'Restart staging preview worker',
			description: 'Expired request locked in terminal state.',
			subject: 'wrangler deploy --env staging',
			options: [
				{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } },
				{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
			],
		},
	},
];

function nextStatusForDecision(request: M2DecideCallRequest): 'decided' | 'declined' | 'aborted' {
	const { answer } = request;
	switch (answer.kind) {
		case 'providerApproval':
		case 'providerToolRequest':
			return answer.effect === 'allow'
				? 'decided'
				: answer.effect === 'abort'
					? 'aborted'
					: 'declined';
		case 'providerQuestion':
			return answer.decision === 'submit'
				? 'decided'
				: answer.decision === 'abort'
					? 'aborted'
					: 'declined';
		default:
			return answer satisfies never;
	}
}

function FixtureApp(): React.ReactElement {
	const [requests, setRequests] =
		React.useState<readonly ApprovalRequestRecord[]>(INITIAL_REQUESTS);
	const opCounter = React.useRef(0);
	const pendingCount = requests.filter((item) => !isTerminalApprovalStatus(item.status)).length;

	const handleDecide = (payload: M2DecideCallRequest): void => {
		const nextStatus = nextStatusForDecision(payload);
		setRequests((prev) =>
			prev.map((record) => {
				if (record.requestId !== payload.requestId) return record;
				if (record.kind === 'providerApproval' && payload.answer.kind === 'providerApproval') {
					return { ...record, status: nextStatus, chosenOptionId: payload.answer.optionId };
				}
				return { ...record, status: nextStatus };
			}),
		);
		void fetch('/api/fixture-decide', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload),
		});
	};

	return (
		<SwitchboardShell
			organizationName="staging"
			activeRoute="approvals"
			pendingApprovalCount={pendingCount}
			account={{ name: 'Operator', email: 'operator@example.invalid', roleLabel: 'Owner' }}
			onSelectRoute={(): void => undefined}
			onSignOut={(): void => undefined}
		>
			<M2ApprovalsInboxView
				organizationId="org-staging-fixture"
				organizationName="staging"
				requests={requests}
				nextOperationId={(): string => {
					opCounter.current += 1;
					return `op-fixture-${String(opCounter.current)}`;
				}}
				onDecide={handleDecide}
			/>
		</SwitchboardShell>
	);
}

const rootElement = document.getElementById('switchboard-root');
if (rootElement !== null) {
	createRoot(rootElement).render(<FixtureApp />);
}
