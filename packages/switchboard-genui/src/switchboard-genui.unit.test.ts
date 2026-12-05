// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement, useState, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { DetailDrawerHost } from './composer/detail-drawer-host';
import { matchPromptToLocalIntent } from './composer/local-fast-search';
import { RequestBar, type RequestBarProps } from './composer/request-bar';
import {
	createValidatedNdjsonStreamCompiler,
	type ComposerTimerAdapter,
	type ComposerViewValidationResult,
	type NdjsonStreamAssembler,
} from './composer/stream-compiler';
import {
	resolveTrustedTargetById,
	TrustedDestructiveConfirmDialog,
	type TrustedDestructiveTarget,
} from './composer/trusted-destructive-dialog';
import { useComposerStream } from './composer/use-composer-stream';
import { reduceProposalState, transitionProposalState } from './proposal-state';

z.config({ jitless: true });

afterEach(() => {
	cleanup();
});

const simpleViewSchema = z.strictObject({
	title: z.string().min(1),
});

type SimpleView = z.infer<typeof simpleViewSchema>;

const simpleFrameSchema = z.discriminatedUnion('type', [
	z.strictObject({ type: z.literal('root'), title: z.string().min(1) }),
	z.strictObject({ type: z.literal('done') }),
]);

type SimpleFrame = z.infer<typeof simpleFrameSchema>;

function createSimpleAssembler(): NdjsonStreamAssembler<SimpleView, SimpleFrame> {
	let title: string | null = null;
	let done = false;
	return {
		applyFrame: (frame) => {
			if (frame.type === 'root') {
				title = frame.title;
				return { ok: true, partialView: { title } };
			}
			done = true;
			return { ok: true, partialView: null, complete: true };
		},
		buildFinalCandidate: () => (title === null ? null : { title }),
		isDone: () => done,
	};
}

function validateSimpleView(candidate: unknown): ComposerViewValidationResult<SimpleView> {
	const parsed = simpleViewSchema.safeParse(candidate);
	return parsed.success
		? { kind: 'valid', view: parsed.data }
		: { kind: 'rejected', issues: parsed.error.issues.map((issue) => issue.message) };
}

describe('RequestBar focus, in-bar streaming shelf and phone polish', () => {
	function renderBar(
		overrides: Partial<RequestBarProps<SimpleView>> = {},
	): ReturnType<typeof render> {
		return render(
			createElement(RequestBar<SimpleView>, {
				activeView: null,
				validateView: validateSimpleView,
				renderView: (view: SimpleView): ReactElement => createElement('p', null, view.title),
				onSubmitPrompt: vi.fn(),
				...overrides,
			}),
		);
	}

	it('focuses the input on mount unless opted out', () => {
		renderBar();
		expect(document.activeElement).toBe(screen.getByLabelText('Request Bar'));
		cleanup();

		renderBar({ autoFocusOnMount: false });
		expect(document.activeElement).not.toBe(screen.getByLabelText('Request Bar'));
	});

	it('focuses the input on a press inside the bar box but not on its controls', () => {
		const onSelect = vi.fn();
		renderBar({
			autoFocusOnMount: false,
			quickChips: [{ id: 'approvals', label: 'Approvals', onSelect }],
		});
		const input = screen.getByLabelText('Request Bar');
		const box = document.querySelector('[data-sb-request-bar-box]');
		expect(box).not.toBeNull();

		const chip = screen.getByRole('button', { name: 'Approvals' });
		const chipPress = fireEvent.mouseDown(chip);
		expect(chipPress).toBe(true);
		expect(document.activeElement).not.toBe(input);

		if (box !== null) {
			const boxPress = fireEvent.mouseDown(box);
			expect(boxPress).toBe(false);
		}
		expect(document.activeElement).toBe(input);
	});

	it('streams inside the bar: Cancel replaces Ask/Clear, keeps the prompt, refocuses the input', () => {
		const onDismissStream = vi.fn();
		renderBar({
			autoFocusOnMount: false,
			query: 'audit passkeys',
			streamPhase: 'streaming',
			streamingStatusLabel: 'Reading passkeys…',
			onDismissStream,
		});
		const input = screen.getByLabelText('Request Bar');

		expect(screen.queryByRole('button', { name: 'Ask' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Clear filter' })).toBeNull();
		expect(screen.getByRole('status').textContent).toBe('Reading passkeys…');
		expect(screen.getByRole('status').closest('[data-sb-request-bar-box]')).not.toBeNull();
		expect(document.querySelector('.sb-bar-shelf')?.getAttribute('data-open')).toBe('true');
		expect(document.querySelector('.sb-bar-beam')).not.toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(onDismissStream).toHaveBeenCalledOnce();
		expect(input instanceof HTMLInputElement ? input.value : '').toBe('audit passkeys');
		expect(document.activeElement).toBe(input);
	});

	it('closes the shelf and drops the beam when idle, and hides ⌘K on phones', () => {
		renderBar({ autoFocusOnMount: false });
		expect(document.querySelector('.sb-bar-shelf')?.getAttribute('data-open')).toBe('false');
		expect(document.querySelector('.sb-bar-beam')).toBeNull();
		expect(screen.queryByRole('status')).toBeNull();
		expect(screen.getByText('⌘K')).toBeTruthy();
		cleanup();

		renderBar({ autoFocusOnMount: false, isPhone: true });
		expect(screen.queryByText('⌘K')).toBeNull();
	});
});

describe('packages/switchboard-genui', () => {
	it('compiles streamed typed NDJSON frames into a validated view', () => {
		const compiler = createValidatedNdjsonStreamCompiler({
			frameSchema: simpleFrameSchema,
			createAssembler: createSimpleAssembler,
		});
		const first = compiler.pushChunk('{"type":"root","title":"Create workspace"}\n');
		expect(first.ok).toBe(true);
		const second = compiler.pushChunk('{"type":"done"}\n');
		expect(second.ok).toBe(true);
		const finished = compiler.finish(validateSimpleView);
		expect(finished).toEqual({
			kind: 'complete',
			view: { title: 'Create workspace' },
			frameCount: 2,
		});
	});

	it('resolves Tier-0 local fast-search intents without a network call', () => {
		expect(matchPromptToLocalIntent('Create staging workspace')).toBe('propose-workspace');
		expect(matchPromptToLocalIntent('Connect my Mac Studio')).toBe('clarify-machines');
		expect(matchPromptToLocalIntent('What needs approval?')).toBe('show-approvals');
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

	it('enforces DetailDrawerHost max-1 stack replacement, clean dismiss, and escalation handoff (D2)', () => {
		interface DrawerItem {
			readonly id: string;
			readonly title: string;
			readonly detail: string;
			readonly canEscalate: boolean;
		}
		const onEscalate = vi.fn();

		function DrawerHostHarness(): ReactElement {
			const [activeItem, setActiveItem] = useState<DrawerItem | null>(null);
			return createElement(
				'div',
				null,
				createElement(
					'button',
					{
						type: 'button',
						onClick: (): void => {
							setActiveItem({
								id: 'ws-1',
								title: 'Workspace staging',
								detail: 'Staging inspection body',
								canEscalate: false,
							});
						},
					},
					'Open First',
				),
				createElement(
					'button',
					{
						type: 'button',
						onClick: (): void => {
							setActiveItem({
								id: 'pk-1',
								title: 'Passkey YubiKey 5C',
								detail: 'Hardware key inspection body',
								canEscalate: true,
							});
						},
					},
					'Open Second',
				),
				createElement(DetailDrawerHost<DrawerItem>, {
					activeItem,
					getTitle: (item) => item.title,
					getDescription: (item) => item.id,
					renderBody: (item) => createElement('p', null, item.detail),
					getEscalateAction: (item) =>
						item.canEscalate
							? {
									label: 'Remove passkey',
									destructive: true,
									onEscalate: (): void => {
										onEscalate(item.id);
									},
								}
							: null,
					onClose: (): void => {
						setActiveItem(null);
					},
				}),
			);
		}

		render(createElement(DrawerHostHarness));
		expect(document.querySelectorAll('[data-sb-view="detail-drawer"]')).toHaveLength(0);

		fireEvent.click(screen.getByRole('button', { name: 'Open First' }));
		expect(document.querySelectorAll('[data-sb-view="detail-drawer"]')).toHaveLength(1);
		expect(screen.getByText('Workspace staging')).toBeTruthy();
		expect(screen.getByText('Staging inspection body')).toBeTruthy();

		// Opening a second drawer replaces the active one (max-1 drawer invariant).
		fireEvent.click(screen.getByRole('button', { name: 'Open Second', hidden: true }));
		expect(document.querySelectorAll('[data-sb-view="detail-drawer"]')).toHaveLength(1);
		expect(screen.queryByText('Workspace staging')).toBeNull();
		expect(screen.getByText('Passkey YubiKey 5C')).toBeTruthy();

		// Escalating closes the drawer and invokes the handoff callback.
		fireEvent.click(screen.getByRole('button', { name: 'Remove passkey' }));
		expect(onEscalate).toHaveBeenCalledWith('pk-1');
		expect(document.querySelectorAll('[data-sb-view="detail-drawer"]')).toHaveLength(0);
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

		function PreHeadersTimeoutHarness(): ReactElement {
			const stream = useComposerStream({
				orgKey: 'org-1',
				frameSchema: simpleFrameSchema,
				createAssembler: createSimpleAssembler,
				validateView: validateSimpleView,
				openStream,
				timer: fakeTimer,
			});
			return createElement(
				'div',
				null,
				createElement('span', { 'data-testid': 'phase' }, stream.phase),
				createElement('span', { 'data-testid': 'error-code' }, stream.error?.code ?? 'none'),
				createElement(RequestBar<SimpleView>, {
					activeView: stream.view,
					validateView: validateSimpleView,
					renderView: (view) => createElement('div', null, view.title),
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
