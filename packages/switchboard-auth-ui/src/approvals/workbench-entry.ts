import { lazyChunk } from '@agent-collaboration/switchboard-ui';
export {
	ApprovalsWorkbenchPanel,
	type ApprovalWorkbenchLocation,
	type ApprovalsWorkbenchPanelProps,
	type PortalArgumentsReader,
} from './approvals-workbench-panel';
export {
	composerApprovalSummaryItems,
	type ApprovalTypeFilter,
	type ApprovalWorkbenchItem,
	type ApprovalsViewMode,
} from './approvals-workbench-model';
export {
	ApprovalsWorkbenchStatus,
	LoadMoreSessionApprovals,
	RefreshApprovals,
	TimedPassesButton,
} from './approvals-workbench-controls';
export { buildDeviceCodeHref } from './device-code-href';
export { isRawUuid } from './approval-identifier';
export {
	encodeQuestionAnswer,
	QUESTION_ANSWER_MAX_BYTES,
	questionAnswerExcessBytes,
	type AnsweredQuestion,
} from './question-answer';
export {
	type M2DecideCallRequest,
	type ApprovalRequestRecord,
	type ApprovalRequestStatus,
	type M2DecideAnswer,
	type OfferedOption,
	type QuestionField,
} from './approval-schema';
export type {
	PortalApprovalCardRecord,
	PortalApprovalDecision,
	PortalArgumentsState,
} from './portal-approval-schema';
export type { PendingMachineLoginRow } from './device-approval-cards';

export {
	approvalLeaseDurationPresetSchema,
	type ApprovalLeaseDurationPreset,
	type ApprovalLeaseTarget,
	type ApprovalLeaseEndedReason,
	type ApprovalLeaseState,
	type ApprovalLeaseRecord,
	type DecidedByLease,
} from './approval-schema';

export type { TimedApprovalPassesDrawerProps } from './timed-passes/timed-approval-passes-drawer';
// The queue imports this entry eagerly. Keep the drawer and its controls off that path.
export const TimedApprovalPassesDrawer = lazyChunk(async () => ({
	default: (await import('./timed-passes/timed-approval-passes-drawer')).TimedApprovalPassesDrawer,
}));
