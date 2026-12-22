// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement, useState, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DetailDrawerHost } from './composer/detail-drawer-host';
import { matchPromptToLocalIntent } from './composer/local-fast-search';
import {
	resolveTrustedTargetById,
	TrustedDestructiveConfirmDialog,
	type TrustedDestructiveTarget,
} from './composer/trusted-destructive-dialog';

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe('packages/switchboard-genui', () => {
	it('resolves Tier-0 local fast-search intents without a network call', () => {
		expect(matchPromptToLocalIntent('Create staging workspace')).toBe('propose-workspace');
		expect(matchPromptToLocalIntent('Connect my Mac Studio')).toBe('clarify-machines');
		expect(matchPromptToLocalIntent('What needs approval?')).toBe('show-approvals');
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
		const onCancel = vi.fn();
		vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
		const { rerender } = render(
			createElement(TrustedDestructiveConfirmDialog, {
				open: true,
				targetId: 'pk-real-01',
				trustedTargets: trustedPasskeys,
				actionHeading: 'Remove passkey',
				defaultConsequence: 'Passkey removal cannot be undone.',
				confirmActionLabel: 'Remove passkey',
				onCancel,
				onConfirm,
			}),
		);

		expect(screen.getByText('YubiKey 5C (Trusted)')).toBeTruthy();
		expect(screen.getByText('pk-real-01')).toBeTruthy();
		const confirmButton = screen.getByRole('button', { name: 'Remove passkey' });
		expect(confirmButton instanceof HTMLButtonElement).toBe(true);
		expect(confirmButton instanceof HTMLButtonElement && confirmButton.disabled).toBe(true);
		expect(confirmButton.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
		fireEvent.click(confirmButton);
		expect(onConfirm).not.toHaveBeenCalled();
		act(() => {
			vi.advanceTimersByTime(149);
		});
		expect(confirmButton.hasAttribute('disabled')).toBe(true);
		fireEvent.click(confirmButton);
		expect(onConfirm).not.toHaveBeenCalled();
		act(() => {
			vi.advanceTimersByTime(1);
		});
		expect(confirmButton.hasAttribute('disabled')).toBe(false);
		fireEvent.click(confirmButton);
		expect(onConfirm).toHaveBeenCalledExactlyOnceWith(trustedPasskeys[0]);
		expect(onCancel).not.toHaveBeenCalled();

		rerender(
			createElement(TrustedDestructiveConfirmDialog, {
				open: true,
				targetId: 'pk-unknown-99',
				trustedTargets: trustedPasskeys,
				actionHeading: 'Remove passkey',
				defaultConsequence: 'Passkey removal cannot be undone.',
				confirmActionLabel: 'Remove passkey',
				onCancel,
				onConfirm,
			}),
		);
		expect(screen.getByText('Unverified target blocked')).toBeTruthy();
		const disabledConfirm = screen.getByRole('button', { name: 'Remove passkey' });
		expect(disabledConfirm instanceof HTMLButtonElement).toBe(true);
		expect(disabledConfirm instanceof HTMLButtonElement && disabledConfirm.disabled).toBe(true);
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(onCancel).toHaveBeenCalledOnce();
		expect(onConfirm).toHaveBeenCalledOnce();
	});
});
