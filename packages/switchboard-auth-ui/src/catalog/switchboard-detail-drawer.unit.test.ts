// @vitest-environment jsdom
import type { ComposerTimerAdapter } from '@agent-collaboration/switchboard-genui';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	serializeSwitchboardViewToFrames,
	type SwitchboardComposedView,
} from './switchboard-catalog';
import { SwitchboardRequestBarPanel } from './switchboard-request-bar-panel';

afterEach(() => {
	cleanup();
});

async function* viewToStream(view: SwitchboardComposedView): AsyncGenerator<string> {
	for (const frame of serializeSwitchboardViewToFrames(view)) {
		yield `${JSON.stringify(frame)}\n`;
	}
}

interface ControlledLineStream {
	readonly stream: ReadableStream<Uint8Array>;
	readonly push: (line: string) => void;
	readonly close: () => void;
	readonly cancelled: Promise<void>;
}

const utf8Encoder = new TextEncoder();

function createControlledLineStream(): ControlledLineStream {
	let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
	let closedOrCancelled = false;
	let resolveCancelled: (() => void) | null = null;
	const cancelled = new Promise<void>((resolve) => {
		resolveCancelled = resolve;
	});

	const stream = new ReadableStream<Uint8Array>({
		start(controller): void {
			controllerRef = controller;
		},
		cancel(): void {
			closedOrCancelled = true;
			resolveCancelled?.();
		},
	});

	return {
		stream,
		push: (line: string): void => {
			if (!closedOrCancelled) {
				controllerRef?.enqueue(utf8Encoder.encode(`${line}\n`));
			}
		},
		close: (): void => {
			if (!closedOrCancelled) {
				closedOrCancelled = true;
				controllerRef?.close();
			}
		},
		cancelled,
	};
}

function makeFakeTimer(): {
	readonly adapter: ComposerTimerAdapter;
	readonly fireAll: () => void;
} {
	const callbacks = new Set<() => void>();
	return {
		adapter: {
			scheduleTimeout: (callback) => {
				callbacks.add(callback);
				return (): void => {
					callbacks.delete(callback);
				};
			},
		},
		fireAll: (): void => {
			const pending = Array.from(callbacks);
			callbacks.clear();
			for (const cb of pending) {
				cb();
			}
		},
	};
}

describe('SwitchboardRequestBarPanel DetailDrawerHost integration (D1 + D2)', () => {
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

	it('opens Tier-0 inspect passkey in DetailDrawerHost and escalates safely through EditableProposal -> AlertDialog without mutating directly', async () => {
		const onComposeStream = vi.fn();
		const onCommitRemovePasskey = vi.fn();

		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				onComposeStream,
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey,
			}),
		);

		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'inspect passkey YubiKey 5C Primary' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		expect(onComposeStream).not.toHaveBeenCalled();
		expect(document.querySelectorAll('[data-sb-view="detail-drawer"]')).toHaveLength(1);
		expect(screen.getByText('Passkey: YubiKey 5C Primary')).toBeTruthy();
		expect(screen.getByText('pk-real-x')).toBeTruthy();

		// Escalate from drawer -> opens EditableProposal card, NEVER deletes directly.
		fireEvent.click(screen.getByRole('button', { name: 'Remove passkey' }));
		expect(onCommitRemovePasskey).not.toHaveBeenCalled();
		expect(document.querySelectorAll('[data-sb-view="detail-drawer"]')).toHaveLength(0);

		// Click proposal button -> opens TrustedDestructiveConfirmDialog.
		fireEvent.click(screen.getByRole('button', { name: 'Remove passkey' }));
		expect(onCommitRemovePasskey).not.toHaveBeenCalled();

		const dialog = await screen.findByRole('alertdialog');
		expect(dialog.textContent).toContain('YubiKey 5C Primary');
		expect(dialog.textContent).toContain('pk-real-x');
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

	it('streams Tier-1 detail-drawer with keyValueList + timelineList and enforces max-1 drawer stack replacement', async () => {
		let callCount = 0;
		const onComposeStream = vi.fn(async () => {
			callCount += 1;
			if (callCount === 1) {
				return viewToStream({
					mode: 'detail-drawer',
					title: 'Workspace staging audit',
					subtitle: 'Recent changes',
					size: 'lg',
					sections: [
						{
							kind: 'keyValueList',
							title: 'Overview',
							items: [{ label: 'Workspace ID', value: 'ws-staging', monospace: true }],
						},
						{
							kind: 'timelineList',
							title: 'Timeline',
							entries: [
								{
									timestamp: '5m ago',
									label: 'Policy checked',
									detail: 'All factors active',
									tone: 'info',
								},
							],
						},
					],
					escalateProposal: null,
				});
			}
			return viewToStream({
				mode: 'detail-drawer',
				title: 'Workspace production audit',
				subtitle: 'Production inspection',
				size: 'md',
				sections: [
					{
						kind: 'keyValueList',
						title: 'Overview',
						items: [{ label: 'Workspace ID', value: 'ws-prod', monospace: true }],
					},
				],
				escalateProposal: null,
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
		fireEvent.change(input, { target: { value: 'show audit timeline for staging' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		await waitFor(() => {
			expect(screen.getByText('Workspace staging audit')).toBeTruthy();
		});
		expect(screen.getByText('Policy checked')).toBeTruthy();
		expect(document.querySelectorAll('[data-sb-view="detail-drawer"]')).toHaveLength(1);

		// Opening a second detail-drawer replaces the first (max-1 drawer invariant).
		fireEvent.change(input, { target: { value: 'show audit timeline for production' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		await waitFor(() => {
			expect(screen.getByText('Workspace production audit')).toBeTruthy();
		});
		expect(screen.queryByText('Workspace staging audit')).toBeNull();
		expect(document.querySelectorAll('[data-sb-view="detail-drawer"]')).toHaveLength(1);
	});

	it('holds propose and detail-drawer escalation actions strictly read-only until done passes final validation (P1-1 + P2-1)', async () => {
		const proposalStream = createControlledLineStream();
		const drawerStream = createControlledLineStream();
		const malformedDrawerStream = createControlledLineStream();
		let streamCall = 0;
		const onComposeStream = vi.fn(async () => {
			streamCall += 1;
			if (streamCall === 1) return proposalStream.stream;
			if (streamCall === 2) return drawerStream.stream;
			return malformedDrawerStream.stream;
		});
		const onCommitCreateWorkspace = vi.fn();

		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				onComposeStream,
				onCommitCreateWorkspace,
				onCommitRemovePasskey: vi.fn(),
			}),
		);

		const input = screen.getByLabelText('Request Bar');
		// 1) Streamed `propose` MUST NOT render actionable buttons until `done` arrives.
		fireEvent.change(input, { target: { value: 'draft workspace qa-runners' } });
		fireEvent.keyDown(input, { key: 'Enter' });

		await waitFor(() => {
			expect(onComposeStream).toHaveBeenCalledTimes(1);
		});
		proposalStream.push(
			JSON.stringify({
				type: 'root',
				mode: 'propose',
				title: 'Create workspace qa-runners',
				subtitle: null,
				size: null,
			}),
		);
		proposalStream.push(
			JSON.stringify({
				type: 'section',
				section: {
					kind: 'editableProposal',
					payload: { proposalKind: 'createWorkspace', name: 'qa-runners', description: 'QA' },
					advisoryTitle: 'Create workspace qa-runners',
					confirmLabel: 'Create workspace',
				},
			}),
		);
		// Wait a tick and verify NO proposal button is rendered before `done`.
		await waitFor(() => {
			expect(screen.getByRole('status').textContent).toContain('Checking passkeys & approvals…');
			expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
		});
		expect(screen.queryByRole('button', { name: 'Create workspace' })).toBeNull();

		// Now release `done` -> proposal becomes actionable.
		proposalStream.push(JSON.stringify({ type: 'done' }));
		proposalStream.close();
		await waitFor(() => {
			expect(screen.getByRole('button', { name: 'Create workspace' })).toBeTruthy();
		});
		fireEvent.click(screen.getByRole('button', { name: 'Discard' }));

		// 2) Streamed `detail-drawer` opens header-only on frame 1 (P2-1), paints read-only sections,
		//    and withholds `escalate` button until `done` passes final validation (P1-1).
		fireEvent.change(input, { target: { value: 'audit yubikey passkey before removing' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		await waitFor(() => {
			expect(onComposeStream).toHaveBeenCalledTimes(2);
		});

		drawerStream.push(
			JSON.stringify({
				type: 'root',
				mode: 'detail-drawer',
				title: 'Passkey audit',
				subtitle: 'Streaming inspection',
				size: 'md',
			}),
		);
		await waitFor(() => {
			expect(screen.getByText('Passkey audit')).toBeTruthy();
			expect(screen.getByText('Loading details…')).toBeTruthy();
		});
		expect(screen.queryByRole('button', { name: 'Remove passkey' })).toBeNull();

		drawerStream.push(
			JSON.stringify({
				type: 'section',
				section: {
					kind: 'keyValueList',
					title: 'Metadata',
					items: [{ label: 'Passkey ID', value: 'pk-real-x', monospace: true }],
				},
			}),
		);
		await waitFor(() => {
			expect(screen.getByText('pk-real-x')).toBeTruthy();
			expect(screen.getByText('Completing inspection…')).toBeTruthy();
		});

		// Emit `escalate` while holding back `done`: escalation action MUST remain absent.
		drawerStream.push(
			JSON.stringify({
				type: 'escalate',
				proposal: {
					kind: 'editableProposal',
					payload: { proposalKind: 'removePasskey', passkeyId: 'pk-real-x' },
					advisoryTitle: 'Remove passkey YubiKey 5C Primary',
					confirmLabel: 'Remove passkey',
				},
			}),
		);
		expect(screen.queryByRole('button', { name: 'Remove passkey' })).toBeNull();

		// Release `done` -> escalation button appears.
		drawerStream.push(JSON.stringify({ type: 'done' }));
		drawerStream.close();
		await waitFor(() => {
			expect(screen.getByRole('button', { name: 'Remove passkey' })).toBeTruthy();
		});

		// 3) Malformed tail after `escalate` NEVER exposes the action and clears the stream-owned drawer (P1-1 + P1-2).
		fireEvent.change(input, { target: { value: 'audit passkey with broken tail' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		await waitFor(() => {
			expect(onComposeStream).toHaveBeenCalledTimes(3);
		});
		malformedDrawerStream.push(
			JSON.stringify({
				type: 'root',
				mode: 'detail-drawer',
				title: 'Broken audit',
				subtitle: null,
				size: 'md',
			}),
		);
		malformedDrawerStream.push(
			JSON.stringify({
				type: 'section',
				section: {
					kind: 'keyValueList',
					title: 'Meta',
					items: [{ label: 'ID', value: 'pk-real-x', monospace: true }],
				},
			}),
		);
		malformedDrawerStream.push(
			JSON.stringify({
				type: 'escalate',
				proposal: {
					kind: 'editableProposal',
					payload: { proposalKind: 'removePasskey', passkeyId: 'pk-real-x' },
					advisoryTitle: 'Remove',
					confirmLabel: 'Remove passkey',
				},
			}),
		);
		await waitFor(() => {
			expect(screen.getByText('Broken audit')).toBeTruthy();
		});
		expect(screen.queryByRole('button', { name: 'Remove passkey' })).toBeNull();

		malformedDrawerStream.push('not valid json tail');
		malformedDrawerStream.close();
		await waitFor(() => {
			expect(screen.queryByText('Broken audit')).toBeNull();
			expect(document.querySelectorAll('[data-sb-view="detail-drawer"]')).toHaveLength(0);
		});
		expect(screen.queryByRole('button', { name: 'Remove passkey' })).toBeNull();
	});

	it('retires stream on mid-stream drawer close, clears stream drawer on timeout while preserving active draft, clears stale inline override, and unmounts mounted drawer on org switch (P1-2 + P2-1)', async () => {
		const showStream = createControlledLineStream();
		const closeableDrawerStream = createControlledLineStream();
		const stalledDrawerStream = createControlledLineStream();
		let streamIndex = 0;
		const onComposeStream = vi.fn(async () => {
			streamIndex += 1;
			if (streamIndex === 1) return showStream.stream;
			if (streamIndex === 2) return closeableDrawerStream.stream;
			return stalledDrawerStream.stream;
		});
		const timer = makeFakeTimer();

		const { rerender } = render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				onComposeStream,
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
				streamTimeoutMs: 5000,
				streamTimer: timer.adapter,
			}),
		);

		const input = screen.getByLabelText('Request Bar');

		// P2-1: Open a Tier-0 read-only `show` view, then start a Tier-1 `show` stream and verify progressive paint is NOT suppressed by stale `activeViewOverride`.
		fireEvent.change(input, { target: { value: 'pending approvals' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		expect(screen.getByText('1 pending approval in Sunstack')).toBeTruthy();

		fireEvent.change(input, { target: { value: 'summarize workspace policies' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		await waitFor(() => {
			expect(onComposeStream).toHaveBeenCalledTimes(1);
		});
		showStream.push(
			JSON.stringify({
				type: 'root',
				mode: 'show',
				title: 'Live policy summary',
				subtitle: null,
				size: null,
			}),
		);
		showStream.push(
			JSON.stringify({
				type: 'section',
				section: {
					kind: 'statusNotice',
					tone: 'info',
					title: 'Progressive section 1',
					detail: 'Painted before done.',
				},
			}),
		);
		await waitFor(() => {
			expect(screen.getByText('Progressive section 1')).toBeTruthy();
		});
		showStream.push(JSON.stringify({ type: 'done' }));
		showStream.close();

		// P1-2: Closing a streaming drawer retires the stream so late frames never reopen it.
		fireEvent.change(input, { target: { value: 'stream drawer to close early' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		await waitFor(() => {
			expect(onComposeStream).toHaveBeenCalledTimes(2);
		});
		closeableDrawerStream.push(
			JSON.stringify({
				type: 'root',
				mode: 'detail-drawer',
				title: 'Dismissible drawer',
				subtitle: null,
				size: 'sm',
			}),
		);
		await waitFor(() => {
			expect(screen.getByText('Dismissible drawer')).toBeTruthy();
		});
		// R2 P2-1: Disambiguate Close inside the drawer element and await stream cancellation before asserting no-reopen.
		const drawerEl = document.querySelector<HTMLElement>('[data-sb-view="detail-drawer"]');
		expect(drawerEl).not.toBeNull();
		if (drawerEl !== null) {
			fireEvent.click(within(drawerEl).getByRole('button', { name: 'Close' }));
		}
		await waitFor(() => {
			expect(screen.queryByText('Dismissible drawer')).toBeNull();
		});
		await closeableDrawerStream.cancelled;
		// Late frames MUST NOT reopen the dismissed drawer.
		closeableDrawerStream.push(
			JSON.stringify({
				type: 'section',
				section: {
					kind: 'keyValueList',
					title: 'Late section',
					items: [{ label: 'Late', value: 'Should stay closed', monospace: false }],
				},
			}),
		);
		closeableDrawerStream.push(JSON.stringify({ type: 'done' }));
		closeableDrawerStream.close();
		await Promise.resolve();
		expect(screen.queryByText('Dismissible drawer')).toBeNull();
		expect(screen.queryByText('Should stay closed')).toBeNull();

		// P1-2: Open an active createWorkspace draft, start a streaming drawer that times out -> drawer clears while draft stays intact.
		fireEvent.change(input, { target: { value: 'create workspace' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		await waitFor(() => {
			expect(screen.getByRole('button', { name: 'Create workspace' })).toBeTruthy();
		});

		fireEvent.change(input, { target: { value: 'stalled drawer inspection' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		await waitFor(() => {
			expect(onComposeStream).toHaveBeenCalledTimes(3);
		});
		stalledDrawerStream.push(
			JSON.stringify({
				type: 'root',
				mode: 'detail-drawer',
				title: 'Stalled drawer',
				subtitle: null,
				size: 'md',
			}),
		);
		await waitFor(() => {
			expect(screen.getByText('Stalled drawer')).toBeTruthy();
		});
		timer.fireAll();
		await waitFor(() => {
			expect(screen.queryByText('Stalled drawer')).toBeNull();
		});
		// Active trusted draft survives stream timeout.
		expect(screen.getByRole('button', { name: 'Create workspace' })).toBeTruthy();
		stalledDrawerStream.close();

		// P1-2: Org switch unmounts a genuinely mounted detail-drawer.
		fireEvent.change(input, { target: { value: 'inspect staging' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		await waitFor(() => {
			expect(screen.getByText('Workspace: staging')).toBeTruthy();
		});
		rerender(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				orgKey: 'org-2',
				organizationName: 'Other Org',
				onComposeStream,
				onCommitCreateWorkspace: vi.fn(),
				onCommitRemovePasskey: vi.fn(),
				streamTimeoutMs: 5000,
				streamTimer: timer.adapter,
			}),
		);
		expect(screen.queryByText('Workspace: staging')).toBeNull();
		expect(document.querySelectorAll('[data-sb-view="detail-drawer"]')).toHaveLength(0);
	});

	it('preserves active draft edits when closing a progressive inline summary, clears stream-loading drawer on commit, and never mounts a rejected completed proposal beside an active draft (R2 P1-1 + R2 P1-2)', async () => {
		const progressiveShowStream = createControlledLineStream();
		const rejectedProposalStream = createControlledLineStream();
		const commitDrawerStream = createControlledLineStream();
		let streamCall = 0;
		const onComposeStream = vi.fn(async () => {
			streamCall += 1;
			if (streamCall === 1) return progressiveShowStream.stream;
			if (streamCall === 2) return rejectedProposalStream.stream;
			return commitDrawerStream.stream;
		});

		const commitGate: { resolve: (() => void) | null } = { resolve: null };
		const onCommitCreateWorkspace = vi.fn(
			async () =>
				await new Promise<void>((resolve) => {
					commitGate.resolve = resolve;
				}),
		);

		render(
			createElement(SwitchboardRequestBarPanel, {
				...baseContext,
				onComposeStream,
				onCommitCreateWorkspace,
				onCommitRemovePasskey: vi.fn(),
			}),
		);

		const input = screen.getByLabelText('Request Bar');

		// 1) R2 P1-1 (Draft loss): Open workspace draft + edit fields, start a progressive inline `show`
		//    stream, and click Close on that progressive inline summary -> draft + edits MUST survive.
		fireEvent.change(input, { target: { value: 'create workspace alpha-draft' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		const nameInput = screen.getByLabelText('Workspace name');
		const descInput = screen.getByLabelText('Description');
		expect(nameInput).toBeInstanceOf(HTMLInputElement);
		expect(descInput).toBeInstanceOf(HTMLTextAreaElement);
		fireEvent.change(nameInput, { target: { value: 'alpha-edited' } });
		fireEvent.change(descInput, { target: { value: 'Custom owner edits' } });

		fireEvent.change(input, { target: { value: 'summarize policies while drafting' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		await waitFor(() => {
			expect(onComposeStream).toHaveBeenCalledTimes(1);
		});
		progressiveShowStream.push(
			JSON.stringify({
				type: 'root',
				mode: 'show',
				title: 'Progressive policy check',
				subtitle: null,
				size: null,
			}),
		);
		progressiveShowStream.push(
			JSON.stringify({
				type: 'section',
				section: {
					kind: 'statusNotice',
					tone: 'info',
					title: 'Temporary inline preview',
					detail: 'Read-only preview above active draft.',
				},
			}),
		);
		await waitFor(() => {
			expect(screen.getByText('Temporary inline preview')).toBeTruthy();
		});
		const previewSection = screen.getByText('Progressive policy check').closest('section');
		expect(previewSection).not.toBeNull();
		if (previewSection !== null) {
			fireEvent.click(within(previewSection).getByRole('button', { name: 'Close' }));
		}
		await progressiveShowStream.cancelled;
		await waitFor(() => {
			expect(screen.queryByText('Temporary inline preview')).toBeNull();
		});
		// Active draft AND its edits MUST remain intact!
		const preservedNameAfterPreview = screen.getByLabelText('Workspace name');
		const preservedDescAfterPreview = screen.getByLabelText('Description');
		expect(
			preservedNameAfterPreview instanceof HTMLInputElement ? preservedNameAfterPreview.value : '',
		).toBe('alpha-edited');
		expect(
			preservedDescAfterPreview instanceof HTMLTextAreaElement
				? preservedDescAfterPreview.value
				: '',
		).toBe('Custom owner edits');

		// 2) R2 P1-2 (Rejected completed proposal after intervening read-only fast-search):
		//    Display a read-only fast-search result while draft is active, then stream a second `propose` ->
		//    ONLY ONE editable form renders, edits are preserved, and zero controls from the rejected proposal appear.
		fireEvent.change(input, { target: { value: 'pending approvals' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		expect(screen.getByText('1 pending approval in Sunstack')).toBeTruthy();

		fireEvent.change(input, { target: { value: 'draft second conflicting workspace' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		await waitFor(() => {
			expect(onComposeStream).toHaveBeenCalledTimes(2);
		});
		rejectedProposalStream.push(
			JSON.stringify({
				type: 'root',
				mode: 'propose',
				title: 'Rejected second proposal',
				subtitle: 'Should never mount',
				size: null,
			}),
		);
		rejectedProposalStream.push(
			JSON.stringify({
				type: 'section',
				section: {
					kind: 'editableProposal',
					payload: {
						proposalKind: 'createWorkspace',
						name: 'rejected-ws',
						description: 'Must not appear',
					},
					advisoryTitle: 'Create rejected-ws',
					confirmLabel: 'Submit Rejected Proposal',
				},
			}),
		);
		rejectedProposalStream.push(JSON.stringify({ type: 'done' }));
		rejectedProposalStream.close();

		await waitFor(() => {
			expect(
				screen.getByText('Finish or discard the active draft before opening another proposal.'),
			).toBeTruthy();
		});
		// Strictly ONE editable workspace form, preserving original edits, zero rejected controls/labels.
		expect(screen.getAllByLabelText('Workspace name')).toHaveLength(1);
		const preservedNameAfterReject = screen.getByLabelText('Workspace name');
		const preservedDescAfterReject = screen.getByLabelText('Description');
		expect(
			preservedNameAfterReject instanceof HTMLInputElement ? preservedNameAfterReject.value : '',
		).toBe('alpha-edited');
		expect(
			preservedDescAfterReject instanceof HTMLTextAreaElement ? preservedDescAfterReject.value : '',
		).toBe('Custom owner edits');
		expect(screen.queryByText('Rejected second proposal')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Submit Rejected Proposal' })).toBeNull();

		// 3) R2 P1-1 (Stranded loading drawer on commit): Submit the active workspace draft while commit
		//    stays pending, open a `stream-loading` drawer, then settle commit -> drawer clears immediately
		//    and late frames never reopen it.
		fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
		await waitFor(() => {
			expect(onCommitCreateWorkspace).toHaveBeenCalledWith({
				name: 'alpha-edited',
				description: 'Custom owner edits',
			});
		});

		fireEvent.change(input, { target: { value: 'open drawer while commit in flight' } });
		fireEvent.keyDown(input, { key: 'Enter' });
		await waitFor(() => {
			expect(onComposeStream).toHaveBeenCalledTimes(3);
		});
		commitDrawerStream.push(
			JSON.stringify({
				type: 'root',
				mode: 'detail-drawer',
				title: 'In-flight loading drawer',
				subtitle: null,
				size: 'sm',
			}),
		);
		await waitFor(() => {
			expect(screen.getByText('In-flight loading drawer')).toBeTruthy();
		});

		// Settle the commit -> both the active draft and the stream-loading drawer MUST clear cleanly!
		commitGate.resolve?.();
		await commitDrawerStream.cancelled;
		await waitFor(() => {
			expect(screen.queryByText('In-flight loading drawer')).toBeNull();
			expect(document.querySelectorAll('[data-sb-view="detail-drawer"]')).toHaveLength(0);
		});
		commitDrawerStream.push(
			JSON.stringify({
				type: 'section',
				section: {
					kind: 'keyValueList',
					title: 'Late commit drawer section',
					items: [{ label: 'Late', value: 'Never mounts', monospace: false }],
				},
			}),
		);
		commitDrawerStream.push(JSON.stringify({ type: 'done' }));
		commitDrawerStream.close();
		await Promise.resolve();
		expect(screen.queryByText('In-flight loading drawer')).toBeNull();
		expect(screen.queryByText('Never mounts')).toBeNull();
	});
});
