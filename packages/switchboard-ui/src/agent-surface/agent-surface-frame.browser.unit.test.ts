import type { CDPSession } from '@vitest/browser-playwright';
import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { cdp, page, userEvent } from 'vitest/browser';

import { AgentSurfaceFrame } from './agent-surface-frame';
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

/**
 * An open frame in a Workbench reader column's pane slot, holding a plain card and ask input (no
 * demo markup) on the simple page's own surface classes, as a live host renders them.
 */
function mountOpenFrameInWorkbenchPaneSlot(): void {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	const noop = (): void => {};
	flushSync(() => {
		root.render(
			createElement(
				'div',
				{ 'data-wb-pane-slot': '' },
				createElement(AgentSurfaceFrame, {
					location: 'pane',
					openness: 'open',
					floatingOrigin: null,
					foldedLine: 'Ask Switchboard · ⌘K',
					input: createElement('input', {
						'aria-label': 'Ask the agent',
						className: 'h-9 rounded-md border bg-input px-3',
					}),
					exchange: null,
					card: createElement(
						'div',
						{ 'data-sb-card-kind': 'workspace', className: 'rounded-xl border bg-elevated p-3' },
						createElement('input', {
							'aria-label': 'Card name',
							className: 'h-8 rounded-md border bg-input px-2',
						}),
					),
					announcement: null,
					onOpen: noop,
					onFold: noop,
					onMove: noop,
					onFloatingOriginChange: noop,
				}),
			),
		);
	});
}

afterEach(async () => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
});

function requireElement(selector: string, scope: ParentNode = document): HTMLElement {
	const element = scope.querySelector(selector);
	if (!(element instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
	return element;
}

function surface(): HTMLElement {
	return requireElement('[data-agent-surface]');
}

/** Vitest exposes the browser provider's session only when the provider supports CDP. */
function canSendBrowserCommand(session: unknown): session is Pick<CDPSession, 'send'> {
	return (
		typeof session === 'object' &&
		session !== null &&
		'send' in session &&
		typeof session.send === 'function'
	);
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

/** Rule 1: folded in the pane, the surface paints nothing and takes no room. */
function expectNothingOnThePage(): void {
	const rect = surface().getBoundingClientRect();
	expect(rect.height).toBe(0);
	expect(rect.width).toBe(0);
	expect(document.querySelector('[data-agent-surface-reopen]')).toBeNull();
}

function centreY(element: Element): number {
	const rect = element.getBoundingClientRect();
	return rect.top + rect.height / 2;
}

const RESTING_TRIGGER_NAME = /^Ask Switchboard…\s*⌘K$/u;

async function openFromTrigger(): Promise<void> {
	await userEvent.click(page.getByRole('button', { name: RESTING_TRIGGER_NAME }));
	await expect.element(page.getByRole('textbox', { name: 'Ask Switchboard' })).toHaveFocus();
}

function openLocationMenu(): Element | null {
	return document.querySelector('[data-slot="dropdown-menu-content"]');
}

/** Picks a location from the header menu, then waits for that menu to be gone before going on. */
async function moveTo(location: 'In pane' | 'Float' | 'Dock'): Promise<void> {
	await expect.poll(openLocationMenu).toBeNull();
	await userEvent.click(page.getByRole('button', { name: 'Agent location' }));
	const menu = page.getByRole('menu', { name: 'Agent location' });
	await expect.element(menu).toBeVisible();
	await userEvent.click(menu.getByRole('menuitemradio', { name: location }));
	await expect.poll(openLocationMenu).toBeNull();
}

/** Lets the surface's open animations (the drop-in and its drip line) finish before measuring. */
async function settleSurfaceAnimations(): Promise<void> {
	await Promise.all(
		surface()
			.getAnimations({ subtree: true })
			.map((animation) => animation.finished),
	);
}

describe('AgentSurfaceFrame in real Chromium', () => {
	it('shows nothing until ⌘K, drops in the pane with the page still clickable, and folds back (Rules 1, 2, 7)', async () => {
		// Arrange: folded in the pane, only the top-bar draft chip says a draft waits.
		mountHarness();
		await expect.element(page.getByRole('button', { name: 'Draft · New workspace' })).toBeVisible();
		expectNothingOnThePage();

		// Act
		await openFromTrigger();

		// Assert: the island sits in the flow at the top of the page column and the trigger is lit.
		const trigger = page.getByRole('button', { name: 'Agent open · Esc to fold' });
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'true');
		await expect.element(trigger).toHaveAttribute('data-sb-agent-trigger', 'open');
		expect(surface().dataset['agentPresentation']).toBe('pane');
		const main = requireElement('main');
		expect(main.contains(surface())).toBe(true);
		expect(main.inert).toBe(false);
		expect(getComputedStyle(main).opacity).toBe('1');
		expect(getComputedStyle(main).filter).toBe('none');
		expect(getComputedStyle(surface()).position).toBe('relative');
		expect(getComputedStyle(surface()).borderTopLeftRadius).not.toBe('0px');
		// The page content is pushed down below the island, not covered by it.
		const pageButton = page.getByRole('button', { name: 'Open approval' }).element();
		expect(pageButton.getBoundingClientRect().top).toBeGreaterThanOrEqual(
			surface().getBoundingClientRect().bottom,
		);
		// The 2px drip line reaches up out of the island toward the top bar.
		const drip = getComputedStyle(surface(), '::before');
		expect(drip.width).toBe('2px');
		expect(Number.parseFloat(drip.height)).toBeGreaterThan(0);
		// While open, the draft chip steps aside.
		expect(page.getByRole('button', { name: 'Draft · New workspace' }).elements()).toEqual([]);
		await expect.poll(liveRegionText).toBe('Agent open');

		// The page takes a real click; the surface stays open.
		await userEvent.click(page.getByRole('button', { name: 'Open approval' }));
		expect(pageClicks()).toBe('1');
		expect(surface().dataset['agentOpenness']).toBe('open');

		// Minimize: the trigger rests, takes focus back, and nothing is left on the page.
		await page.getByRole('textbox', { name: 'Ask Switchboard' }).click();
		await userEvent.click(page.getByRole('button', { name: 'Minimize', exact: true }));
		const resting = page.getByRole('button', { name: RESTING_TRIGGER_NAME });
		await expect.element(resting).toHaveAttribute('aria-expanded', 'false');
		await expect.element(resting).toHaveFocus();
		await expect.element(page.getByRole('button', { name: 'Draft · New workspace' })).toBeVisible();
		expectNothingOnThePage();
		await expect.poll(liveRegionText).toBe('Agent folded');
	});

	it('heads the open surface with exactly two equal-height controls whose icons share a centre (Rule 6)', async () => {
		// Arrange
		mountHarness();

		// Act
		await openFromTrigger();
		await settleSurfaceAnimations();

		// Assert
		const header = requireElement('[data-agent-header]', surface());
		expect(header.getBoundingClientRect().top).toBeLessThan(
			requireElement('[data-agent-surface-body]', surface()).getBoundingClientRect().top,
		);
		const controls = header.querySelectorAll('button');
		expect(controls).toHaveLength(2);
		const location = requireElement('[aria-label="Agent location"]', header);
		const minimize = requireElement('[aria-label="Minimize"]', header);
		expect(location.getBoundingClientRect().height).toBe(26);
		expect(minimize.getBoundingClientRect().height).toBe(26);
		const locationIcon = location.querySelector('svg');
		const minimizeIcon = minimize.querySelector('svg');
		if (locationIcon === null || minimizeIcon === null) throw new Error('Missing control icons');
		expect(Math.abs(centreY(locationIcon) - centreY(minimizeIcon))).toBeLessThanOrEqual(0.5);
		expect(surface().querySelector('[data-agent-surface-controls]')).toBeNull();
		expect(header.textContent).toContain('Agent · Ask anything');
	});

	it('moves through the input, exchange, card fields, card actions, then the location and minimize controls (R8)', async () => {
		// Arrange
		mountHarness();
		await openFromTrigger();

		// Act + Assert
		const expectedOrder = [
			'Task exchange',
			'Name',
			'Description',
			'Create',
			'Agent location',
			'Minimize',
		];
		for (const label of expectedOrder) {
			await userEvent.keyboard('{Tab}');
			expect(activeLabel()).toBe(label);
		}
		expect(requireElement('[role="log"]').getAttribute('aria-live')).toBe('off');
		expect(document.querySelectorAll('[data-agent-surface] [aria-live="polite"]')).toHaveLength(1);
	});

	it.each([false, true])(
		'follows new turns until the reader scrolls up, then resumes from Scroll to end (wide: %s)',
		async (wideContent: boolean) => {
			await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
			const render = mountHarness({ wideContent });
			await openFromTrigger();
			await settleSurfaceAnimations();
			const exchange = requireElement('[data-agent-surface-exchange]');
			const distanceToEnd = (): number =>
				Math.abs(exchange.scrollHeight - exchange.clientHeight - exchange.scrollTop);
			const jump = page.getByRole('button', { name: 'Scroll to end' });

			render({ wideContent, turnCount: 24 });
			await settleSurfaceAnimations();
			expect(exchange.clientHeight).toBeGreaterThan(0);
			expect(exchange.clientHeight).toBeLessThanOrEqual(wideContent ? 360 : 190);
			expect(exchange.scrollHeight).toBeGreaterThan(exchange.clientHeight);
			await expect.poll(distanceToEnd).toBeLessThanOrEqual(1);
			expect(exchange.querySelector('[style]')).toBeNull();
			expect(surface().querySelectorAll('[role="log"]')).toHaveLength(1);

			exchange.focus();
			await userEvent.keyboard('{Home}');
			await expect.poll(() => exchange.scrollTop).toBe(0);
			await expect.element(jump).toBeVisible();
			render({ wideContent, turnCount: 25 });
			await settleSurfaceAnimations();
			expect(exchange.scrollTop).toBe(0);
			await userEvent.click(jump);
			await expect.poll(distanceToEnd).toBeLessThanOrEqual(1);
			await expect.poll(() => jump.elements().length).toBe(0);
			render({ wideContent, turnCount: 26 });
			await settleSurfaceAnimations();
			await expect.poll(distanceToEnd).toBeLessThanOrEqual(1);
		},
	);

	it('follows a growing reply only while pinned and jumps instantly with reduced motion', async () => {
		const session = cdp();
		if (!canSendBrowserCommand(session))
			throw new Error('Chromium media emulation requires a CDP session');
		await session.send('Emulation.setEmulatedMedia', {
			features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
		});
		try {
			await expect
				.poll(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
				.toBe(true);
			const turnCount = 24;
			let replyText = ' Starting the workspace.';
			const render = mountHarness({ turnCount, replyText });
			await openFromTrigger();
			const exchange = requireElement('[data-agent-surface-exchange]');
			const lastItemSelector = `[data-message-id="${String(turnCount)}"]`;
			const lastItem = requireElement(lastItemSelector, exchange);
			const distanceToBottom = (): number =>
				Math.abs(exchange.scrollHeight - exchange.clientHeight - exchange.scrollTop);
			const jump = page.getByRole('button', { name: 'Scroll to end' });
			expect(exchange.clientHeight).toBeGreaterThan(0);
			expect(exchange.scrollHeight).toBeGreaterThan(exchange.clientHeight);
			await expect.poll(distanceToBottom).toBeLessThanOrEqual(2);
			expect(exchange.querySelectorAll('[style]')).toHaveLength(0);

			async function appendReplyChunk(): Promise<void> {
				const previousHeight = lastItem.getBoundingClientRect().height;
				const previousScrollHeight = exchange.scrollHeight;
				replyText += ' Reading the workspace details and checking the staging machines.'.repeat(32);
				render({ turnCount, replyText });
				expect(exchange.querySelectorAll('[data-message-id]')).toHaveLength(turnCount);
				expect(requireElement(lastItemSelector, exchange)).toBe(lastItem);
				expect(lastItem.getBoundingClientRect().height).toBeGreaterThan(previousHeight);
				expect(exchange.scrollHeight).toBeGreaterThan(previousScrollHeight);
				// Wait through resize delivery and the scroller's scheduled frame before checking scrollTop.
				await new Promise<void>((resolve) => {
					const observer = new ResizeObserver((): void => {
						observer.disconnect();
						requestAnimationFrame((): void => {
							requestAnimationFrame((): void => resolve());
						});
					});
					observer.observe(lastItem);
				});
				expect(exchange.querySelectorAll('[style]')).toHaveLength(0);
			}

			await appendReplyChunk();
			await expect.poll(distanceToBottom).toBeLessThanOrEqual(2);
			exchange.focus();
			await userEvent.keyboard('{Home}');
			await expect.poll(() => exchange.scrollTop).toBe(0);
			await expect.element(jump).toBeVisible();
			await appendReplyChunk();
			expect(exchange.scrollTop).toBe(0);
			await expect.element(jump).toBeVisible();
			expect(getComputedStyle(jump.element()).transitionProperty).toBe('none');
			await userEvent.click(jump);
			expect(distanceToBottom()).toBeLessThanOrEqual(2);
			await expect.poll(() => jump.elements().length).toBe(0);
			expect(exchange.querySelectorAll('[style]')).toHaveLength(0);
		} finally {
			await session.send('Emulation.setEmulatedMedia', { features: [] });
		}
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

	it('opens the location menu at the document root, never inside the surface, ticking the current place (Rules 6, 8)', async () => {
		// Arrange
		mountHarness();
		await openFromTrigger();

		// Act
		await userEvent.click(page.getByRole('button', { name: 'Agent location' }));

		// Assert
		const menu = page.getByRole('menu', { name: 'Agent location' });
		await expect.element(menu).toBeVisible();
		expect(surface().contains(menu.element())).toBe(false);
		expectInsideViewport(requireElement('[data-slot="dropdown-menu-content"]'));
		await expect
			.element(menu.getByRole('menuitemradio', { name: 'In pane' }))
			.toHaveAttribute('aria-checked', 'true');
		await expect
			.element(menu.getByRole('menuitemradio', { name: 'Float' }))
			.toHaveAttribute('aria-checked', 'false');
		await expect
			.element(menu.getByRole('menuitemradio', { name: 'Dock' }))
			.toHaveAttribute('aria-checked', 'false');
	});

	it('shows a designed tooltip, not a native title, on the minimize control (Rule 4)', async () => {
		// Arrange
		mountHarness();
		await openFromTrigger();
		const minimize = page.getByRole('button', { name: 'Minimize', exact: true });

		// Act
		await userEvent.hover(minimize);

		// Assert
		const tooltip = page.getByText('Minimize (Esc)');
		await expect.element(tooltip).toBeVisible();
		expect(surface().contains(tooltip.element())).toBe(false);
		expect(minimize.element().hasAttribute('title')).toBe(false);
		expect(surface().querySelectorAll('[title]')).toHaveLength(0);
	});

	it('stacks input, exchange, then card in a column narrower than 900px (Rule 9)', async () => {
		// Arrange: the default 820px page column.
		mountHarness();

		// Act
		await openFromTrigger();

		// Assert
		expect(surface().getBoundingClientRect().width).toBeLessThan(900);
		const input = page.getByRole('textbox', { name: 'Ask Switchboard' }).element();
		const exchange = requireElement('[data-agent-surface-exchange]');
		const card = requireElement('[data-agent-card-slot]');
		expect(input.getBoundingClientRect().bottom).toBeLessThanOrEqual(
			exchange.getBoundingClientRect().top,
		);
		expect(exchange.getBoundingClientRect().bottom).toBeLessThanOrEqual(
			card.getBoundingClientRect().top,
		);
	});

	it('puts the card left of a divider and the conversation right, input at the bottom, from 900px with a card (Rule 9)', async () => {
		// Arrange: a page column wider than 900px.
		mountHarness({ wideContent: true });

		// Act
		await openFromTrigger();

		// Assert
		expect(surface().getBoundingClientRect().width).toBeGreaterThanOrEqual(900);
		const card = requireElement('[data-agent-card-slot]').getBoundingClientRect();
		const talkElement = requireElement('[data-agent-talk]');
		const talk = talkElement.getBoundingClientRect();
		expect(card.right).toBeLessThanOrEqual(talk.left);
		expect(Math.abs(card.top - talk.top)).toBeLessThanOrEqual(1);
		expect(getComputedStyle(talkElement).borderLeftWidth).toBe('1px');
		const input = page.getByRole('textbox', { name: 'Ask Switchboard' }).element();
		const exchange = requireElement('[data-agent-surface-exchange]');
		expect(exchange.getBoundingClientRect().bottom).toBeLessThanOrEqual(
			input.getBoundingClientRect().top,
		);
	});

	it('stays stacked from 900px when it holds no card (Rule 9)', async () => {
		// Arrange
		mountHarness({ wideContent: true, withCard: false });

		// Act
		await openFromTrigger();

		// Assert
		expect(document.querySelector('[data-agent-card-slot]')).toBeNull();
		expect(getComputedStyle(requireElement('[data-agent-layout]')).display).toBe('flex');
	});

	it('draws the top-bar draft chip at 12px text and 24px tall (Rule 2)', async () => {
		// Arrange + Act: folded with a draft waiting, the chip shows.
		mountHarness();
		const chip = page.getByRole('button', { name: 'Draft · New workspace' });
		await expect.element(chip).toBeVisible();

		// Assert
		const chipElement = requireElement('[data-sb-topbar-chip="draft"]');
		expect(getComputedStyle(chipElement).fontSize).toBe('12px');
		expect(Math.abs(chipElement.getBoundingClientRect().height - 24)).toBeLessThanOrEqual(1);
	});

	it('gives any card and ask input in a Workbench pane slot the Workbench ramp, not the simple page colours (Rule 11)', async () => {
		// Arrange + Act
		mountOpenFrameInWorkbenchPaneSlot();
		await expect.element(page.getByRole('textbox', { name: 'Card name' })).toBeVisible();
		await settleSurfaceAnimations();

		// Assert: raised #272d38 for the card, input #14171d for its field and the ask input.
		expect(getComputedStyle(requireElement('[data-agent-card-reveal] > *')).backgroundColor).toBe(
			'rgb(39, 45, 56)',
		);
		expect(getComputedStyle(requireElement('[data-agent-card-slot] input')).backgroundColor).toBe(
			'rgb(20, 23, 29)',
		);
		expect(getComputedStyle(requireElement('[data-agent-input-slot] input')).backgroundColor).toBe(
			'rgb(20, 23, 29)',
		);
	});

	it('unfolds a card the agent creates in an open surface, then rests unclipped (prototype grow)', async () => {
		// Arrange: open, settled, with no card yet.
		const render = mountHarness({ withCard: false });
		await openFromTrigger();
		await settleSurfaceAnimations();

		// Act: the agent creates the card.
		render({ withCard: true });

		// Assert: its row opens and the card grows in.
		const card = (): HTMLElement => requireElement('[data-agent-card-reveal] > *');
		expect(getComputedStyle(requireElement('[data-agent-card-slot]')).animationName).toBe(
			'agent-card-slot-open',
		);
		expect(getComputedStyle(card()).animationName).toBe('agent-card-grow');
		const runningAnimations = surface()
			.getAnimations({ subtree: true })
			.map((animation) => (animation instanceof CSSAnimation ? animation.animationName : ''));
		expect(runningAnimations).toContain('agent-card-slot-open');
		expect(runningAnimations).toContain('agent-card-grow');

		// Assert: once settled, the card rests at full size and nothing clips it.
		await settleSurfaceAnimations();
		expect(getComputedStyle(requireElement('[data-agent-card-reveal]')).overflow).toBe('visible');
		expect(getComputedStyle(card()).opacity).toBe('1');
		expect(getComputedStyle(card()).transform).toBe('none');
	});

	it('keeps one surface instance, with its unsent text and focus, through pane, floating and docked (R4, Rule 10)', async () => {
		// Arrange
		mountHarness();
		await openFromTrigger();
		const input = page.getByRole('textbox', { name: 'Ask Switchboard' });
		await userEvent.type(input, 'new workspace for the staging Macs');
		const inputElement = input.element();

		// Act + Assert: floating, then docked as a 420px island 6px from the window's right edge.
		await moveTo('Float');
		expect(surface().dataset['agentPresentation']).toBe('floating');
		expect(input.element()).toBe(inputElement);
		expect(input.element()).toHaveProperty('value', 'new workspace for the staging Macs');

		await moveTo('Dock');
		expect(surface().dataset['agentPresentation']).toBe('dock-column');
		expect(input.element()).toBe(inputElement);
		expect(input.element()).toHaveProperty('value', 'new workspace for the staging Macs');
		const dock = requireElement('[data-sb-agent-dock]');
		expect(dock.contains(surface())).toBe(true);
		expect(Math.abs(dock.getBoundingClientRect().right - window.innerWidth)).toBeLessThanOrEqual(1);
		const island = surface().getBoundingClientRect();
		expect(Math.abs(island.width - 420)).toBeLessThanOrEqual(1);
		expect(Math.abs(window.innerWidth - island.right - 6)).toBeLessThanOrEqual(1);
		expect(Math.abs(window.innerHeight - island.bottom - 6)).toBeLessThanOrEqual(1);
		expect(getComputedStyle(surface()).borderTopLeftRadius).not.toBe('0px');

		// Folded docked (R5): it folds as in the pane. Nothing is left on the page (no strip or tab),
		// the page takes back the dock column, and the draft waits as the top-bar chip.
		await userEvent.click(page.getByRole('button', { name: 'Minimize', exact: true }));
		expect(surface().dataset['agentPresentation']).toBe('pane-line');
		expect(surface().dataset['agentLocation']).toBe('docked');
		expectNothingOnThePage();
		expect(dock.getBoundingClientRect().width).toBe(0);
		expect(
			Math.abs(requireElement('main').getBoundingClientRect().right - window.innerWidth),
		).toBeLessThanOrEqual(1);
		await expect.element(page.getByRole('button', { name: 'Draft · New workspace' })).toBeVisible();

		// Reopened from the chip: back in the dock, with the same input and its unsent text.
		await userEvent.click(page.getByRole('button', { name: 'Draft · New workspace' }));
		expect(surface().dataset['agentPresentation']).toBe('dock-column');
		await expect.element(input).toHaveValue('new workspace for the staging Macs');
		expect(input.element()).toBe(inputElement);
		expect(Math.abs(surface().getBoundingClientRect().width - 420)).toBeLessThanOrEqual(1);
	});

	it('keeps the unsent text through folding and reopening in the pane (Rule 1, R3)', async () => {
		// Arrange
		mountHarness();
		await openFromTrigger();
		const input = page.getByRole('textbox', { name: 'Ask Switchboard' });
		await userEvent.type(input, 'half a thought');
		const inputElement = input.element();

		// Act
		await userEvent.click(page.getByRole('button', { name: 'Minimize', exact: true }));
		expectNothingOnThePage();
		await userEvent.click(page.getByRole('button', { name: 'Draft · New workspace' }));

		// Assert
		await expect.element(input).toHaveFocus();
		await expect.element(input).toHaveValue('half a thought');
		expect(input.element()).toBe(inputElement);
	});

	it('drags the floating surface by its header and keeps it inside the window, also after the window shrinks (R4)', async () => {
		// Arrange
		mountHarness({ initialLocation: 'floating' });
		await openFromTrigger();
		expect(surface().dataset['agentPresentation']).toBe('floating');
		const header = requireElement('[data-agent-header]');
		expect(header.hasAttribute('data-agent-drag-handle')).toBe(true);
		// Before any drag it rests in the bottom-right corner, clear of the rail and the org mark.
		const resting = surface().getBoundingClientRect();
		expect(surface().dataset['agentX']).toBeUndefined();
		expect(resting.left).toBeGreaterThan(window.innerWidth / 2);
		expect(window.innerWidth - resting.right).toBeGreaterThan(10);
		expect(window.innerWidth - resting.right).toBeLessThan(30);
		expect(window.innerHeight - resting.bottom).toBeGreaterThan(10);
		expect(window.innerHeight - resting.bottom).toBeLessThan(30);

		// Act: drag the header across the window onto the page's top-left content.
		await userEvent.dragAndDrop(
			page.elementLocator(header),
			page.getByRole('button', { name: 'Open approval' }),
		);

		// Assert: it left the corner and now sits at its dragged origin.
		expect(Number(surface().dataset['agentX'])).toBeLessThan(40);
		expect(surface().getBoundingClientRect().left).toBeLessThan(resting.left);
		expectInsideViewport(surface());

		// Act: drop the header on the window's bottom-right corner.
		await userEvent.dragAndDrop(
			page.elementLocator(header),
			page.elementLocator(requireElement('[data-test-drop-corner]')),
		);

		// Assert: clamped so the whole surface stays inside the window.
		expect(Number(surface().dataset['agentX'])).toBeGreaterThan(40);
		expect(Number(surface().dataset['agentY'])).toBeGreaterThan(30);
		expectInsideViewport(surface());

		await page.viewport(MEDIUM_VIEWPORT.width, 600);
		await expect
			.poll(() => surface().getBoundingClientRect().bottom <= window.innerHeight + 0.5)
			.toBe(true);
		expectInsideViewport(surface());

		// Folded, the pill sits where the surface last was, still inside the window.
		await userEvent.click(page.getByRole('button', { name: 'Minimize', exact: true }));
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
		expect(Math.abs(rect.top - 52)).toBeLessThanOrEqual(1);
		expect(getComputedStyle(surface()).position).toBe('fixed');
		expect(document.querySelector('[role="dialog"]')).toBeNull();
		await userEvent.click(page.getByRole('button', { name: 'Open approval' }));
		expect(pageClicks()).toBe('1');
		expect(surface().dataset['agentOpenness']).toBe('open');
	});

	it.each([360, 390, 393])(
		'connects the Workbench phone pane with a 10 by 12 pixel drop at %i px',
		async (width) => {
			await page.viewport(width, 800);
			mountOpenFrameInWorkbenchPaneSlot();
			await settleSurfaceAnimations();
			const drop = getComputedStyle(surface(), '::before');
			expect(drop.width).toBe('10px');
			expect(drop.height).toBe('12px');
			expect(drop.display).not.toBe('none');
		},
	);

	it('focuses the mounted input during the phone trigger click, before a microtask can run', async (): Promise<void> => {
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		mountHarness({ turnCount: 0, withCard: false });
		const trigger = requireElement('[data-sb-top-bar="phone"] [data-sb-agent-trigger]');
		const input = requireElement('[data-agent-surface-autofocus]', surface());
		trigger.focus();
		expect(document.activeElement).toBe(trigger);

		// React handles the click at the root. Sample the same event just above it, then
		// assert before yielding so a deferred focus cannot satisfy the check.
		let focusedDuringClick: Element | null = null;
		document.body.addEventListener(
			'click',
			(event: MouseEvent): void => {
				if (event.target === trigger) focusedDuringClick = document.activeElement;
			},
			{ once: true },
		);
		trigger.click();

		expect(focusedDuringClick).toBe(input);
		expect(document.activeElement).toBe(input);
		expect(surface().querySelector('[data-agent-quick-actions]')).toBeNull();
	});

	it('offers clickable quick actions only while both the exchange and card are absent', async (): Promise<void> => {
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		const chosen: string[] = [];
		const quickActions = ['Approvals', 'New workspace', 'Security'].map(
			(label: string): ReactElement =>
				createElement(
					'button',
					{
						key: label,
						type: 'button',
						onClick: (): void => {
							chosen.push(label);
						},
					},
					label,
				),
		);
		const empty = { quickActions, turnCount: 0, withCard: false };
		const render = mountHarness(empty);
		await userEvent.click(page.getByRole('button', { name: 'Ask Switchboard' }));

		const actions = requireElement('[data-agent-quick-actions]', surface());
		await expect.element(page.elementLocator(actions)).toBeVisible();
		expect(actions.previousElementSibling).toBe(
			requireElement('[data-agent-input-slot]', surface()),
		);
		expect(actions.scrollWidth).toBeLessThanOrEqual(actions.clientWidth);
		await userEvent.click(
			page.elementLocator(actions).getByRole('button', { name: 'New workspace' }),
		);
		expect(chosen).toEqual(['New workspace']);
		for (const absent of [false, '']) {
			render({ ...empty, quickActions: absent });
			expect(surface().querySelector('[data-agent-quick-actions]')).toBeNull();
		}

		render({ ...empty, turnCount: 1 });
		expect(surface().querySelector('[data-agent-surface-exchange]')).not.toBeNull();
		expect(surface().querySelector('[data-agent-quick-actions]')).toBeNull();
		render(empty);
		expect(surface().querySelector('[data-agent-quick-actions]')).not.toBeNull();
		render({ ...empty, withCard: true });
		expect(surface().querySelector('[data-agent-card-slot]')).not.toBeNull();
		expect(surface().querySelector('[data-agent-quick-actions]')).toBeNull();
		render({ ...empty, withCard: true, turnCount: 1 });
		expect(surface().querySelector('[data-agent-quick-actions]')).toBeNull();
	});

	it.each([{ width: 360, height: 800 }, PHONE_VIEWPORT])(
		'keeps one phone island in flow or floating above the tabs at $width px',
		async ({ width, height }) => {
			await page.viewport(width, height);
			mountHarness({ turnCount: 24, withCard: false });
			await userEvent.click(page.getByRole('button', { name: 'Ask Switchboard' }));
			await settleSurfaceAnimations();
			await expect
				.element(page.getByRole('button', { name: 'Fold agent' }))
				.toHaveAttribute('aria-expanded', 'true');
			const main = requireElement('main');
			expect(main.contains(surface())).toBe(true);
			expect(getComputedStyle(surface()).position).toBe('relative');
			expect(surface().dataset['agentPresentation']).toBe('pane');
			expect(getComputedStyle(surface(), '::before').width).toBe('10px');
			expect(requireElement('[data-agent-surface-exchange]').clientHeight).toBeGreaterThan(190);
			const input = requireElement('[data-agent-surface-autofocus]');
			const tabBar = requireElement('[data-sb-phone-tab-bar]');

			function checkPhoneHeader(label: string): void {
				const header = requireElement('[data-agent-header]', surface());
				expect(header.querySelector('[data-agent-sheet-handle]')).toBeNull();
				expect(
					[...header.querySelectorAll('button')].map((button) => button.getAttribute('aria-label')),
				).toEqual([label, 'Minimize']);
				const toggle = requireElement('[data-agent-control="phone-location"]', header);
				const close = requireElement('[data-agent-control="minimize"]', header);
				expect(close.dataset['agentDismissIcon']).toBe('close');
				expect(close.querySelector('svg.lucide-x')).not.toBeNull();
				for (const control of [toggle, close]) {
					expect(control.getBoundingClientRect().width).toBe(36);
					expect(getComputedStyle(control, '::after').minWidth).toBe('44px');
				}
				expect(
					close.getBoundingClientRect().left - toggle.getBoundingClientRect().left,
				).toBeGreaterThanOrEqual(44);
			}
			checkPhoneHeader('Float agent');
			await userEvent.click(page.getByRole('button', { name: 'Float agent' }));
			await settleSurfaceAnimations();
			checkPhoneHeader('Move agent to page');
			await expect.poll(() => getComputedStyle(tabBar).opacity).toBe('1');
			await Promise.all(tabBar.getAnimations().map((animation) => animation.finished));
			expect(surface().dataset['agentPresentation']).toBe('sheet');
			expect(main.contains(surface())).toBe(false);
			expect(getComputedStyle(surface()).position).toBe('fixed');
			const rect = surface().getBoundingClientRect();
			expect(rect.left).toBeGreaterThanOrEqual(7);
			expect(rect.right).toBeLessThanOrEqual(window.innerWidth - 7);
			expect(rect.bottom).toBeLessThanOrEqual(tabBar.getBoundingClientRect().top);
			expect(rect.height).toBeLessThanOrEqual(window.innerHeight * 0.62 + 0.5);
			expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
			expect(surface().scrollWidth).toBeLessThanOrEqual(surface().clientWidth);
			expect(
				document.querySelector('[role="dialog"], [data-sb-page-backdrop], [data-sb-page-stage]'),
			).toBeNull();
			expect(main.inert).toBe(false);
			await userEvent.click(page.getByRole('button', { name: 'Open approval' }));
			expect(pageClicks()).toBe('1');
			expect(surface().dataset['agentOpenness']).toBe('open');
			await userEvent.hover(page.getByRole('button', { name: 'Minimize', exact: true }));
			await expect.element(page.getByText('Close (Esc)')).toBeVisible();
			await userEvent.click(page.getByRole('button', { name: 'Move agent to page' }));
			expect(surface().dataset['agentPresentation']).toBe('pane');
			expect(requireElement('[data-agent-surface-autofocus]')).toBe(input);
		},
	);

	it.each(['floating', 'docked'] as const)(
		'folds a phone %s card to a pill above the tabs',
		async (initialLocation) => {
			await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
			mountHarness({ initialLocation });
			await userEvent.click(page.getByRole('button', { name: 'Ask Switchboard' }));
			expect(surface().dataset['agentPresentation']).toBe('sheet');
			await userEvent.click(page.getByRole('button', { name: 'Minimize', exact: true }));
			expect(surface().dataset['agentPresentation']).toBe('pill');
			expect(surface().dataset['agentLocation']).toBe(initialLocation);
			await expect
				.element(page.getByRole('button', { name: 'Draft waiting · New workspace · ⌘K' }))
				.toBeVisible();
			const tabBar = requireElement('[data-sb-phone-tab-bar]');
			await expect.poll(() => getComputedStyle(tabBar).opacity).toBe('1');
			await Promise.all(tabBar.getAnimations().map((animation) => animation.finished));
			expect(surface().getBoundingClientRect().bottom).toBeLessThanOrEqual(
				tabBar.getBoundingClientRect().top,
			);
		},
	);

	it('restores the dock when widened without moving the phone card', async (): Promise<void> => {
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		mountHarness({ initialLocation: 'docked' });
		await userEvent.click(page.getByRole('button', { name: 'Ask Switchboard' }));
		expect(surface().dataset['agentPresentation']).toBe('sheet');
		expect(surface().dataset['agentLocation']).toBe('docked');
		await page.viewport(1280, 800);

		await expect.poll(() => surface().dataset['agentPresentation']).toBe('dock-column');
		expect(surface().dataset['agentLocation']).toBe('docked');
		expect(surface().querySelector('[data-agent-sheet-handle]')).toBeNull();
		const minimize = requireElement('[data-agent-control="minimize"]', surface());
		expect(minimize.dataset['agentDismissIcon']).toBe('minimize');
		expect(minimize.getAttribute('aria-label')).toBe('Minimize');
		expect(minimize.querySelector('svg.lucide-square-minus')).not.toBeNull();
		// Widened, the location menu is back beside Minimize.
		await expect.element(page.getByRole('button', { name: 'Agent location' })).toBeVisible();

		await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
		expect(surface().dataset['agentPresentation']).toBe('dock-column');
		expect(surface().dataset['agentLocation']).toBe('docked');
		await expect.element(page.getByRole('button', { name: 'Agent location' })).toBeVisible();
	});
});

it('opens a static phone pane and connector with reduced motion', async () => {
	const session = cdp();
	if (!canSendBrowserCommand(session)) throw new Error('Missing media emulation');
	await session.send('Emulation.setEmulatedMedia', {
		features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
	});
	try {
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		mountHarness();
		await userEvent.click(page.getByRole('button', { name: 'Ask Switchboard' }));
		expect(surface().dataset['agentTier']).toBe('phone');
		expect(getComputedStyle(surface()).animationName).toBe('none');
		expect(getComputedStyle(surface(), '::before').animationName).toBe('none');
	} finally {
		await session.send('Emulation.setEmulatedMedia', { features: [] });
	}
});
