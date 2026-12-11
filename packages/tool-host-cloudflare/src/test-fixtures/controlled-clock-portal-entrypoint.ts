import type { ApprovalWaitClock, VaultDispatchPort } from '@agent-collaboration/tool-host-core';
import { z } from 'zod';

import { createMcpPortalWorkerIngress } from '#worker-host/mcp-portal-worker/mcp-portal-worker-composition';

/**
 * Test-only Portal Worker: the production composition (`createMcpPortalWorkerIngress`) with
 * one substitution, the approval-wait clock. Its sleeps are long-polls to the test's clock
 * service, which answers only when the test advances time, so a 360s wait runs without real
 * time while the stream stays on the real workerd HTTP path. Never deployed.
 */
interface ControlledClockPortalBindings {
	readonly VAULT_DISPATCH: VaultDispatchPort;
	readonly TEST_CLOCK: Fetcher;
	readonly WAIT_INTERVAL_MS: string;
}

const sleepAnswerSchema = z.object({ nowMs: z.number() });

function controlledClock(service: Fetcher, startMs: number): ApprovalWaitClock {
	let currentMs = startMs;
	return {
		nowMs: () => currentMs,
		sleepUntil: async (targetMs, signal) => {
			if (signal.aborted) return 'aborted';
			const aborted = new Promise<'aborted'>((resolve) => {
				signal.addEventListener('abort', () => resolve('aborted'), { once: true });
			});
			const slept = service
				.fetch('https://clock.invalid/sleep', {
					method: 'POST',
					body: JSON.stringify({ targetMs }),
					signal,
				})
				.then(async (response): Promise<'elapsed'> => {
					currentMs = Math.max(currentMs, sleepAnswerSchema.parse(await response.json()).nowMs);
					return 'elapsed';
				})
				.catch((): 'aborted' => 'aborted');
			return await Promise.race([aborted, slept]);
		},
	};
}

export default {
	async fetch(request: Request, bindings: ControlledClockPortalBindings): Promise<Response> {
		const interval = Number(bindings.WAIT_INTERVAL_MS);
		const now = await bindings.TEST_CLOCK.fetch('https://clock.invalid/now');
		const startMs = sleepAnswerSchema.parse(await now.json()).nowMs;
		return await createMcpPortalWorkerIngress(bindings, {
			clock: controlledClock(bindings.TEST_CLOCK, startMs),
			heartbeatIntervalMs: interval,
			pollIntervalMs: interval,
		}).handle(request);
	},
};
