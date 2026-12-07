import type { SignInSpanAttributeValue } from '@agent-collaboration/sign-in-core';
import { beforeEach, expect, it, vi } from 'vitest';

import { workerSignInTracer } from '#sign-in-host-cloudflare/worker-tracer';

interface TestSpan {
	readonly setAttribute: (key: string, value: SignInSpanAttributeValue) => void;
}

const tracing = vi.hoisted(() => {
	const mockTracing: {
		enterSpan?: <TResult>(
			name: string,
			callback: (span: TestSpan) => Promise<TResult>,
		) => Promise<TResult>;
	} = {};
	return mockTracing;
});
vi.mock('cloudflare:workers', () => ({ tracing }));

const setAttribute = vi.fn<TestSpan['setAttribute']>();
const span = { setAttribute } satisfies TestSpan;
const traceFailure = new Error('tracing failed');

beforeEach((): void => {
	delete tracing.enterSpan;
	setAttribute.mockReset();
});

it('delegates with the fixed name and emits only scrubbed request attributes', async (): Promise<void> => {
	const observeSpan = vi.fn<(name: string) => void>();
	tracing.enterSpan = (name, callback) => {
		observeSpan(name);
		return callback(span);
	};
	const run = vi.fn(async (): Promise<number> => 42);

	const result = await workerSignInTracer.withSpan(
		'sign-in.worker.setup',
		{
			'http.request.method': 'POST',
			'url.route': '/api/fleet/organizations/fixture@example.invalid/ws/web-token?token=fixture',
			'person.id': 'fixture-id',
			cookie: 'fixture-cookie',
			'url.query': 'token=fixture',
		},
		run,
	);

	expect(result).toBe(42);
	expect(run).toHaveBeenCalledTimes(1);
	expect(observeSpan.mock.calls).toEqual([['sign-in.worker.setup']]);
	expect(setAttribute.mock.calls).toEqual([
		['url.route', '/api/fleet/organizations/:id/ws/web-token'],
		['http.request.method', 'POST'],
	]);
});

it('normalizes a request-controlled HTTP method outside the allowlist', async (): Promise<void> => {
	tracing.enterSpan = (_name, callback) => callback(span);

	await workerSignInTracer.withSpan(
		'sign-in.worker.setup',
		{ 'http.request.method': 'fixture-token' },
		async () => undefined,
	);

	expect(setAttribute.mock.calls).toEqual([['http.request.method', '_OTHER']]);
});

it('runs the operation when enterSpan is missing', async (): Promise<void> => {
	const run = vi.fn(async (): Promise<number> => 42);

	await expect(workerSignInTracer.withSpan('sign-in.worker.setup', {}, run)).resolves.toBe(42);
	expect(run).toHaveBeenCalledTimes(1);
});

it('runs the operation when enterSpan throws before the callback', async (): Promise<void> => {
	tracing.enterSpan = (): never => {
		throw traceFailure;
	};
	const run = vi.fn(async (): Promise<number> => 42);

	await expect(workerSignInTracer.withSpan('sign-in.worker.setup', {}, run)).resolves.toBe(42);
	expect(run).toHaveBeenCalledTimes(1);
});

it('runs the operation when the native span refuses an attribute', async (): Promise<void> => {
	tracing.enterSpan = (_name, callback) => callback(span);
	setAttribute.mockImplementation((): never => {
		throw traceFailure;
	});
	const run = vi.fn(async (): Promise<number> => 42);

	await expect(
		workerSignInTracer.withSpan('sign-in.worker.setup', { 'url.route': '/sign-in' }, run),
	).resolves.toBe(42);
	expect(run).toHaveBeenCalledTimes(1);
});

it('reuses the operation already started when enterSpan throws synchronously', async (): Promise<void> => {
	tracing.enterSpan = (_name, callback): never => {
		void callback(span);
		throw traceFailure;
	};
	const run = vi.fn(async (): Promise<number> => 42);

	await expect(workerSignInTracer.withSpan('sign-in.worker.setup', {}, run)).resolves.toBe(42);
	expect(run).toHaveBeenCalledTimes(1);
});

it('preserves the operation error when enterSpan rejects during finalization', async (): Promise<void> => {
	tracing.enterSpan = async (_name, callback) => {
		await callback(span).catch((): undefined => undefined);
		throw traceFailure;
	};
	const operationError = new Error('operation failed');
	const run = vi.fn(async (): Promise<never> => {
		throw operationError;
	});

	await expect(workerSignInTracer.withSpan('sign-in.worker.setup', {}, run)).rejects.toBe(
		operationError,
	);
	expect(run).toHaveBeenCalledTimes(1);
});
