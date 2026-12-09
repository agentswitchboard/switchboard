import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { SwitchboardShell } from './shell/switchboard-shell';
import { ConfirmActionButton } from './ui/confirm-action-button';
import { FilterBar, FilterChip, FilterPicker, type FilterPickerOption } from './ui/filter-picker';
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

describe('FilterBar long content in a real browser', () => {
	it.each([
		{ label: 'phone', viewport: PHONE_VIEWPORT },
		{ label: 'desktop', viewport: DESKTOP_VIEWPORT },
	])(
		'keeps a long chip inside the $label shell and the bar pinned while the page scrolls',
		async ({ viewport }) => {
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

			window.scrollTo({ top: 1200 });
			await expect.poll(() => window.scrollY).toBeGreaterThan(0);
			expect(getComputedStyle(bar).position).toBe('sticky');
			expect(Math.round(bar.getBoundingClientRect().top)).toBe(0);
		},
	);
});
