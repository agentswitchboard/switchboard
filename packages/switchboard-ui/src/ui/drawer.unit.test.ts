// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Button } from './button';
import {
	Drawer,
	DrawerBody,
	DrawerClose,
	DrawerContent,
	drawerContentVariants,
	DrawerDescription,
	DrawerFooter,
	DrawerHeader,
	DrawerTitle,
	DrawerTrigger,
	useResponsiveDrawerDirection,
	type DrawerDirection,
	type DrawerProps,
	type DrawerSize,
} from './drawer';

afterEach((): void => {
	cleanup();
});

function installMatchMediaMock(initialMatches: boolean): {
	readonly setMatches: (nextMatches: boolean) => void;
	readonly restore: () => void;
	readonly matchMediaSpy: ReturnType<typeof vi.fn>;
} {
	const originalMatchMedia = window.matchMedia;
	let currentMatches = initialMatches;
	const changeListeners = new Set<EventListener>();

	const matchMediaSpy = vi.fn((query: string): MediaQueryList => {
		const mediaQueryList: MediaQueryList = {
			get matches(): boolean {
				return currentMatches;
			},
			media: query,
			onchange: null,
			addEventListener: (
				_type: string,
				listener: EventListenerOrEventListenerObject | null,
			): void => {
				if (typeof listener === 'function') {
					changeListeners.add(listener);
				}
			},
			removeEventListener: (
				_type: string,
				listener: EventListenerOrEventListenerObject | null,
			): void => {
				if (typeof listener === 'function') {
					changeListeners.delete(listener);
				}
			},
			addListener: vi.fn(),
			removeListener: vi.fn(),
			dispatchEvent: vi.fn((): boolean => true),
		};
		return mediaQueryList;
	});

	Object.defineProperty(window, 'matchMedia', {
		configurable: true,
		writable: true,
		value: matchMediaSpy,
	});

	return {
		setMatches(nextMatches: boolean): void {
			currentMatches = nextMatches;
			const changeEvent = new Event('change');
			for (const listener of changeListeners) {
				listener(changeEvent);
			}
		},
		restore(): void {
			Object.defineProperty(window, 'matchMedia', {
				configurable: true,
				writable: true,
				value: originalMatchMedia,
			});
		},
		matchMediaSpy,
	};
}

function renderSampleDrawer(options: {
	readonly open?: boolean;
	readonly defaultOpen?: boolean;
	readonly direction?: DrawerDirection;
	readonly size?: DrawerSize;
	readonly onOpenChange?: (open: boolean) => void;
}): ReturnType<typeof render> {
	return render(
		createElement(
			Drawer,
			{
				open: options.open,
				defaultOpen: options.defaultOpen,
				direction: options.direction,
				onOpenChange: options.onOpenChange,
			},
			createElement(
				DrawerTrigger,
				{ render: createElement(Button, { variant: 'secondary' }) },
				'Open inspector',
			),
			createElement(
				DrawerContent,
				{ size: options.size },
				createElement(
					DrawerHeader,
					null,
					createElement(DrawerTitle, null, 'Staging workspace'),
					createElement(DrawerDescription, null, 'Active runtime configuration and audit trail.'),
				),
				createElement(DrawerBody, null, createElement('p', null, 'Workspace metadata body')),
				createElement(
					DrawerFooter,
					null,
					createElement(
						DrawerClose,
						{ render: createElement(Button, { variant: 'secondary' }) },
						'Done',
					),
				),
			),
		),
	);
}

function ResponsiveDrawerHarness(): ReactElement {
	const direction = useResponsiveDrawerDirection();
	return createElement(
		Drawer,
		{ open: true, direction },
		createElement(
			DrawerContent,
			{ size: 'md' },
			createElement(
				DrawerHeader,
				null,
				createElement(DrawerTitle, null, 'Responsive inspector'),
				createElement(DrawerDescription, null, 'Adapts edge and swipe axis on resize.'),
			),
			createElement(
				DrawerBody,
				null,
				createElement('output', { 'data-testid': 'drawer-direction' }, direction),
			),
		),
	);
}

describe('Base UI Drawer primitive', () => {
	it('renders right-side drawer with unified data-direction and swipe-direction, slots, and zero <style> injection', () => {
		const onOpenChange = vi.fn();
		renderSampleDrawer({ open: true, direction: 'right', onOpenChange });

		const content = document.querySelector('[data-slot="drawer-content"]');
		expect(content).not.toBeNull();
		expect(content?.getAttribute('data-direction')).toBe('right');
		expect(content?.getAttribute('data-swipe-direction')).toBe('right');
		expect(content?.className.split(/\s+/u)).toContain('max-w-lg');
		expect(document.querySelector('[data-slot="drawer-handle"]')).toBeNull();

		expect(screen.getByText('Staging workspace')).toBeTruthy();
		expect(screen.getByText('Active runtime configuration and audit trail.')).toBeTruthy();
		expect(screen.getByText('Workspace metadata body')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
		expect(document.querySelectorAll('style').length).toBe(0);

		fireEvent.click(screen.getByRole('button', { name: 'Close' }));
		expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything());
	});

	it('renders bottom drawer with unified data-direction="bottom" and data-swipe-direction="down", handle, and zero <style> injection', () => {
		renderSampleDrawer({ open: true, direction: 'bottom' });

		const content = document.querySelector('[data-slot="drawer-content"]');
		expect(content).not.toBeNull();
		expect(content?.getAttribute('data-direction')).toBe('bottom');
		expect(content?.getAttribute('data-swipe-direction')).toBe('down');
		const classTokens = content?.className.split(/\s+/u) ?? [];
		expect(classTokens).toContain('rounded-t-xl');
		expect(classTokens).toContain('max-h-dvh');
		expect(classTokens).not.toContain('max-w-lg');

		const handle = document.querySelector('[data-slot="drawer-handle"]');
		expect(handle).not.toBeNull();
		expect(handle?.getAttribute('aria-hidden')).toBe('true');
		expect(document.querySelectorAll('style').length).toBe(0);
	});

	it.each([
		['sm', 'max-w-md'],
		['md', 'max-w-lg'],
		['lg', 'max-w-xl'],
	] as const)('maps right-side size "%s" to width class "%s"', (size, expectedWidthClass) => {
		renderSampleDrawer({ open: true, direction: 'right', size });

		const content = document.querySelector('[data-slot="drawer-content"]');
		expect(content?.getAttribute('data-size')).toBe(size);
		expect(content?.className.split(/\s+/u)).toContain(expectedWidthClass);
		expect(drawerContentVariants({ direction: 'right', size }).split(/\s+/u)).toContain(
			expectedWidthClass,
		);
	});

	it('opens via DrawerTrigger and closes via the built-in Close button', () => {
		renderSampleDrawer({ defaultOpen: false, direction: 'right' });

		expect(screen.queryByText('Staging workspace')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Open inspector' }));
		expect(screen.getByText('Staging workspace')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Close' }));
		expect(screen.queryByText('Staging workspace')).toBeNull();
	});

	it('flips both data-direction and data-swipe-direction together when matchMedia("(min-width: 768px)") changes while open', () => {
		const mediaMock = installMatchMediaMock(true);

		try {
			render(createElement(ResponsiveDrawerHarness));
			expect(mediaMock.matchMediaSpy).toHaveBeenCalledWith('(min-width: 768px)');
			expect(screen.getByTestId('drawer-direction').textContent).toBe('right');

			const desktopContent = document.querySelector('[data-slot="drawer-content"]');
			expect(desktopContent?.getAttribute('data-direction')).toBe('right');
			expect(desktopContent?.getAttribute('data-swipe-direction')).toBe('right');
			expect(desktopContent?.className.split(/\s+/u)).toContain('max-w-lg');
			expect(document.querySelector('[data-slot="drawer-handle"]')).toBeNull();

			act((): void => {
				mediaMock.setMatches(false);
			});
			expect(screen.getByTestId('drawer-direction').textContent).toBe('bottom');
			const mobileContent = document.querySelector('[data-slot="drawer-content"]');
			expect(mobileContent?.getAttribute('data-direction')).toBe('bottom');
			expect(mobileContent?.getAttribute('data-swipe-direction')).toBe('down');
			expect(mobileContent?.className.split(/\s+/u)).toContain('rounded-t-xl');
			expect(document.querySelector('[data-slot="drawer-handle"]')).not.toBeNull();

			act((): void => {
				mediaMock.setMatches(true);
			});
			expect(screen.getByTestId('drawer-direction').textContent).toBe('right');
			const restoredDesktopContent = document.querySelector('[data-slot="drawer-content"]');
			expect(restoredDesktopContent?.getAttribute('data-direction')).toBe('right');
			expect(restoredDesktopContent?.getAttribute('data-swipe-direction')).toBe('right');
			expect(document.querySelector('[data-slot="drawer-handle"]')).toBeNull();
			expect(document.querySelectorAll('style').length).toBe(0);
		} finally {
			mediaMock.restore();
		}
	});

	it('ignores unsupported runtime modal, swipeDirection, and snapPoints keys in a typed Drawer props spread', () => {
		const spreadOptions: DrawerProps & {
			readonly modal: boolean;
			readonly swipeDirection: 'right';
			readonly snapPoints: number[];
		} = {
			defaultOpen: true,
			direction: 'bottom',
			modal: false,
			swipeDirection: 'right',
			snapPoints: [0.5],
		};

		render(
			createElement(
				Drawer,
				spreadOptions,
				createElement(
					DrawerContent,
					null,
					createElement(
						DrawerHeader,
						null,
						createElement(DrawerTitle, null, 'Spread regression'),
						createElement(DrawerDescription, null, 'Allowlisted root props only.'),
					),
				),
			),
		);

		const content = document.querySelector('[data-slot="drawer-content"]');
		expect(content).not.toBeNull();
		expect(content?.getAttribute('data-direction')).toBe('bottom');
		expect(content?.getAttribute('data-swipe-direction')).toBe('down');
		expect(document.querySelector('[role="presentation"][data-base-ui-inert]')).not.toBeNull();
	});
});
