import { createElement, useState, type ReactElement, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent, type Locator } from 'vitest/browser';

import type { WorkbenchPaneSplit } from './workbench-layout-store';
import { WorkbenchShell, type WorkbenchShellProps } from './workbench-shell';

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

function trackWidth(gapCount: number): number {
	return grid().getBoundingClientRect().width - gapCount * GAP_PX;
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

		focusLocator(listHandle);
		await userEvent.keyboard('{ArrowRight}');
		await expect.element(listHandle).toHaveAttribute('aria-valuenow', '28');
		expect(grid().dataset['wbListPct']).toBe('28');

		await userEvent.keyboard('{End}');
		// The widest list pushes the inspector down so the reader still keeps 40%.
		expect(grid().dataset['wbListPct']).toBe('36');
		expect(grid().dataset['wbInspectorPct']).toBe('24');
		expect(paneWidth('reader')).toBeGreaterThanOrEqual(trackWidth(2) * 0.4 - 1);
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

		await userEvent.keyboard('{Home}');
		expect(grid().dataset['wbListPct']).toBe('18');
		await userEvent.keyboard('{Enter}');
		expect(grid().dataset['wbListPct']).toBe('26');

		focusLocator(inspectorHandle);
		await userEvent.keyboard('{ArrowLeft}');
		expect(grid().dataset['wbInspectorPct']).toBe('26');
		await userEvent.keyboard('{ArrowLeft}');
		expect(grid().dataset['wbInspectorPct']).toBe('28');
		expect(onPaneSplitChange).toHaveBeenLastCalledWith({ listPct: 26, inspectorPct: 28 });
	});

	it('resizes the list by dragging its gap, clamped so the reader keeps 40%', async () => {
		mountInBrowser(shell());
		const listHandle = page.getByRole('separator', { name: 'Resize List pane' });

		// Dropped mid-reader (about 50%): the list stops at its 36% maximum and the inspector gives way.
		await userEvent.dragAndDrop(listHandle, page.getByText('Reader content'));

		expect(grid().dataset['wbListPct']).toBe('36');
		expect(grid().dataset['wbInspectorPct']).toBe('24');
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
		// the list (26%) still fits beside it, so the reader keeps 40%.
		await userEvent.dragAndDrop(inspectorHandle, page.getByText('Reader content'));

		expect(grid().dataset['wbInspectorPct']).toBe('34');
		expect(grid().dataset['wbListPct']).toBe('26');
		expect(paneWidth('reader')).toBeGreaterThanOrEqual(trackWidth(2) * 0.4 - 1);
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

		// Dropped mid-inspector (half of 34% from the right): the inspector narrows to its 20% minimum.
		await userEvent.dragAndDrop(inspectorHandle, page.getByText('Inspector content'));

		expect(grid().dataset['wbInspectorPct']).toBe('20');
		expect(grid().dataset['wbListPct']).toBe('26');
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
		const gridContentWidth = grid().clientWidth;
		expect(
			Math.abs(paneWidth('list') + GAP_PX + paneWidth('reader') - gridContentWidth),
		).toBeLessThanOrEqual(1);
		expect(paneWidth('reader')).toBeGreaterThan(paneWidth('list'));
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
	});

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

	it('renders the pane slot at the top of the reader without moving the list or inspector', async () => {
		mountInBrowser(shell({ paneSlot: textPane('Slot') }));

		await expect.element(page.getByText('Slot content')).toBeVisible();
		const reader = requireElement('[data-wb-pane="reader"]');
		const slot = requireElement('[data-wb-pane-slot]');
		expect(reader.firstElementChild).toBe(slot);
		const readerTop = reader.getBoundingClientRect().top;
		expect(Math.abs(slot.getBoundingClientRect().top - readerTop)).toBeLessThanOrEqual(1);
		expect(
			Math.abs(requireElement('[data-test-pane="List"]').getBoundingClientRect().top - readerTop),
		).toBeLessThanOrEqual(1);
		expect(
			Math.abs(
				requireElement('[data-test-pane="Inspector"]').getBoundingClientRect().top - readerTop,
			),
		).toBeLessThanOrEqual(1);
		expect(requireElement('[data-wb-pane="list"]').contains(slot)).toBe(false);
		expect(requireElement('[data-wb-pane="inspector"]').contains(slot)).toBe(false);
	});

	it('swaps the inspector column for a docked override and restores it with its split', async () => {
		const rerender = mountInBrowser(shell());
		focusLocator(page.getByRole('separator', { name: 'Resize Inspector pane' }));
		await userEvent.keyboard('{ArrowLeft}');
		expect(grid().dataset['wbInspectorPct']).toBe('28');

		rerender(shell({ dockOverrideSlot: textPane('Docked') }));

		await expect.element(page.getByText('Docked content')).toBeVisible();
		expect(document.querySelector('[data-test-pane="Inspector"]')).toBeNull();
		expect(requireElement('[data-wb-pane="inspector"]').dataset['wbSurface']).toBe('dock-override');
		expect(grid().dataset['wbInspectorPct']).toBe('28');

		rerender(shell());

		await expect
			.element(
				page.getByRole('complementary', { name: 'Inspector' }).getByText('Inspector content'),
			)
			.toBeVisible();
		expect(document.querySelector('[data-test-pane="Docked"]')).toBeNull();
		expect(grid().dataset['wbInspectorPct']).toBe('28');
	});

	it('folds a docked override to a 48px strip and unfolds it to the saved width', async () => {
		// Arrange: a saved inspector width of 28%, then the override docked open.
		const rerender = mountInBrowser(shell());
		focusLocator(page.getByRole('separator', { name: 'Resize Inspector pane' }));
		await userEvent.keyboard('{ArrowLeft}');
		expect(grid().dataset['wbInspectorPct']).toBe('28');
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
		expect(grid().dataset['wbInspectorPct']).toBe('28');
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);

		rerender(shell({ dockOverrideSlot: textPane('Docked'), dockOverrideMode: 'open' }));

		expect(grid().dataset['wbDockOverrideMode']).toBe('open');
		expect(Math.abs(paneWidth('inspector') - openDockWidth)).toBeLessThanOrEqual(1);
		await expect
			.element(page.getByRole('separator', { name: 'Resize Inspector pane' }))
			.toHaveAttribute('aria-valuenow', '28');

		rerender(shell({ dockOverrideSlot: textPane('Docked'), dockOverrideMode: 'folded' }));
		rerender(shell());

		await expect.element(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
		expect(grid().dataset['wbDockOverrideMode']).toBeUndefined();
		expect(grid().dataset['wbInspectorPct']).toBe('28');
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
});
