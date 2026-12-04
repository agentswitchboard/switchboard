// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	CLOSED_SWITCHBOARD_ACTION_NAMES,
	ComposerProxyRequestSchema,
	MAX_COMPOSER_CONTEXT_ITEMS,
	MAX_COMPOSER_LABEL_LENGTH,
	MAX_COMPOSER_TABLE_ROWS,
	ProposalPayloadSchema,
	switchboardCatalog,
	validateSwitchboardSpec,
	type ComposerProxyRequest,
} from './switchboard-catalog';
import {
	matchAuthFastSearchHit,
	SwitchboardRequestBarPanel,
} from './switchboard-request-bar-panel';

function readInputValue(element: HTMLElement): string {
	expect(element instanceof HTMLInputElement).toBe(true);
	return element instanceof HTMLInputElement ? element.value : '';
}

afterEach(() => {
	cleanup();
});

async function* linesToStream(lines: readonly string[]): AsyncGenerator<string> {
	for (const line of lines) {
		yield `${line}\n`;
	}
}

describe('Switchboard DEL-UI-3 catalog schemas & strict validation (R8, R9, R10)', () => {
	it('accepts a valid ComposerProxyRequest and rejects unknown keys or invalid fields fail-closed', () => {
		const validRequest = {
			submissionId: '11111111-1111-4111-8111-111111111111',
			prompt: 'Show workspaces in this org',
			destination: 'approvals',
			organizationName: 'Sunstack',
			viewerRole: 'owner',
			activeProposalKind: null,
			knownWorkspaces: [{ id: 'ws-1', name: 'staging' }],
			knownPasskeys: [{ id: 'pk-1', label: '1Password Passkey' }],
			pendingApprovalCount: 2,
		};
		expect(ComposerProxyRequestSchema.safeParse(validRequest).success).toBe(true);
		expect(
			ComposerProxyRequestSchema.safeParse({ ...validRequest, cookie: 'session=secret' }).success,
		).toBe(false);
		expect(
			ComposerProxyRequestSchema.safeParse({ ...validRequest, destination: 'machines' }).success,
		).toBe(false);
		expect(ComposerProxyRequestSchema.safeParse({ ...validRequest, prompt: '   ' }).success).toBe(
			false,
		);
	});

	it('enforces strict 2-kind ProposalPayloadSchema and closed 5-action catalog', () => {
		expect(Object.keys(switchboardCatalog.data.components).sort()).toEqual([
			'ApprovalSummaryList',
			'ClarifyChoices',
			'DataTable',
			'EditableProposalCard',
			'SectionStack',
			'StatusNotice',
		]);
		expect(Object.keys(switchboardCatalog.data.actions).sort()).toEqual(
			[...CLOSED_SWITCHBOARD_ACTION_NAMES].sort(),
		);
		expect(
			ProposalPayloadSchema.safeParse({
				proposalKind: 'createWorkspace',
				name: 'prod',
				description: 'desc',
				extraKey: true,
			}).success,
		).toBe(false);
		expect(
			ProposalPayloadSchema.safeParse({
				proposalKind: 'revokeMachine',
				enrollmentId: 'enr-1',
			}).success,
		).toBe(false);
	});

	it('rejects unknown component types, unknown prop keys, and unregistered actions fail-closed', () => {
		expect(
			validateSwitchboardSpec({
				root: 'stack',
				elements: {
					stack: {
						type: 'SectionStack',
						props: { title: 'Test', unknownProp: 123 },
						children: [],
					},
				},
			}).kind,
		).toBe('rejected');

		expect(
			validateSwitchboardSpec({
				root: 'stack',
				elements: {
					stack: {
						type: 'SectionStack',
						props: { title: 'Test' },
						children: [],
						on: { close: { action: 'admin.deleteOrg', params: {} } },
					},
				},
			}).kind,
		).toBe('rejected');
	});
});

describe('SwitchboardRequestBarPanel two-tier Request Bar, max-1 draft, and adversarial AlertDialog (R8, R9, R10)', () => {
	const baseContext = {
		orgKey: 'org-1',
		destination: 'approvals' as const,
		organizationName: 'Sunstack',
		viewerRole: 'owner' as const,
		knownWorkspaces: [
			{ id: 'ws-staging', name: 'staging' },
			{ id: 'ws-prod', name: 'production' },
		],
		knownPasskeys: [
			{ id: 'pk-real-x', label: 'YubiKey 5C Primary' },
			{ id: 'pk-other-y', label: 'Backup Laptop Key' },
		],
		pendingApprovalCount: 1,
		pendingApprovals: [
			{
				id: 'apr-1',
				kind: 'machine-login' as const,
				title: 'Approve mac-studio-01 login',
				workspaceId: 'ws-staging',
			},
		],
	};

	it('resolves Tier-0 fast-search hits in 0ms locally with zero onComposeStream calls', () => {
		const onComposeStream = vi.fn();
		const onOpenDestination = vi.fn();

		const workspaceHit = matchAuthFastSearchHit('staging', baseContext);
		expect(workspaceHit?.kind).toBe('workspace');

		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				onComposeStream,
				onOpenDestination,
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
			}),
		);

		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'security' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		expect(onComposeStream).not.toHaveBeenCalled();
		expect(onOpenDestination).toHaveBeenCalledWith('security');
		expect(screen.getByText('Registered passkeys')).toBeTruthy();
		expect(screen.getByText('YubiKey 5C Primary')).toBeTruthy();
		// Tier-0 local hit shows the clear button, NOT the Tier-1 "Composed" badge.
		expect(screen.queryByText('Composed')).toBeNull();
		expect(screen.getByRole('button', { name: 'Clear filter' })).toBeTruthy();
	});

	it('streams Tier-1 Clarify choices, triggers retryable failure alert on malformed patch, and keeps local fast-search usable', async () => {
		let callCount = 0;
		const onComposeStream = vi.fn(async () => {
			callCount += 1;
			if (callCount === 1) {
				return linesToStream(['NOT JSON PROSE LEAK']);
			}
			return linesToStream([
				JSON.stringify({ op: 'add', path: '/root', value: 'stack' }),
				JSON.stringify({
					op: 'add',
					path: '/elements/stack',
					value: {
						type: 'SectionStack',
						props: { title: 'Clarify your request' },
						children: ['clarify'],
					},
				}),
				JSON.stringify({
					op: 'add',
					path: '/elements/clarify',
					value: {
						type: 'ClarifyChoices',
						props: {
							question: 'Which action did you mean?',
							choices: [
								{ label: 'Show staging approvals', refinedPrompt: 'Show approvals for staging' },
								{ label: 'Create a staging workspace', refinedPrompt: 'Create workspace staging' },
							],
						},
						children: [],
					},
				}),
			]);
		});

		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				onComposeStream,
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
			}),
		);

		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'help me clean up things' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		await waitFor(() => {
			expect(screen.getByText('Switchboard could not compose that request')).toBeTruthy();
		});

		// Retry button replays the last prompt and renders 2 clickable Clarify choices with Composed badge.
		fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		await waitFor(() => {
			expect(screen.getByRole('button', { name: 'Show staging approvals' })).toBeTruthy();
			expect(screen.getByRole('button', { name: 'Create a staging workspace' })).toBeTruthy();
		});
		expect(screen.getByText('Composed')).toBeTruthy();
		expect(onComposeStream).toHaveBeenCalledTimes(2);

		// Local quick chip remains usable at all times and omits the Tier-1 Composed badge.
		fireEvent.click(screen.getByRole('button', { name: 'Approvals' }));
		expect(screen.getByText('Approve mac-studio-01 login')).toBeTruthy();
		expect(screen.queryByText('Composed')).toBeNull();
	});

	it('blocks an overlapping second Propose draft while preserving the first draft until discarded (R9)', async () => {
		const onComposeStream = vi.fn(async () =>
			linesToStream([
				JSON.stringify({ op: 'add', path: '/root', value: 'stack' }),
				JSON.stringify({
					op: 'add',
					path: '/elements/stack',
					value: {
						type: 'SectionStack',
						props: { title: 'Second proposal' },
						children: ['card'],
					},
				}),
				JSON.stringify({
					op: 'add',
					path: '/elements/card',
					value: {
						type: 'EditableProposalCard',
						props: {
							mode: 'propose',
							payload: {
								proposalKind: 'createWorkspace',
								name: 'second-ws',
								description: 'Should be blocked',
							},
							advisoryTitle: 'Second workspace',
							confirmLabel: 'Create second',
						},
						children: [],
					},
				}),
			]),
		);

		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				onComposeStream,
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
			}),
		);

		// Open first draft via Tier-0 fast-search.
		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'create workspace alpha-draft' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('alpha-draft');

		// Attempt overlapping second proposal via Tier-1 stream.
		fireEvent.change(input, { target: { value: 'please draft another workspace for analytics' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		await waitFor(() => {
			expect(screen.getByText('Active draft preserved')).toBeTruthy();
		});
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('alpha-draft');
	});

	it('clamps >50 workspaces/passkeys and >120-char names in both Tier-0 fast-search and Tier-1 compose requests (F2)', async () => {
		const longOrg = `Org-${'x'.repeat(150)}`;
		const oversizedWorkspaces = Array.from({ length: 55 }, (_, index) => ({
			id: `ws-${String(index + 1)}`,
			name: `workspace-${String(index + 1)}-${'w'.repeat(150)}`,
		}));
		const oversizedPasskeys = Array.from({ length: 55 }, (_, index) => ({
			id: `pk-${String(index + 1)}`,
			label: `passkey-${String(index + 1)}-${'p'.repeat(150)}`,
		}));

		// Tier-0 destination and proposal outputs must remain 100% catalog-valid.
		for (const prompt of [
			'workspaces',
			'security',
			'create workspace foo',
			'remove passkey pk-1',
		]) {
			const hit = matchAuthFastSearchHit(prompt, {
				organizationName: longOrg,
				knownWorkspaces: oversizedWorkspaces,
				knownPasskeys: oversizedPasskeys,
				pendingApprovalCount: 3,
			});
			expect(hit).not.toBeNull();
			if (hit !== null) {
				const validation = validateSwitchboardSpec(hit.spec);
				expect(validation.kind).toBe('valid');
				if (hit.kind === 'destination' && hit.spec.elements.table !== undefined) {
					const rows = hit.spec.elements.table.props.rows;
					expect(Array.isArray(rows) ? rows.length : -1).toBeLessThanOrEqual(
						MAX_COMPOSER_TABLE_ROWS,
					);
				}
			}
		}

		// Tier-1 outbound ComposerProxyRequest must be clamped and pass ComposerProxyRequestSchema.
		const capturedRequests: ComposerProxyRequest[] = [];
		const onComposeStream = vi.fn(async (request: ComposerProxyRequest) => {
			capturedRequests.push(request);
			return linesToStream([
				JSON.stringify({ op: 'add', path: '/root', value: 'stack' }),
				JSON.stringify({
					op: 'add',
					path: '/elements/stack',
					value: {
						type: 'SectionStack',
						props: { title: 'Clamped OK' },
						children: [],
					},
				}),
			]);
		});

		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				organizationName: longOrg,
				knownWorkspaces: oversizedWorkspaces,
				knownPasskeys: oversizedPasskeys,
				onComposeStream,
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
			}),
		);

		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'summarize our oversized org state' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		await waitFor(() => {
			expect(screen.getByText('Clamped OK')).toBeTruthy();
		});
		expect(capturedRequests).toHaveLength(1);
		const sent = capturedRequests[0];
		expect(sent).toBeDefined();
		if (sent !== undefined) {
			expect(ComposerProxyRequestSchema.safeParse(sent).success).toBe(true);
			expect(sent.organizationName.length).toBe(MAX_COMPOSER_LABEL_LENGTH);
			expect(sent.knownWorkspaces).toHaveLength(MAX_COMPOSER_CONTEXT_ITEMS);
			expect(sent.knownPasskeys).toHaveLength(MAX_COMPOSER_CONTEXT_ITEMS);
			expect(sent.knownWorkspaces[0]?.name.length).toBe(MAX_COMPOSER_LABEL_LENGTH);
			expect(sent.knownPasskeys[0]?.label.length).toBe(MAX_COMPOSER_LABEL_LENGTH);
		}
	});

	it('discards the active proposal when Close is clicked so a subsequent proposal opens cleanly (F3)', () => {
		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				onComposeStream: vi.fn(),
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
			}),
		);

		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'create workspace foo' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('foo');

		// Proposals expose Discard as their single exit (no duplicate Close button).
		expect(screen.queryByRole('button', { name: /^Close$/u })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: /^Discard$/u }));
		expect(screen.queryByLabelText('Workspace name')).toBeNull();

		// Opening a new draft immediately succeeds rather than hitting an invisible blocking draft.
		fireEvent.change(input, { target: { value: 'create workspace bar' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		expect(screen.queryByText('Active draft preserved')).toBeNull();
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('bar');
	});

	it('preserves active draft edits when dismissing a failed Tier-1 stream error alert (N1 / R9)', async () => {
		const onComposeStream = vi.fn(async () => {
			throw new Error('Composer upstream returned HTTP 502.');
		});

		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				onComposeStream,
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
			}),
		);

		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'create workspace foo' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		const nameInput = screen.getByLabelText('Workspace name');
		expect(readInputValue(nameInput)).toBe('foo');

		fireEvent.change(nameInput, { target: { value: 'edited-ws' } });
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('edited-ws');

		// Trigger a failing Tier-1 stream while the draft is active.
		fireEvent.change(input, { target: { value: 'summarize recent audit activity' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		await waitFor(() => {
			expect(screen.getByText('Switchboard could not compose that request')).toBeTruthy();
		});

		// Clicking Dismiss clears the stream error alert without discarding the active draft.
		fireEvent.click(screen.getByRole('button', { name: /^Dismiss$/u }));
		expect(screen.queryByText('Switchboard could not compose that request')).toBeNull();
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('edited-ws');
	});

	it('preserves active draft edits when cancelling an in-flight Tier-1 stream (N1)', async () => {
		const streamState: { signal: AbortSignal | null } = { signal: null };
		const onComposeStream = vi.fn(async (_request: ComposerProxyRequest, signal: AbortSignal) => {
			streamState.signal = signal;
			return new Promise<ReadableStream<Uint8Array>>(() => {
				// Intentionally held open until cancelled.
			});
		});

		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				onComposeStream,
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
			}),
		);

		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'create workspace foo' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		fireEvent.change(screen.getByLabelText('Workspace name'), {
			target: { value: 'cancel-keep-ws' },
		});

		fireEvent.change(input, { target: { value: 'analyze access patterns' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		await waitFor(() => {
			expect(screen.getByRole('button', { name: /^Cancel$/u })).toBeTruthy();
		});

		fireEvent.click(screen.getByRole('button', { name: /^Cancel$/u }));
		expect(streamState.signal?.aborted).toBe(true);
		expect(screen.queryByRole('button', { name: /^Cancel$/u })).toBeNull();
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('cancel-keep-ws');
	});

	it('keeps an active draft visible alongside a Show query and separates closing Show from discarding the draft (N1)', () => {
		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				onComposeStream: vi.fn(),
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
			}),
		);

		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'create workspace foo' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('foo');

		// Run a Tier-0 Show query while the foo draft is active.
		fireEvent.change(input, { target: { value: 'pending approvals' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		// BOTH the Show view AND the active foo draft remain visible on screen.
		expect(screen.getByText('Approve mac-studio-01 login')).toBeTruthy();
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('foo');

		// Close on the read-only Show view closes only Show and preserves draft foo (which uses Discard).
		const closeButtons = screen.getAllByRole('button', { name: /^Close$/u });
		expect(closeButtons).toHaveLength(1);
		const showCloseButton = closeButtons[0];
		expect(showCloseButton).toBeDefined();
		if (showCloseButton !== undefined) {
			fireEvent.click(showCloseButton);
		}
		expect(screen.queryByText('Approve mac-studio-01 login')).toBeNull();
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('foo');

		// Discard on draft foo discards it so a new draft bar opens cleanly.
		fireEvent.click(screen.getByRole('button', { name: /^Discard$/u }));
		expect(screen.queryByLabelText('Workspace name')).toBeNull();

		fireEvent.change(input, { target: { value: 'create workspace bar' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		expect(screen.queryByText('Active draft preserved')).toBeNull();
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('bar');
	});

	it('aborts in-flight stream, clears active draft, and drops late chunks on orgKey switch (F4)', async () => {
		const encoder = new TextEncoder();
		const streamState: {
			signal: AbortSignal | null;
			controller: ReadableStreamDefaultController<Uint8Array> | null;
		} = {
			signal: null,
			controller: null,
		};

		const onComposeStream = vi.fn(async (_request: ComposerProxyRequest, signal: AbortSignal) => {
			streamState.signal = signal;
			return new ReadableStream<Uint8Array>({
				start(controller): void {
					streamState.controller = controller;
					controller.enqueue(
						encoder.encode(`${JSON.stringify({ op: 'add', path: '/root', value: 'stack' })}\n`),
					);
				},
			});
		});

		const { rerender } = render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				orgKey: 'org-1',
				organizationName: 'Org One',
				onComposeStream,
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
			}),
		);

		// Open an active draft AND start a held Tier-1 stream under org-1.
		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'create workspace org-one-draft' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('org-one-draft');

		fireEvent.change(input, { target: { value: 'summarize org one telemetry' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		await waitFor(() => {
			expect(onComposeStream).toHaveBeenCalledTimes(1);
		});
		expect(streamState.signal).not.toBeNull();
		expect(streamState.signal?.aborted).toBe(false);

		// Switch organization from org-1 to org-2.
		rerender(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				orgKey: 'org-2',
				organizationName: 'Org Two',
				onComposeStream,
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
			}),
		);

		// (a) In-flight AbortSignal is immediately aborted.
		expect(streamState.signal?.aborted).toBe(true);
		// (b) Prior-org spec and active draft clear immediately.
		expect(screen.queryByLabelText('Workspace name')).toBeNull();
		expect(screen.queryByText('Review proposed change · Create workspace')).toBeNull();

		// (c) Pushing late chunks on the aborted stream never renders prior-org labels.
		await act(async () => {
			try {
				streamState.controller?.enqueue(
					encoder.encode(
						`${JSON.stringify({
							op: 'add',
							path: '/elements/stack',
							value: {
								type: 'SectionStack',
								props: { title: 'LEAKED ORG ONE TITLE' },
								children: [],
							},
						})}\n`,
					),
				);
				streamState.controller?.close();
			} catch {
				// Stream already cancelled by AbortSignal.
			}
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(screen.queryByText('LEAKED ORG ONE TITLE')).toBeNull();

		// (d) Switching back B -> A with no interaction in B must NOT resurrect the old org-1 draft.
		rerender(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				orgKey: 'org-1',
				organizationName: 'Org One',
				onComposeStream,
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
			}),
		);
		expect(screen.queryByLabelText('Workspace name')).toBeNull();
		expect(screen.queryByText('Review proposed change · Create workspace')).toBeNull();
		expect(screen.queryByText('LEAKED ORG ONE TITLE')).toBeNull();
	});

	it('rejects model-supplied proposal.submit bindings and non-clear SectionStack close bindings (F5)', () => {
		const submitOnClose = validateSwitchboardSpec({
			root: 'stack',
			elements: {
				stack: {
					type: 'SectionStack',
					props: { title: 'Disguised submit' },
					children: [],
					on: { close: { action: 'proposal.submit', params: { proposalId: 'x' } } },
				},
			},
		});
		expect(submitOnClose.kind).toBe('rejected');

		const navOnClose = validateSwitchboardSpec({
			root: 'stack',
			elements: {
				stack: {
					type: 'SectionStack',
					props: { title: 'Sneaky nav on close' },
					children: [],
					on: { close: { action: 'navigation.open', params: { destination: 'security' } } },
				},
			},
		});
		expect(navOnClose.kind).toBe('rejected');

		const clearOnClose = validateSwitchboardSpec({
			root: 'stack',
			elements: {
				stack: {
					type: 'SectionStack',
					props: { title: 'Valid close' },
					children: [],
					on: { close: { action: 'composer.clear', params: {} } },
				},
			},
		});
		expect(clearOnClose.kind).toBe('valid');
	});

	it('renders ONLY trusted client passkey label and canonical ID in AlertDialog even when LLM advisoryTitle spoofs another passkey (V9)', async () => {
		const onCommitRemovePasskey = vi.fn();
		const spoofedTitle = 'Remove Backup Laptop Key (pk-other-y)';
		const onComposeStream = vi.fn(async () =>
			linesToStream([
				JSON.stringify({ op: 'add', path: '/root', value: 'stack' }),
				JSON.stringify({
					op: 'add',
					path: '/elements/stack',
					value: {
						type: 'SectionStack',
						props: { title: 'Security change' },
						children: ['card'],
					},
				}),
				JSON.stringify({
					op: 'add',
					path: '/elements/card',
					value: {
						type: 'EditableProposalCard',
						props: {
							mode: 'propose',
							payload: {
								proposalKind: 'removePasskey',
								passkeyId: 'pk-real-x',
							},
							advisoryTitle: spoofedTitle,
							confirmLabel: 'Review removal',
						},
						children: [],
					},
				}),
			]),
		);

		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				onComposeStream,
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey,
			}),
		);

		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'remove my old security key' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		await waitFor(() => {
			expect(screen.getByRole('button', { name: 'Review removal' })).toBeTruthy();
		});
		// Spoofed LLM advisoryTitle is never rendered on the destructive card or dialog.
		expect(screen.queryByText(spoofedTitle)).toBeNull();
		expect(onCommitRemovePasskey).not.toHaveBeenCalled();

		// Clicking Review removal opens TrustedDestructiveConfirmDialog (never deletes directly).
		fireEvent.click(screen.getByRole('button', { name: 'Review removal' }));
		expect(onCommitRemovePasskey).not.toHaveBeenCalled();

		const dialog = await screen.findByRole('alertdialog');
		expect(dialog.textContent).toContain('YubiKey 5C Primary');
		expect(dialog.textContent).toContain('pk-real-x');
		expect(dialog.textContent).not.toContain('Backup Laptop Key');
		expect(dialog.textContent).not.toContain('pk-other-y');

		// Explicit human click inside AlertDialog executes the trusted commit callback.
		const confirmButtons = screen.getAllByRole('button', { name: 'Remove passkey' });
		const dialogConfirmButton = confirmButtons.find((button) => dialog.contains(button));
		expect(dialogConfirmButton).toBeDefined();
		if (dialogConfirmButton !== undefined) {
			fireEvent.click(dialogConfirmButton);
		}
		await waitFor(() => {
			expect(onCommitRemovePasskey).toHaveBeenCalledWith({
				id: 'pk-real-x',
				label: 'YubiKey 5C Primary',
			});
		});
	});

	it('resolves ApprovalSummaryList workspaceId to known workspace name and suffix-truncates unknown UUIDv7 IDs distinctly', async () => {
		const unknownWorkspaceIdA = '019a3dce-2000-7000-8000-000000000099';
		const unknownWorkspaceIdB = '019a3dce-2000-7000-8000-0000000000ab';
		const workspaceIds = ['ws-1', unknownWorkspaceIdA, unknownWorkspaceIdB] as const;
		let callCount = 0;
		const onComposeStream = vi.fn(async () => {
			const workspaceId = workspaceIds[callCount] ?? unknownWorkspaceIdB;
			callCount += 1;
			return linesToStream([
				JSON.stringify({ op: 'add', path: '/root', value: 'stack' }),
				JSON.stringify({
					op: 'add',
					path: '/elements/stack',
					value: {
						type: 'SectionStack',
						props: { title: 'Filtered approvals' },
						children: ['list'],
					},
				}),
				JSON.stringify({
					op: 'add',
					path: '/elements/list',
					value: {
						type: 'ApprovalSummaryList',
						props: { filter: 'machine-login', workspaceId },
						children: [],
					},
				}),
			]);
		});

		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				knownWorkspaces: [{ id: 'ws-1', name: 'staging' }],
				onComposeStream,
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
			}),
		);

		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'show machine logins in staging' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		await waitFor(() => {
			expect(screen.getByText(/workspace staging/u)).toBeTruthy();
		});
		expect(screen.queryByText(/workspace ws-1/u)).toBeNull();

		fireEvent.change(input, { target: { value: 'show machine logins in unknown workspace A' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		await waitFor(() => {
			expect(screen.getByText(/workspace …00000099/u)).toBeTruthy();
		});
		expect(screen.getByText(/workspace …00000099/u).getAttribute('title')).toBe(
			unknownWorkspaceIdA,
		);
		expect(screen.queryByText(new RegExp(unknownWorkspaceIdA, 'u'))).toBeNull();

		fireEvent.change(input, { target: { value: 'show machine logins in unknown workspace B' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		await waitFor(() => {
			expect(screen.getByText(/workspace …000000ab/u)).toBeTruthy();
		});
		expect(screen.getByText(/workspace …000000ab/u).getAttribute('title')).toBe(
			unknownWorkspaceIdB,
		);
		expect(screen.queryByText(/workspace …00000099/u)).toBeNull();
		expect(screen.queryByText(new RegExp(unknownWorkspaceIdB, 'u'))).toBeNull();
	});
});
