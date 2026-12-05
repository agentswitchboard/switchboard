// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	ComposerProxyRequestSchema,
	MAX_COMPOSER_CONTEXT_ITEMS,
	MAX_COMPOSER_LABEL_LENGTH,
	serializeSwitchboardViewToFrames,
	type ComposerProxyRequest,
	type SwitchboardComposedView,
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

function stage(): Element | null {
	return document.querySelector('[data-sb-page-stage]');
}

/** The element wrapping the page content inside the stage (carries `inert` while engaged). */
function pageContentWrapper(): Element | null {
	return screen.getByRole('button', { name: 'Page action', hidden: true }).parentElement;
}

async function* linesToStream(lines: readonly string[]): AsyncGenerator<string> {
	for (const line of lines) {
		yield `${line}\n`;
	}
}

function viewToStream(view: SwitchboardComposedView): AsyncGenerator<string> {
	return linesToStream(
		serializeSwitchboardViewToFrames(view).map((frame) => JSON.stringify(frame)),
	);
}

/** Commit promise the test settles explicitly, so settlement order is deterministic. */
function createDeferredCommit(): {
	readonly promise: Promise<void>;
	readonly resolve: () => void;
	readonly reject: (error: Error) => void;
} {
	let resolve: () => void = () => undefined;
	let reject: (error: Error) => void = () => undefined;
	const promise = new Promise<void>((innerResolve, innerReject) => {
		resolve = (): void => {
			innerResolve();
		};
		reject = innerReject;
	});
	return { promise, resolve, reject };
}

describe('SwitchboardRequestBarPanel two-tier Request Bar, DetailDrawerHost, max-1 draft, and adversarial AlertDialog', () => {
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
		// Option A: the destination previews inline with no navigation until the explicit CTA.
		expect(onOpenDestination).not.toHaveBeenCalled();
		expect(screen.getByText('Registered passkeys')).toBeTruthy();
		expect(screen.getByText('YubiKey 5C Primary')).toBeTruthy();
		expect(screen.queryByText('Composed')).toBeNull();
		expect(screen.getByRole('button', { name: 'Clear filter' })).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Open Security page' }));
		expect(onOpenDestination).toHaveBeenCalledOnce();
		expect(onOpenDestination).toHaveBeenCalledWith('security');
	});

	it('drops the destination CTA once a non-destination view replaces the preview', () => {
		const onOpenDestination = vi.fn();
		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				onComposeStream: vi.fn(),
				onOpenDestination,
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
			}),
		);

		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'approvals' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		expect(screen.getByRole('button', { name: 'Open Approvals page' })).toBeTruthy();

		fireEvent.change(input, { target: { value: 'staging' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		expect(screen.getByText('Workspace: staging')).toBeTruthy();
		expect(screen.queryByRole('button', { name: /^Open .* page$/u })).toBeNull();
		expect(onOpenDestination).not.toHaveBeenCalled();
	});

	it('returns control to the page from an open draft on backdrop click or Escape while preserving the draft until Discard', () => {
		const onEngagedChange = vi.fn();
		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				onComposeStream: vi.fn(),
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
				onEngagedChange,
				pageContent: createElement('button', { type: 'button' }, 'Page action'),
			}),
		);
		const input = screen.getByLabelText('Request Bar');

		// Open a draft and edit it: the bar engages and the page goes inert.
		fireEvent.change(input, { target: { value: 'create workspace keep-me' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		fireEvent.change(screen.getByLabelText('Workspace name'), {
			target: { value: 'keep-me-edited' },
		});
		expect(stage()?.getAttribute('data-sb-page-stage')).toBe('engaged');
		expect(pageContentWrapper()?.hasAttribute('inert')).toBe(true);

		// Backdrop click returns to the page; the draft stays with its edits.
		const backdrop = document.querySelector('[data-sb-page-backdrop]');
		expect(backdrop).not.toBeNull();
		if (backdrop !== null) {
			fireEvent.click(backdrop);
		}
		expect(stage()?.getAttribute('data-sb-page-stage')).toBe('idle');
		expect(pageContentWrapper()?.hasAttribute('inert')).toBe(false);
		expect(onEngagedChange).toHaveBeenLastCalledWith(false);
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('keep-me-edited');

		// A new inline view re-engages; Escape clears it and returns to the page, draft intact.
		fireEvent.change(input, { target: { value: 'approvals' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		expect(stage()?.getAttribute('data-sb-page-stage')).toBe('engaged');
		expect(screen.getByText('Approve mac-studio-01 login')).toBeTruthy();
		fireEvent.keyDown(document.body, { key: 'Escape' });
		expect(stage()?.getAttribute('data-sb-page-stage')).toBe('idle');
		expect(screen.queryByText('Approve mac-studio-01 login')).toBeNull();
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('keep-me-edited');

		// Only an explicit Discard removes the draft.
		fireEvent.click(screen.getByRole('button', { name: /^Discard$/u }));
		expect(screen.queryByLabelText('Workspace name')).toBeNull();
		expect(stage()?.getAttribute('data-sb-page-stage')).toBe('idle');
	});

	it('dims the page while engaged and returns to it on backdrop click or Escape, but not while a dialog is open', () => {
		const onEngagedChange = vi.fn();
		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				onComposeStream: vi.fn(),
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
				onEngagedChange,
				pageContent: createElement('button', { type: 'button' }, 'Page action'),
			}),
		);

		expect(stage()?.getAttribute('data-sb-page-stage')).toBe('idle');
		expect(onEngagedChange).toHaveBeenLastCalledWith(false);

		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'approvals' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		expect(stage()?.getAttribute('data-sb-page-stage')).toBe('engaged');
		expect(onEngagedChange).toHaveBeenLastCalledWith(true);
		expect(
			screen.getByRole('button', { name: 'Click dimmed page or press Esc to return' }),
		).toBeTruthy();

		const backdrop = document.querySelector('[data-sb-page-backdrop]');
		expect(backdrop).not.toBeNull();
		if (backdrop !== null) {
			fireEvent.click(backdrop);
		}
		expect(stage()?.getAttribute('data-sb-page-stage')).toBe('idle');
		expect(screen.queryByText('Approve mac-studio-01 login')).toBeNull();

		fireEvent.change(input, { target: { value: 'approvals' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		expect(stage()?.getAttribute('data-sb-page-stage')).toBe('engaged');

		const openDialog = document.createElement('div');
		openDialog.setAttribute('role', 'dialog');
		document.body.append(openDialog);
		try {
			fireEvent.keyDown(document.body, { key: 'Escape' });
			expect(stage()?.getAttribute('data-sb-page-stage')).toBe('engaged');
		} finally {
			openDialog.remove();
		}

		fireEvent.keyDown(document.body, { key: 'Escape' });
		expect(stage()?.getAttribute('data-sb-page-stage')).toBe('idle');
		expect(onEngagedChange).toHaveBeenLastCalledWith(false);
	});

	it('streams Tier-1 Clarify choices, triggers retryable failure alert on malformed frame, and keeps local fast-search usable', async () => {
		let callCount = 0;
		const onComposeStream = vi.fn(async (_request: ComposerProxyRequest) => {
			callCount += 1;
			if (callCount === 1) {
				return linesToStream(['NOT JSON PROSE LEAK']);
			}
			return viewToStream({
				mode: 'clarify',
				title: 'Clarify your request',
				subtitle: null,
				clarify: {
					kind: 'clarifyChoices',
					question: 'Which action did you mean?',
					choices: [
						{
							targetKind: 'approval',
							targetTitle: 'Staging approvals',
							targetSubtitle: '1 waiting',
							actionLabel: 'Review',
							destructive: false,
							refinedPrompt: 'Show approvals for staging',
						},
						{
							targetKind: 'workspace',
							targetTitle: 'Staging workspace',
							targetSubtitle: null,
							actionLabel: 'Create',
							destructive: false,
							refinedPrompt: 'Create workspace staging',
						},
					],
				},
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
		fireEvent.change(input, { target: { value: 'help me clean up things' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		await waitFor(() => {
			expect(screen.getByText('Switchboard could not compose that request')).toBeTruthy();
		});

		fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
		await waitFor(() => {
			expect(screen.getByRole('button', { name: 'Review Staging approvals' })).toBeTruthy();
			expect(screen.getByRole('button', { name: 'Create Staging workspace' })).toBeTruthy();
		});
		const approvalRow = screen.getByText('Staging approvals').closest('li');
		expect(approvalRow?.getAttribute('data-sb-clarify-target')).toBe('approval');
		expect(approvalRow?.textContent).toContain('1 waiting');
		expect(screen.getByText('Composed')).toBeTruthy();
		expect(onComposeStream).toHaveBeenCalledTimes(2);

		fireEvent.click(screen.getByRole('button', { name: 'Create Staging workspace' }));
		await waitFor(() => {
			expect(onComposeStream).toHaveBeenCalledTimes(3);
			expect(document.querySelector('[data-sb-stream-phase="clarified"]')).not.toBeNull();
		});
		expect(onComposeStream.mock.calls[2]?.[0].prompt).toBe('Create workspace staging');

		fireEvent.click(screen.getByRole('button', { name: 'Approvals' }));
		expect(screen.getByText('Approve mac-studio-01 login')).toBeTruthy();
		expect(screen.queryByText('Composed')).toBeNull();
	});

	it('blocks an overlapping second Propose draft while preserving the first draft until discarded (R9)', async () => {
		const onComposeStream = vi.fn(async () =>
			viewToStream({
				mode: 'propose',
				title: 'Second proposal',
				subtitle: null,
				proposal: {
					kind: 'editableProposal',
					payload: {
						proposalKind: 'createWorkspace',
						name: 'second-ws',
						description: 'Should be blocked',
					},
					advisoryTitle: 'Second workspace',
					confirmLabel: 'Create second',
				},
			}),
		);

		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				onComposeStream,
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
			}),
		);

		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'create workspace alpha-draft' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('alpha-draft');

		fireEvent.change(input, { target: { value: 'please draft another workspace for analytics' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		await waitFor(() => {
			expect(screen.getByText('Active draft preserved')).toBeTruthy();
		});
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('alpha-draft');
	});

	it('clamps >50 workspaces/passkeys and >120-char names in outbound Tier-1 compose requests', async () => {
		const longOrg = `Org-${'x'.repeat(150)}`;
		const oversizedWorkspaces = Array.from({ length: 55 }, (_, index) => ({
			id: `ws-${String(index + 1)}`,
			name: `workspace-${String(index + 1)}-${'w'.repeat(150)}`,
		}));
		const oversizedPasskeys = Array.from({ length: 55 }, (_, index) => ({
			id: `pk-${String(index + 1)}`,
			label: `passkey-${String(index + 1)}-${'p'.repeat(150)}`,
		}));

		const capturedRequests: ComposerProxyRequest[] = [];
		const onComposeStream = vi.fn(async (request: ComposerProxyRequest) => {
			capturedRequests.push(request);
			return viewToStream({
				mode: 'show',
				title: 'Clamped OK',
				subtitle: null,
				sections: [
					{
						kind: 'statusNotice',
						tone: 'info',
						title: 'Clamped',
						detail: 'Context fits within bounds.',
					},
				],
			});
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
		const sent = capturedRequests[0];
		expect(sent).toBeDefined();
		if (sent !== undefined) {
			expect(ComposerProxyRequestSchema.safeParse(sent).success).toBe(true);
			expect(sent.organizationName.length).toBe(MAX_COMPOSER_LABEL_LENGTH);
			expect(sent.knownWorkspaces).toHaveLength(MAX_COMPOSER_CONTEXT_ITEMS);
			expect(sent.knownPasskeys).toHaveLength(MAX_COMPOSER_CONTEXT_ITEMS);
		}
	});

	it('preserves active draft edits across failed streams, cancelled streams, and separate Show views', async () => {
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
		fireEvent.change(screen.getByLabelText('Workspace name'), { target: { value: 'edited-ws' } });

		fireEvent.change(input, { target: { value: 'summarize recent audit activity' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		await waitFor(() => {
			expect(screen.getByText('Switchboard could not compose that request')).toBeTruthy();
		});
		fireEvent.click(screen.getByRole('button', { name: /^Dismiss$/u }));
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('edited-ws');

		// Show view coexists with draft; Close removes only Show.
		fireEvent.change(input, { target: { value: 'pending approvals' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		expect(screen.getByText('Approve mac-studio-01 login')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: /^Close$/u }));
		expect(screen.queryByText('Approve mac-studio-01 login')).toBeNull();
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('edited-ws');

		// Discard clears draft so a new proposal opens cleanly.
		fireEvent.click(screen.getByRole('button', { name: /^Discard$/u }));
		expect(screen.queryByLabelText('Workspace name')).toBeNull();
		fireEvent.change(input, { target: { value: 'create workspace bar' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('bar');
	});

	it('aborts in-flight stream, clears active draft and drawer, and drops late chunks on orgKey switch', async () => {
		const encoder = new TextEncoder();
		const streamState: {
			signal: AbortSignal | null;
			controller: ReadableStreamDefaultController<Uint8Array> | null;
		} = { signal: null, controller: null };

		const onComposeStream = vi.fn(async (_request: ComposerProxyRequest, signal: AbortSignal) => {
			streamState.signal = signal;
			return new ReadableStream<Uint8Array>({
				start(controller): void {
					streamState.controller = controller;
					controller.enqueue(
						encoder.encode(
							`${JSON.stringify({ type: 'root', mode: 'show', title: 'Org One', subtitle: null, size: null })}\n`,
						),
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

		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'create workspace org-one-draft' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		fireEvent.change(input, { target: { value: 'summarize org one telemetry' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		await waitFor(() => {
			expect(onComposeStream).toHaveBeenCalledTimes(1);
		});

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

		expect(streamState.signal?.aborted).toBe(true);
		expect(screen.queryByLabelText('Workspace name')).toBeNull();

		await act(async () => {
			try {
				streamState.controller?.enqueue(
					encoder.encode(
						`${JSON.stringify({
							type: 'section',
							section: {
								kind: 'statusNotice',
								tone: 'info',
								title: 'LEAKED ORG ONE TITLE',
								detail: 'Should never appear',
							},
						})}\n${JSON.stringify({ type: 'done' })}\n`,
					),
				);
				streamState.controller?.close();
			} catch {
				// Stream already cancelled.
			}
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(screen.queryByText('LEAKED ORG ONE TITLE')).toBeNull();
	});

	it.each([
		{ settlement: 'resolve', switchPath: ['org-b'] },
		{ settlement: 'reject', switchPath: ['org-b'] },
		{ settlement: 'resolve', switchPath: ['org-b', 'org-a'] },
		{ settlement: 'reject', switchPath: ['org-b', 'org-a'] },
	] as const)(
		'ignores a stale org-a workspace commit settling ($settlement) after in-place switch org-a -> $switchPath, keeping the live draft edits and stream (R3 P2-2, R4 P2-1 ABA)',
		async ({ settlement, switchPath }) => {
			const commit = createDeferredCommit();
			const onCommitCreateWorkspace = vi.fn(() => commit.promise);
			const encoder = new TextEncoder();
			const liveStream: { signal: AbortSignal | null } = { signal: null };
			const onComposeStream = vi.fn(async (_request: ComposerProxyRequest, signal: AbortSignal) => {
				liveStream.signal = signal;
				return new ReadableStream<Uint8Array>({
					start(controller): void {
						controller.enqueue(
							encoder.encode(
								`${JSON.stringify({ type: 'root', mode: 'show', title: 'Live org', subtitle: null, size: null })}\n`,
							),
						);
					},
				});
			});
			const panelForOrg = (orgKey: string): ReactElement =>
				createElement(SwitchboardRequestBarPanel, {
					...baseContext,
					orgKey,
					onComposeStream,
					onCommitCreateWorkspace,
					onCommitRemovePasskey: vi.fn(),
				});

			// org-a: submit a workspace commit that stays pending.
			const { rerender } = render(panelForOrg('org-a'));
			const input = screen.getByLabelText('Request Bar');
			fireEvent.change(input, { target: { value: 'create workspace org-a-ws' } });
			fireEvent.keyDown(input, { key: 'Enter' });
			fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
			expect(onCommitCreateWorkspace).toHaveBeenCalledWith({ name: 'org-a-ws', description: '' });

			// In-place switch (org-b, or org-b then back to org-a for ABA): open + edit a fresh draft,
			// then start a live stream in the org the panel ends on.
			for (const nextOrgKey of switchPath) {
				rerender(panelForOrg(nextOrgKey));
			}
			fireEvent.change(input, { target: { value: 'create workspace live-new-draft' } });
			fireEvent.keyDown(input, { key: 'Enter' });
			fireEvent.change(screen.getByLabelText('Workspace name'), {
				target: { value: 'live-edited' },
			});
			fireEvent.change(input, { target: { value: 'summarize live org telemetry' } });
			fireEvent.keyDown(input, { key: 'Enter' });
			await waitFor(() => {
				expect(onComposeStream).toHaveBeenCalledTimes(1);
			});

			// Settle org-a's stale commit; the panel's continuation runs before this await resumes.
			await act(async () => {
				if (settlement === 'resolve') {
					commit.resolve();
				} else {
					commit.reject(new Error('Late org-a commit failure'));
				}
				await commit.promise.catch(() => undefined);
				await Promise.resolve();
			});

			expect(readInputValue(screen.getByLabelText('Workspace name'))).toBe('live-edited');
			expect(screen.queryByText('Could not submit proposal')).toBeNull();
			expect(screen.queryByText('Late org-a commit failure')).toBeNull();
			expect(liveStream.signal?.aborted).toBe(false);
			expect(onComposeStream).toHaveBeenCalledTimes(1);
		},
	);

	it('renders ONLY trusted client passkey label and canonical ID in AlertDialog even when LLM advisoryTitle spoofs another passkey (V9)', async () => {
		const onCommitRemovePasskey = vi.fn();
		const spoofedTitle = 'Remove Backup Laptop Key (pk-other-y)';
		const onComposeStream = vi.fn(async () =>
			viewToStream({
				mode: 'propose',
				title: 'Security change',
				subtitle: null,
				proposal: {
					kind: 'editableProposal',
					payload: {
						proposalKind: 'removePasskey',
						passkeyId: 'pk-real-x',
					},
					advisoryTitle: spoofedTitle,
					confirmLabel: 'Review removal',
				},
			}),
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
		expect(screen.queryByText(spoofedTitle)).toBeNull();
		expect(onCommitRemovePasskey).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole('button', { name: 'Review removal' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(dialog.textContent).toContain('YubiKey 5C Primary');
		expect(dialog.textContent).toContain('pk-real-x');
		expect(dialog.textContent).not.toContain('Backup Laptop Key');
		expect(dialog.textContent).not.toContain('pk-other-y');

		const dialogConfirmButton = screen
			.getAllByRole('button', { name: 'Remove passkey' })
			.find((button) => dialog.contains(button));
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
			return viewToStream({
				mode: 'show',
				title: 'Filtered approvals',
				subtitle: null,
				sections: [
					{
						kind: 'approvalSummaryList',
						filter: 'machine-login',
						workspaceId,
					},
				],
			});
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

		fireEvent.change(input, { target: { value: 'show machine logins in unknown workspace B' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		await waitFor(() => {
			expect(screen.getByText(/workspace …000000ab/u)).toBeTruthy();
		});
		expect(screen.getByText(/workspace …000000ab/u).getAttribute('title')).toBe(
			unknownWorkspaceIdB,
		);
		expect(screen.queryByText(/workspace …00000099/u)).toBeNull();
	});
});
