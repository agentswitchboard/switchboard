import {
	approvalWaitErrorCodes,
	type ApprovalWaitEvent,
	type ApprovalWaitJsonObject,
	type PollPendingOperationProps,
} from '#tool-host-core/mcp-portal-sse/approval-wait-contracts';
import { pollPendingOperation } from '#tool-host-core/mcp-portal-sse/poll-pending-operation';

/**
 * Streamable HTTP body for one pending `tools/call`: `notifications/progress` frames while the
 * human decides, then exactly one JSON-RPC response for the original request id, then close.
 * Cancelling the stream (the client disconnected) aborts the wait, so no further poll is sent.
 */
export const approvalWaitSseHeaders: Readonly<Record<string, string>> = {
	'content-type': 'text/event-stream',
	'cache-control': 'no-cache, no-transform',
};

export interface CreateApprovalWaitSseStreamProps extends Omit<
	PollPendingOperationProps,
	'signal'
> {
	/** The JSON-RPC id of the caller's `tools/call`. */
	readonly requestId: string | number;
	/** The caller's `_meta.progressToken`, or the request id when the caller sent none. */
	readonly progressToken: string | number;
	/** Aborts the wait when the caller's request ends (for example `request.signal`). */
	readonly clientSignal?: AbortSignal;
}

const sseEncoder = new TextEncoder();

function sseMessage(message: ApprovalWaitJsonObject): Uint8Array {
	return sseEncoder.encode(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
}

function progressNotification(
	progressToken: string | number,
	event: { sequence: number; elapsedMs: number },
): ApprovalWaitJsonObject {
	return {
		jsonrpc: '2.0',
		method: 'notifications/progress',
		params: {
			progressToken,
			progress: event.sequence,
			message: `Waiting for approval (${Math.floor(event.elapsedMs / 1000)}s)`,
		},
	};
}

function errorResponse(
	requestId: string | number,
	code: number,
	message: string,
	data: ApprovalWaitJsonObject,
): ApprovalWaitJsonObject {
	return { jsonrpc: '2.0', id: requestId, error: { code, message, data } };
}

/** The single closing JSON-RPC response for a finished wait; `null` when the client is gone. */
export function finalApprovalWaitResponse(
	requestId: string | number,
	operationId: string,
	event: Exclude<ApprovalWaitEvent, { kind: 'heartbeat' }>,
): ApprovalWaitJsonObject | null {
	switch (event.kind) {
		case 'aborted':
			return null;
		case 'wait_expired':
			return errorResponse(requestId, approvalWaitErrorCodes.waitExpired, 'Approval wait expired', {
				operationId,
			});
		case 'decided':
			switch (event.decision.decision) {
				case 'completed':
					return { jsonrpc: '2.0', id: requestId, result: event.decision.result };
				case 'not_dispatched':
					return errorResponse(
						requestId,
						approvalWaitErrorCodes.notDispatched,
						'Tool call was not dispatched',
						{
							operationId,
							reason: event.decision.reason,
						},
					);
				case 'ambiguous':
					return errorResponse(
						requestId,
						approvalWaitErrorCodes.ambiguous,
						'Tool call outcome is ambiguous',
						{
							operationId,
							reason: event.decision.reason,
						},
					);
				case 'refused':
					return errorResponse(requestId, approvalWaitErrorCodes.refused, 'Approval wait refused', {
						operationId,
						reason: event.decision.reason,
					});
				default: {
					const unhandled: never = event.decision;
					throw new Error(`unhandled approval decision ${JSON.stringify(unhandled)}`);
				}
			}
		default: {
			const unhandled: never = event;
			throw new Error(`unhandled approval wait event ${JSON.stringify(unhandled)}`);
		}
	}
}

export function createApprovalWaitSseStream(
	props: CreateApprovalWaitSseStreamProps,
): ReadableStream<Uint8Array> {
	const waitController = new AbortController();
	const abortWait = (): void => {
		waitController.abort();
	};
	if (props.clientSignal?.aborted === true) {
		abortWait();
	}
	props.clientSignal?.addEventListener('abort', abortWait, { once: true });
	const events = pollPendingOperation({ ...props, signal: waitController.signal });
	const finish = (
		controller: ReadableStreamDefaultController<Uint8Array>,
		frame: ApprovalWaitJsonObject | null,
	): void => {
		props.clientSignal?.removeEventListener('abort', abortWait);
		if (frame !== null) {
			controller.enqueue(sseMessage(frame));
		}
		controller.close();
	};
	let cancelled = false;
	return new ReadableStream<Uint8Array>(
		{
			async pull(controller): Promise<void> {
				const step = await events.next();
				if (cancelled) {
					// The consumer cancelled while this step was waiting; nothing more may be written.
					return;
				}
				if (step.done === true) {
					finish(controller, null);
					return;
				}
				const event = step.value;
				if (event.kind === 'heartbeat') {
					controller.enqueue(sseMessage(progressNotification(props.progressToken, event)));
					return;
				}
				finish(controller, finalApprovalWaitResponse(props.requestId, props.operationId, event));
			},
			cancel(): void {
				cancelled = true;
				abortWait();
				props.clientSignal?.removeEventListener('abort', abortWait);
			},
		},
		// Pull only when the client reads: no wait step runs ahead of the consumer.
		{ highWaterMark: 0 },
	);
}
