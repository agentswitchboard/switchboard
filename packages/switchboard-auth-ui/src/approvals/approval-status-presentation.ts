import type { StatusBadgeTone } from '@agent-collaboration/switchboard-ui';
import {
	CheckCircle2Icon,
	CheckIcon,
	ClockIcon,
	KeyRoundIcon,
	XCircleIcon,
	XIcon,
	type LucideIcon,
} from 'lucide-react';

import type { ApprovalRequestRecord, ApprovalRequestStatus, OptionEffect } from './approval-schema';
import type { PortalApprovalCardRecord } from './portal-approval-schema';
import type {
	SessionActionApprovalCardRecord,
	SessionActionApprovalDecision,
} from './session-action-approval-schema';
import type {
	SessionJoinApprovalRecord,
	SessionJoinApprovalStatus,
} from './session-join-approval-schema';

/** What a request of a kind this page does not know shows in place of its content. */
export const unknownApprovalWords = 'This page is too old to show this request';

type SessionActionApprovalStatus = SessionActionApprovalCardRecord['status'];
export type SessionActionStepUpMode = 'immediate' | 'armed-confirm' | 'armed-passkey';
export interface StatusPresentation {
	readonly label: string;
	readonly variant: StatusBadgeTone;
	readonly Icon: LucideIcon;
	readonly outcomeTone: 'positive' | 'destructive' | 'neutral';
	readonly expired?: boolean;
}

const waiting = {
	label: 'Waiting',
	variant: 'warning',
	Icon: ClockIcon,
	outcomeTone: 'neutral',
} as const;
const approved = {
	label: 'Approved',
	variant: 'positive',
	Icon: CheckCircle2Icon,
	outcomeTone: 'positive',
} as const;
const declined = {
	label: 'Declined',
	variant: 'destructive',
	Icon: XCircleIcon,
	outcomeTone: 'destructive',
} as const;
const expired = {
	label: 'Expired',
	variant: 'neutral',
	Icon: ClockIcon,
	outcomeTone: 'neutral',
	expired: true,
} as const;
const cancelled = {
	label: 'Cancelled',
	variant: 'neutral',
	Icon: XCircleIcon,
	outcomeTone: 'neutral',
} as const;
const decided = { ...approved, label: 'Decided' } as const;
/** A request of an unknown kind ended; how is not known, so nothing is claimed about it. */
const ended = { ...cancelled, label: 'Ended', Icon: ClockIcon } as const;

export const APPROVAL_REQUEST_STATUS_PRESENTATION = {
	waiting,
	decided,
	declined,
	expired,
	cancelled,
	denied: { ...declined, label: 'Denied' },
	aborted: { ...declined, label: 'Aborted' },
	timedOut: { ...waiting, label: 'Timed out', variant: 'neutral' },
} as const satisfies Readonly<Record<ApprovalRequestStatus, StatusPresentation>>;

export const SESSION_JOIN_STATUS_PRESENTATION = {
	waiting,
	approved,
	declined,
	expired,
	cancelled,
	decided: { ...decided, variant: 'neutral', Icon: ClockIcon },
} as const satisfies Readonly<Record<SessionJoinApprovalStatus, StatusPresentation>>;

/** How a session approval or a portal approval stands: Central's durable approvals share its states. */
export const SESSION_ACTION_STATUS_PRESENTATION = {
	waiting,
	approved,
	declined,
	expired,
	withdrawn: { ...cancelled, label: 'Withdrawn' },
	superseded: { ...waiting, label: 'Superseded', variant: 'neutral' },
} as const satisfies Readonly<Record<SessionActionApprovalStatus, StatusPresentation>>;

interface ArmedPresentation {
	readonly approveArmedLabel: string;
	readonly declineArmedLabel: string;
	readonly ArmedIcon: LucideIcon;
	readonly DeclineIcon: LucideIcon;
	readonly caption: Readonly<Record<SessionActionApprovalDecision, string>>;
}
export const SESSION_ACTION_ARMED_STEP_UP_PRESENTATION = {
	'armed-confirm': {
		approveArmedLabel: 'Confirm',
		declineArmedLabel: 'Confirm decline',
		ArmedIcon: CheckIcon,
		DeclineIcon: XIcon,
		caption: { approve: 'Confirm to finish.', decline: 'Confirm decline to finish.' },
	},
	'armed-passkey': {
		approveArmedLabel: 'Confirm with passkey',
		declineArmedLabel: 'Decline with passkey',
		ArmedIcon: KeyRoundIcon,
		DeclineIcon: KeyRoundIcon,
		caption: {
			approve: 'Confirm with your passkey to finish.',
			decline: 'Decline with your passkey to finish.',
		},
	},
} satisfies Readonly<Record<Exclude<SessionActionStepUpMode, 'immediate'>, ArmedPresentation>>;

const optionOutcomes = {
	allow: { ...approved, label: 'Allowed' },
	decline: declined,
	abort: APPROVAL_REQUEST_STATUS_PRESENTATION.aborted,
} as const satisfies Readonly<Record<OptionEffect, StatusPresentation>>;

export const autoApproved = { ...approved, label: 'Auto-approved by pass' } as const;
type RequestPresentation =
	| typeof autoApproved
	| (typeof APPROVAL_REQUEST_STATUS_PRESENTATION)[ApprovalRequestStatus]
	| (typeof optionOutcomes)[OptionEffect]
	| typeof ended
	| (Omit<typeof approved, 'label'> & { readonly label: 'Answered' });
export function requestPresentation(request: ApprovalRequestRecord): RequestPresentation {
	if (request.kind === 'unknownApproval' && request.status !== 'waiting') return ended;
	if (request.status !== 'decided') return APPROVAL_REQUEST_STATUS_PRESENTATION[request.status];
	if (request.kind === 'providerQuestion')
		return request.answerWithheld ? decided : ({ ...approved, label: 'Answered' } as const);
	if (request.kind === 'unknownApproval') return ended;
	if (request.decidedByLease) return autoApproved;
	const option = request.offer.options.find(({ id }) => id === request.chosenOptionId);
	return option === undefined ? decided : optionOutcomes[option.effect];
}

type ApprovalRecord =
	| ApprovalRequestRecord
	| SessionActionApprovalCardRecord
	| PortalApprovalCardRecord
	| SessionJoinApprovalRecord
	| { readonly status: 'waiting' | 'approved' | 'denied' };
export type OutcomeLabel =
	| ReturnType<typeof requestPresentation>['label']
	| (typeof SESSION_ACTION_STATUS_PRESENTATION)[SessionActionApprovalStatus]['label'];

export function approvalOutcomeLabel(request: ApprovalRecord): OutcomeLabel {
	if (
		'kind' in request &&
		request.kind !== 'sessionAction' &&
		request.kind !== 'portalToolApproval'
	)
		return requestPresentation(request).label;
	if (request.status === 'denied') return APPROVAL_REQUEST_STATUS_PRESENTATION.denied.label;
	if (request.status === 'cancelled' || request.status === 'decided')
		return SESSION_JOIN_STATUS_PRESENTATION[request.status].label;
	return SESSION_ACTION_STATUS_PRESENTATION[request.status].label;
}
