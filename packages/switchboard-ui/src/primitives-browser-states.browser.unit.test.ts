import { createElement, useState, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { SwitchboardShell, type SwitchboardShellProps } from './shell/switchboard-shell';
import { Button } from './ui/button';
import { ConfirmActionButton } from './ui/confirm-action-button';
import { FilterBar, FilterChip, FilterPicker, type FilterPickerOption } from './ui/filter-picker';
import { OtpInput } from './ui/otp-input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';

const PHONE_VIEWPORT = { width: 390, height: 844 } as const;
const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;

interface MountedComponent {
	readonly container: HTMLElement;
	readonly rerender: (next: ReactElement) => void;
}

const mountedRoots: Root[] = [];

/** Mounts outside React's act() environment so real browser events drive every update. */
function mountInBrowser(element: ReactElement): MountedComponent {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	flushSync(() => {
		root.render(element);
	});
	return {
		container,
		rerender: (next): void => {
			flushSync(() => {
				root.render(next);
			});
		},
	};
}

afterEach(async () => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	window.scrollTo({ top: 0 });
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
});

function readHorizontalPageOverflow(): number {
	return document.documentElement.scrollWidth - window.innerWidth;
}

function rectanglesOverlap(first: DOMRect, second: DOMRect): boolean {
	return (
		first.left < second.right &&
		second.left < first.right &&
		first.top < second.bottom &&
		second.top < first.bottom
	);
}

function requireElement(element: Element | null, description: string): HTMLElement {
	if (!(element instanceof HTMLElement)) {
		throw new Error(`Expected ${description} to be rendered`);
	}
	return element;
}

function buildWorkspaceOptions(): readonly FilterPickerOption[] {
	return [
		{ value: 'all', label: 'All workspaces', count: 6 },
		{ value: 'staging', label: 'staging', count: 3 },
		{ value: 'production-ops', label: 'production-ops', count: 1 },
		{ value: 'review-lab', label: 'review-lab', count: 1 },
		{ value: 'east', label: 'east', count: 1 },
	];
}

/** A controlled 6-digit OtpInput that keeps whatever value it reports, as its callers do. */
function ControlledOtpInput(props: {
	readonly onChange: (value: string) => void;
	readonly onComplete: (value: string) => void;
}): ReactElement {
	const [value, setValue] = useState('');
	return createElement(OtpInput, {
		value,
		ariaLabel: '6-digit code',
		onChange: (next: string): void => {
			setValue(next);
			props.onChange(next);
		},
		onComplete: props.onComplete,
	});
}

function readOtpSlots(container: HTMLElement): readonly string[] {
	return [...container.querySelectorAll('[data-slot="otp-slot"]')].map(
		(slot) => slot.textContent ?? '',
	);
}

describe('OtpInput in a real browser', () => {
	it.each([
		{ inserted: '123 456', expected: '123456', completes: true },
		{ inserted: '123-456', expected: '123456', completes: true },
		{ inserted: 'abc12-34', expected: '1234', completes: false },
		{ inserted: '1234567', expected: '123456', completes: true },
	])(
		'keeps every digit of a formatted insertion "$inserted" into the native input',
		async ({ inserted, expected, completes }) => {
			const onChange = vi.fn();
			const onComplete = vi.fn();
			const { container } = mountInBrowser(
				createElement(ControlledOtpInput, { onChange, onComplete }),
			);
			const input = page.getByLabelText('6-digit code');

			// `fill` inserts text through the browser, so a native `maxLength` would cut it first.
			await userEvent.fill(input, inserted);

			expect(onChange).toHaveBeenLastCalledWith(expected);
			await expect.element(input).toHaveValue(expected);
			expect(readOtpSlots(container)).toEqual(
				Array.from({ length: 6 }, (_, slotIndex) => expected[slotIndex] ?? ''),
			);
			if (completes) expect(onComplete).toHaveBeenLastCalledWith(expected);
			else expect(onComplete).not.toHaveBeenCalled();
		},
	);

	it('normalizes a real clipboard paste of a formatted code', async () => {
		const onChange = vi.fn();
		const onComplete = vi.fn();
		const { container } = mountInBrowser(
			createElement(
				'div',
				null,
				createElement('input', {
					'aria-label': 'Copied code',
					defaultValue: '123 456',
					readOnly: true,
				}),
				createElement(ControlledOtpInput, { onChange, onComplete }),
			),
		);
		const source = page.getByLabelText('Copied code');
		await userEvent.tripleClick(source);
		await userEvent.copy();
		await userEvent.click(page.getByLabelText('6-digit code'));
		await userEvent.paste();

		expect(onChange).toHaveBeenLastCalledWith('123456');
		expect(onComplete).toHaveBeenCalledExactlyOnceWith('123456');
		expect(readOtpSlots(container)).toEqual(['1', '2', '3', '4', '5', '6']);
	});
});

describe('ConfirmActionButton in a real browser', () => {
	it('fires once while idle, then locks the confirmed and sibling actions against click and keyboard', async () => {
		const onApprove = vi.fn();
		const onDecline = vi.fn();
		const renderPair = (phase: 'idle' | 'decided'): ReactElement =>
			createElement(
				'div',
				null,
				createElement(
					ConfirmActionButton,
					{
						type: 'button',
						tone: 'destructive',
						confirmedLabel: 'Declined',
						state: phase === 'idle' ? 'idle' : 'sibling',
						onClick: onDecline,
					},
					'Decline',
				),
				createElement(
					ConfirmActionButton,
					{
						type: 'button',
						confirmedLabel: 'Approved',
						state: phase === 'idle' ? 'idle' : 'confirmed',
						onClick: onApprove,
					},
					'Approve',
				),
				createElement('button', { type: 'button' }, 'After actions'),
			);
		const { container, rerender } = mountInBrowser(renderPair('idle'));

		await userEvent.click(page.getByRole('button', { name: 'Approve' }));
		expect(onApprove).toHaveBeenCalledTimes(1);

		rerender(renderPair('decided'));
		const confirmed = requireElement(
			container.querySelector('[data-confirm-state="confirmed"]'),
			'the confirmed action',
		);
		const sibling = requireElement(
			container.querySelector('[data-confirm-state="sibling"]'),
			'the sibling action',
		);
		await expect.element(confirmed).toBeDisabled();
		await expect.element(confirmed).toHaveTextContent('Approved');
		await expect.element(sibling).toBeDisabled();
		expect(sibling.getAttribute('aria-hidden')).toBe('true');

		await userEvent.click(confirmed, { force: true });
		await userEvent.click(sibling, { force: true });
		await userEvent.tab();
		await expect.element(page.getByRole('button', { name: 'After actions' })).toHaveFocus();
		await userEvent.keyboard('{Enter}');

		expect(onApprove).toHaveBeenCalledTimes(1);
		expect(onDecline).not.toHaveBeenCalled();
	});

	it('refuses real clicks and keyboard activation while busy-disabled', async () => {
		const onClick = vi.fn();
		mountInBrowser(
			createElement(
				'div',
				null,
				createElement('button', { type: 'button' }, 'Before'),
				createElement(
					ConfirmActionButton,
					{ type: 'button', confirmedLabel: 'Approved', disabled: true, onClick },
					'Approve',
				),
				createElement('button', { type: 'button' }, 'After'),
			),
		);
		const approve = page.getByRole('button', { name: 'Approve' });
		await expect.element(approve).toBeDisabled();

		await userEvent.click(approve, { force: true });
		await userEvent.click(page.getByRole('button', { name: 'Before' }));
		await userEvent.tab();
		await expect.element(page.getByRole('button', { name: 'After' })).toHaveFocus();
		await userEvent.keyboard('{Enter}');
		await userEvent.keyboard(' ');

		expect(onClick).not.toHaveBeenCalled();
	});
});

describe('FilterPicker in a real browser', () => {
	it('opens from the keyboard, type-filters, selects with Enter and returns focus to the trigger', async () => {
		const onValueChange = vi.fn();
		mountInBrowser(
			createElement(FilterPicker, {
				label: 'Workspace',
				ariaLabel: 'Filter by workspace',
				value: 'all',
				options: buildWorkspaceOptions(),
				searchPlaceholder: 'Filter workspaces…',
				onValueChange,
			}),
		);
		const trigger = page.getByRole('button', { name: 'Filter by workspace' });

		await userEvent.tab();
		await expect.element(trigger).toHaveFocus();
		await userEvent.keyboard('{Enter}');

		const dialog = page.getByRole('dialog', { name: 'Filter by workspace' });
		await expect.element(dialog).toBeVisible();
		const search = dialog.getByRole('searchbox', { name: 'Filter workspaces…' });
		await expect.element(search).toHaveFocus();
		await userEvent.keyboard('prod');
		await expect.element(dialog.getByRole('button', { name: 'production-ops (1)' })).toBeVisible();
		expect(dialog.getByRole('button').elements()).toHaveLength(1);

		await userEvent.tab();
		await expect.element(dialog.getByRole('button', { name: 'production-ops (1)' })).toHaveFocus();
		await userEvent.keyboard('{Enter}');

		expect(onValueChange).toHaveBeenCalledExactlyOnceWith('production-ops');
		await expect.element(dialog).not.toBeInTheDocument();
		await expect.element(trigger).toHaveFocus();
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'false');
	});

	it('closes with Escape without selecting and shows a status when nothing matches', async () => {
		const onValueChange = vi.fn();
		mountInBrowser(
			createElement(FilterPicker, {
				label: 'Workspace',
				ariaLabel: 'Filter by workspace',
				value: 'all',
				options: buildWorkspaceOptions(),
				onValueChange,
			}),
		);
		const trigger = page.getByRole('button', { name: 'Filter by workspace' });

		await userEvent.click(trigger);
		const dialog = page.getByRole('dialog', { name: 'Filter by workspace' });
		await expect.element(dialog).toBeVisible();
		await userEvent.keyboard('no-such-workspace');
		await expect.element(dialog.getByRole('status')).toHaveTextContent('No matching options');

		await userEvent.keyboard('{Escape}');

		await expect.element(dialog).not.toBeInTheDocument();
		await expect.element(trigger).toHaveFocus();
		expect(onValueChange).not.toHaveBeenCalled();
	});
});

describe('Tabs in a real browser', () => {
	it('switches panels with arrow keys and Enter and slides the indicator under the active tab', async () => {
		const onValueChange = vi.fn();
		const { container } = mountInBrowser(
			createElement(
				Tabs,
				{ defaultValue: 'waiting', onValueChange },
				createElement(
					TabsList,
					{ 'aria-label': 'Filter by status', className: 'w-auto grid-flow-col grid-cols-none' },
					createElement(TabsTrigger, { size: 'sm', value: 'waiting' }, 'Waiting (2)'),
					createElement(TabsTrigger, { size: 'sm', value: 'terminal' }, 'Decided (1)'),
					createElement(TabsTrigger, { size: 'sm', value: 'all' }, 'All (3)'),
				),
				createElement(TabsContent, { value: 'waiting' }, 'Waiting panel'),
				createElement(TabsContent, { value: 'terminal' }, 'Decided panel'),
				createElement(TabsContent, { value: 'all' }, 'All panel'),
			),
		);
		const waiting = page.getByRole('tab', { name: 'Waiting (2)' });
		const decided = page.getByRole('tab', { name: 'Decided (1)' });
		const indicator = requireElement(
			container.querySelector('[data-slot="tabs-indicator"]'),
			'the sliding tabs indicator',
		);

		await userEvent.click(waiting);
		await expect.element(waiting).toHaveAttribute('aria-selected', 'true');
		await expect.element(page.getByText('Waiting panel')).toBeVisible();
		await expect
			.poll(() => Math.round(indicator.getBoundingClientRect().width))
			.toBe(Math.round(waiting.element().getBoundingClientRect().width));

		await userEvent.keyboard('{ArrowRight}');
		await expect.element(decided).toHaveFocus();
		await userEvent.keyboard('{Enter}');

		await expect.element(decided).toHaveAttribute('aria-selected', 'true');
		await expect.element(waiting).toHaveAttribute('aria-selected', 'false');
		await expect.element(page.getByText('Decided panel')).toBeVisible();
		expect(onValueChange.mock.lastCall?.[0]).toBe('terminal');
		await expect
			.poll(() => Math.round(indicator.getBoundingClientRect().left))
			.toBe(Math.round(decided.element().getBoundingClientRect().left));
		await expect
			.poll(() => Math.round(indicator.getBoundingClientRect().width))
			.toBe(Math.round(decided.element().getBoundingClientRect().width));
	});
});

const SHELL_ROUTE_HREFS = {
	approvals: '/approvals',
	workspaces: '/organization-admin',
	people: '/people',
	security: '/me',
} as const;

function buildLiveShellProps(
	overrides: Partial<SwitchboardShellProps> = {},
): SwitchboardShellProps {
	return {
		organizationName: 'Example Org',
		activeOrganizationId: 'org-example',
		organizations: [
			{ id: 'org-example', name: 'Example Org', roleLabel: 'Owner' },
			{ id: 'org-other', name: 'Other Org', roleLabel: 'Member' },
		],
		onSelectOrganization: vi.fn(),
		activeRoute: 'approvals',
		visibleRoutes: ['approvals', 'workspaces', 'people', 'security'],
		routeHrefs: SHELL_ROUTE_HREFS,
		pendingApprovalCount: 3,
		account: { name: 'shravan.sunder', email: 'shravan@example.test', roleLabel: 'Owner' },
		onSelectRoute: vi.fn(),
		onSignOut: vi.fn(),
		...overrides,
	};
}

function requireTabBar(): HTMLElement {
	return requireElement(document.querySelector('[data-sb-phone-tab-bar]'), 'the phone tab bar');
}

describe('SwitchboardShell phone chrome in a real browser', () => {
	it('scrolls a lower form field clear of the fixed phone tabs', async (): Promise<void> => {
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		mountInBrowser(
			createElement(
				SwitchboardShell,
				buildLiveShellProps({ activeRoute: 'people' }),
				createElement(
					'form',
					null,
					createElement('div', { className: 'min-h-screen' }),
					createElement('input', { type: 'email', 'aria-label': 'New member email' }),
					createElement('button', { type: 'submit', className: 'block h-11' }, 'Invite member'),
				),
			),
		);
		const input = page.getByRole('textbox', { name: 'New member email' }).element();
		const tabBar = requireTabBar();
		expect(input.getBoundingClientRect().top).toBeGreaterThan(window.innerHeight);

		input.scrollIntoView({ block: 'nearest' });

		expect(window.scrollY).toBeGreaterThan(0);
		expect(input.getBoundingClientRect().bottom).toBeLessThanOrEqual(
			tabBar.getBoundingClientRect().top,
		);
	});

	it('shows an uncluttered top bar, icon-anchored tab badge and no horizontal overflow at 390px', async () => {
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		const onOpenCommandBar = vi.fn();
		const { container } = mountInBrowser(
			createElement(
				SwitchboardShell,
				buildLiveShellProps({ onOpenCommandBar }),
				createElement('p', null, 'Page content'),
			),
		);
		const topBar = requireElement(
			container.querySelector('[data-sb-top-bar="phone"]'),
			'the phone top bar',
		);

		await expect.element(page.getByRole('button', { name: 'Open menu' })).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Ask Switchboard' })).toBeVisible();
		expect(
			requireElement(topBar.querySelector('[data-sb-page-title]'), 'the phone page title')
				.textContent,
		).toBe('Approvals');
		{
			const name = 'Open menu';
			const control = page.getByRole('button', { name }).element();
			const rect = control.getBoundingClientRect();
			expect(rect.width).toBe(32);
			expect(rect.height).toBe(32);
			for (const offset of [-21, 21]) {
				expect(
					control.contains(document.elementFromPoint(centreX(rect) + offset, centreY(rect))),
					name,
				).toBe(true);
				expect(
					control.contains(document.elementFromPoint(centreX(rect), centreY(rect) + offset)),
					name,
				).toBe(true);
			}
		}
		expect(topBar.querySelector('[data-sb-topbar-chip="approvals"]')).toBeNull();
		// `⌘K` floats at the bottom right, clear of the tabs and in thumb reach.
		expect(topBar.querySelector('[data-sb-agent-trigger]')).toBeNull();
		const fab = page.getByRole('button', { name: 'Ask Switchboard' }).element();
		const fabBox = fab.getBoundingClientRect();
		expect([fabBox.width, fabBox.height]).toEqual([46, 46]);
		expect(window.innerWidth - fabBox.right).toBe(14);
		expect(fabBox.bottom).toBeLessThan(requireTabBar().getBoundingClientRect().top);
		expect(getComputedStyle(fab).zIndex).toBe('30');
		expect(page.getByRole('button', { name: /Ask Switchboard…/u }).elements()).toEqual([]);
		await expect
			.element(
				page.elementLocator(requireElement(container.querySelector('[data-sb-rail]'), 'icon rail')),
			)
			.not.toBeVisible();
		await expect
			.element(
				page.elementLocator(
					requireElement(container.querySelector('[data-sb-top-bar="desktop"]'), 'desktop bar'),
				),
			)
			.not.toBeVisible();
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

		const tabs = page.getByRole('navigation', { name: 'Tab navigation' });
		await expect.element(tabs).toBeVisible();
		expect(
			tabs
				.getByRole('link')
				.elements()
				.map((link) => link.textContent),
		).toEqual([
			// The badge sits on the icon, ahead of the label: read as "3 Approvals".
			'3Approvals',
			'Workspaces',
			'People',
			'Security',
		]);
		const approvalsTab = tabs.getByRole('link', { name: /Approvals/u });
		await expect.element(approvalsTab).toHaveAttribute('aria-current', 'page');
		await expect.element(approvalsTab).toHaveAttribute('href', '/approvals');
		const badge = requireElement(
			approvalsTab.element().querySelector('[data-sb-tab-badge]'),
			'the Approvals badge',
		);
		const icon = requireElement(
			approvalsTab.element().querySelector('svg')?.parentElement ?? null,
			'icon',
		);
		const badgeBox = badge.getBoundingClientRect();
		const iconBox = icon.getBoundingClientRect();
		expect(badgeBox.top).toBeLessThan(iconBox.top);
		expect(badgeBox.right).toBeGreaterThan(iconBox.right);
		expect(rectanglesOverlap(badgeBox, iconBox)).toBe(true);
		const tabBox = requireTabBar().getBoundingClientRect();
		expect(Math.round(tabBox.bottom)).toBe(window.innerHeight);
		expect(tabBox.right).toBeLessThanOrEqual(window.innerWidth);

		await userEvent.click(page.getByRole('button', { name: 'Ask Switchboard' }));
		expect(onOpenCommandBar).toHaveBeenCalledTimes(1);
	});

	it('opens a drawer whose header lines up with the top bar and holds the organization and account', async () => {
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		const onSignOut = vi.fn();
		const { container } = mountInBrowser(
			createElement(
				SwitchboardShell,
				buildLiveShellProps({ onSignOut, activeRoute: 'workspaces' }),
			),
		);
		const topBar = requireElement(
			container.querySelector('[data-sb-top-bar="phone"]'),
			'the phone top bar',
		);

		expect(topBar.querySelector('[data-sb-topbar-chip]')).toBeNull();
		await userEvent.click(page.getByRole('button', { name: 'Open menu' }));

		const drawer = page.getByRole('dialog', { name: 'Sidebar' });
		await expect.element(drawer).toBeVisible();
		const header = requireElement(document.querySelector('[data-sb-drawer-header]'), 'header');
		await expect
			.poll(() => Math.round(header.getBoundingClientRect().bottom))
			.toBe(Math.round(topBar.getBoundingClientRect().bottom));
		expect(Math.round(header.getBoundingClientRect().top)).toBe(0);
		expect(getComputedStyle(header).borderBottomWidth).toBe(
			getComputedStyle(topBar).borderBottomWidth,
		);
		const closeButton = drawer.getByRole('button', { name: 'Close menu' });
		await expect.element(closeButton).toBeVisible();
		expect(drawer.getByRole('button', { name: 'Close', exact: true }).elements()).toEqual([]);
		expect(
			rectanglesOverlap(
				closeButton.element().getBoundingClientRect(),
				header.getBoundingClientRect(),
			),
		).toBe(true);
		await expect.element(drawer.getByText('Switchboard', { exact: true })).toBeVisible();
		await expect.element(drawer.getByRole('button', { name: 'Switch organization' })).toBeVisible();
		await expect
			.element(
				drawer
					.getByRole('navigation', { name: 'Signed-in navigation' })
					.getByRole('link', { name: /Workspaces/u }),
			)
			.toHaveAttribute('aria-current', 'page');
		const account = page.elementLocator(
			requireElement(document.querySelector('[data-sb-drawer-account]'), 'drawer account footer'),
		);
		await expect.element(account.getByText('SS', { exact: true })).toBeVisible();
		await expect.element(account.getByText('shravan@example.test')).toBeVisible();
		await expect
			.element(account.getByRole('link', { name: 'Security & Passkeys' }))
			.toHaveAttribute('href', '/me');

		await userEvent.click(account.getByRole('button', { name: 'Sign out' }));
		expect(onSignOut).toHaveBeenCalledTimes(1);
		await expect.element(drawer).not.toBeInTheDocument();
	});

	it('hides the tab bar while a person types into a text field and restores it on blur', async () => {
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		mountInBrowser(
			createElement(
				SwitchboardShell,
				buildLiveShellProps(),
				createElement('input', { type: 'text', 'aria-label': 'Search field' }),
				createElement('input', { type: 'checkbox', 'aria-label': 'Choice box' }),
			),
		);
		const tabBar = requireTabBar();
		expect(tabBar.hasAttribute('data-keyboard-hidden')).toBe(false);

		await userEvent.click(page.getByRole('textbox', { name: 'Search field' }));
		await expect.poll(() => tabBar.getAttribute('data-keyboard-hidden')).toBe('true');
		expect(tabBar.getAttribute('aria-hidden')).toBe('true');
		await expect.poll(() => getComputedStyle(tabBar).opacity).toBe('0');

		await userEvent.click(page.getByRole('checkbox', { name: 'Choice box' }));
		await expect.poll(() => tabBar.hasAttribute('data-keyboard-hidden')).toBe(false);
		expect(tabBar.hasAttribute('aria-hidden')).toBe(false);
		await expect.element(page.getByRole('navigation', { name: 'Tab navigation' })).toBeVisible();
	});

	it('delivers a bottom-edge click before restoring the phone tabs after input blur', async (): Promise<void> => {
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		const onClick = vi.fn((): boolean => requireTabBar().hasAttribute('data-keyboard-hidden'));
		mountInBrowser(
			createElement(
				SwitchboardShell,
				buildLiveShellProps(),
				createElement('input', { type: 'text', 'aria-label': 'Release note' }),
				createElement(
					'button',
					{ type: 'button', className: 'fixed bottom-2 left-4', onClick },
					'Yes',
				),
			),
		);
		const tabBar = requireTabBar();
		const field = page.getByRole('textbox', { name: 'Release note' });
		const button = page.getByRole('button', { name: 'Yes', exact: true });
		const bounds = button.element().getBoundingClientRect();
		const hitTarget = (): Element | null =>
			document.elementFromPoint(centreX(bounds), centreY(bounds));
		expect(centreY(bounds)).toBeGreaterThan(window.innerHeight - 56);
		expect(tabBar.contains(hitTarget())).toBe(true);

		await userEvent.click(field);
		await expect.element(field).toHaveFocus();
		await expect.poll((): string => getComputedStyle(tabBar).opacity).toBe('0');
		expect(hitTarget()).toBe(button.element());
		await userEvent.click(button);

		expect(onClick).toHaveBeenCalledOnce();
		expect(onClick).toHaveReturnedWith(true);
		await expect.poll((): boolean => tabBar.hasAttribute('data-keyboard-hidden')).toBe(false);
		await expect.poll((): boolean => tabBar.contains(hitTarget())).toBe(true);
	});

	it('restores the phone tabs on button focus after a focused input unmounts without focusout', async (): Promise<void> => {
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		const shellProps = buildLiveShellProps();
		const renderShell = (showField: boolean): ReactElement =>
			createElement(
				SwitchboardShell,
				shellProps,
				showField ? createElement('input', { type: 'text', 'aria-label': 'Release note' }) : null,
				createElement('button', { type: 'button' }, 'Back to queue'),
			);
		const { rerender } = mountInBrowser(renderShell(true));
		const tabBar = requireTabBar();
		const field = page.getByRole('textbox', { name: 'Release note' }).element();
		const button = page.getByRole('button', { name: 'Back to queue' }).element();
		await userEvent.click(field);
		await expect.element(field).toHaveFocus();
		await expect
			.poll((): string | null => tabBar.getAttribute('data-keyboard-hidden'))
			.toBe('true');

		// Exercise a missing document focusout even when the browser emits one on removal.
		field.addEventListener('focusout', (event: Event): void => event.stopPropagation(), {
			once: true,
		});
		rerender(renderShell(false));
		expect(field.isConnected).toBe(false);
		expect(requireTabBar()).toBe(tabBar);
		expect(tabBar.getAttribute('data-keyboard-hidden')).toBe('true');

		button.focus();
		await expect.element(button).toHaveFocus();
		await expect.poll((): boolean => tabBar.hasAttribute('data-keyboard-hidden')).toBe(false);
	});

	it('keeps the tab bar when a text field takes focus without a gesture (Request Bar autofocus)', async () => {
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		Object.defineProperty(navigator, 'userActivation', {
			configurable: true,
			value: { isActive: false, hasBeenActive: false },
		});
		try {
			mountInBrowser(
				createElement(
					SwitchboardShell,
					buildLiveShellProps(),
					createElement('input', { type: 'text', 'aria-label': 'Autofocused field' }),
				),
			);
			const tabBar = requireTabBar();

			page.getByRole('textbox', { name: 'Autofocused field' }).element().focus();

			await expect.element(page.getByRole('textbox', { name: 'Autofocused field' })).toHaveFocus();
			expect(tabBar.hasAttribute('data-keyboard-hidden')).toBe(false);
		} finally {
			Reflect.deleteProperty(navigator, 'userActivation');
		}
	});

	it('keeps desktop chrome only when isPhone is false and phone chrome when isPhone is true', async () => {
		const { container, rerender } = mountInBrowser(
			createElement(SwitchboardShell, buildLiveShellProps({ isPhone: false })),
		);
		expect(container.querySelector('[data-sb-phone-tab-bar]')).toBeNull();
		expect(container.querySelector('[data-sb-top-bar="phone"]')).toBeNull();

		rerender(createElement(SwitchboardShell, buildLiveShellProps({ isPhone: true })));

		await expect.element(page.getByRole('navigation', { name: 'Tab navigation' })).toBeVisible();
		expect(container.querySelector('[data-sb-top-bar="desktop"]')).toBeNull();
		expect(container.querySelector('[data-sb-rail]')).toBeNull();
	});
});

function centreX(rect: DOMRect): number {
	return rect.left + rect.width / 2;
}

function centreY(rect: DOMRect): number {
	return rect.top + rect.height / 2;
}

describe('SwitchboardShell desktop chrome in a real browser', () => {
	it('frames the page with a 56px icon rail and a 52px top bar holding the title, an approvals chip and a centred ⌘K trigger (Rules 2, 3, 7)', async () => {
		const onOpenCommandBar = vi.fn();
		const { container } = mountInBrowser(
			createElement(
				SwitchboardShell,
				buildLiveShellProps({
					onOpenCommandBar,
					activeRoute: 'workspaces',
					topbarRightSlot: createElement('span', null, 'Page switch'),
				}),
				createElement('p', null, 'Page content'),
			),
		);
		const topBar = requireElement(
			container.querySelector('[data-sb-top-bar="desktop"]'),
			'the desktop top bar',
		);
		const rail = requireElement(container.querySelector('[data-sb-rail]'), 'the icon rail');

		const trigger = page.getByRole('button', { name: /^Ask Switchboard…/u });
		await expect.element(trigger).toBeVisible();
		const topBarRect = topBar.getBoundingClientRect();
		expect(topBarRect.height).toBe(52);
		expect(topBarRect.width).toBe(window.innerWidth);
		expect(rail.getBoundingClientRect().width).toBe(56);
		expect(Math.abs(rail.getBoundingClientRect().top - 52)).toBeLessThanOrEqual(1);
		expect(Math.abs(rail.getBoundingClientRect().bottom - window.innerHeight)).toBeLessThanOrEqual(
			1,
		);

		// The trigger is 30px tall, centred in its up-to-420px column and in the bar's height.
		const triggerRect = trigger.element().getBoundingClientRect();
		const triggerColumn = trigger.element().parentElement?.getBoundingClientRect();
		if (triggerColumn === undefined) throw new Error('Missing the trigger column');
		expect(triggerRect.height).toBe(30);
		expect(triggerColumn.width).toBeLessThanOrEqual(420);
		expect(Math.abs(centreX(triggerRect) - centreX(triggerColumn))).toBeLessThanOrEqual(1);
		expect(Math.abs(centreY(triggerRect) - centreY(topBarRect))).toBeLessThanOrEqual(1);
		await expect.element(trigger).toHaveAttribute('data-sb-agent-trigger', 'resting');

		// The page title, then the amber chip left of the trigger, then the page's own controls.
		expect(
			requireElement(topBar.querySelector('[data-sb-page-title]'), 'page title').textContent,
		).toBe('Workspaces');
		const chip = page.getByRole('link', { name: '3 approvals' });
		await expect.element(chip).toHaveAttribute('href', '/approvals');
		expect(chip.element().getBoundingClientRect().right).toBeLessThanOrEqual(triggerRect.left);
		const rightSlot = page.getByText('Page switch');
		await expect.element(rightSlot).toBeVisible();
		expect(rightSlot.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(
			triggerRect.right,
		);

		// The rail: the active destination's 3px blue bar, the amber dot on Approvals, the avatar.
		const activeItem = requireElement(
			rail.querySelector('[data-sb-rail-item][aria-current="page"]'),
			'the active rail item',
		);
		expect(activeItem.getAttribute('aria-label')).toBe('Workspaces');
		expect(activeItem.getBoundingClientRect().width).toBe(36);
		const activeBar = getComputedStyle(activeItem, '::before');
		expect(activeBar.width).toBe('3px');
		expect(activeBar.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
		expect(rail.querySelector('[aria-label="Approvals"] [data-sb-rail-badge]')).not.toBeNull();
		const avatar = requireElement(
			rail.querySelector('[data-sb-account-avatar]'),
			'the rail avatar',
		);
		expect(avatar.textContent).toBe('SS');
		expect(avatar.getBoundingClientRect().width).toBe(26);
		expect(getComputedStyle(avatar).borderRadius).not.toBe('0px');
		expect(rail.querySelectorAll('[title]')).toHaveLength(0);
		expect(topBar.querySelectorAll('[title]')).toHaveLength(0);

		// Role queries skip display:none chrome, so the hidden phone bars are located by element.
		await expect.element(page.elementLocator(requireTabBar())).not.toBeVisible();
		await expect
			.element(
				page.elementLocator(
					requireElement(container.querySelector('[data-sb-top-bar="phone"]'), 'phone bar'),
				),
			)
			.not.toBeVisible();

		await userEvent.click(trigger);
		expect(onOpenCommandBar).toHaveBeenCalledTimes(1);
	});

	it('names each rail icon in a designed tooltip beside the rail, on hover and on keyboard focus (Rules 4, 8)', async () => {
		const { container } = mountInBrowser(createElement(SwitchboardShell, buildLiveShellProps()));
		const rail = requireElement(container.querySelector('[data-sb-rail]'), 'the icon rail');
		const railLink = (label: string): HTMLElement =>
			requireElement(rail.querySelector(`a[aria-label="${label}"]`), `the ${label} rail link`);
		const openTooltipText = (): string | null =>
			document.querySelector('[data-slot="tooltip-content"]')?.textContent ?? null;

		await userEvent.hover(page.elementLocator(railLink('Workspaces')));

		await expect.poll(openTooltipText).toBe('Workspaces');
		const tooltip = requireElement(
			document.querySelector('[data-slot="tooltip-content"]'),
			'the tooltip',
		);
		const tooltipRect = tooltip.getBoundingClientRect();
		expect(rail.contains(tooltip)).toBe(false);
		expect(tooltipRect.left).toBeGreaterThanOrEqual(rail.getBoundingClientRect().right);
		expect(tooltipRect.right).toBeLessThanOrEqual(window.innerWidth);
		expect(railLink('Workspaces').hasAttribute('title')).toBe(false);

		await userEvent.unhover(page.elementLocator(railLink('Workspaces')));
		await expect.poll(openTooltipText).toBeNull();

		// Tabbing from People to Security opens Security's tooltip without any pointer.
		railLink('People').focus();
		await userEvent.keyboard('{Tab}');
		await expect.element(page.elementLocator(railLink('Security'))).toHaveFocus();
		await expect.poll(openTooltipText).toBe('Security');
	});

	it('omits the trigger when no command bar is wired', async () => {
		const { container } = mountInBrowser(
			createElement(
				SwitchboardShell,
				buildLiveShellProps({
					account: { name: 'alice', email: 'alice@example.test', roleLabel: 'Member' },
				}),
			),
		);

		expect(page.getByRole('button', { name: /Ask Switchboard/u }).elements()).toEqual([]);
		expect(container.querySelector('[data-sb-rail] [data-sb-account-avatar]')?.textContent).toBe(
			'A',
		);
	});
});

describe('FilterBar long content in a real browser', () => {
	it.each([
		// Phones scroll the window; from 640px the main view scrolls under the fixed top bar.
		{ label: 'phone', viewport: PHONE_VIEWPORT, scroller: 'window', pinnedTop: 52 },
		{ label: 'desktop', viewport: DESKTOP_VIEWPORT, scroller: 'main', pinnedTop: 52 },
	] as const)(
		'keeps a long chip inside the $label shell and the bar pinned while the page scrolls',
		async ({ viewport, scroller, pinnedTop }) => {
			await page.viewport(viewport.width, viewport.height);
			const longWorkspace = `workspace-${'very-long-segment-'.repeat(12)}end`;
			const { container } = mountInBrowser(
				createElement(
					SwitchboardShell,
					{
						organizationName: 'Example Org',
						activeRoute: 'approvals',
						account: { name: 'Ada Example', email: 'ada@example.test', roleLabel: 'Owner' },
						onSelectRoute: vi.fn(),
						onSignOut: vi.fn(),
					},
					createElement(FilterBar, {
						primary: createElement('span', null, 'Status tabs'),
						controls: createElement('button', { type: 'button' }, 'Workspace picker'),
						chips: createElement(FilterChip, {
							label: 'Workspace',
							value: longWorkspace,
							onClear: vi.fn(),
						}),
					}),
					createElement(
						'ol',
						null,
						Array.from({ length: 120 }, (_unused, index) =>
							createElement('li', { key: index }, `Result row ${String(index + 1)}`),
						),
					),
				),
			);
			const bar = requireElement(container.querySelector('[data-slot="filter-bar"]'), 'the bar');
			const chip = requireElement(container.querySelector('[data-slot="filter-chip"]'), 'the chip');
			const chipValue = requireElement(chip.querySelector(`[title="${longWorkspace}"]`), 'value');

			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
			expect(chip.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
			expect(chipValue.scrollWidth).toBeGreaterThan(chipValue.clientWidth);
			await expect
				.element(page.getByRole('button', { name: 'Clear Workspace filter' }))
				.toBeVisible();

			if (scroller === 'window') {
				window.scrollTo({ top: 1200 });
				await expect.poll(() => window.scrollY).toBeGreaterThan(0);
			} else {
				const main = requireElement(container.querySelector('[data-sb-main]'), 'the main view');
				main.scrollTo({ top: 1200 });
				await expect.poll(() => main.scrollTop).toBeGreaterThan(0);
				expect(window.scrollY).toBe(0);
			}
			expect(getComputedStyle(bar).position).toBe('sticky');
			expect(Math.round(bar.getBoundingClientRect().top)).toBe(pinnedTop);
		},
	);
});

describe('Button icon sizing in a real browser', () => {
	it('keeps regular button SVG icons at integer 14px while keeping ShortcutHint glyphs at 12px', async () => {
		await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
		mountInBrowser(
			createElement(
				Button,
				{
					type: 'button',
					shortcut: [{ kind: 'mod' }, { kind: 'enter' }],
				},
				createElement('svg', {
					className: 'size-3.5',
					viewBox: '0 0 24 24',
					'aria-hidden': 'true',
					'data-test-action-icon': '',
				}),
				'Save',
			),
		);
		const button = page.getByRole('button', { name: 'Save' }).element();
		const actionIcon = button.querySelector('[data-test-action-icon]');
		if (!(actionIcon instanceof SVGSVGElement)) throw new Error('Missing action icon');
		const shortcutGlyphs = [...button.querySelectorAll('svg[data-shortcut-glyph]')];
		expect(shortcutGlyphs).toHaveLength(2);
		expect(Math.round(actionIcon.getBoundingClientRect().width)).toBe(14);
		expect(Math.round(actionIcon.getBoundingClientRect().height)).toBe(14);
		for (const glyph of shortcutGlyphs) {
			expect(Math.round(glyph.getBoundingClientRect().width)).toBe(12);
			expect(Math.round(glyph.getBoundingClientRect().height)).toBe(12);
		}
	});
});
