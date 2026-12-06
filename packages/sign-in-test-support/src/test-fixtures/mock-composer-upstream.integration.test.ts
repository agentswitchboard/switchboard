import { afterEach, describe, expect, it } from 'vitest';

import {
	sendViaNodeHttp,
	startMockComposerUpstream,
	type MockComposerUpstream,
} from '#sign-in-test-support/test-fixtures/mock-composer-upstream';

describe('mock-composer-upstream gated-close settlement', () => {
	let upstream: MockComposerUpstream | undefined;

	afterEach(async () => {
		if (upstream !== undefined) {
			await upstream.close();
			upstream = undefined;
		}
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
			// Read the first root NDJSON frame so the server is parked on waitForGate().
			const first = await reader?.read();
			expect(first?.done).toBe(false);

			// Race client cancel/abort against releaseNextGate() — previously hung forever when
			// res.end() set writableEnded=true just before the TCP reset fired res.once('close').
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
		const abortController = new AbortController();
		const waitPromise = upstream.waitForGatedCloseSettlement(abortController.signal);
		abortController.abort(new Error('scenario-aborted'));
		await expect(waitPromise).rejects.toThrow('scenario-aborted');
	});
});
