// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
});
