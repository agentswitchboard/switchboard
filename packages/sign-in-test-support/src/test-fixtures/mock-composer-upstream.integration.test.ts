import { EventEmitter } from 'node:events';

import { afterEach, describe, expect, it } from 'vitest';

import {
	bindGatedCloseSettlement,
	sendViaNodeHttp,
	startMockComposerUpstream,
	type GatedCloseResponseLike,
	type MockComposerUpstream,
} from '#sign-in-test-support/test-fixtures/mock-composer-upstream';

interface ControlledGatedResponse extends GatedCloseResponseLike {
	writableEnded: boolean;
	writableFinished: boolean;
	destroyed: boolean;
	endCalls: number;
	emitClose: () => void;
	flushEndCallback: () => void;
}

function createControlledGatedResponse(): ControlledGatedResponse {
	const emitter = new EventEmitter();
	let pendingEndCallback: (() => void) | undefined;
	const target: ControlledGatedResponse = {
		writableEnded: false,
		writableFinished: false,
		destroyed: false,
		endCalls: 0,
		once(event: 'close' | 'error', listener: () => void): void {
			emitter.once(event, listener);
		},
		end(_chunk: string, callback: () => void): void {
			target.endCalls += 1;
			target.writableEnded = true;
			pendingEndCallback = callback;
		},
		emitClose(): void {
			emitter.emit('close');
		},
		flushEndCallback(): void {
			target.writableFinished = true;
			const callback = pendingEndCallback;
			pendingEndCallback = undefined;
			callback?.();
		},
	};
	return target;
}

describe('mock-composer-upstream gated-close settlement', () => {
	let upstream: MockComposerUpstream | undefined;

	afterEach(async () => {
		if (upstream !== undefined) {
			await upstream.close();
			upstream = undefined;
		}
	});

	it('settles as client-closed when res.end() is called and close fires before writableFinished', async () => {
		const response = createControlledGatedResponse();
		let releaseGate: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			releaseGate = resolve;
		});
		const settlement = bindGatedCloseSettlement(response, gate, '{"type":"done"}\n');

		releaseGate?.();
		await Promise.resolve();
		expect(response.endCalls).toBe(1);
		expect(response.writableEnded).toBe(true);
		expect(response.writableFinished).toBe(false);

		// Simulate TCP reset after res.end() synchronously marked writableEnded=true,
		// before the write flushed (end callback never runs, writableFinished stays false).
		response.emitClose();
		await expect(settlement.promise).resolves.toBe('client-closed');
	});

	it('isolates settlement per response so an older response close cannot settle a newer response', async () => {
		const responseA = createControlledGatedResponse();
		const responseB = createControlledGatedResponse();
		const gateA = new Promise<void>(() => undefined);
		let releaseGateB: (() => void) | undefined;
		const gateB = new Promise<void>((resolve) => {
			releaseGateB = resolve;
		});

		const settlementA = bindGatedCloseSettlement(responseA, gateA, '{"type":"done"}\n');
		const settlementB = bindGatedCloseSettlement(responseB, gateB, '{"type":"done"}\n');

		let bSettled = false;
		void settlementB.promise.then(() => {
			bSettled = true;
		});

		responseA.emitClose();
		await expect(settlementA.promise).resolves.toBe('client-closed');
		await Promise.resolve();
		expect(bSettled).toBe(false);

		releaseGateB?.();
		await Promise.resolve();
		responseB.flushEndCallback();
		await expect(settlementB.promise).resolves.toBe('late-written');
	});

	it('settles as late-written when the gated response completes normally over TCP', async () => {
		upstream = await startMockComposerUpstream();
		const response = await sendViaNodeHttp(
			new Request(upstream.url, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ prompt: 'open gated close drawer' }),
			}),
		);
		const reader = response.body?.getReader();
		expect(reader).toBeDefined();
		const first = await reader?.read();
		expect(first?.done).toBe(false);

		upstream.releaseNextGate();
		while (reader !== undefined) {
			const next = await reader.read();
			if (next.done) break;
		}

		await expect(upstream.waitForGatedCloseSettlement()).resolves.toBe('late-written');
	});

	it('settles cleanly when client aborts concurrently with releaseNextGate across rapid iterations', async () => {
		upstream = await startMockComposerUpstream();
		for (let iteration = 0; iteration < 20; iteration += 1) {
			const abortController = new AbortController();
			const response = await sendViaNodeHttp(
				new Request(upstream.url, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ prompt: 'open gated close drawer' }),
					signal: abortController.signal,
				}),
			);
			const reader = response.body?.getReader();
			expect(reader).toBeDefined();
			const first = await reader?.read();
			expect(first?.done).toBe(false);

			const cancelPromise = reader?.cancel() ?? Promise.resolve();
			abortController.abort();
			upstream.releaseNextGate();
			await cancelPromise;

			const outcome = await upstream.waitForGatedCloseSettlement();
			expect(['client-closed', 'late-written']).toContain(outcome);
		}
	});

	it('rejects waitForGatedCloseSettlement immediately when the caller AbortSignal aborts', async () => {
		upstream = await startMockComposerUpstream();
		const preAborted = new AbortController();
		preAborted.abort(new Error('already-aborted'));
		await expect(upstream.waitForGatedCloseSettlement(preAborted.signal)).rejects.toThrow(
			'already-aborted',
		);

		const abortController = new AbortController();
		const waitPromise = upstream.waitForGatedCloseSettlement(abortController.signal);
		abortController.abort(new Error('scenario-aborted'));
		await expect(waitPromise).rejects.toThrow('scenario-aborted');
	});
});
