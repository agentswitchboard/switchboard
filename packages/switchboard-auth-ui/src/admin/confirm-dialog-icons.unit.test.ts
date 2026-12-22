// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProviderApprovalCard } from '../approvals/approval-cards';
import { armWithRapidPresses, pressAfterDialogEntrance } from '../confirmation-test-harness';
import { KeyLifecyclePanel } from '../key-lifecycle/key-lifecycle-panel';
import { MachineRevokeDialog } from '../machines/machine-revoke-picker';
import { SecurityPanel } from './security-panel';
import { WorkspacesPanel } from './workspaces-panel';

afterEach((): void => {
	cleanup();
});

describe('Admin AlertDialogAction confirm icons', () => {
	it('renders an aria-hidden RotateCwIcon SVG on the SecurityPanel Regenerate confirm button', async (): Promise<void> => {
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

		armWithRapidPresses(screen.getByRole('button', { name: 'Regenerate codes' }));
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

		await pressAfterDialogEntrance(regenerateConfirm);
		expect(onRegenerateRecoveryCodes).toHaveBeenCalledOnce();
	});

	it('moves valid form submissions to the trigger without bypassing arming', async (): Promise<void> => {
		const onSubmitRevoke = vi.fn();
		render(
			createElement(WorkspacesPanel, {
				workspaces: [],
				audit: [],
				onNewWorkspace: vi.fn(),
				onCopyWorkspaceId: vi.fn(),
				machineRevoke: {
					onSubmit: onSubmitRevoke,
				},
			}),
		);

		fireEvent.change(screen.getByLabelText('Enrollment ID'), {
			target: { value: '019a3dce-2000-7000-8000-0000000000e1' },
		});
		const input = screen.getByLabelText('Enrollment ID');
		const form = input.closest('form');
		if (!form) throw new Error('Missing revoke form');
		expect(fireEvent.submit(form)).toBe(false);
		const trigger = screen.getByRole('button', { name: 'Revoke machine' });
		expect(document.activeElement).toBe(trigger);
		expect(trigger.dataset.sbConfirmPhase).toBe('idle');
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(onSubmitRevoke).not.toHaveBeenCalled();
		armWithRapidPresses(trigger);
		expect(screen.queryByRole('alertdialog')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }));

		const dialog = screen.getByRole('alertdialog');
		expect(onSubmitRevoke).not.toHaveBeenCalled();
		const revokeConfirm = within(dialog).getByRole('button', { name: 'Revoke machine' });
		expect(revokeConfirm.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
		expect(revokeConfirm.querySelector('svg.lucide-shield-off[aria-hidden="true"]')).not.toBeNull();

		await pressAfterDialogEntrance(revokeConfirm);
		expect(onSubmitRevoke).toHaveBeenCalledExactlyOnceWith('019a3dce-2000-7000-8000-0000000000e1');
	});
});

it.each(['', 'invalid'])(
	'submits %s for inline validation without asking for confirmation',
	(candidate: string): void => {
		const onSubmit = vi.fn();
		const form = (invalid: boolean): React.ReactElement =>
			createElement(WorkspacesPanel, {
				workspaces: [],
				audit: [],
				onNewWorkspace: vi.fn(),
				onCopyWorkspaceId: vi.fn(),
				machineRevoke: {
					onSubmit,
					invalid,
					validate: (): boolean => false,
				},
			});
		const { rerender } = render(form(false));
		fireEvent.change(screen.getByLabelText('Enrollment ID'), { target: { value: candidate } });
		fireEvent.click(screen.getByRole('button', { name: 'Revoke machine' }));
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(onSubmit).toHaveBeenCalledExactlyOnceWith(candidate);
		rerender(form(true));
		expect(screen.getByLabelText('Enrollment ID').getAttribute('aria-invalid')).toBe('true');
		expect(
			screen.getByText('Enter the enrollment ID exactly as shown in its change record.'),
		).toBeTruthy();
	},
);

it('shows the selected enrollment and requires consent before revoking', async (): Promise<void> => {
	const onRevoke = vi.fn();
	render(
		createElement(MachineRevokeDialog, {
			target: { enrollmentId: 'external' },
			onRevoke,
			onCancel: vi.fn(),
		}),
	);
	const dialog = screen.getByRole('alertdialog');
	expect(dialog.textContent).toContain('external');
	const button = within(dialog).getByRole('button', { name: 'Revoke machine' });
	expect(button.querySelector('svg.lucide-shield-off[aria-hidden="true"]')).not.toBeNull();
	expect(onRevoke).not.toHaveBeenCalled();
	await pressAfterDialogEntrance(button);
	expect(onRevoke).toHaveBeenCalledExactlyOnceWith('external');
});

it.each(['agentRulesFile', 'agentSettingsFile'] as const)(
	'confirms a persistent allow in %s before selecting it',
	async (kept): Promise<void> => {
		const onSelectOption = vi.fn();
		render(
			createElement(ProviderApprovalCard, {
				request: {
					kind: 'providerApproval',
					requestId: 'request',
					status: 'waiting',
					expiresLabel: '3m',
					offer: {
						title: 'Build',
						subject: 'pnpm build',
						options: [
							{
								id: 1,
								label: 'Always allow',
								effect: 'allow',
								lasts: { kind: 'keptUntilChanged', kept },
							},
						],
					},
				},
				onSelectOption,
			}),
		);
		const trigger = screen.getByRole('button', { name: /Always allow/u });
		fireEvent.click(trigger);
		expect(onSelectOption).not.toHaveBeenCalled();
		const dialog = screen.getByRole('alertdialog');
		expect(dialog.textContent).toContain('pnpm build');
		expect(dialog.textContent).toContain(
			kept === 'agentRulesFile' ? 'Rules file' : 'Settings file',
		);
		fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
		expect(onSelectOption).not.toHaveBeenCalled();
		fireEvent.click(trigger);
		const action = within(screen.getByRole('alertdialog')).getByRole('button', {
			name: 'Allow persistently',
		});
		expect(action.classList).toContain('bg-warning-solid');
		expect(action.querySelector('svg.lucide-shield-alert')).not.toBeNull();
		await pressAfterDialogEntrance(action);
		expect(onSelectOption).toHaveBeenCalledExactlyOnceWith('request', 1, 'allow');
	},
);

it.each(['rotate', 'retire'] as const)(
	'requires final consent to %s a generation',
	async (action): Promise<void> => {
		const onRotate = vi.fn();
		const onRetire = vi.fn();
		const previous = {
			generationId: 'previous',
			generationNumber: 2,
			status: 'ready_to_retire',
			custodyLabel: 'Managed root',
			rootKeyRef: 'ring',
			wrappedRecords: 0,
			rewrappedRecords: 9,
			createdAtLabel: 'Tuesday',
			retiredAtLabel: null,
			retirementBlocker: null,
		} as const;
		render(
			createElement(KeyLifecyclePanel, {
				authority: { kind: 'can_manage' },
				view: {
					kind: 'ready',
					summary: {
						scope: { label: 'Research', identifier: 'team' },
						custodySummary: 'Managed root',
						activeGenerationId: 'current',
						lastUpdatedLabel: 'Today',
						generations: [
							previous,
							{ ...previous, generationId: 'current', generationNumber: 3, status: 'active' },
						],
					},
				},
				onRotate,
				onRetire,
			}),
		);
		const rotate = action === 'rotate';
		armWithRapidPresses(screen.getByRole('button', { name: rotate ? 'Rotate key' : 'Retire v2' }));
		fireEvent.click(
			screen.getByRole('button', { name: rotate ? 'Confirm rotate' : 'Confirm retire' }),
		);
		expect(onRotate).not.toHaveBeenCalled();
		expect(onRetire).not.toHaveBeenCalled();
		const dialog = screen.getByRole('alertdialog');
		expect(dialog.textContent).toContain(rotate ? 'current' : 'previous');
		const button = within(dialog).getByRole('button', {
			name: rotate ? 'Rotate key' : 'Retire permanently',
		});
		expect(button.classList).toContain(rotate ? 'bg-warning-solid' : 'bg-destructive-solid');
		expect(
			button.querySelector(rotate ? 'svg.lucide-rotate-cw' : 'svg.lucide-trash-2'),
		).not.toBeNull();
		await pressAfterDialogEntrance(button);
		if (rotate) expect(onRotate).toHaveBeenCalledExactlyOnceWith();
		else expect(onRetire).toHaveBeenCalledExactlyOnceWith('previous');
	},
);

it('withdraws consent if the persistent command changes while the dialog is open', (): void => {
	const onSelectOption = vi.fn();

	function card(subject: string): React.ReactElement {
		return createElement(ProviderApprovalCard, {
			request: {
				kind: 'providerApproval',
				requestId: 'approval',
				status: 'waiting',
				expiresLabel: '3m',
				offer: {
					title: 'Build',
					subject,
					options: [
						{
							id: 1,
							label: 'Always allow',
							effect: 'allow',
							lasts: { kind: 'keptUntilChanged', kept: 'agentRulesFile' },
						},
					],
				},
			},
			onSelectOption,
		});
	}
	const { rerender } = render(card('pnpm build'));
	fireEvent.click(screen.getByRole('button', { name: /Always allow/u }));
	expect(screen.getByRole('alertdialog').textContent).toContain('pnpm build');
	rerender(card('pnpm check'));
	expect(screen.queryByRole('alertdialog')).toBeNull();
	expect(onSelectOption).not.toHaveBeenCalled();
});

it('requires consent to replace an enrolled app and starts first setup directly', async (): Promise<void> => {
	const onSetupTotp = vi.fn();
	const props = { passkeys: [], onSetupTotp, onRemovePasskey: vi.fn(), onAddPasskey: vi.fn() };
	const { rerender } = render(createElement(SecurityPanel, { ...props, totpStatus: 'enrolled' }));
	const replace = screen.getByRole('button', { name: 'Replace app' });
	fireEvent.click(replace);
	expect(screen.getByRole('alertdialog').textContent).toContain('Replace authenticator app?');
	fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
	expect(onSetupTotp).not.toHaveBeenCalled();
	fireEvent.click(replace);
	const confirm = screen.getByRole('button', { name: 'Continue to setup' });
	expect(confirm.classList).toContain('bg-warning-solid');
	await pressAfterDialogEntrance(confirm);
	expect(onSetupTotp).toHaveBeenCalledOnce();
	rerender(createElement(SecurityPanel, { ...props, totpStatus: 'unenrolled' }));
	fireEvent.click(screen.getByRole('button', { name: 'Set up app' }));
	expect(onSetupTotp).toHaveBeenCalledTimes(2);
	expect(screen.queryByRole('alertdialog')).toBeNull();
});

it.each(['Initialize key', 'Retry'])('guards %s against a rapid tap and Enter', (label) => {
	const onInitialize = vi.fn();
	render(
		createElement(KeyLifecyclePanel, {
			authority: { kind: 'can_manage' },
			view: {
				kind: 'uninitialized',
				scope: { label: 'Research', identifier: 'team' },
				custodySummary: 'Managed root',
			},
			operation:
				label === 'Retry'
					? { kind: 'failed', message: 'Interrupted', retryAction: 'initialize' }
					: { kind: 'idle' },
			onInitialize,
		}),
	);
	const button = screen.getByRole('button', { name: label });
	armWithRapidPresses(button);
	expect(onInitialize).not.toHaveBeenCalled();
	expect(button.textContent).toBe('Confirm initialize');
	fireEvent.click(button, { detail: 0 });
	expect(onInitialize).toHaveBeenCalledOnce();
});
