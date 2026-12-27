import type { RequestContext } from '@better-fetch/fetch';
// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';

type Runner = typeof import('#sign-in-core/pages/islands/passkey-sign-in-turnstile');
let runner: Runner;
let callbacks: Parameters<NonNullable<Window['turnstile']>['render']>[1];
let execution = 0;
const render = vi.fn((_container: HTMLElement, options: typeof callbacks): string => {
	callbacks = options;
	return 'passkey-widget';
});
const reset = vi.fn();
const execute = vi.fn((): void => {
	execution += 1;
});
const context = (pathname = '/api/auth/passkey/generate-authenticate-options'): RequestContext => ({
	url: new URL(pathname, location.origin),
	method: 'GET',
	headers: new Headers({ 'x-preserved': 'present' }),
});

function observeSettlement<TValue>(promise: Promise<TValue>): {
	readonly read: () =>
		| { readonly kind: 'pending' }
		| { readonly kind: 'resolved'; readonly value: TValue }
		| { readonly kind: 'rejected'; readonly message: string };
} {
	let outcome:
		| { readonly kind: 'pending' }
		| { readonly kind: 'resolved'; readonly value: TValue }
		| { readonly kind: 'rejected'; readonly message: string } = { kind: 'pending' };
	void promise.then(
		(value): void => {
			outcome = { kind: 'resolved', value };
		},
		(error: unknown): void => {
			outcome = {
				kind: 'rejected',
				message: error instanceof Error ? error.message : 'Unknown failure',
			};
		},
	);
	return { read: () => outcome };
}
/** The request hook awaits the token, then its caller's observer runs: two promise turns. */
async function settleRequestMicrotasks(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
}

beforeEach(async () => {
	vi.restoreAllMocks();
	vi.resetModules();
	render.mockClear();
	reset.mockClear();
	execute.mockClear();
	execution = 0;
	// Module listeners belong to the previous test's window; stubbing the event surface keeps ownership local.
	const events = new EventTarget();
	vi.spyOn(window, 'addEventListener').mockImplementation(events.addEventListener.bind(events));
	vi.spyOn(window, 'dispatchEvent').mockImplementation(events.dispatchEvent.bind(events));
	document.body.innerHTML =
		'<div id="sign-in-passkey-captcha" data-sitekey="test-only-site-key"></div>';
	window.signInTurnstile = 'ready';
	window.turnstile = { render, reset, execute };
	runner = await import('#sign-in-core/pages/islands/passkey-sign-in-turnstile');
});
it('leaves other requests untouched', async () => {
	const request = context('/api/auth/get-session');
	expect(await runner.attachPasskeySignInTurnstile(request, 'widget')).toBe(request);
	expect(execution).toBe(0);
});
it('leaves passkey options requests untouched when staging Turnstile is off', async () => {
	const request = context();
	expect(await runner.attachPasskeySignInTurnstile(request, 'disabled-for-staging')).toBe(request);
	expect(render).not.toHaveBeenCalled();
	expect(execute).not.toHaveBeenCalled();
	expect(window.addEventListener).not.toHaveBeenCalled();
});
it('serializes overlapping requests, renders once, and attaches distinct fresh tokens', async () => {
	const first = runner.attachPasskeySignInTurnstile(context(), 'widget');
	const second = runner.attachPasskeySignInTurnstile(context(), 'widget');
	const firstOutcome = observeSettlement(first);
	const secondOutcome = observeSettlement(second);
	expect(execution).toBe(1);
	expect(reset.mock.invocationCallOrder[0]).toBeLessThan(execute.mock.invocationCallOrder[0] ?? 0);
	callbacks.callback('first-token');
	expect(execution).toBe(2);
	callbacks.callback('second-token');
	await settleRequestMicrotasks();
	expect(firstOutcome.read()).toMatchObject({ kind: 'resolved' });
	expect(secondOutcome.read()).toMatchObject({ kind: 'resolved' });
	expect((await first).headers.get('x-captcha-response')).toBe('first-token');
	expect((await second).headers.get('x-captcha-response')).toBe('second-token');
	expect((await first).headers.get('x-preserved')).toBe('present');
	expect(render).toHaveBeenCalledTimes(1);
	expect(reset).toHaveBeenCalledTimes(2);
});
it.each([
	{ width: 299, size: 'compact' },
	{ width: 300, size: 'normal' },
])('renders the $size widget in a $width px container', ({ width, size }) => {
	const container = document.getElementById('sign-in-passkey-captcha');
	if (container === null) throw new Error('Missing captcha container');
	vi.spyOn(container, 'clientWidth', 'get').mockReturnValue(width);
	void runner.attachPasskeySignInTurnstile(context(), 'widget');
	expect(render).toHaveBeenCalledExactlyOnceWith(container, expect.objectContaining({ size }));
});
it.each([
	['error-callback', 'Sign-in verification is unavailable'],
	['expired-callback', 'Sign-in verification is unavailable'],
	['timeout-callback', 'Verification took too long. Try again.'],
] as const)('settles %s and lets the next attempt execute', async (callback, expectedMessage) => {
	const first = runner.passkeySignInTurnstileToken();
	const rejected = expect(first).rejects.toThrow(expectedMessage);
	const second = runner.passkeySignInTurnstileToken();
	const firstOutcome = observeSettlement(first);
	const secondOutcome = observeSettlement(second);
	callbacks[callback]();
	expect(execution).toBe(2);
	callbacks.callback('next-token');
	await settleRequestMicrotasks();
	expect(firstOutcome.read()).toMatchObject({ kind: 'rejected' });
	expect(secondOutcome.read()).toEqual({ kind: 'resolved', value: 'next-token' });
	await rejected;
	expect(await second).toBe('next-token');
});
it('waits for readiness and rejects all queued and future calls after script failure', async () => {
	window.signInTurnstile = 'loading';
	const first = runner.passkeySignInTurnstileToken();
	const second = runner.passkeySignInTurnstileToken();
	const firstOutcome = observeSettlement(first);
	const secondOutcome = observeSettlement(second);
	const refusals = Promise.all([
		expect(first).rejects.toThrow('unavailable'),
		expect(second).rejects.toThrow('unavailable'),
	]);
	expect(execution).toBe(0);
	window.dispatchEvent(new Event('sign-in-turnstile-ready'));
	expect(execution).toBe(1);
	window.dispatchEvent(new Event('sign-in-turnstile-failed'));
	await settleRequestMicrotasks();
	expect(firstOutcome.read()).toMatchObject({ kind: 'rejected' });
	expect(secondOutcome.read()).toMatchObject({ kind: 'rejected' });
	await refusals;
	await expect(runner.passkeySignInTurnstileToken()).rejects.toThrow('unavailable');
	expect(execution).toBe(1);
});
it('rejects a pending loading attempt on the failure event without waiting', async () => {
	window.signInTurnstile = 'loading';
	let outcome = 'pending';
	void runner.passkeySignInTurnstileToken().then(
		() => {
			outcome = 'resolved';
		},
		() => {
			outcome = 'rejected';
		},
	);
	window.dispatchEvent(new Event('sign-in-turnstile-failed'));
	await Promise.resolve();
	expect(outcome).toBe('rejected');
	expect(execution).toBe(0);
});

it('reports local verification refusal in the SDK error body consumed by Better Auth UI', async () => {
	window.signInTurnstile = 'failed';
	await expect(runner.attachPasskeySignInTurnstile(context(), 'widget')).rejects.toMatchObject({
		status: 503,
		error: {
			code: 'SIGN_IN_VERIFICATION_UNAVAILABLE',
			message: 'Sign-in verification is unavailable. Reload the page to try again.',
		},
	});
	expect(execution).toBe(0);
});

it('rejects a stalled widget execution after passkeyTurnstileTimeoutMs, resets the widget, and unblocks the next request', async () => {
	vi.useFakeTimers();
	try {
		const first = runner.passkeySignInTurnstileToken();
		const firstRejection = expect(first).rejects.toThrow('Verification took too long. Try again.');
		const second = runner.passkeySignInTurnstileToken();
		expect(execution).toBe(1);

		await vi.advanceTimersByTimeAsync(runner.passkeyTurnstileTimeoutMs);
		await firstRejection;

		// Queue recovered cleanly and started the second request.
		expect(execution).toBe(2);
		callbacks.callback('recovered-token');
		expect(await second).toBe('recovered-token');
	} finally {
		vi.useRealTimers();
	}
});

it('dispatches timeout before idle reset so a synchronous callback inside reset cannot affect a queued request', async () => {
	vi.useFakeTimers();
	try {
		const first = runner.passkeySignInTurnstileToken();
		const firstRejection = expect(first).rejects.toThrow('Verification took too long. Try again.');
		const second = runner.passkeySignInTurnstileToken();
		expect(execution).toBe(1);

		// On timeout, reset is called by the next request's resetAndExecute (not pre-dispatch),
		// so a synchronous error callback during an idle reset cannot kill the second request.
		let idleResetCount = 0;
		reset.mockImplementationOnce(() => {
			// Invoked by resetAndExecute for request #2; does not fail request #2.
			idleResetCount += 1;
		});

		await vi.advanceTimersByTimeAsync(runner.passkeyTurnstileTimeoutMs);
		await firstRejection;
		expect(idleResetCount).toBe(1);
		expect(execution).toBe(2);
		callbacks.callback('second-survives');
		expect(await second).toBe('second-survives');
	} finally {
		vi.useRealTimers();
	}
});

it('pauses the execution timeout while an interactive challenge is on screen, so a slow person is not cut off', async () => {
	vi.useFakeTimers();
	try {
		const first = runner.passkeySignInTurnstileToken();
		const firstOutcome = observeSettlement(first);
		expect(execution).toBe(1);

		callbacks['before-interactive-callback']();
		await vi.advanceTimersByTimeAsync(runner.passkeyTurnstileTimeoutMs * 3);

		// Still pending, and the widget was not reset under the person (only the initial reset ran).
		expect(firstOutcome.read()).toEqual({ kind: 'pending' });
		expect(reset).toHaveBeenCalledTimes(1);
		callbacks.callback('solved-token');
		expect(await first).toBe('solved-token');
	} finally {
		vi.useRealTimers();
	}
});

it("leaves an unsolved interactive challenge to Turnstile's own timeout-callback and reports it as retryable", async () => {
	vi.useFakeTimers();
	try {
		const first = runner.passkeySignInTurnstileToken();
		const firstRejection = expect(first).rejects.toThrow('Verification took too long. Try again.');
		const second = runner.passkeySignInTurnstileToken();

		callbacks['before-interactive-callback']();
		await vi.advanceTimersByTimeAsync(runner.passkeyTurnstileTimeoutMs * 2);
		expect(execution).toBe(1);
		callbacks['timeout-callback']();
		await firstRejection;

		// The next request runs immediately and is bounded by the execution timeout again.
		expect(execution).toBe(2);
		const secondRejection = expect(second).rejects.toThrow('Verification took too long.');
		await vi.advanceTimersByTimeAsync(runner.passkeyTurnstileTimeoutMs);
		await secondRejection;
	} finally {
		vi.useRealTimers();
	}
});

it('re-arms the execution timeout after the interactive challenge is solved but no token follows', async () => {
	vi.useFakeTimers();
	try {
		const first = runner.passkeySignInTurnstileToken();
		const firstOutcome = observeSettlement(first);
		const firstRejection = expect(first).rejects.toThrow('Verification took too long. Try again.');

		callbacks['before-interactive-callback']();
		await vi.advanceTimersByTimeAsync(runner.passkeyTurnstileTimeoutMs * 2);
		callbacks['after-interactive-callback']();
		await vi.advanceTimersByTimeAsync(runner.passkeyTurnstileTimeoutMs - 1);
		expect(firstOutcome.read()).toEqual({ kind: 'pending' });

		await vi.advanceTimersByTimeAsync(1);
		await firstRejection;
	} finally {
		vi.useRealTimers();
	}
});

it('reports a timed-out execution in the SDK error body with retry copy, not reload copy', async () => {
	vi.useFakeTimers();
	try {
		const pendingRequest = runner.attachPasskeySignInTurnstile(context(), 'widget');
		const refusal = expect(pendingRequest).rejects.toMatchObject({
			status: 503,
			error: {
				code: 'SIGN_IN_VERIFICATION_TIMED_OUT',
				message: 'Verification took too long. Try again.',
			},
		});
		await vi.advanceTimersByTimeAsync(runner.passkeyTurnstileTimeoutMs);
		await refusal;
	} finally {
		vi.useRealTimers();
	}
});

it('rejects cleanly after passkeyTurnstileTimeoutMs when the Turnstile script never finishes loading', async () => {
	vi.useFakeTimers();
	try {
		window.signInTurnstile = 'loading';
		const pendingRequest = runner.attachPasskeySignInTurnstile(context(), 'widget');
		const refusal = expect(pendingRequest).rejects.toMatchObject({
			status: 503,
			error: { code: 'SIGN_IN_VERIFICATION_UNAVAILABLE' },
		});
		expect(execution).toBe(0);

		await vi.advanceTimersByTimeAsync(runner.passkeyTurnstileTimeoutMs);
		await refusal;
	} finally {
		vi.useRealTimers();
	}
});
