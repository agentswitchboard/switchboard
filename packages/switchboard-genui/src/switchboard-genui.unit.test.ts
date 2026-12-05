// @vitest-environment jsdom
import { createSpecStreamCompiler, type Spec } from '@json-render/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	buildLocalComposedSpec,
	matchPromptToLocalIntent,
	type LocalComposerIntent,
} from './composer/local-fast-search';
import { RequestBar } from './composer/request-bar';
import type { ComposerTimerAdapter } from './composer/stream-compiler';
import {
	resolveTrustedTargetById,
	TrustedDestructiveConfirmDialog,
	type TrustedDestructiveTarget,
} from './composer/trusted-destructive-dialog';
import { useComposerStream } from './composer/use-composer-stream';
import { reduceProposalState, transitionProposalState } from './proposal-state';

afterEach(() => {
	cleanup();
});

describe('packages/switchboard-genui', () => {
	it('compiles streamed RFC 6902 JSONL patches into a valid Spec', () => {
		const compiler = createSpecStreamCompiler<Spec>();
		compiler.push('{"op":"add","path":"/root","value":"stack"}\n');
		compiler.push(
			'{"op":"add","path":"/elements/stack","value":{"type":"SectionStack","props":{"title":"Create workspace"},"children":[]}}\n',
		);
		const spec = compiler.getResult();
		expect(spec.root).toBe('stack');
		expect(Object.keys(spec.elements)).toEqual(['stack']);
	});

	it('resolves Tier-0 local fast-search intents without a network call', () => {
		expect(matchPromptToLocalIntent('Create staging workspace')).toBe('propose-workspace');
		expect(matchPromptToLocalIntent('Connect my Mac Studio')).toBe('clarify-machines');
		expect(matchPromptToLocalIntent('What needs approval?')).toBe('show-approvals');

		const intents: readonly LocalComposerIntent[] = [
			'show-approvals',
			'propose-workspace',
			'clarify-machines',
		];
		for (const intent of intents) {
			const spec = buildLocalComposedSpec(intent, {
				organizationName: 'staging',
				pendingApprovalCount: 2,
			});
			expect(spec.root).toBe('stack');
		}
	});

	it('enforces the generic max-1 EditableProposal state transitions and blocks overlapping opens', () => {
		const initial = { kind: 'none' } as const;
		const firstOpen = reduceProposalState<{ readonly name: string }>(initial, {
			kind: 'open',
			proposal: {
				proposalId: 'prop-1',
				payload: { name: 'staging' },
				advisoryTitle: 'Create workspace',
				confirmLabel: 'Create',
				destructive: true,
			},
		});
		expect(firstOpen.blockedByActiveProposal).toBe(false);
		expect(firstOpen.state.kind).toBe('editing');

		const overlapping = reduceProposalState(firstOpen.state, {
			kind: 'open',
			proposal: {
				proposalId: 'prop-2',
				payload: { name: 'prod' },
				advisoryTitle: 'Overwrite draft',
				confirmLabel: 'Overwrite',
				destructive: false,
			},
		});
		expect(overlapping.blockedByActiveProposal).toBe(true);
		expect(overlapping.state).toBe(firstOpen.state);

		const confirming = transitionProposalState(firstOpen.state, { kind: 'submit' });
		expect(confirming.kind).toBe('confirming');

		const submitting = transitionProposalState(confirming, { kind: 'confirm-destructive' });
		expect(submitting.kind).toBe('submitting');

		const retryable = transitionProposalState(submitting, {
			kind: 'failed',
			reason: 'Timeout',
		});
		expect(retryable.kind).toBe('failed-retryable');

		const cleared = transitionProposalState(retryable, { kind: 'org-switch' });
		expect(cleared.kind).toBe('none');
	});

	it('resolves destructive AlertDialog targets strictly from trusted client state by ID and fails closed when absent', () => {
		const trustedPasskeys: readonly TrustedDestructiveTarget[] = [
			{
				id: 'pk-real-01',
				displayName: 'YubiKey 5C (Trusted)',
				consequence: 'This passkey will immediately stop working for sign-in.',
			},
		];

		expect(resolveTrustedTargetById('pk-real-01', trustedPasskeys)).toEqual({
			found: true,
			target: trustedPasskeys[0],
		});
		expect(resolveTrustedTargetById('pk-missing', trustedPasskeys)).toEqual({
			found: false,
			requestedId: 'pk-missing',
		});

		const onConfirm = vi.fn();
		const { rerender } = render(
			createElement(TrustedDestructiveConfirmDialog, {
				open: true,
				targetId: 'pk-real-01',
				trustedTargets: trustedPasskeys,
				actionHeading: 'Remove passkey',
				defaultConsequence: 'Passkey removal cannot be undone.',
				confirmActionLabel: 'Remove passkey',
				onCancel: vi.fn(),
				onConfirm,
			}),
		);

		expect(screen.getByText('YubiKey 5C (Trusted)')).toBeTruthy();
		expect(screen.getByText('pk-real-01')).toBeTruthy();
		const confirmButton = screen.getByRole('button', { name: 'Remove passkey' });
		expect(confirmButton instanceof HTMLButtonElement).toBe(true);
		expect(confirmButton instanceof HTMLButtonElement && confirmButton.disabled).toBe(false);
		expect(confirmButton.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
		fireEvent.click(confirmButton);
		expect(onConfirm).toHaveBeenCalledWith(trustedPasskeys[0]);

		rerender(
			createElement(TrustedDestructiveConfirmDialog, {
				open: true,
				targetId: 'pk-unknown-99',
				trustedTargets: trustedPasskeys,
				actionHeading: 'Remove passkey',
				defaultConsequence: 'Passkey removal cannot be undone.',
				confirmActionLabel: 'Remove passkey',
				onCancel: vi.fn(),
				onConfirm,
			}),
		);
		expect(screen.getByText('Unverified target blocked')).toBeTruthy();
		const disabledConfirm = screen.getByRole('button', { name: 'Remove passkey' });
		expect(disabledConfirm instanceof HTMLButtonElement).toBe(true);
		expect(disabledConfirm instanceof HTMLButtonElement && disabledConfirm.disabled).toBe(true);
	});

	it('fires the 5000ms timeout before openStream resolves headers, aborts signal, shows Retry Alert, and cleans up the timer', async () => {
		const scheduled: { readonly ms: number; readonly fire: () => void; cancelled: boolean }[] = [];
		const fakeTimer: ComposerTimerAdapter = {
			scheduleTimeout: (callback, ms) => {
				const entry = { ms, fire: callback, cancelled: false };
				scheduled.push(entry);
				return (): void => {
					entry.cancelled = true;
				};
			},
		};

		const capturedSignals: AbortSignal[] = [];
		const openStream = vi.fn(
			(_prompt: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> => {
				capturedSignals.push(signal);
				return new Promise<ReadableStream<Uint8Array>>(() => {
					// Intentionally unresolved to simulate a pre-headers network hang.
				});
			},
		);

		const acceptMockSpec = (): { readonly kind: 'valid'; readonly spec: Spec } => ({
			kind: 'valid',
			spec: { root: 'stack', elements: {} },
		});

		function PreHeadersTimeoutHarness(): ReactElement {
			const stream = useComposerStream({
				orgKey: 'org-1',
				validateSpec: acceptMockSpec,
				openStream,
				timer: fakeTimer,
			});
			return createElement(
				'div',
				null,
				createElement('span', { 'data-testid': 'phase' }, stream.phase),
				createElement('span', { 'data-testid': 'error-code' }, stream.error?.code ?? 'none'),
				createElement(RequestBar, {
					activeSpec: stream.spec,
					validateSpec: acceptMockSpec,
					registry: {},
					actionHandlers: {},
					query: 'summarize pending approvals',
					onQueryChange: vi.fn(),
					onSubmitPrompt: (prompt: string) => {
						stream.submitPrompt(prompt);
					},
					streamPhase: stream.phase,
					streamError: stream.error,
					onRetryStream: stream.retry,
					onDismissStream: stream.dismiss,
				}),
			);
		}

		render(createElement(PreHeadersTimeoutHarness));
		fireEvent.click(screen.getByRole('button', { name: 'Ask' }));

		expect(openStream).toHaveBeenCalledTimes(1);
		expect(scheduled).toHaveLength(1);
		expect(scheduled[0]?.ms).toBe(5000);
		expect(capturedSignals[0]?.aborted).toBe(false);
		expect(screen.getByTestId('phase').textContent).toBe('streaming');

		// Advance injected fake timer to 5000ms while openStream is still unresolved.
		await act(async () => {
			scheduled[0]?.fire();
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(capturedSignals[0]?.aborted).toBe(true);
		expect(scheduled[0]?.cancelled).toBe(true);
		expect(screen.getByTestId('phase').textContent).toBe('invalid-fallback');
		expect(screen.getByTestId('error-code').textContent).toBe('timeout');
		expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();

		// Clicking Retry starts a fresh pre-headers request with a fresh 5000ms timer.
		fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		expect(openStream).toHaveBeenCalledTimes(2);
		expect(scheduled).toHaveLength(2);
		expect(scheduled[1]?.ms).toBe(5000);
	});
});
