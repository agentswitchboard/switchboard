import { createElement, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { Tabs, TabsList, TabsTrigger } from '../ui/tabs';
import {
	SwitchboardShell,
	type SwitchboardDestination,
	type SwitchboardShellProps,
} from './switchboard-shell';
import { TopbarRefreshButton } from './topbar-refresh-button';

const routeHrefs = {
	approvals: '#approvals',
	workspaces: '#workspaces',
	machines: '#machines',
	people: '#people',
	security: '#security',
};
const roots: Root[] = [];

afterEach(async (): Promise<void> => {
	for (const root of roots.splice(0)) root.unmount();
	document.body.replaceChildren();
	await page.viewport(1280, 800);
});

type SelectRoute = NonNullable<SwitchboardShellProps['onSelectRoute']>;

function mountShell(overrides: Partial<SwitchboardShellProps>, children?: ReactNode): SelectRoute {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	roots.push(root);
	const onSelectRoute = vi.fn<SelectRoute>();
	flushSync((): void => {
		root.render(
			createElement(
				SwitchboardShell,
				{
					organizationName: 'Example Org',
					activeRoute: 'people',
					pendingApprovalCount: 2,
					account: { name: 'Ada Example', email: 'ada@example.test', roleLabel: 'Member' },
					routeHrefs,
					onSelectRoute,
					onSignOut: vi.fn(),
					...overrides,
				},
				children,
			),
		);
	});
	return onSelectRoute;
}

function requireElement(selector: string): HTMLElement {
	const element = document.querySelector(selector);
	if (element instanceof HTMLElement) return element;
	throw new Error(`Missing shell element ${selector}`);
}

function requireLink(selector: string, href: string): HTMLAnchorElement {
	const link = requireElement(selector);
	if (!(link instanceof HTMLAnchorElement)) throw new Error(`Expected a link at ${selector}`);
	expect(link.getAttribute('href')).toBe(href);
	return link;
}

const nativeClicks = [
	{ metaKey: true },
	{ ctrlKey: true },
	{ shiftKey: true },
	{ altKey: true },
	{ button: 1 },
	{ defaultPrevented: true },
];
type ClickOptions = MouseEventInit & { readonly defaultPrevented?: boolean };

// Read cancellation after React handles the event, then block the browser's default action.
// Fragment hrefs also keep the runner on this page if a handler stops propagation.
function dispatchLinkClick(link: HTMLAnchorElement, options: ClickOptions): boolean {
	const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...options });
	if (options.defaultPrevented) event.preventDefault();
	const preventDefault = vi.spyOn(event, 'preventDefault');
	let intercepted: boolean | undefined;
	const guardNavigation = (click: MouseEvent): void => {
		intercepted = preventDefault.mock.calls.length > 0;
		click.preventDefault();
	};
	document.addEventListener('click', guardNavigation);
	try {
		link.dispatchEvent(event);
	} finally {
		document.removeEventListener('click', guardNavigation);
		preventDefault.mockRestore();
	}
	if (intercepted === undefined) throw new Error('Click did not reach the document');
	return intercepted;
}

async function clickLink(link: HTMLAnchorElement): Promise<boolean> {
	let intercepted: boolean | undefined;
	const guardNavigation = (event: MouseEvent): void => {
		intercepted = event.defaultPrevented;
		event.preventDefault();
	};
	document.addEventListener('click', guardNavigation);
	try {
		await userEvent.click(page.elementLocator(link));
	} finally {
		document.removeEventListener('click', guardNavigation);
	}
	if (intercepted === undefined) throw new Error('Click did not reach the document');
	return intercepted;
}

async function openDrawer(): Promise<void> {
	await userEvent.click(page.getByRole('button', { name: 'Open menu' }));
	await expect.element(page.getByRole('dialog', { name: 'Sidebar' })).toBeVisible();
}

async function openAccountLink(): Promise<HTMLAnchorElement> {
	await userEvent.click(page.getByRole('button', { name: 'Account menu' }));
	await expect.element(page.getByRole('menuitem', { name: 'Security & Passkeys' })).toBeVisible();
	return requireLink('[role="menuitem"][href]', '#security');
}

interface CoreSurface {
	readonly label: string;
	readonly phone: boolean;
	readonly drawer: boolean;
	readonly selector: string;
	readonly route: SwitchboardDestination;
}

it('separates Refresh from the command trigger at 1024px with view controls', async (): Promise<void> => {
	await page.viewport(1024, 768);
	mountShell({
		activeRoute: 'approvals',
		onOpenCommandBar: vi.fn(),
		topbarTitleSlot: createElement(
			'div',
			null,
			createElement('button', { type: 'button' }, 'View all'),
			createElement('button', { type: 'button' }, 'Focus'),
		),
		topbarRightSlot: createElement('button', { type: 'button' }, 'Refresh'),
	});
	const trigger = requireElement('[data-sb-top-bar="desktop"] [data-sb-agent-trigger]');
	const refresh = requireElement('[data-sb-topbar-right] button');
	await expect.element(page.elementLocator(trigger)).toBeVisible();
	await expect.element(page.elementLocator(refresh)).toBeVisible();
	expect(
		refresh.getBoundingClientRect().left - trigger.getBoundingClientRect().right,
	).toBeGreaterThanOrEqual(12);
	expect(refresh.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
});

describe('SwitchboardShell route links', (): void => {
	it.each(['desktop', 'phone'])(
		'leaves the security document link native on %s',
		async (mode: string): Promise<void> => {
			const phone = mode === 'phone';
			if (phone) await page.viewport(390, 844);
			const href = 'https://auth.example.test/me';
			const onSelectRoute = mountShell({
				activeRoute: undefined,
				visibleRoutes: [],
				...(phone ? { onSelectRoute: undefined } : {}),
				extraNavItems: [{ kind: 'document', id: 'admin', label: 'Admin', href: '#admin' }],
				securityMenuItem: { kind: 'document', href, label: 'Account security' },
			});
			expect(requireElement(`[data-sb-top-bar="${mode}"] [data-sb-page-title]`).textContent).toBe(
				'Admin',
			);
			if (phone) await openDrawer();
			else {
				await userEvent.click(page.getByRole('button', { name: 'Account menu' }));
				await expect
					.element(page.getByRole('menuitem', { name: 'Account security' }))
					.toBeVisible();
			}
			const link = requireLink(
				phone ? '[data-sb-drawer-account] a' : '[role="menuitem"][href]',
				href,
			);
			expect(link.textContent).toContain('Account security');
			expect(await clickLink(link)).toBe(false);
			if (!phone) expect(onSelectRoute).not.toHaveBeenCalled();
			await expect.element(page.getByRole(phone ? 'dialog' : 'menu')).not.toBeInTheDocument();
		},
	);

	it('allows native core, chip and security links without a route handler', async (): Promise<void> => {
		mountShell({ onSelectRoute: undefined, activeRoute: undefined });
		expect(await clickLink(requireLink('[data-sb-rail-item="people"]', '#people'))).toBe(false);
		expect(await clickLink(requireLink('[data-sb-top-bar="desktop"] a', '#approvals'))).toBe(false);
		expect(await clickLink(await openAccountLink())).toBe(false);
	});

	it('omits empty tabs and unavailable actions on an unrouted phone', async (): Promise<void> => {
		await page.viewport(390, 844);
		mountShell({
			visibleRoutes: [],
			routeHrefs: {},
			activeRoute: undefined,
			onSelectRoute: undefined,
		});
		expect(document.querySelector('[data-sb-phone-tab-bar]')).toBeNull();
		expect(document.querySelector('[data-sb-topbar-chip="approvals"]')).toBeNull();
		await openDrawer();
		expect(requireElement('[data-sb-drawer-account]').textContent).not.toContain(
			'Security & Passkeys',
		);
	});

	it('hides security even with a route and keeps one account separator', async (): Promise<void> => {
		mountShell({ securityMenuItem: { kind: 'hidden' } });
		await userEvent.click(page.getByRole('button', { name: 'Account menu' }));
		const menu = page.getByRole('menu');
		await expect.element(menu.getByRole('menuitem', { name: 'Sign out' })).toBeVisible();
		expect(menu.getByRole('menuitem').elements()).toHaveLength(1);
		expect(menu.getByRole('separator').elements()).toHaveLength(1);
	});

	it.each([
		{
			label: 'rail',
			phone: false,
			drawer: false,
			selector: '[data-sb-rail-item="workspaces"]',
			route: 'workspaces',
		},
		{
			label: 'desktop approvals',
			phone: false,
			drawer: false,
			selector: '[data-sb-top-bar="desktop"] a',
			route: 'approvals',
		},
		{
			label: 'phone tabs',
			phone: true,
			drawer: false,
			selector: '[data-sb-phone-tab-bar] a[href="#machines"]',
			route: 'machines',
		},
		{
			label: 'drawer navigation',
			phone: true,
			drawer: true,
			selector: '[role="dialog"] nav a[href="#workspaces"]',
			route: 'workspaces',
		},
		{
			label: 'drawer account',
			phone: true,
			drawer: true,
			selector: '[data-sb-drawer-account] a',
			route: 'security',
		},
	] satisfies CoreSurface[])(
		'intercepts only plain primary clicks on $label',
		async (surface: CoreSurface): Promise<void> => {
			if (surface.phone) await page.viewport(390, 844);
			const onSelectRoute = mountShell({});
			if (surface.drawer) await openDrawer();
			const link = requireLink(surface.selector, routeHrefs[surface.route]);

			for (const options of nativeClicks) expect(dispatchLinkClick(link, options)).toBe(false);
			expect(onSelectRoute).not.toHaveBeenCalled();

			expect(await clickLink(link)).toBe(true);
			expect(onSelectRoute).toHaveBeenCalledExactlyOnceWith(surface.route);
			if (surface.drawer) await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
		},
	);

	it.each(nativeClicks)(
		'preserves %j on the account menu link',
		async (options: ClickOptions): Promise<void> => {
			const onSelectRoute = mountShell({});
			const link = await openAccountLink();
			expect(dispatchLinkClick(link, options)).toBe(false);
			expect(onSelectRoute).not.toHaveBeenCalled();
		},
	);

	it('routes to security and closes the desktop account menu', async (): Promise<void> => {
		const onSelectRoute = mountShell({});
		const link = await openAccountLink();
		expect(await clickLink(link)).toBe(true);
		expect(onSelectRoute).toHaveBeenCalledExactlyOnceWith('security');
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
	});
});

function mountExtras(visibleRoutes?: readonly SwitchboardDestination[]): {
	readonly onSelectRoute: SelectRoute;
	readonly onSelect: (id: string, href: string) => void;
} {
	const onSelect = vi.fn<(id: string, href: string) => void>();
	const onSelectRoute = mountShell({
		...(visibleRoutes === undefined ? {} : { visibleRoutes }),
		extraNavItems: [
			{ kind: 'spa', id: 'tools', label: 'Tools', href: '#tools', active: true, onSelect },
			{ kind: 'document', id: 'guide', label: 'Guide', href: '#guide', active: true },
		],
	});
	return { onSelectRoute, onSelect };
}

function expectToolsActive(nav: HTMLElement): void {
	const current = nav.querySelectorAll('[aria-current="page"]');
	expect(current).toHaveLength(1);
	expect(current[0]?.getAttribute('data-sb-extra-nav-item')).toBe('tools');
}

function expectFiveTabs(): void {
	const tabs = requireElement('[data-sb-phone-tab-bar] > div');
	expect(tabs.children).toHaveLength(5);
	expect(tabs.classList.contains('grid-cols-5')).toBe(true);
	expect(tabs.scrollWidth).toBeLessThanOrEqual(tabs.clientWidth);
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
	const widths = Array.from(
		tabs.children,
		(tab: Element): number => tab.getBoundingClientRect().width,
	);
	expect(widths).toEqual([78, 78, 78, 78, 78]);
}

describe('SwitchboardShell extra destinations', (): void => {
	it.each(['desktop', 'phone'])(
		'routes only the SPA link and highlights it on %s',
		async (mode: string): Promise<void> => {
			const phone = mode === 'phone';
			if (phone) await page.viewport(390, 844);
			const { onSelect, onSelectRoute } = mountExtras(
				phone ? ['approvals', 'people', 'security'] : undefined,
			);
			const nav = phone ? '[data-sb-phone-tab-bar]' : '[data-sb-rail] nav';
			const tools = requireLink(`${nav} [data-sb-extra-nav-item="tools"]`, '#tools');
			const guide = requireLink(`${nav} [data-sb-extra-nav-item="guide"]`, '#guide');
			expect(requireElement(`[data-sb-top-bar="${mode}"] [data-sb-page-title]`).textContent).toBe(
				'Tools',
			);
			expectToolsActive(requireElement(nav));
			if (phone) {
				expectFiveTabs();
				expect(
					requireElement('[aria-label="Open menu"]').hasAttribute('data-sb-phone-overflow-count'),
				).toBe(false);
			} else {
				const rail = requireElement(nav);
				expect(rail.getBoundingClientRect().width).toBeGreaterThanOrEqual(55);
				expect(
					Array.from(rail.children, (item: Element): string | null =>
						item.getAttribute('data-sb-rail-item'),
					),
				).toEqual(['approvals', 'workspaces', 'machines', 'people', 'security', 'tools', 'guide']);
				expect(guide.getBoundingClientRect().top).toBeGreaterThan(
					tools.getBoundingClientRect().top,
				);
			}

			for (const options of nativeClicks) {
				expect(dispatchLinkClick(tools, options)).toBe(false);
				expect(dispatchLinkClick(guide, options)).toBe(false);
			}
			expect(await clickLink(guide)).toBe(false);
			expect(onSelect).not.toHaveBeenCalled();
			expect(await clickLink(tools)).toBe(true);
			expect(onSelect).toHaveBeenCalledExactlyOnceWith('tools', '#tools');
			expect(onSelectRoute).not.toHaveBeenCalled();
		},
	);

	it.each(['tools', 'guide'])(
		'keeps five tabs and opens overflow link %s from the drawer',
		async (id: string): Promise<void> => {
			await page.viewport(390, 844);
			const { onSelect, onSelectRoute } = mountExtras();
			expectFiveTabs();
			expect(requireElement('[data-sb-phone-tab-bar]').querySelector('[aria-current]')).toBeNull();
			expect(requireElement('[data-sb-top-bar="phone"] [data-sb-page-title]').textContent).toBe(
				'Tools',
			);
			await expect
				.element(page.getByRole('button', { name: 'Open menu' }))
				.toHaveAttribute('data-sb-phone-overflow-count', '2');

			await openDrawer();
			const nav = requireElement('[role="dialog"] nav[aria-label="Signed-in navigation"]');
			expect(nav.children).toHaveLength(7);
			expectToolsActive(nav);
			expect(
				Array.from(
					nav.querySelectorAll('[data-sb-nav-overflow="true"]'),
					(link: Element): string | null => link.getAttribute('data-sb-extra-nav-item'),
				),
			).toEqual(['tools', 'guide']);
			const link = requireLink(`[role="dialog"] nav [data-sb-extra-nav-item="${id}"]`, `#${id}`);
			if (id === 'tools') {
				for (const options of nativeClicks) expect(dispatchLinkClick(link, options)).toBe(false);
				expect(onSelect).not.toHaveBeenCalled();
			}
			expect(await clickLink(link)).toBe(id === 'tools');
			if (id === 'tools') expect(onSelect).toHaveBeenCalledExactlyOnceWith('tools', '#tools');
			else expect(onSelect).not.toHaveBeenCalled();
			expect(onSelectRoute).not.toHaveBeenCalled();
			await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
		},
	);
});

it.each([640, 768, 844, 1024, 1280, 1360, 1440, 1680, 1760])(
	'keeps both Security tabs clear of approvals, a draft, the command trigger and Refresh at %ipx',
	async (width) => {
		await page.viewport(width, 900);
		mountShell({
			activeRoute: 'security',
			agentDraftLabel: 'New workspace',
			onOpenCommandBar: vi.fn(),
			topbarTitleSlot: createElement(
				Tabs,
				{ value: 'keys' },
				createElement(
					TabsList,
					{ layout: 'fit', 'aria-label': 'Security view' },
					createElement(TabsTrigger, { size: 'sm', value: 'personal' }, 'Personal'),
					createElement(TabsTrigger, { size: 'sm', value: 'keys' }, 'Organization keys'),
				),
			),
			topbarRightSlot: createElement(TopbarRefreshButton, { onRefresh: vi.fn() }),
		});
		await document.fonts.ready;
		const desktop = requireElement('[data-sb-top-bar="desktop"]');
		const triggers = desktop.querySelectorAll<HTMLElement>('[role="tab"]');
		expect(triggers).toHaveLength(2);
		for (const trigger of triggers)
			expect(trigger.scrollWidth).toBeLessThanOrEqual(trigger.clientWidth);
		const chipLabels = desktop.querySelectorAll<HTMLElement>('[data-sb-topbar-chip] .truncate');
		expect(chipLabels).toHaveLength(2);
		for (const label of chipLabels)
			expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
		const bar = page.elementLocator(desktop);
		await expect.element(bar.getByRole('link', { name: '2 approvals', exact: true })).toBeVisible();
		await expect
			.element(bar.getByRole('button', { name: 'Draft · New workspace', exact: true }))
			.toBeVisible();
		const compactChips = width <= 1024 || (width >= 1360 && width < 1760);
		const words = desktop.querySelectorAll('[data-sb-topbar-chip] [data-sb-compact-label]');
		expect(words).toHaveLength(2);
		for (const word of words) expect(getComputedStyle(word).clipPath !== 'none').toBe(compactChips);
		const command = requireElement('[data-sb-top-bar="desktop"] [data-sb-agent-trigger]');
		const icon = command.querySelector('span > svg');
		if (!icon) throw new Error('Missing command icon');
		expect(getComputedStyle(icon).display === 'none').toBe(width <= 820);
		if (width >= 1360) {
			const triggerBounds = command.getBoundingClientRect();
			expect((triggerBounds.left + triggerBounds.right) / 2).toBeCloseTo((width + 56) / 2, 0);
			const prompt = requireElement(
				'[data-sb-top-bar="desktop"] [data-sb-agent-trigger] [data-sb-compact-label]',
			);
			expect(getComputedStyle(prompt).clipPath).toBe('none');
			expect(prompt.scrollWidth).toBeLessThanOrEqual(prompt.clientWidth);
		}
		const items = [
			'[data-sb-topbar-title-slot]',
			'[data-sb-topbar-chip="approvals"]',
			'[data-sb-topbar-chip="draft"]',
			'[data-sb-agent-trigger]',
			'[data-sb-topbar-right] button',
		];
		let previous = 0;
		for (const selector of items) {
			const element = requireElement('[data-sb-top-bar="desktop"] ' + selector);
			const bounds = element.getBoundingClientRect();
			expect(bounds.width).toBeGreaterThan(0);
			expect(bounds.left).toBeGreaterThanOrEqual(previous);
			previous = bounds.right;
		}
		expect(previous).toBeLessThanOrEqual(width);
	},
);

describe('SwitchboardShell phone bars', (): void => {
	const phones = [
		{ width: 390, height: 844 },
		{ width: 360, height: 800 },
	];

	it.each(phones)(
		'fits a view switch and Refresh in the top bar at $width px',
		async ({ width, height }): Promise<void> => {
			await page.viewport(width, height);
			mountShell({
				activeRoute: 'workspaces',
				phoneTopbarViewSlot: createElement(
					Tabs,
					{ value: 'boards' },
					createElement(
						TabsList,
						{ layout: 'inline', 'aria-label': 'Workspaces view' },
						createElement(TabsTrigger, { size: 'sm', value: 'boards' }, 'Boards'),
						createElement(TabsTrigger, { size: 'sm', value: 'manage' }, 'Manage'),
					),
				),
				phoneTopbarRightSlot: createElement('button', { type: 'button', id: 'refresh' }, 'R'),
			});
			const bar = requireElement('[data-sb-top-bar="phone"]');
			const view = requireElement('[data-sb-phone-topbar-view]').getBoundingClientRect();
			expect(view.right).toBeLessThanOrEqual(
				requireElement('#refresh').getBoundingClientRect().left,
			);
			const title = requireElement('[data-sb-top-bar="phone"] [data-sb-page-title]');
			expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(view.left);
			expect(bar.scrollWidth).toBe(bar.clientWidth);
			expect(document.documentElement.scrollWidth).toBe(width);
		},
	);

	it.each([
		{ count: 0, incomplete: false, badge: undefined },
		{ count: 0, incomplete: true, badge: undefined },
		{ count: 4, incomplete: false, badge: '4' },
		{ count: 4, incomplete: true, badge: '4+' },
	])(
		'shows $badge for $count waiting (incomplete $incomplete) on the tab only',
		async ({ count, incomplete, badge }): Promise<void> => {
			await page.viewport(390, 844);
			mountShell({
				activeRoute: 'machines',
				pendingApprovalCount: count,
				pendingApprovalCountIncomplete: incomplete,
			});
			expect(document.querySelector('[data-sb-tab-badge]')?.textContent).toBe(badge);
			expect(document.querySelector('[data-sb-top-bar="phone"] [data-sb-topbar-chip]')).toBeNull();
			await page.viewport(1440, 900);
			const chip = document.querySelector('[data-sb-top-bar="desktop"] [data-sb-topbar-chip]');
			expect(chip?.textContent).toBe(badge === undefined ? undefined : `${badge} approvals`);
		},
	);

	it('renders the phone Approvals tab badge with an opaque solid fill and rail cutout ring', async (): Promise<void> => {
		await page.viewport(390, 844);
		mountShell({ activeRoute: 'machines', pendingApprovalCount: 3 });
		const badge = requireElement('[data-sb-tab-badge]');
		const style = getComputedStyle(badge);
		// Exact opaque --sb-warning-solid (#b45309) + white text + --sb-bg-rail (#15171a) ring cutout.
		expect(style.backgroundColor).toBe('rgb(180, 83, 9)');
		expect(style.color).toBe('rgb(255, 255, 255)');
		expect(style.boxShadow).toContain('rgb(21, 23, 26)');
		// h-4.5 (1.125rem) at Switchboard's 14px root font-size resolves to 15.75px.
		expect(badge.getBoundingClientRect().height).toBeGreaterThanOrEqual(15.75);
		for (let node: Element | null = badge; node !== null; node = node.parentElement) {
			expect(getComputedStyle(node).opacity).toBe('1');
		}
		expect(badge.classList).toContain('bg-warning-solid');
		expect(badge.classList).toContain('text-warning-foreground');
		expect(badge.classList).toContain('ring-rail');
	});

	it.each(
		phones.flatMap((viewport) =>
			(['closed', 'minimized'] as const).map((composeState) => ({ ...viewport, composeState })),
		),
	)(
		'lets the last control scroll clear of the ⌘K button at $width px with the composer $composeState',
		async ({ width, height, composeState }): Promise<void> => {
			await page.viewport(width, height);
			mountShell(
				{ activeRoute: 'people', onOpenCommandBar: vi.fn(), composeState },
				createElement(
					'div',
					null,
					createElement('div', { className: 'min-h-screen' }),
					createElement('button', { type: 'button', id: 'last', className: 'w-full' }, 'Last'),
				),
			);
			const fab = requireElement('[data-sb-phone-agent-fab]');
			const last = requireElement('#last');
			last.scrollIntoView({ block: 'nearest' });
			expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(
				fab.getBoundingClientRect().top,
			);
			expect(fab.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
		},
	);

	it('makes the ⌘K button transparent and inert, never unmounted, while a composer is open', async (): Promise<void> => {
		await page.viewport(390, 844);
		mountShell({ activeRoute: 'people', onOpenCommandBar: vi.fn(), composeState: 'open' });
		const fab = requireElement('[data-sb-phone-agent-fab]');
		const style = getComputedStyle(fab);
		expect(style.opacity).toBe('0');
		expect(style.pointerEvents).toBe('none');
		expect([style.display, style.visibility]).toEqual(['grid', 'visible']);
		expect(fab.getAttribute('aria-hidden')).toBe('true');
		expect(fab.tabIndex).toBe(-1);
		fab.focus();
		expect(document.activeElement).toBe(fab);
	});

	it('marks a selected item with the dot and leaves the button off the desktop', async (): Promise<void> => {
		await page.viewport(390, 844);
		mountShell({ activeRoute: 'people', onOpenCommandBar: vi.fn(), agentHasSelection: true });
		const fab = requireElement('[data-sb-phone-agent-fab]');
		await expect
			.element(page.elementLocator(requireElement('[data-sb-agent-context-dot]')))
			.toBeVisible();
		await page.viewport(1440, 900);
		expect(fab.getClientRects()).toHaveLength(0);
	});
});
