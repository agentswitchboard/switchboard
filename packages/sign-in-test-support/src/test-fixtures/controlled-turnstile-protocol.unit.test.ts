import { Request as WorkerRequest } from 'miniflare';
import { expect, it } from 'vitest';

import { createControlledTurnstileProtocol } from '#sign-in-test-support/test-fixtures/controlled-turnstile-protocol';
import { turnstileTestSecret } from '#sign-in-test-support/test-fixtures/turnstile-test-keys';

function makeSiteVerifyRequest(token: string): WorkerRequest {
	return new WorkerRequest('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ secret: turnstileTestSecret, response: token }),
	});
}

it('snapshots and restores Turnstile token counter, tokens, spent set, request history, and response mode', async (): Promise<void> => {
	const turnstile = createControlledTurnstileProtocol();
	const baselineSpent = turnstile.issueToken({
		action: 'sign_in_social',
		hostname: 'auth.example.invalid',
		verdict: 'accepted',
	});
	const baselineUnspent = turnstile.issueToken({
		action: 'sign_in_social',
		hostname: 'auth.example.invalid',
		verdict: 'accepted',
	});
	const initialVerify = await turnstile.fetch(makeSiteVerifyRequest(baselineSpent));
	expect(await initialVerify.json()).toMatchObject({ success: true });
	expect(turnstile.requests()).toHaveLength(1);

	const snapshot = turnstile.snapshotState();

	// Mutate every surface after snapshot: issue extra token, spend baselineUnspent, arm a hold, and fail responses.
	const leakedToken = turnstile.issueToken({
		action: 'sign_in_social',
		hostname: 'auth.example.invalid',
		verdict: 'accepted',
	});
	const spendAfterSnapshot = await turnstile.fetch(makeSiteVerifyRequest(baselineUnspent));
	expect(await spendAfterSnapshot.json()).toMatchObject({ success: true });
	turnstile.failResponses();
	const failedResponse = await turnstile.fetch(makeSiteVerifyRequest(leakedToken));
	expect(failedResponse.status).toBe(503);
	expect(turnstile.requests()).toHaveLength(3);

	// Restore baseline snapshot.
	turnstile.restoreState(snapshot);
	expect(turnstile.requests()).toHaveLength(1);

	// Leaked post-snapshot token must now be unknown and refused (with normal 200 JSON error-codes, not 503).
	const leakedVerify = await turnstile.fetch(makeSiteVerifyRequest(leakedToken));
	expect(leakedVerify.status).toBe(200);
	expect(await leakedVerify.json()).toEqual({
		success: false,
		'error-codes': ['invalid-input-response'],
	});

	// Baseline unspent token must be usable again after restore; baseline spent token remains spent.
	const restoredUnspentVerify = await turnstile.fetch(makeSiteVerifyRequest(baselineUnspent));
	expect(await restoredUnspentVerify.json()).toMatchObject({ success: true });
	const restoredSpentVerify = await turnstile.fetch(makeSiteVerifyRequest(baselineSpent));
	expect(await restoredSpentVerify.json()).toEqual({
		success: false,
		'error-codes': ['timeout-or-duplicate'],
	});

	// Issuing a new token must rewind to the baseline sequence number (same token string as leakedToken).
	const reissued = turnstile.issueToken({
		action: 'sign_in_social',
		hostname: 'auth.example.invalid',
		verdict: 'accepted',
	});
	expect(reissued).toBe(leakedToken);

	// Forged snapshot objects must be rejected.
	expect(() => {
		turnstile.restoreState({ kind: 'controlled-turnstile-state-snapshot' });
	}).toThrow('Unknown controlled turnstile state snapshot');
});
