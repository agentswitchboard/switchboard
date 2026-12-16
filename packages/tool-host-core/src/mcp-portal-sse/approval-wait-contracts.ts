/**
 * Contracts for the stateless Portal's approval wait (spec R6, program design §5): while an
 * operation is pending a human decision, the Portal keeps the caller's Streamable HTTP response
 * open with `notifications/progress` heartbeats (~15s) and polls the decision with the Vault
 * sealed `poll_capability`, never the caller's JWT, so the wait survives the JWT's 300s expiry.
 * Clock and decision source are injected; nothing here holds state between requests.
 */
export type ApprovalWaitJsonValue =
	| string
	| number
	| boolean
	| null
	| readonly ApprovalWaitJsonValue[]
	| { readonly [key: string]: ApprovalWaitJsonValue };
export type ApprovalWaitJsonObject = { readonly [key: string]: ApprovalWaitJsonValue };

/** Injected time source. `sleepUntil` resolves at `targetMs`, or early with `aborted`. */
export interface ApprovalWaitClock {
	nowMs(): number;
	sleepUntil(targetMs: number, signal: AbortSignal): Promise<'elapsed' | 'aborted'>;
}

/** Central's `McpNotDispatchedReason`: why a pending operation closed without ever arming. */
export type ApprovalNotDispatchedReason = 'declined' | 'withdrawn' | 'expired' | 'superseded';

/** One answer from `pollDecision`, as relayed by the private Vault from Central. */
export type ApprovalPollDecision =
	| { readonly decision: 'pending' }
	| { readonly decision: 'completed'; readonly result: ApprovalWaitJsonObject }
	| { readonly decision: 'not_dispatched'; readonly reason: ApprovalNotDispatchedReason }
	| { readonly decision: 'ambiguous'; readonly reason: string }
	/** The capability, membership, session or bot no longer authorizes this wait. */
	| { readonly decision: 'refused'; readonly reason: string };

export type ApprovalFinalDecision = Exclude<ApprovalPollDecision, { decision: 'pending' }>;

export interface PollDecisionRequest {
	readonly operationId: string;
	/** The opaque Vault-sealed capability; the only credential a poll carries. */
	readonly pollCapability: string;
	readonly signal: AbortSignal;
}

export type PollDecisionPort = (request: PollDecisionRequest) => Promise<ApprovalPollDecision>;

export const approvalWaitHeartbeatIntervalMs = 15_000;
export const approvalWaitPollIntervalMs = 3_000;
export const approvalWaitMaxPollIntervalMs = 30_000;

export interface PollPendingOperationProps {
	readonly operationId: string;
	readonly pollCapability: string;
	readonly pollDecision: PollDecisionPort;
	readonly clock: ApprovalWaitClock;
	readonly signal: AbortSignal;
	/** When the wait gives up (the poll capability's expiry). */
	readonly waitDeadlineMs: number;
	readonly heartbeatIntervalMs?: number;
	readonly pollIntervalMs?: number;
	readonly maxPollIntervalMs?: number;
}

export type ApprovalWaitEvent =
	| { readonly kind: 'heartbeat'; readonly sequence: number; readonly elapsedMs: number }
	| {
			readonly kind: 'decided';
			readonly decision: ApprovalFinalDecision;
			readonly elapsedMs: number;
	  }
	| { readonly kind: 'wait_expired'; readonly elapsedMs: number }
	| { readonly kind: 'aborted' };

/** JSON-RPC error codes the Portal returns when a wait ends without a tool result. */
export const approvalWaitErrorCodes = {
	notDispatched: -32010,
	ambiguous: -32011,
	refused: -32012,
	waitExpired: -32013,
} as const;
