import type { ApprovalWaitClock } from '#tool-host-core/mcp-portal-sse/approval-wait-contracts';

/**
 * The production approval-wait clock for hosts: wall time and a cancellable timer. Tests inject
 * their own `ApprovalWaitClock` instead, so no test waits on real time.
 */
export function createRealTimeApprovalClock(): ApprovalWaitClock {
	return {
		nowMs: () => Date.now(),
		sleepUntil: async (targetMs, signal) =>
			await new Promise((resolve) => {
				if (signal.aborted) {
					resolve('aborted');
					return;
				}
				const onAbort = (): void => {
					clearTimeout(timer);
					resolve('aborted');
				};
				const timer = setTimeout(
					() => {
						signal.removeEventListener('abort', onAbort);
						resolve('elapsed');
					},
					Math.max(0, targetMs - Date.now()),
				);
				signal.addEventListener('abort', onAbort, { once: true });
			}),
	};
}
