import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { unstable_dev, type Unstable_DevWorker } from 'wrangler';

import { startWorkerdSocketGuard } from '#worker-host/test-fixtures/workerd-socket-guard';

let worker: Unstable_DevWorker;
let guard: ReturnType<typeof startWorkerdSocketGuard>;
let stateDirectory: string;
async function control(input: Readonly<Record<string, unknown>>): Promise<unknown> {
	const response = await worker.fetch('/', { method: 'POST', body: JSON.stringify(input) });
	expect(response.status).toBe(200);
	return response.json();
}
describe('organization authorization in local workerd', () => {
	it('chunks the 129-key expiry reuse delete on real Durable Object storage', async () => {
		const organizationId = 'reuse-129';
		await control({ kind: 'clock', organizationId, nowMs: 1000 });
		await Promise.all(
			Array.from({ length: 65 }, async (_, index) => {
				expect(
					await control({
						kind: 'consume',
						organizationId,
						tokenId: `token-${String(index).padStart(2, '0')}`,
						expiresAtMs: index === 64 ? 2001 : 2000,
					}),
				).toEqual({ ok: true });
			}),
		);
		expect(await control({ kind: 'stats', organizationId })).toMatchObject({
			nowMs: 1000,
			tokenCount: 65,
			expiryCount: 65,
			meta: { count: 65 },
		});
		await control({ kind: 'clock', organizationId, nowMs: 3000 });
		expect(
			await control({ kind: 'consume', organizationId, tokenId: 'token-64', expiresAtMs: 4000 }),
		).toEqual({ ok: true });
		expect(await control({ kind: 'stats', organizationId })).toEqual({
			nowMs: 3000,
			tokenCount: 1,
			expiryCount: 1,
			meta: { count: 1, totalBytes: 15 },
			deleteBatchSizes: [128, 1],
		});
	});

	it('chunks the 140-key lowered-cap reclaim across multiple expiry batches on real workerd', async () => {
		const organizationId = 'reclaim-140';
		await control({ kind: 'clock', organizationId, nowMs: 1000 });
		await Promise.all(
			Array.from({ length: 70 }, async (_, index) => {
				expect(
					await control({
						kind: 'consume',
						organizationId,
						tokenId: `seed-${index}`,
						expiresAtMs: 2000,
					}),
				).toEqual({ ok: true });
			}),
		);
		expect(await control({ kind: 'stats', organizationId })).toMatchObject({
			nowMs: 1000,
			tokenCount: 70,
			expiryCount: 70,
			meta: { count: 70 },
		});
		await control({ kind: 'clock', organizationId, nowMs: 3000 });
		await control({ kind: 'limits', organizationId, cap: 12, pruneBatchLimit: 64 });
		expect(
			await control({ kind: 'consume', organizationId, tokenId: 'fresh', expiresAtMs: 4000 }),
		).toEqual({ ok: true });
		expect(await control({ kind: 'stats', organizationId })).toEqual({
			nowMs: 3000,
			tokenCount: 1,
			expiryCount: 1,
			meta: { count: 1, totalBytes: 12 },
			deleteBatchSizes: [128, 12],
		});
	});
	beforeAll(async () => {
		guard = startWorkerdSocketGuard();
		stateDirectory = await mkdtemp(path.join(tmpdir(), '2026-10-s6-object-'));
		// Isolate Wrangler service discovery from other tests and local dev sessions.
		process.env.WRANGLER_REGISTRY_PATH = path.join(stateDirectory, 'registry');
		process.env.WRANGLER_LOG_PATH = path.join(stateDirectory, 'wrangler.log');
		process.env.WRANGLER_SEND_METRICS = 'false';
		worker = await unstable_dev(
			'packages/tool-host-cloudflare/src/test-fixtures/object-proof-entrypoint.ts',
			{
				config: 'packages/tool-host-cloudflare/wrangler.example.jsonc',
				local: true,
				persist: true,
				persistTo: stateDirectory,
				logLevel: 'error',
				experimental: { disableExperimentalWarning: true },
			},
		);
	});
	afterAll(async () => {
		try {
			await guard?.stop();
		} finally {
			await worker?.stop();
		}
		if (stateDirectory) await rm(stateDirectory, { recursive: true, force: true });
	});
	it('reads current admission and keeps identical agent IDs apart by organization', async () => {
		const sameAgent = { agentId: 'same-agent' };
		expect(await control({ kind: 'listed', organizationId: 'one', ...sameAgent })).toEqual({
			listed: false,
		});
		await control({ kind: 'admission', organizationId: 'one', ...sameAgent, state: 'listed' });
		expect(await control({ kind: 'listed', organizationId: 'one', ...sameAgent })).toEqual({
			listed: true,
		});
		expect(await control({ kind: 'listed', organizationId: 'two', ...sameAgent })).toEqual({
			listed: false,
		});
		await control({ kind: 'admission', organizationId: 'one', ...sameAgent, state: 'removed' });
		expect(await control({ kind: 'listed', organizationId: 'one', ...sameAgent })).toEqual({
			listed: false,
		});
	});
	it('atomically records one first-use answer under concurrent requests', async () => {
		const input = {
			kind: 'consume',
			organizationId: 'one',
			tokenId: 'race',
			expiresAtMs: Date.now() + 60_000,
		};
		const answers = await Promise.all(Array.from({ length: 12 }, async () => control(input)));
		expect(answers.filter((answer) => JSON.stringify(answer) === '{"ok":true}')).toHaveLength(1);
		expect(
			answers.filter((answer) => JSON.stringify(answer) === '{"ok":false,"reason":"replayed"}'),
		).toHaveLength(11);
		expect(await control({ ...input, organizationId: 'two' })).toEqual({ ok: true });
	});
	it('prunes expired use records when recording another use', async () => {
		const input = {
			kind: 'consume',
			organizationId: 'expiry',
			tokenId: 'expired',
			expiresAtMs: Date.now() - 1,
		};
		expect(await control(input)).toEqual({ ok: true });
		expect(await control({ ...input, tokenId: 'fresh', expiresAtMs: Date.now() + 60_000 })).toEqual(
			{ ok: true },
		);
		expect(await control({ ...input, expiresAtMs: Date.now() + 60_000 })).toEqual({ ok: true });
	});
});
