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
		const aliveController = new AbortController();
		const endAlive = (): void => {
			if (!aliveController.signal.aborted) aliveController.abort();
		};
		request.signal.addEventListener('abort', endAlive, { once: true });
		// Long-lived sentinel subrequest owned by this request: when workerd kills the IoContext on
		// client disconnect (or when the stream finishes and calls `endAlive()`), this TCP socket
		// closes immediately on the test peers server. It is deliberately not `ctx.waitUntil`ed:
		// that would extend the IoContext and keep the disconnected wait alive.
		void bindings.TEST_CLOCK.fetch('https://clock.invalid/wait-alive', {
			method: 'POST',
			signal: aliveController.signal,
		}).catch(() => undefined);
		const interval = Number(bindings.WAIT_INTERVAL_MS);
		const now = await bindings.TEST_CLOCK.fetch('https://clock.invalid/now');
		const startMs = sleepAnswerSchema.parse(await now.json()).nowMs;
		const response = await createMcpPortalWorkerIngress(bindings, {
			clock: controlledClock(bindings.TEST_CLOCK, startMs),
			heartbeatIntervalMs: interval,
			pollIntervalMs: interval,
		}).handle(request);
		if (response.body === null) {
			endAlive();
			return response;
		}
		// Pass-through body that ends the sentinel when the caller's stream ends, however workerd
		// ends it (a done read, a read error or a cancel).
		const reader = response.body.getReader();
		// The inner stream closes when the Portal finishes the response, even if the caller never
		// reads to the end; the sentinel must not outlive it.
		void reader.closed.then(endAlive, endAlive);
		const observedBody = new ReadableStream<Uint8Array>({
			async pull(controller) {
				try {
					const chunk = await reader.read();
					if (chunk.done) {
						endAlive();
						controller.close();
					} else controller.enqueue(chunk.value);
				} catch (error) {
					endAlive();
					controller.error(error);
				}
			},
			async cancel(reason) {
				endAlive();
				return await reader.cancel(reason);
			},
		});
		return new Response(observedBody, {
			status: response.status,
			statusText: response.statusText,
			headers: response.headers,
		});
	},
};
