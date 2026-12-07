// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SecurityPanel } from './security-panel';
import { WorkspacesPanel } from './workspaces-panel';

function armDestructiveButton(button: HTMLElement): void {
	vi.useFakeTimers();
	try {
		fireEvent.click(button);
		act(() => {
			vi.advanceTimersByTime(500);
		});
	} finally {
		vi.useRealTimers();
	}
}

afterEach((): void => {
	cleanup();
});

describe('Admin AlertDialogAction confirm icons', () => {
	it('renders an aria-hidden RotateCwIcon SVG on the SecurityPanel Regenerate confirm button', () => {
		const onRegenerateRecoveryCodes = vi.fn();
		render(
			createElement(SecurityPanel, {
				passkeys: [],
				totpStatus: 'enrolled',
				recoveryCodesRemaining: 6,
				onAddPasskey: vi.fn(),
				onRemovePasskey: vi.fn(),
				onSetupTotp: vi.fn(),
				onRegenerateRecoveryCodes,
			}),
		);

		armDestructiveButton(screen.getByRole('button', { name: 'Regenerate codes' }));
		expect(screen.queryByRole('alertdialog')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Confirm regenerate' }));
		expect(onRegenerateRecoveryCodes).not.toHaveBeenCalled();
		const dialog = screen.getByRole('alertdialog');
		expect(dialog.textContent).toContain('Your current recovery codes will stop working');
		const regenerateConfirm = within(dialog).getByRole('button', { name: 'Regenerate' });
		expect(regenerateConfirm.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
		expect(
			regenerateConfirm.querySelector('svg.lucide-rotate-cw[aria-hidden="true"]'),
		).not.toBeNull();

		fireEvent.click(regenerateConfirm);
		expect(onRegenerateRecoveryCodes).toHaveBeenCalledOnce();
	});

	it('renders an aria-hidden ShieldOffIcon SVG on the WorkspacesPanel Revoke machine confirm button', () => {
		const onSubmitRevoke = vi.fn();
		render(
			createElement(WorkspacesPanel, {
				workspaces: [],
				audit: [],
				onNewWorkspace: vi.fn(),
				onCopyWorkspaceId: vi.fn(),
				machineRevoke: {
					requireConfirmation: true,
					onSubmit: onSubmitRevoke,
				},
			}),
		);

		fireEvent.change(screen.getByLabelText('Enrollment ID'), {
			target: { value: '019a3dce-2000-7000-8000-0000000000e1' },
		});
		fireEvent.click(screen.getByRole('button', { name: 'Revoke machine' }));

		const dialog = screen.getByRole('alertdialog');
		const revokeConfirm = within(dialog).getByRole('button', { name: 'Revoke machine' });
		expect(revokeConfirm.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
		expect(revokeConfirm.querySelector('svg.lucide-shield-off[aria-hidden="true"]')).not.toBeNull();

		fireEvent.click(revokeConfirm);
		expect(onSubmitRevoke).toHaveBeenCalledWith('019a3dce-2000-7000-8000-0000000000e1');
	});
});
