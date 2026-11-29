import { expect } from 'vitest';

import type { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';

type Harness = Awaited<ReturnType<typeof startLocalAuthHarness>>;

/**
 * D7 proof control on either proof host: while a barrier prefix is set, each proof drain, guard
 * run or person-link mint holds its setup send (a renewal, or a recovery's fresh setup) at the
 * `hold` barrier `<prefix>:<organizationId>` and fires its own request-local deadline only once
 * released.
 */
export async function setRenewalDeadlineBarrier(
	harness: Harness,
	barrierPrefix: string | null,
): Promise<void> {
	const response = await harness.auth('/__auth-proof/renewal-deadline', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ barrierPrefix }),
	});
	expect(response.status).toBe(200);
}

export async function armRenewalDeadline(
	harness: Harness,
	prefix: string,
	organizationId: string,
): Promise<void> {
	const response = await harness.auth(`/__auth-proof/hold/arm?key=${prefix}:${organizationId}`, {
		method: 'POST',
	});
	expect(response.status).toBe(200);
}

/**
 * Waits until central holds the `count`th renewal send unanswered and the request waits at that
 * organization's barrier, then releases it: only now does that request's deadline fire.
 */
export async function fireDeadlineAfterCentralHolds(
	harness: Harness,
	prefix: string,
	count: number,
): Promise<string> {
	await harness.centralProvisioning.waitForHeld(count);
	const organizationId = harness.centralProvisioning.sends.at(-1)?.organizationId ?? '';
	const key = `${prefix}:${organizationId}`;
	expect((await harness.auth(`/__auth-proof/hold/entered?key=${key}`)).status).toBe(200);
	expect(
		(await harness.auth(`/__auth-proof/hold/release?key=${key}`, { method: 'POST' })).status,
	).toBe(200);
	return organizationId;
}

/**
 * Waits until the request is waiting at `<prefix>:<organizationId>`, then releases it: only now
 * does that request's deadline fire. The caller has already seen central hold its send.
 */
export async function releaseDeadlineBarrier(
	harness: Harness,
	prefix: string,
	organizationId: string,
): Promise<void> {
	const key = `${prefix}:${organizationId}`;
	expect((await harness.auth(`/__auth-proof/hold/entered?key=${key}`)).status).toBe(200);
	expect(
		(await harness.auth(`/__auth-proof/hold/release?key=${key}`, { method: 'POST' })).status,
	).toBe(200);
}
