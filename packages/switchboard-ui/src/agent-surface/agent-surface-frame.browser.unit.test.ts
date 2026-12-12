import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import {
	AgentSurfaceFrameHarness,
	type AgentSurfaceFrameHarnessProps,
} from './agent-surface-frame-test-harness';

const DESKTOP_VIEWPORT = { width: 1440, height: 900 } as const;
const MEDIUM_VIEWPORT = { width: 900, height: 800 } as const;
const PHONE_VIEWPORT = { width: 390, height: 844 } as const;

const mountedRoots: Root[] = [];

function mountHarness(
	props: AgentSurfaceFrameHarnessProps = {},
): (next: AgentSurfaceFrameHarnessProps) => void {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	const render = (next: AgentSurfaceFrameHarnessProps): void => {
		const element: ReactElement = createElement(AgentSurfaceFrameHarness, next);
		flushSync(() => {
			root.render(element);
		});
	};
	render(props);
	return render;
}

afterEach(async () => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
});

function requireElement(selector: string): HTMLElement {
	const element = document.querySelector(selector);
	if (!(element instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
	return element;
}

function surface(): HTMLElement {
	return requireElement('[data-agent-surface]');
}

function liveRegionText(): string {
	return requireElement('[data-agent-surface] [role="status"]').textContent ?? '';
}

function pageClicks(): string {
	return requireElement('[data-test-page-clicks]').textContent ?? '';
}

/** The focused element's name: its aria-label, its wrapping label's text, or its own text. */
function activeLabel(): string {
	const active = document.activeElement;
	if (!(active instanceof HTMLElement)) return '';
	const ariaLabel = active.getAttribute('aria-label');
	if (ariaLabel !== null) return ariaLabel;
	const wrappingLabelText = active.closest('label')?.firstChild?.textContent?.trim() ?? '';
	if (wrappingLabelText.length > 0) return wrappingLabelText;
	return (active.textContent ?? '').trim();
}

function expectInsideViewport(element: HTMLElement): void {
	const rect = element.getBoundingClientRect();
	expect(rect.left).toBeGreaterThanOrEqual(0);
	expect(rect.top).toBeGreaterThanOrEqual(0);
	expect(rect.right).toBeLessThanOrEqual(window.innerWidth + 0.5);
	expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight + 0.5);
}

async function openFromTrigger(): Promise<void> {
	await userEvent.click(page.getByRole('button', { name: 'Filter or ask… ⌘K' }));
	await expect.element(page.getByRole('textbox', { name: 'Ask Switchboard' })).toHaveFocus();
}

describe('AgentSurfaceFrame in real Chromium', () => {
	it('opens in the pane with the page still clickable and the trigger lit, and folds back (R1, R3, R5)', async () => {
		// Arrange
		mountHarness();
		await expect
			.element(page.getByRole('button', { name: 'Draft waiting · New workspace · ⌘K' }))
			.toBeVisible();

		// Act
		await openFromTrigger();

		// Assert: the surface sits at the top of the main view and the trigger reads as open.
		const trigger = page.getByRole('button', { name: 'Agent open · Esc to fold' });
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'true');
		await expect.element(trigger).toHaveAttribute('data-sb-agent-trigger', 'open');
		expect(surface().dataset['agentPresentation']).toBe('pane');
		const main = requireElement('main');
		expect(main.contains(surface())).toBe(true);
		expect(main.inert).toBe(false);
		expect(getComputedStyle(main).opacity).toBe('1');
		expect(getComputedStyle(main).filter).toBe('none');
		await expect.poll(liveRegionText).toBe('Agent open');

		// The page behind the open surface takes a real click; the surface stays open.
		await userEvent.click(page.getByRole('button', { name: 'Open approval' }));
		expect(pageClicks()).toBe('1');
		expect(surface().dataset['agentOpenness']).toBe('open');

		// Fold: the trigger returns to rest and focus returns to it.
		await page.getByRole('textbox', { name: 'Ask Switchboard' }).click();
		await userEvent.click(page.getByRole('button', { name: 'Fold', exact: true }));
		const resting = page.getByRole('button', { name: 'Filter or ask… ⌘K' });
		await expect.element(resting).toHaveAttribute('aria-expanded', 'false');
		await expect.element(resting).toHaveFocus();
		await expect
			.element(page.getByRole('button', { name: 'Draft waiting · New workspace · ⌘K' }))
			.toBeVisible();
		await expect.poll(liveRegionText).toBe('Agent folded');
	});

	it('moves through the input, exchange, card fields, card actions, then location and fold controls (R8)', async () => {
		// Arrange
		mountHarness();
		await openFromTrigger();

		// Act + Assert
		const expectedOrder = [
			'Task exchange',
			'Name',
			'Description',
			'Create',
			'Pane',
			'Float',
			'Dock',
		];
		for (const label of expectedOrder) {
			await userEvent.keyboard('{Tab}');
			expect(activeLabel()).toBe(label);
		}
		await userEvent.keyboard('{Tab}');
		expect(activeLabel()).toBe('Fold');
		expect(requireElement('[role="log"]').getAttribute('aria-live')).toBe('off');
		expect(document.querySelectorAll('[data-agent-surface] [aria-live="polite"]')).toHaveLength(1);
	});

	it('announces agent-filled fields in its one polite live region (R8, M5)', async () => {
		// Arrange
		const render = mountHarness();
		await openFromTrigger();

		// Act
		render({ announcement: { id: 1, text: 'Agent filled Name and Description' } });

		// Assert
		await expect.poll(liveRegionText).toBe('Agent filled Name and Description');
	});

	it('keeps one surface instance, with its unsent text and focus, through pane, floating and docked (R4)', async () => {
		// Arrange
		mountHarness();
		await openFromTrigger();
		const input = page.getByRole('textbox', { name: 'Ask Switchboard' });
		await userEvent.type(input, 'new workspace for the staging Macs');
		const inputElement = input.element();

		// Act + Assert: floating, then docked as the right column.
		await userEvent.click(page.getByRole('button', { name: 'Float' }));
		expect(surface().dataset['agentPresentation']).toBe('floating');
		expect(input.element()).toBe(inputElement);
		expect(input.element()).toHaveProperty('value', 'new workspace for the staging Macs');

		await userEvent.click(page.getByRole('button', { name: 'Dock' }));
		expect(surface().dataset['agentPresentation']).toBe('dock-column');
		expect(input.element()).toBe(inputElement);
		expect(input.element()).toHaveProperty('value', 'new workspace for the staging Macs');
		const dock = requireElement('[data-sb-agent-dock]');
		expect(dock.contains(surface())).toBe(true);
		expect(Math.abs(dock.getBoundingClientRect().right - window.innerWidth)).toBeLessThanOrEqual(1);

		// Folded docked: a 48px strip with the same one line.
		await userEvent.click(page.getByRole('button', { name: 'Fold', exact: true }));
		expect(surface().dataset['agentPresentation']).toBe('dock-strip');
		expect(Math.abs(dock.getBoundingClientRect().width - 48)).toBeLessThanOrEqual(1);
		await expect
			.element(page.getByRole('button', { name: 'Draft waiting · New workspace · ⌘K' }))
			.toBeVisible();

		// Reopened: the same text is still there.
		await userEvent.click(page.getByRole('button', { name: 'Draft waiting · New workspace · ⌘K' }));
		await expect.element(input).toHaveValue('new workspace for the staging Macs');
		expect(input.element()).toBe(inputElement);
	});

	it('drags the floating surface and keeps it inside the window, also after the window shrinks (R4)', async () => {
		// Arrange
		mountHarness({ initialLocation: 'floating' });
		await openFromTrigger();
		expect(surface().dataset['agentPresentation']).toBe('floating');

		// Act: drop the drag handle on the window's bottom-right corner.
		await userEvent.dragAndDrop(
			page.elementLocator(requireElement('[data-agent-drag-handle]')),
			page.elementLocator(requireElement('[data-test-drop-corner]')),
		);

		// Assert
		expect(Number(surface().dataset['agentX'])).toBeGreaterThan(40);
		expect(Number(surface().dataset['agentY'])).toBeGreaterThan(30);
		expectInsideViewport(surface());

		await page.viewport(MEDIUM_VIEWPORT.width, 600);
		await expect
			.poll(() => surface().getBoundingClientRect().bottom <= window.innerHeight + 0.5)
			.toBe(true);
		expectInsideViewport(surface());

		// Folded, the pill sits where the surface last was, still inside the window.
		await userEvent.click(page.getByRole('button', { name: 'Fold', exact: true }));
		expect(surface().dataset['agentPresentation']).toBe('pill');
		expectInsideViewport(surface());
	});

	it('rests the folded floating pill at the bottom-left corner before any drag', async () => {
		// Arrange + Act
		mountHarness({ initialLocation: 'floating' });

		// Assert
		await expect
			.element(page.getByRole('button', { name: 'Draft waiting · New workspace · ⌘K' }))
			.toBeVisible();
		const rect = surface().getBoundingClientRect();
		expect(rect.left).toBeLessThan(window.innerWidth / 2);
		expect(rect.bottom).toBeGreaterThan(window.innerHeight - 80);
	});

	it('opens docked as a right overlay drawer below 1100px while the page stays clickable (R1, R4)', async () => {
		// Arrange
		await page.viewport(MEDIUM_VIEWPORT.width, MEDIUM_VIEWPORT.height);
		mountHarness({ initialLocation: 'docked' });

		// Act
		await openFromTrigger();

		// Assert
		expect(surface().dataset['agentPresentation']).toBe('dock-drawer');
		const rect = surface().getBoundingClientRect();
		expect(Math.abs(rect.right - window.innerWidth)).toBeLessThanOrEqual(1);
		expect(getComputedStyle(surface()).position).toBe('fixed');
		expect(document.querySelector('[role="dialog"]')).toBeNull();
		await userEvent.click(page.getByRole('button', { name: 'Open approval' }));
		expect(pageClicks()).toBe('1');
		expect(surface().dataset['agentOpenness']).toBe('open');
	});

	it('opens as a bottom sheet on a phone and restores the chosen location when widened (R1)', async () => {
		// Arrange
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		mountHarness({ initialLocation: 'docked' });

		// Act
		await userEvent.click(page.getByRole('button', { name: 'Open command bar' }));

		// Assert
		await expect
			.element(page.getByRole('button', { name: 'Agent open' }))
			.toHaveAttribute('aria-expanded', 'true');
		expect(surface().dataset['agentPresentation']).toBe('sheet');
		expect(surface().dataset['agentLocation']).toBe('docked');
		const rect = surface().getBoundingClientRect();
		expect(Math.abs(rect.bottom - window.innerHeight)).toBeLessThanOrEqual(1);
		expect(Math.abs(rect.width - window.innerWidth)).toBeLessThanOrEqual(1);

		await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);

		await expect.poll(() => surface().dataset['agentPresentation']).toBe('dock-column');
		expect(surface().dataset['agentLocation']).toBe('docked');
	});
});
