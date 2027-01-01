import { createElement, useState, type ReactElement, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent, type Locator } from 'vitest/browser';

import type { WorkbenchPaneSplit } from './workbench-layout-store';
import {
	InspectorSheetLoadingFallback,
	WorkbenchShell,
	type WorkbenchShellProps,
} from './workbench-shell';

const FULL_VIEWPORT = { width: 1280, height: 800 } as const;
const MEDIUM_VIEWPORT = { width: 900, height: 800 } as const;
const PHONE_VIEWPORT = { width: 390, height: 844 } as const;
const GAP_PX = 6;

const mountedRoots: Root[] = [];

function mountInBrowser(element: ReactElement): (next: ReactElement) => void {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	flushSync(() => {
		root.render(element);
	});
	return (next): void => {
		flushSync(() => {
			root.render(next);
		});
	};
}

afterEach(async () => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	await page.viewport(FULL_VIEWPORT.width, FULL_VIEWPORT.height);
});

function textPane(label: string): ReactNode {
	return createElement('p', { 'data-test-pane': label }, `${label} content`);
}

function shell(overrides: Partial<WorkbenchShellProps> = {}): ReactElement {
	return createElement(WorkbenchShell, {
		list: textPane('List'),
		reader: textPane('Reader'),
		inspector: textPane('Inspector'),
		hasSelection: false,
		...overrides,
	});
}

function requireElement(selector: string): HTMLElement {
	const element = document.querySelector(selector);
	if (!(element instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
	return element;
}

function grid(): HTMLElement {
	return requireElement('[data-sb-workbench-grid]');
}

function paneWidth(pane: 'list' | 'reader' | 'inspector'): number {
	return requireElement(`[data-wb-pane="${pane}"]`).getBoundingClientRect().width;
}

/** The grid's content width: inside its 6px outer padding, where the pane tracks live. */
function gridContentWidth(): number {
	const style = getComputedStyle(grid());
	return (
		grid().clientWidth -
		Number.parseFloat(style.paddingLeft) -
		Number.parseFloat(style.paddingRight)
	);
}

function trackWidth(gapCount: number): number {
	return gridContentWidth() - gapCount * GAP_PX;
}

function focusLocator(locator: Locator): void {
	const element = locator.element();
	if (!(element instanceof HTMLElement)) throw new Error('Locator is not an HTMLElement');
	element.focus();
}

function readHorizontalPageOverflow(): number {
	return document.documentElement.scrollWidth - window.innerWidth;
}

describe('WorkbenchShell in real Chromium', () => {
	it('docks list, reader and inspector at full width with the reader at 40% or more', async () => {
		mountInBrowser(shell());

		await expect.element(page.getByText('Inspector content')).toBeVisible();
		expect(grid().dataset['sbWorkbenchTier']).toBe('full');
		await expect.element(page.getByText('List content')).toBeVisible();
		await expect.element(page.getByText('Reader content')).toBeVisible();
		await expect.element(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
		expect(paneWidth('reader')).toBeGreaterThanOrEqual(trackWidth(2) * 0.4 - 1);
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
	});

	it('resizes the list and inspector from the keyboard within their ranges', async () => {
		const onPaneSplitChange = vi.fn<(next: WorkbenchPaneSplit) => void>();
		mountInBrowser(shell({ onPaneSplitChange }));
		const listHandle = page.getByRole('separator', { name: 'Resize List pane' });
		const inspectorHandle = page.getByRole('separator', { name: 'Resize Inspector pane' });

		// Arrange: the default split is 20% list and 21% inspector.
		expect(grid().dataset['wbListPct']).toBe('20');
		expect(grid().dataset['wbInspectorPct']).toBe('21');

		focusLocator(listHandle);
		await userEvent.keyboard('{ArrowRight}');
		await expect.element(listHandle).toHaveAttribute('aria-valuenow', '22');
		expect(grid().dataset['wbListPct']).toBe('22');

		// The widest list still fits beside the default inspector.
		await userEvent.keyboard('{End}');
		expect(grid().dataset['wbListPct']).toBe('36');
		expect(grid().dataset['wbInspectorPct']).toBe('21');

		// The widest inspector pushes the list back so the reader still keeps 40%.
		focusLocator(inspectorHandle);
		await userEvent.keyboard('{End}');
		expect(grid().dataset['wbInspectorPct']).toBe('34');
		expect(grid().dataset['wbListPct']).toBe('26');
		expect(paneWidth('reader')).toBeGreaterThanOrEqual(trackWidth(2) * 0.4 - 1);
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

		focusLocator(listHandle);
		await userEvent.keyboard('{Home}');
		expect(grid().dataset['wbListPct']).toBe('18');
		await userEvent.keyboard('{Enter}');
		expect(grid().dataset['wbListPct']).toBe('20');

		focusLocator(inspectorHandle);
		await userEvent.keyboard('{ArrowRight}');
		expect(grid().dataset['wbInspectorPct']).toBe('32');
		await userEvent.keyboard('{Enter}');
		expect(grid().dataset['wbInspectorPct']).toBe('21');
		await userEvent.keyboard('{ArrowLeft}');
		expect(grid().dataset['wbInspectorPct']).toBe('23');
		expect(onPaneSplitChange).toHaveBeenLastCalledWith({ listPct: 20, inspectorPct: 23 });
	});

	it('resizes the list by dragging its gap, clamped so the reader keeps 40%', async () => {
		mountInBrowser(shell());
		const listHandle = page.getByRole('separator', { name: 'Resize List pane' });

		// Dropped mid-reader (about 50%): the list stops at its 36% maximum; the default 21%
		// inspector still fits beside it.
		await userEvent.dragAndDrop(listHandle, page.getByText('Reader content'));

		expect(grid().dataset['wbListPct']).toBe('36');
		expect(grid().dataset['wbInspectorPct']).toBe('21');
		expect(paneWidth('reader')).toBeGreaterThanOrEqual(trackWidth(2) * 0.4 - 1);
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

		// Dropped mid-list (half of 36%): the list follows the pointer to about 18%.
		await userEvent.dragAndDrop(listHandle, page.getByText('List content'));

		const draggedPct = Number(grid().dataset['wbListPct']);
		expect(draggedPct).toBeGreaterThanOrEqual(18);
		expect(draggedPct).toBeLessThanOrEqual(19);
		expect(listHandle.element().getAttribute('aria-valuenow')).toBe(String(draggedPct));
	});

	it('resizes the inspector by dragging its gap, measured from the right edge', async () => {
		mountInBrowser(shell());
		const inspectorHandle = page.getByRole('separator', { name: 'Resize Inspector pane' });

		// Dropped mid-reader (about 50% from the right): the inspector widens to its 34% maximum and
		// the default list (20%) still fits beside it, so the reader keeps 40%.
		await userEvent.dragAndDrop(inspectorHandle, page.getByText('Reader content'));

		expect(grid().dataset['wbInspectorPct']).toBe('34');
		expect(grid().dataset['wbListPct']).toBe('20');
		expect(paneWidth('reader')).toBeGreaterThanOrEqual(trackWidth(2) * 0.4 - 1);
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

		// Dropped mid-inspector (half of 34% from the right): the inspector narrows to its 20% minimum.
		await userEvent.dragAndDrop(inspectorHandle, page.getByText('Inspector content'));

		expect(grid().dataset['wbInspectorPct']).toBe('20');
		expect(grid().dataset['wbListPct']).toBe('20');
		expect(inspectorHandle.element().getAttribute('aria-valuenow')).toBe('20');
	});

	it('docks only list and reader at full width when there is no inspector or docked override', async () => {
		mountInBrowser(shell({ inspector: undefined }));

		await expect.element(page.getByText('Reader content')).toBeVisible();
		expect(grid().dataset['sbWorkbenchTier']).toBe('full');
		expect(grid().dataset['wbInspectorColumn']).toBe('hidden');
		expect(document.querySelector('[data-wb-pane="inspector"]')).toBeNull();
		expect(document.querySelector('[data-wb-resize-handle="inspector"]')).toBeNull();
		expect(document.querySelectorAll('[role="separator"]')).toHaveLength(1);
		expect(document.querySelector('[data-wb-reader-toolbar]')).toBeNull();
		// The reader takes everything beside the list and its one gap.
		expect(
			Math.abs(paneWidth('list') + GAP_PX + paneWidth('reader') - gridContentWidth()),
		).toBeLessThanOrEqual(1);
		expect(paneWidth('reader')).toBeGreaterThan(paneWidth('list'));
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
	});

	it.each([
		{ tier: 'phone', viewport: PHONE_VIEWPORT },
		{ tier: 'medium', viewport: MEDIUM_VIEWPORT },
	] as const)(
		'keeps the loading inspector outside main and on screen at $tier width',
		async ({ tier, viewport }) => {
			await page.viewport(viewport.width, viewport.height);
			const onClose = vi.fn<() => void>();
			mountInBrowser(
				createElement(
					'main',
					{ 'data-sb-main': '' },
					shell({ hasSelection: true, inspectorLabel: 'Context' }),
					createElement(InspectorSheetLoadingFallback, {
						tier,
						inspectorLabel: 'Context',
						onClose,
					}),
				),
			);

			const main = requireElement('main[data-sb-main]');
			const dialog = page.getByRole('dialog', { name: 'Context' });
			await expect.element(dialog).toBeVisible();
			await expect.element(dialog).toHaveAttribute('aria-busy', 'true');
			await expect.element(dialog.getByRole('status')).toHaveTextContent('Loading Context…');
			expect(grid().dataset['sbWorkbenchTier']).toBe(tier);
			expect(main.contains(dialog.element())).toBe(false);
			expect(
				[...main.querySelectorAll('*')].filter(
					(element) => getComputedStyle(element).position === 'fixed',
				),
			).toHaveLength(0);

			const rect = dialog.element().getBoundingClientRect();
			expect(rect.width).toBeGreaterThan(0);
			expect(rect.height).toBeGreaterThan(0);
			expect(rect.top).toBeGreaterThanOrEqual(0);
			expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight);
			expect(rect.left).toBeGreaterThanOrEqual(0);
			expect(rect.right).toBeLessThanOrEqual(window.innerWidth);
			if (tier === 'phone')
				expect(Math.abs(rect.bottom - window.innerHeight)).toBeLessThanOrEqual(1);
			else expect(Math.abs(rect.right - window.innerWidth)).toBeLessThanOrEqual(1);
			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

			await userEvent.click(dialog.getByRole('button', { name: 'Close' }));
			expect(onClose).toHaveBeenCalledOnce();
		},
	);

	it('docks list and reader at medium width and opens the inspector as a right drawer', async () => {
		await page.viewport(MEDIUM_VIEWPORT.width, MEDIUM_VIEWPORT.height);
		mountInBrowser(shell());

		await expect.element(page.getByText('Reader content')).toBeVisible();
		expect(grid().dataset['sbWorkbenchTier']).toBe('medium');
		expect(document.querySelector('[data-wb-pane="inspector"]')).toBeNull();
		expect(document.querySelector('[data-test-pane="Inspector"]')).toBeNull();
		expect(paneWidth('reader')).toBeGreaterThanOrEqual(trackWidth(1) * 0.4 - 1);

		await userEvent.click(page.getByRole('button', { name: 'Inspector' }));

		const drawer = page.getByRole('dialog', { name: 'Inspector' });
		await expect.element(drawer.getByText('Inspector content')).toBeVisible();
		expect(
			document.querySelector('[data-slot="drawer-content"]')?.getAttribute('data-direction'),
		).toBe('right');

		await userEvent.keyboard('{Escape}');

		await expect.poll(() => document.querySelector('[data-test-pane="Inspector"]')).toBeNull();
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
	});

	it('shows the list or the reader on a phone, with a back button and a bottom sheet', async () => {
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		function PhoneHarness(): ReactElement {
			const [selected, setSelected] = useState(false);
			return shell({
				list: createElement(
					'button',
					{ type: 'button', onClick: (): void => setSelected(true) },
					'Open item',
				),
				hasSelection: selected,
				listLabel: 'Threads',
				onBackToList: (): void => setSelected(false),
			});
		}
		mountInBrowser(createElement(PhoneHarness));

		await expect.element(page.getByRole('button', { name: 'Open item' })).toBeVisible();
		expect(grid().dataset['sbWorkbenchTier']).toBe('phone');
		expect(document.querySelector('[data-wb-pane="reader"]')).toBeNull();
		expect(document.querySelector('[role="separator"]')).toBeNull();

		await userEvent.click(page.getByRole('button', { name: 'Open item' }));

		await expect.element(page.getByText('Reader content')).toBeVisible();
		expect(document.querySelector('[data-wb-pane="list"]')).toBeNull();
		await userEvent.click(page.getByRole('button', { name: 'Inspector' }));
		await expect
			.element(page.getByRole('dialog', { name: 'Inspector' }).getByText('Inspector content'))
			.toBeVisible();
		expect(
			document.querySelector('[data-slot="drawer-content"]')?.getAttribute('data-direction'),
		).toBe('bottom');
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => document.querySelector('[data-test-pane="Inspector"]')).toBeNull();

		await userEvent.click(page.getByRole('button', { name: 'Back to Threads' }));

		await expect.element(page.getByRole('button', { name: 'Open item' })).toBeVisible();
		expect(document.querySelector('[data-wb-pane="reader"]')).toBeNull();
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
	});

	it('keeps the pane slot mounted, taking no room, while a phone shows the list (the agent anchor never detaches)', async () => {
		// Arrange: a phone Workbench on its list, holding a pane slot (where the agent's anchor goes).
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		function PhoneHarness(): ReactElement {
			const [selected, setSelected] = useState(false);
			return shell({
				list: createElement(
					'button',
					{ type: 'button', onClick: (): void => setSelected(true) },
					'Open item',
				),
				hasSelection: selected,
				listLabel: 'Threads',
				onBackToList: (): void => setSelected(false),
				paneSlot: createElement('div', { 'data-test-phone-pane-slot': '' }, 'Mounted'),
			});
		}

		// Act
		mountInBrowser(createElement(PhoneHarness));

		// Assert: the list shows, no reader, and the slot and what it holds stay in the DOM.
		await expect.element(page.getByRole('button', { name: 'Open item' })).toBeVisible();
		expect(grid().dataset['sbWorkbenchTier']).toBe('phone');
		expect(document.querySelector('[data-wb-pane="reader"]')).toBeNull();
		const listSlot = requireElement('[data-wb-pane-slot]');
		expect(listSlot.querySelector('[data-test-phone-pane-slot]')).not.toBeNull();
		expect(getComputedStyle(listSlot).display).toBe('contents');

		// Act + Assert: through the reader and back to the list, the slot is always mounted.
		await userEvent.click(page.getByRole('button', { name: 'Open item' }));
		await expect.element(page.getByText('Reader content')).toBeVisible();
		expect(document.querySelector('[data-test-phone-pane-slot]')).not.toBeNull();
		await userEvent.click(page.getByRole('button', { name: 'Back to Threads' }));
		await expect.element(page.getByRole('button', { name: 'Open item' })).toBeVisible();
		expect(document.querySelector('[data-wb-pane="reader"]')).toBeNull();
		expect(
			document.querySelector('[data-wb-pane-slot] [data-test-phone-pane-slot]'),
		).not.toBeNull();
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
	});

	it('renders the pane slot above the reader, pushing it down, without moving the list or inspector', async () => {
		mountInBrowser(shell({ paneSlot: textPane('Slot') }));

		await expect.element(page.getByText('Slot content')).toBeVisible();
		const readerColumn = requireElement('[data-wb-main]');
		const reader = requireElement('[data-wb-pane="reader"]');
		const slot = requireElement('[data-wb-pane-slot]');
		expect(readerColumn.firstElementChild).toBe(slot);
		expect(reader.contains(slot)).toBe(false);
		const slotTop = slot.getBoundingClientRect().top;
		const listTop = requireElement('[data-wb-pane="list"]').getBoundingClientRect().top;
		expect(Math.abs(slotTop - listTop)).toBeLessThanOrEqual(1);
		expect(
			Math.abs(requireElement('[data-wb-pane="inspector"]').getBoundingClientRect().top - listTop),
		).toBeLessThanOrEqual(1);
		// The reader starts one 6px gap below the slot.
		expect(
			Math.abs(reader.getBoundingClientRect().top - slot.getBoundingClientRect().bottom - GAP_PX),
		).toBeLessThanOrEqual(1);
		expect(requireElement('[data-wb-pane="list"]').contains(slot)).toBe(false);
		expect(requireElement('[data-wb-pane="inspector"]').contains(slot)).toBe(false);
	});

	it('rounds each docked pane on the backdrop, 6px from its neighbours and the edges (Rule 5)', async () => {
		mountInBrowser(shell());

		await expect.element(page.getByText('Inspector content')).toBeVisible();
		const gridRect = grid().getBoundingClientRect();
		expect(getComputedStyle(grid()).borderTopWidth).toBe('0px');
		const list = requireElement('[data-wb-pane="list"]');
		const reader = requireElement('[data-wb-pane="reader"]');
		const inspector = requireElement('[data-wb-pane="inspector"]');
		for (const pane of [list, reader, inspector]) {
			expect(getComputedStyle(pane).borderTopLeftRadius).toBe('10px');
			expect(
				Math.abs(pane.getBoundingClientRect().top - gridRect.top - GAP_PX),
			).toBeLessThanOrEqual(1);
		}
		expect(
			Math.abs(list.getBoundingClientRect().left - gridRect.left - GAP_PX),
		).toBeLessThanOrEqual(1);
		expect(
			Math.abs(reader.getBoundingClientRect().left - list.getBoundingClientRect().right - GAP_PX),
		).toBeLessThanOrEqual(1);
		expect(
			Math.abs(
				inspector.getBoundingClientRect().left - reader.getBoundingClientRect().right - GAP_PX,
			),
		).toBeLessThanOrEqual(1);
		expect(
			Math.abs(gridRect.right - inspector.getBoundingClientRect().right - GAP_PX),
		).toBeLessThanOrEqual(1);
	});

	it('keeps the resize seam invisible at rest and lights its 2px line on hover and keyboard focus (Rule 5)', async () => {
		mountInBrowser(shell());
		const listHandle = page.getByRole('separator', { name: 'Resize List pane' });
		const handleElement = listHandle.element();
		if (!(handleElement instanceof HTMLElement)) throw new Error('Missing list handle');
		const transparent = 'rgba(0, 0, 0, 0)';
		// `--sb-primary` (#409cff): the lit seam is the accent blue, not just any visible colour.
		const primaryBlue = 'rgb(64, 156, 255)';
		const lineColour = (): string => getComputedStyle(handleElement, '::after').backgroundColor;

		// At rest: the gap and its line are both transparent.
		expect(getComputedStyle(handleElement).backgroundColor).toBe(transparent);
		expect(getComputedStyle(handleElement, '::after').width).toBe('2px');
		expect(lineColour()).toBe(transparent);
		expect(handleElement.dataset['dragging']).toBe('false');

		// Hovered: the line lights blue.
		await userEvent.hover(listHandle);
		await expect.poll(lineColour).toBe(primaryBlue);
		await userEvent.unhover(listHandle);
		await expect.poll(lineColour).toBe(transparent);

		// Keyboard focus (the handle is the next stop after the list): the line lights blue.
		await userEvent.click(page.getByText('List content'));
		await userEvent.tab();
		await expect.element(listHandle).toHaveFocus();
		await expect.poll(lineColour).toBe(primaryBlue);
	});

	it('swaps the inspector column for a docked override and restores it with its split', async () => {
		const rerender = mountInBrowser(shell());
		focusLocator(page.getByRole('separator', { name: 'Resize Inspector pane' }));
		await userEvent.keyboard('{ArrowLeft}');
		expect(grid().dataset['wbInspectorPct']).toBe('23');

		rerender(shell({ dockOverrideSlot: textPane('Docked') }));

		await expect.element(page.getByText('Docked content')).toBeVisible();
		expect(document.querySelector('[data-test-pane="Inspector"]')).toBeNull();
		expect(requireElement('[data-wb-pane="inspector"]').dataset['wbSurface']).toBe('dock-override');
		expect(grid().dataset['wbInspectorPct']).toBe('23');

		rerender(shell());

		await expect
			.element(
				page.getByRole('complementary', { name: 'Inspector' }).getByText('Inspector content'),
			)
			.toBeVisible();
		expect(document.querySelector('[data-test-pane="Docked"]')).toBeNull();
		expect(grid().dataset['wbInspectorPct']).toBe('23');
	});

	it('folds a docked override to a 48px strip and unfolds it to the saved width', async () => {
		// Arrange: a saved inspector width of 23%, then the override docked open.
		const rerender = mountInBrowser(shell());
		focusLocator(page.getByRole('separator', { name: 'Resize Inspector pane' }));
		await userEvent.keyboard('{ArrowLeft}');
		expect(grid().dataset['wbInspectorPct']).toBe('23');
		rerender(shell({ dockOverrideSlot: textPane('Docked'), dockOverrideMode: 'open' }));
		await expect.element(page.getByText('Docked content')).toBeVisible();
		expect(grid().dataset['wbDockOverrideMode']).toBe('open');
		const openDockWidth = paneWidth('inspector');
		const openReaderWidth = paneWidth('reader');

		// Act
		rerender(shell({ dockOverrideSlot: textPane('Docked'), dockOverrideMode: 'folded' }));

		// Assert: a 48px strip with no handle; the reader takes the freed width; the split is kept.
		expect(grid().dataset['wbDockOverrideMode']).toBe('folded');
		expect(Math.abs(paneWidth('inspector') - 48)).toBeLessThanOrEqual(1);
		expect(document.querySelector('[data-wb-resize-handle="inspector"]')).toBeNull();
		expect(paneWidth('reader')).toBeGreaterThan(openReaderWidth + openDockWidth - 48 - 2);
		expect(grid().dataset['wbInspectorPct']).toBe('23');
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

		rerender(shell({ dockOverrideSlot: textPane('Docked'), dockOverrideMode: 'open' }));

		expect(grid().dataset['wbDockOverrideMode']).toBe('open');
		expect(Math.abs(paneWidth('inspector') - openDockWidth)).toBeLessThanOrEqual(1);
		await expect
			.element(page.getByRole('separator', { name: 'Resize Inspector pane' }))
			.toHaveAttribute('aria-valuenow', '23');

		rerender(shell({ dockOverrideSlot: textPane('Docked'), dockOverrideMode: 'folded' }));
		rerender(shell());

		await expect.element(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
		expect(grid().dataset['wbDockOverrideMode']).toBeUndefined();
		expect(grid().dataset['wbInspectorPct']).toBe('23');
		expect(Math.abs(paneWidth('inspector') - openDockWidth)).toBeLessThanOrEqual(1);
	});

	it('keeps the saved inspector width while the list is resized beside a folded dock', async () => {
		// Arrange: a saved inspector width of 28% hidden behind a folded dock.
		const onPaneSplitChange = vi.fn<(next: WorkbenchPaneSplit) => void>();
		function FoldedDockHarness(props: { readonly dock: 'folded' | 'open' | 'none' }): ReactElement {
			const [split, setSplit] = useState<WorkbenchPaneSplit>({ listPct: 26, inspectorPct: 28 });
			return shell({
				paneSplit: split,
				onPaneSplitChange: (next): void => {
					onPaneSplitChange(next);
					setSplit(next);
				},
				...(props.dock === 'none'
					? {}
					: { dockOverrideSlot: textPane('Docked'), dockOverrideMode: props.dock }),
			});
		}
		const rerender = mountInBrowser(createElement(FoldedDockHarness, { dock: 'folded' }));
		await expect.element(page.getByText('Docked content')).toBeVisible();
		const listHandle = page.getByRole('separator', { name: 'Resize List pane' });
		// The list may grow only as far as 60% minus the saved 28%.
		await expect.element(listHandle).toHaveAttribute('aria-valuemax', '32');

		// Act: widen the list to its end, past it from the keyboard, and past it by dragging.
		focusLocator(listHandle);
		await userEvent.keyboard('{End}');
		expect(grid().dataset['wbListPct']).toBe('32');
		await userEvent.keyboard('{ArrowRight}');
		await userEvent.dragAndDrop(listHandle, page.getByText('Reader content'));

		// Assert: the list stops at 32% and the hidden inspector width never changes.
		expect(grid().dataset['wbListPct']).toBe('32');
		expect(grid().dataset['wbInspectorPct']).toBe('28');
		expect(onPaneSplitChange).toHaveBeenCalled();
		expect(onPaneSplitChange.mock.calls.every(([next]) => next.inspectorPct === 28)).toBe(true);
		expect(onPaneSplitChange).toHaveBeenLastCalledWith({ listPct: 32, inspectorPct: 28 });

		rerender(createElement(FoldedDockHarness, { dock: 'open' }));

		expect(grid().dataset['wbDockOverrideMode']).toBe('open');
		expect(grid().dataset['wbInspectorPct']).toBe('28');
		expect(paneWidth('reader')).toBeGreaterThanOrEqual(trackWidth(2) * 0.4 - 1);

		rerender(createElement(FoldedDockHarness, { dock: 'none' }));

		await expect.element(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
		expect(grid().dataset['wbListPct']).toBe('32');
		expect(grid().dataset['wbInspectorPct']).toBe('28');
		expect(paneWidth('reader')).toBeGreaterThanOrEqual(trackWidth(2) * 0.4 - 1);
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
	});

	it('shows a docked override in the medium drawer and keeps the drawer open when it clears', async () => {
		await page.viewport(MEDIUM_VIEWPORT.width, MEDIUM_VIEWPORT.height);
		const rerender = mountInBrowser(shell());
		await userEvent.click(page.getByRole('button', { name: 'Inspector' }));
		await expect.element(page.getByText('Inspector content')).toBeVisible();

		rerender(shell({ dockOverrideSlot: textPane('Docked') }));

		await expect
			.element(page.getByRole('dialog', { name: 'Inspector' }).getByText('Docked content'))
			.toBeVisible();
		expect(document.querySelector('[data-test-pane="Inspector"]')).toBeNull();

		rerender(shell());

		await expect
			.element(page.getByRole('dialog', { name: 'Inspector' }).getByText('Inspector content'))
			.toBeVisible();
	});

	it('gives the full-tier inspector the same list surface while keeping the reader distinct', async () => {
		mountInBrowser(shell());

		await expect.element(page.getByText('Inspector content')).toBeVisible();
		const listBg = getComputedStyle(requireElement('[data-wb-pane="list"]')).backgroundColor;
		const readerBg = getComputedStyle(requireElement('[data-wb-pane="reader"]')).backgroundColor;
		const inspectorBg = getComputedStyle(
			requireElement('[data-wb-pane="inspector"][data-wb-surface="inspector"]'),
		).backgroundColor;
		expect(inspectorBg).toBe(listBg);
		expect(readerBg).not.toBe(listBg);
	});

	it('keeps the phone list grid, pane, and main column on the list background and switches to reader background on selection', async () => {
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		const rerender = mountInBrowser(
			createElement('main', { 'data-sb-main': '' }, shell({ hasSelection: false })),
		);

		await expect.element(page.getByText('List content')).toBeVisible();
		const main = requireElement('main[data-sb-main]');
		const listPane = requireElement('[data-wb-pane="list"]');
		const listBg = getComputedStyle(listPane).backgroundColor;
		expect(getComputedStyle(grid()).backgroundColor).toBe(listBg);
		expect(getComputedStyle(main).backgroundColor).toBe(listBg);
		expect(listPane.classList.contains('flex-1')).toBe(true);

		rerender(createElement('main', { 'data-sb-main': '' }, shell({ hasSelection: true })));

		await expect.element(page.getByText('Reader content')).toBeVisible();
		const readerBg = getComputedStyle(requireElement('[data-wb-pane="reader"]')).backgroundColor;
		expect(readerBg).not.toBe(listBg);
		expect(getComputedStyle(grid()).backgroundColor).toBe(readerBg);
		expect(getComputedStyle(main).backgroundColor).toBe(readerBg);
	});

	it('renders bottomPaneSlot after the reader inside the reader column and collapses when empty or omitted', async () => {
		function EmptyBottomPane(): null {
			return null;
		}
		const rerender = mountInBrowser(shell({ bottomPaneSlot: textPane('Bottom') }));

		await expect.element(page.getByText('Bottom content')).toBeVisible();
		const readerColumn = requireElement('[data-wb-main]');
		const reader = requireElement('[data-wb-pane="reader"]');
		const bottomSlot = requireElement('[data-wb-bottom-pane-slot]');
		expect(readerColumn.lastElementChild).toBe(bottomSlot);
		expect(reader.nextElementSibling).toBe(bottomSlot);
		expect(
			Math.abs(
				bottomSlot.getBoundingClientRect().top - reader.getBoundingClientRect().bottom - GAP_PX,
			),
		).toBeLessThanOrEqual(1);
		expect(requireElement('[data-wb-pane="list"]').contains(bottomSlot)).toBe(false);
		expect(requireElement('[data-wb-pane="inspector"]').contains(bottomSlot)).toBe(false);

		rerender(shell({ bottomPaneSlot: createElement(EmptyBottomPane) }));
		await expect.element(page.getByText('Bottom content')).not.toBeInTheDocument();
		const emptySlot = requireElement('[data-wb-bottom-pane-slot]');
		expect(emptySlot.childNodes).toHaveLength(0);
		expect(getComputedStyle(emptySlot).display).toBe('none');

		rerender(shell({ bottomPaneSlot: undefined }));
		expect(document.querySelector('[data-wb-bottom-pane-slot]')).toBeNull();
	});

	it.each([
		{
			tier: 'full',
			viewport: { width: 1440, height: 900 },
			panes: ['list', 'reader', 'inspector'] as const,
		},
		{
			tier: 'medium',
			viewport: { width: 900, height: 700 },
			panes: ['list', 'reader'] as const,
		},
	])(
		'keeps outer docked panes overflow-hidden and scrolls inner thin-scrollbar viewports at $tier width',
		async ({ tier, viewport, panes }) => {
			await page.viewport(viewport.width, viewport.height);
			const tallPane = (label: string): ReactNode =>
				createElement(
					'div',
					{ className: 'flex flex-col gap-3 p-4' },
					Array.from({ length: 40 }, (_unused, index) =>
						createElement(
							'p',
							{ key: `${label}-${String(index)}`, className: 'py-3 text-sm' },
							`${label} row ${String(index + 1)}`,
						),
					),
				);
			mountInBrowser(
				createElement(
					'div',
					{ className: 'flex h-dvh min-h-0 flex-col' },
					shell({
						list: tallPane('List'),
						reader: tallPane('Reader'),
						inspector: tallPane('Inspector'),
					}),
				),
			);

			await expect.element(page.getByText('Reader row 1', { exact: true })).toBeVisible();
			expect(grid().dataset['sbWorkbenchTier']).toBe(tier);
			for (const pane of panes) {
				const outer = requireElement(
					pane === 'inspector'
						? '[data-wb-pane="inspector"][data-wb-surface="inspector"]'
						: `[data-wb-pane="${pane}"]`,
				);
				const outerStyle = getComputedStyle(outer);
				expect(outerStyle.overflowX, `${pane} outer overflowX`).toBe('hidden');
				expect(outerStyle.overflowY, `${pane} outer overflowY`).toBe('hidden');

				const scroller = requireElement(`[data-wb-pane-scroll="${pane}"]`);
				expect(outer.contains(scroller)).toBe(true);
				const scrollerStyle = getComputedStyle(scroller);
				expect(scrollerStyle.scrollbarWidth, `${pane} scrollbarWidth`).toBe('thin');
				expect(scroller.scrollHeight, `${pane} vertical overflow`).toBeGreaterThan(
					scroller.clientHeight,
				);
				expect(scroller.scrollWidth, `${pane} horizontal overflow`).toBeLessThanOrEqual(
					scroller.clientWidth,
				);
				scroller.scrollTop = 200;
				expect(scroller.scrollTop, `${pane} scrollTop`).toBeGreaterThan(0);
			}
			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
		},
	);

	it('keeps dock-override overflow-hidden with no inner pane scroll wrapper and omits scroll wrappers on phone', async () => {
		await page.viewport(1440, 900);
		const rerender = mountInBrowser(
			createElement(
				'div',
				{ className: 'flex h-dvh min-h-0 flex-col' },
				shell({ hasSelection: true, dockOverrideSlot: textPane('Docked') }),
			),
		);

		await expect.element(page.getByText('Docked content')).toBeVisible();
		const dockOverride = requireElement(
			'[data-wb-pane="inspector"][data-wb-surface="dock-override"]',
		);
		expect(getComputedStyle(dockOverride).overflowX).toBe('hidden');
		expect(getComputedStyle(dockOverride).overflowY).toBe('hidden');
		expect(dockOverride.querySelector('[data-wb-pane-scroll]')).toBeNull();

		const dockedReaderNode = requireElement('[data-test-pane="Reader"]');
		await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
		await expect.poll(() => grid().dataset['sbWorkbenchTier']).toBe('phone');
		await expect.element(page.getByText('Reader content')).toBeVisible();
		expect(document.querySelector('[data-wb-pane-scroll]')).toBeNull();
		expect(requireElement('[data-test-pane="Reader"]')).toBe(dockedReaderNode);

		rerender(
			createElement(
				'div',
				{ className: 'flex h-dvh min-h-0 flex-col' },
				shell({ hasSelection: false }),
			),
		);
		await expect.element(page.getByText('List content')).toBeVisible();
		expect(document.querySelector('[data-wb-pane-scroll]')).toBeNull();
	});
});
