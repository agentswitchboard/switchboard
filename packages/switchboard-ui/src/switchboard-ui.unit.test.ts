// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CeremonyHeader } from './ceremony/ceremony-frame';
import { SwitchboardShell } from './shell/switchboard-shell';
import { AlertDialog, AlertDialogContent, AlertDialogTitle } from './ui/alert-dialog';
import { BrandMark, SwitchboardBrandIcon } from './ui/brand-mark';
import { Button, buttonVariants } from './ui/button';
import { ConfirmActionButton } from './ui/confirm-action-button';
import { ConfirmedDestructiveButton } from './ui/confirmed-destructive-button';
import { DropdownMenu, DropdownMenuTrigger } from './ui/dropdown-menu';
import { OtpInput } from './ui/otp-input';
import { Sheet, SheetContent } from './ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';
import { Tabs, TabsList, TabsTrigger } from './ui/tabs';
import { clearToasts, toast, ToastRegion } from './ui/toast';

const themeCssPath = join(dirname(fileURLToPath(import.meta.url)), 'tokens/theme.css');

function requireElementIn(container: HTMLElement, selector: string): HTMLElement {
	const element = container.querySelector(selector);
	if (!(element instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
	return element;
}

function requireTopBarRight(container: HTMLElement): HTMLElement {
	return requireElementIn(container, '[data-sb-topbar-right]');
}

afterEach(() => {
	clearToasts();
	cleanup();
});

type RgbChannels = readonly [number, number, number];

interface ParsedColor {
	readonly rgb: RgbChannels;
	readonly alpha: number;
}

function parseThemeTokens(css: string): ReadonlyMap<string, string> {
	const rootBlock = /:root,\s*\.dark\s*\{([\s\S]*?)\n\}/u.exec(css)?.[1];
	if (rootBlock === undefined) {
		throw new Error('theme.css has no `:root, .dark` token block');
	}
	const tokens = new Map<string, string>();
	for (const match of rootBlock.matchAll(/(--sb-[\w-]+):\s*([^;]+);/gu)) {
		const [, name, value] = match;
		if (name !== undefined && value !== undefined) {
			tokens.set(name, value.trim().toLowerCase());
		}
	}
	return tokens;
}

function parseColor(value: string): ParsedColor {
	const hex = /^#([0-9a-f]{6})$/u.exec(value)?.[1];
	if (hex !== undefined) {
		return {
			rgb: [
				Number.parseInt(hex.slice(0, 2), 16),
				Number.parseInt(hex.slice(2, 4), 16),
				Number.parseInt(hex.slice(4, 6), 16),
			],
			alpha: 1,
		};
	}
	const rgba = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/u.exec(value);
	if (rgba !== null) {
		return {
			rgb: [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])],
			alpha: Number(rgba[4]),
		};
	}
	throw new Error(`Unsupported color value: ${value}`);
}

function compositeOver(top: ParsedColor, bottom: RgbChannels): RgbChannels {
	return [
		top.rgb[0] * top.alpha + bottom[0] * (1 - top.alpha),
		top.rgb[1] * top.alpha + bottom[1] * (1 - top.alpha),
		top.rgb[2] * top.alpha + bottom[2] * (1 - top.alpha),
	];
}

function relativeLuminance(rgb: RgbChannels): number {
	const [red, green, blue] = rgb.map((channel) => {
		const srgb = channel / 255;
		return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * (red ?? 0) + 0.7152 * (green ?? 0) + 0.0722 * (blue ?? 0);
}

function contrastRatio(foreground: RgbChannels, background: RgbChannels): number {
	const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
	const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));
	return (lighter + 0.05) / (darker + 0.05);
}

const OPAQUE_SURFACE_TOKENS = [
	'--sb-bg-harness',
	'--sb-bg-rail',
	'--sb-bg-canvas',
	'--sb-bg-surface',
	'--sb-bg-elevated',
	'--sb-bg-input',
	'--sb-bg-muted',
] as const;
const CONTROL_SURFACE_TOKENS = ['--sb-control-hover', '--sb-control-active'] as const;

interface ContrastPair {
	readonly foreground: string;
	readonly surface: string;
	readonly tint?: string;
}

const TEXT_CONTRAST_PAIRS: readonly ContrastPair[] = [
	...[...OPAQUE_SURFACE_TOKENS, ...CONTROL_SURFACE_TOKENS].flatMap((surface): ContrastPair[] => [
		{ foreground: '--sb-text-primary', surface },
		{ foreground: '--sb-text-secondary', surface },
	]),
	...OPAQUE_SURFACE_TOKENS.map((surface): ContrastPair => ({
		foreground: '--sb-text-faint',
		surface,
	})),
	{ foreground: '--sb-primary-foreground', surface: '--sb-primary' },
	{ foreground: '--sb-primary-solid-foreground', surface: '--sb-primary-solid' },
	{ foreground: '--sb-danger-foreground', surface: '--sb-danger-surface' },
	{ foreground: '--sb-danger-foreground', surface: '--sb-danger-surface-hover' },
	{ foreground: '--sb-danger-foreground', surface: '--sb-danger-solid' },
	{ foreground: '--sb-danger-outline-text', surface: '--sb-bg-surface' },
	{ foreground: '--sb-danger-outline-text', surface: '--sb-bg-elevated' },
	{ foreground: '--sb-danger-outline-text', surface: '--sb-bg-surface', tint: '--sb-danger-tint' },
	{ foreground: '--sb-danger-outline-text', surface: '--sb-wb-pane', tint: '--sb-danger-tint' },
	{ foreground: '--sb-positive-foreground', surface: '--sb-positive-solid' },
	{ foreground: '--sb-warning-foreground', surface: '--sb-warning-solid' },
	...(['--sb-bg-surface', '--sb-bg-elevated'] as const).flatMap((surface): ContrastPair[] => [
		{ foreground: '--sb-primary-text', surface, tint: '--sb-primary-tint' },
		{ foreground: '--sb-positive', surface, tint: '--sb-positive-tint' },
		{ foreground: '--sb-warning', surface, tint: '--sb-warning-tint' },
		{ foreground: '--sb-danger', surface, tint: '--sb-danger-tint' },
		{ foreground: '--sb-mauve', surface, tint: '--sb-mauve-tint' },
	]),
];

describe('V1 design tokens and WCAG AA contrast (R1)', () => {
	const css = readFileSync(themeCssPath, 'utf8');
	const tokens = parseThemeTokens(css);

	function readToken(name: string): string {
		const value = tokens.get(name);
		if (value === undefined) {
			throw new Error(`theme.css does not define ${name}`);
		}
		return value;
	}

	it('pins the canonical Soft Blue Focus surface ramp and never the retired #282c34 surface', () => {
		expect(readToken('--sb-bg-rail')).toBe('#15171a');
		expect(readToken('--sb-bg-canvas')).toBe('#15171a');
		expect(readToken('--sb-bg-surface')).toBe('#252a34');
		expect(readToken('--sb-bg-elevated')).toBe('#2c323d');
		expect(readToken('--sb-control-hover')).toBe('#363d4a');
		expect(readToken('--sb-control-active')).toBe('#3e4656');
		expect(readToken('--sb-bg-input')).toBe('#101319');
		expect(readToken('--sb-text-faint')).toBe('#9aa3b2');
		expect(readToken('--sb-border-subtle')).toBe('rgba(185, 200, 228, 0.065)');
		expect(readToken('--sb-border-default')).toBe('rgba(185, 200, 228, 0.105)');
		expect(readToken('--sb-primary')).toBe('#409cff');
		expect(readToken('--sb-primary-foreground')).toBe('#0b111a');
		expect(readToken('--sb-primary-solid')).toBe('#2563eb');
		expect(readToken('--sb-primary-solid-foreground')).toBe('#ffffff');
		expect(readToken('--sb-danger')).toBe('#ff8080');
		expect(readToken('--sb-danger-outline-text')).toBe('#f87171');
		expect(readToken('--sb-danger-surface')).toBe('#b91c1c');
		expect(readToken('--sb-danger-surface-hover')).toBe('#dc2626');
		expect(readToken('--sb-danger-solid')).toBe('#b91c1c');
		expect(readToken('--sb-danger-foreground')).toBe('#ffffff');
		expect(readToken('--sb-danger-tint')).toBe('rgba(239, 68, 68, 0.12)');
		expect(readToken('--sb-danger-border')).toBe('rgba(239, 68, 68, 0.55)');
		expect(css).toContain('--color-destructive-outline-text: var(--sb-danger-outline-text);');
		expect(css).toContain('@keyframes sb-armed-pulse');
		expect(css).toContain("data-sb-confirm-phase='arming'");
		expect(css).toContain("data-sb-confirm-phase='armed'");
		const reducedMotionBlock =
			/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*)\}\s*$/u.exec(css)?.[1] ?? '';
		expect(reducedMotionBlock).toContain("data-sb-confirm-phase='arming'");
		expect(reducedMotionBlock).toContain("data-sb-confirm-phase='armed'");
		expect(css).toMatch(
			/:is\(\[data-slot='button'\],\s*\[data-slot='confirm-action-button'\]\):is\(\s*\[data-sb-confirm-phase='arming'\],\s*\[data-sb-confirm-phase='armed'\]\s*\):focus-visible\s*\{[^}]*outline:\s*2px solid var\(--sb-ring\);[^}]*outline-offset:\s*2px;/u,
		);
		expect(tokens.has('--sb-portal-accent')).toBe(false);
		expect(tokens.has('--sb-portal-rail-border')).toBe(false);
		expect(tokens.has('--sb-portal-text')).toBe(false);
		expect(tokens.has('--sb-portal-tint')).toBe(false);
		expect(tokens.has('--sb-portal-border')).toBe(false);
		expect(css).not.toContain('--color-portal-accent');
		expect(css).not.toContain('--color-portal-rail-border');
		expect(css).not.toContain('--color-portal-text');
		expect(css).not.toContain('--color-portal-tint');
		expect(css).not.toContain('--color-portal-border');
		expect(css).not.toContain('@utility portal-badge');
		expect(css.toLowerCase()).not.toContain('#282c34');
	});

	it('pins the Workbench "Soft Blue Focus" ramp and pixel-clean integer typography tokens', () => {
		expect(readToken('--sb-wb-backdrop')).toBe('#0c0d10');
		expect(readToken('--sb-wb-list')).toBe('#181a1e');
		expect(readToken('--sb-wb-pane')).toBe('#1f232b');
		expect(readToken('--sb-wb-raised')).toBe('#282d37');
		expect(readToken('--sb-wb-input')).toBe('#11141a');
		expect(readToken('--sb-wb-border')).toBe('rgba(185, 200, 228, 0.08)');
		expect(readToken('--sb-wb-hover')).toBe('#313845');
		expect(css).toContain('--text-xs: 12px;');
		expect(css).toContain('--text-xs--line-height: 16px;');
		expect(css).toContain('--text-sm: 13px;');
		expect(css).toContain('--text-sm--line-height: 19px;');
		expect(css).toContain('--text-base: 14px;');
		expect(css).toContain('--text-base--line-height: 21px;');
		expect(css).toContain('--spacing-workbench-tab-icon: 14px;');
		expect(css).toContain('--spacing-shortcut-icon: 12px;');
	});

	it('centres a >=44px x 44px phone hit target on every .sb-phone-hitbox rule and keeps the chip row 44px tall', () => {
		const hitboxRules = [...css.matchAll(/\.sb-phone-hitbox::after\s*\{([^}]*)\}/gu)].map(
			(match) => match[1] ?? '',
		);
		expect(hitboxRules).toHaveLength(2);
		for (const rule of hitboxRules) {
			expect(rule).toContain('min-width: 44px;');
			expect(rule).toContain('min-height: 44px;');
			expect(rule).toContain('transform: translate(-50%, -50%);');
			expect(rule).not.toContain('inset:');
		}
		const chipRowRules = [...css.matchAll(/\.sb-chips-scroll\s*\{([^}]*)\}/gu)]
			.map((match) => match[1] ?? '')
			.filter((rule) => rule.includes('min-height'));
		expect(chipRowRules).toHaveLength(2);
		for (const rule of chipRowRules) {
			expect(rule).toContain('min-height: 44px;');
		}
	});

	it('computes WCAG contrast correctly for the reference pair (white on black is 21:1)', () => {
		expect(contrastRatio([255, 255, 255], [0, 0, 0])).toBeCloseTo(21, 5);
	});

	it('keeps control hover and active surfaces visibly distinct above elevated/popover backgrounds', () => {
		const elevated = parseColor(readToken('--sb-bg-elevated')).rgb;
		const hover = parseColor(readToken('--sb-control-hover')).rgb;
		const active = parseColor(readToken('--sb-control-active')).rgb;
		expect(contrastRatio(hover, elevated)).toBeGreaterThanOrEqual(1.15);
		expect(contrastRatio(active, hover)).toBeGreaterThanOrEqual(1.1);
	});

	it.each(TEXT_CONTRAST_PAIRS)(
		'$foreground on $surface (tint $tint) meets 4.5:1',
		({ foreground, surface, tint }) => {
			const surfaceRgb = parseColor(readToken(surface)).rgb;
			const backgroundRgb =
				tint === undefined ? surfaceRgb : compositeOver(parseColor(readToken(tint)), surfaceRgb);
			const foregroundRgb = compositeOver(parseColor(readToken(foreground)), backgroundRgb);
			expect(contrastRatio(foregroundRgb, backgroundRgb)).toBeGreaterThanOrEqual(4.5);
		},
	);
});

describe('SwitchboardShell primitive', () => {
	it('supports navigation and account menu sign-out with data-sb-frame marker', async () => {
		const onSelectRoute = vi.fn();
		const onSignOut = vi.fn();

		const { container } = render(
			createElement(
				SwitchboardShell,
				{
					organizationName: 'staging',
					activeRoute: 'approvals',
					pendingApprovalCount: 3,
					account: { name: 'Operator', email: 'operator@example.test', roleLabel: 'Owner' },
					onSelectRoute,
					onSignOut,
				},
				createElement('div', null, 'Main canvas'),
			),
		);

		expect(container.querySelector('[data-sb-frame="switchboard-shell"]')).not.toBeNull();
		expect(container.querySelectorAll('[data-sb-top-bar]')).toHaveLength(2);
		expect(container.querySelectorAll('[data-sb-topbar-chip="approvals"]')).toHaveLength(0);
		// jsdom applies no CSS, so the phone tab bar is queryable too; use the desktop icon rail.
		const rail = within(screen.getByRole('navigation', { name: 'Signed-in navigation' }));
		fireEvent.click(rail.getByRole('button', { name: 'Workspaces' }));
		expect(onSelectRoute).toHaveBeenCalledWith('workspaces');

		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
			await vi.dynamicImportSettled();
		});
		fireEvent.click(await screen.findByText('Sign out'));
		expect(onSignOut).toHaveBeenCalledOnce();
	});

	it('marks the active destination, filters visible routes, and owns the single main landmark', () => {
		render(
			createElement(
				SwitchboardShell,
				{
					organizationName: 'staging',
					activeRoute: 'workspaces',
					visibleRoutes: ['approvals', 'workspaces'],
					account: { name: 'Operator', email: 'operator@example.test', roleLabel: 'Member' },
					onSelectRoute: vi.fn(),
					onSignOut: vi.fn(),
				},
				createElement('div', null, 'Main canvas'),
			),
		);

		// jsdom applies no CSS, so the phone tab bar is queryable too; use the desktop icon rail.
		const rail = within(screen.getByRole('navigation', { name: 'Signed-in navigation' }));
		expect(rail.getByRole('button', { name: 'Workspaces' }).getAttribute('aria-current')).toBe(
			'page',
		);
		expect(rail.getByRole('button', { name: /Approvals/ }).hasAttribute('aria-current')).toBe(
			false,
		);
		expect(screen.queryByRole('button', { name: 'Security' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Machines' })).toBeNull();
		expect(within(screen.getByRole('main')).getByText('Main canvas')).toBeTruthy();
		expect(screen.queryByRole('button', { name: /staging/ })).toBeNull();
	});

	it('switches organization from the header menu when organizations are supplied', () => {
		const onSelectOrganization = vi.fn();
		render(
			createElement(SwitchboardShell, {
				organizationName: 'staging',
				activeRoute: 'approvals',
				account: { name: 'Operator', email: 'operator@example.test', roleLabel: 'Owner' },
				organizations: [
					{ id: 'org-staging', name: 'staging' },
					{ id: 'org-prod', name: 'production' },
				],
				onSelectOrganization,
				onSelectRoute: vi.fn(),
				onSignOut: vi.fn(),
			}),
		);

		fireEvent.click(screen.getByRole('button', { name: 'Switch organization' }));
		fireEvent.click(screen.getByText('production'));
		expect(onSelectOrganization).toHaveBeenCalledWith('org-prod');
	});

	it('shows top-bar signal chips only while something waits, and hides the draft chip while the agent is open (Rule 2)', () => {
		const onSelectRoute = vi.fn();
		const onOpenCommandBar = vi.fn();
		const baseProps = {
			organizationName: 'staging',
			activeRoute: 'workspaces' as const,
			account: { name: 'Operator', email: 'operator@example.test', roleLabel: 'Owner' },
			onSelectRoute,
			onSignOut: vi.fn(),
			onOpenCommandBar,
		};
		const { container, rerender } = render(
			createElement(SwitchboardShell, { ...baseProps, pendingApprovalCount: 0 }),
		);
		expect(container.querySelector('[data-sb-topbar-signals]')).toBeNull();
		expect(container.querySelector('[data-sb-topbar-title-slot]')).toBeNull();

		rerender(
			createElement(SwitchboardShell, {
				...baseProps,
				pendingApprovalCount: 1,
				agentDraftLabel: 'New workspace',
				topbarTitleSlot: createElement('span', null, 'Page switch'),
				topbarRightSlot: createElement('span', null, 'Page action'),
			}),
		);
		// jsdom applies no CSS, so the phone bar's chip is queryable too; use the desktop top bar.
		const desktopBar = (): ReturnType<typeof within> =>
			within(requireElementIn(container, '[data-sb-top-bar="desktop"]'));
		fireEvent.click(desktopBar().getByRole('button', { name: '1 approval' }));
		expect(onSelectRoute).toHaveBeenCalledWith('approvals');
		fireEvent.click(screen.getByRole('button', { name: 'Draft · New workspace' }));
		expect(onOpenCommandBar).toHaveBeenCalledOnce();
		const bar = requireElementIn(container, '[data-sb-top-bar="desktop"]');
		const title = requireElementIn(bar, '[data-sb-page-title]');
		const slot = requireElementIn(bar, '[data-sb-topbar-title-slot]');
		expect(title.nextElementSibling).toBe(slot);
		expect(slot.textContent).toBe('Page switch');
		expect([
			...bar.querySelectorAll(
				'[data-sb-topbar-title-slot], [data-sb-topbar-signals], [data-sb-agent-trigger]',
			),
		]).toEqual([
			slot,
			requireElementIn(bar, '[data-sb-topbar-signals]'),
			requireElementIn(bar, '[data-sb-agent-trigger]'),
		]);
		expect(within(requireTopBarRight(container)).getByText('Page action')).toBeTruthy();

		const trigger = screen.getByRole('button', { name: /^Ask Switchboard…\s*⌘K$/u });
		expect(trigger.querySelector('[data-slot="shortcut-hint"]')?.getAttribute('data-variant')).toBe(
			'surface',
		);

		rerender(
			createElement(SwitchboardShell, {
				...baseProps,
				pendingApprovalCount: 2,
				agentDraftLabel: 'New workspace',
				agentOpen: true,
			}),
		);
		expect(desktopBar().getByRole('button', { name: '2 approvals' })).toBeTruthy();
		// On the phone the count sits on the Approvals tab alone.
		expect(
			requireElementIn(container, '[data-sb-top-bar="phone"]').querySelector(
				'[data-sb-topbar-chip]',
			),
		).toBeNull();
		expect(requireElementIn(container, '[data-sb-tab-badge]').textContent).toBe('2');
		expect(screen.queryByRole('button', { name: /Draft ·/u })).toBeNull();
		expect(
			screen
				.getByRole('button', { name: /Agent open · Esc to fold/u })
				.getAttribute('data-sb-agent-trigger'),
		).toBe('open');
	});

	it.each([
		{
			label: 'default',
			fullBleed: undefined,
			wideContent: undefined,
			maxWidth: 'max-w-4xl',
		},
		{
			label: 'fullBleed off',
			fullBleed: false,
			wideContent: undefined,
			maxWidth: 'max-w-4xl',
		},
		{ label: 'wideContent', fullBleed: undefined, wideContent: true, maxWidth: 'max-w-7xl' },
		{
			label: 'fullBleed off with wideContent',
			fullBleed: false,
			wideContent: true,
			maxWidth: 'max-w-7xl',
		},
		{ label: 'fullBleed', fullBleed: true, wideContent: undefined, maxWidth: 'max-w-none' },
		{
			label: 'fullBleed over wideContent',
			fullBleed: true,
			wideContent: true,
			maxWidth: 'max-w-none',
		},
	])(
		'caps the main content column for $label with $maxWidth',
		({ fullBleed, wideContent, maxWidth }) => {
			render(
				createElement(
					SwitchboardShell,
					{
						organizationName: 'staging',
						activeRoute: 'workspaces',
						account: { name: 'Operator', email: 'operator@example.test', roleLabel: 'Owner' },
						...(fullBleed === undefined ? {} : { fullBleed }),
						...(wideContent === undefined ? {} : { wideContent }),
						onSelectRoute: vi.fn(),
						onSignOut: vi.fn(),
					},
					createElement('div', null, 'Main canvas'),
				),
			);

			const column = screen.getByRole('main').querySelector('[data-sb-main-column]');
			const columnClasses = (column?.getAttribute('class') ?? '').split(/\s+/u);
			const widthCaps = columnClasses.filter((className) => className.startsWith('max-w-'));
			expect(widthCaps).toEqual([maxWidth]);
		},
	);
});

describe('Switchboard brand icon and ceremony mark', () => {
	/** Every `url(#id)` an SVG references, from its `fill` and `filter` attributes. */
	function referencedIds(svg: Element): readonly string[] {
		return [...svg.querySelectorAll('*')].flatMap((element) =>
			['fill', 'filter'].flatMap((attribute) => {
				const match = /^url\(#(.+)\)$/u.exec(element.getAttribute(attribute) ?? '');
				return match?.[1] === undefined ? [] : [match[1]];
			}),
		);
	}

	it('gives each icon on a page its own gradient and filter IDs, and each icon references only its own', () => {
		const { container } = render(
			createElement(
				'div',
				null,
				createElement(SwitchboardBrandIcon, { size: 'compact' }),
				createElement(SwitchboardBrandIcon, { size: 'hero' }),
			),
		);

		const svgs = [...container.querySelectorAll('svg')];
		expect(svgs).toHaveLength(2);
		const definedIdsPerIcon = svgs.map((svg) =>
			[...svg.querySelectorAll('defs [id]')].map((definition) => definition.id),
		);
		const everyDefinedId = definedIdsPerIcon.flat();
		expect(everyDefinedId.length).toBeGreaterThan(0);
		expect(new Set(everyDefinedId).size).toBe(everyDefinedId.length);
		svgs.forEach((svg, iconIndex) => {
			const referenced = referencedIds(svg);
			expect(referenced.length).toBeGreaterThan(0);
			for (const id of referenced) expect(definedIdsPerIcon[iconIndex]).toContain(id);
		});
		// Colors come from theme classes: no style attribute and no runtime <style>.
		expect(container.querySelectorAll('[style]')).toHaveLength(0);
		expect(document.querySelectorAll('style')).toHaveLength(0);
	});

	it('draws the compact icon beside the wordmark in BrandMark', () => {
		const { container } = render(createElement(BrandMark));

		expect(container.textContent).toBe('Switchboard');
		const icon = container.querySelector('[data-slot="switchboard-brand-icon"]');
		expect(icon?.className.split(/\s+/u)).toEqual(expect.arrayContaining(['size-6', 'rounded-md']));
	});

	it('opens a ceremony header with one hero mark carrying the step icon as its corner badge', () => {
		const { container } = render(
			createElement(CeremonyHeader, {
				icon: createElement('svg', { 'data-testid': 'step-icon' }),
				title: 'Sign in to Switchboard',
				description: 'Passkey, GitHub, or Google.',
			}),
		);

		expect(container.querySelectorAll('[data-slot="switchboard-brand-icon"]')).toHaveLength(1);
		const mark = container.querySelector('[data-slot="ceremony-mark"]');
		expect(mark?.className.split(/\s+/u)).toContain('size-11');
		expect(
			mark?.querySelector('[data-slot="switchboard-brand-icon"]')?.className.split(/\s+/u),
		).toEqual(expect.arrayContaining(['size-11', 'rounded-xl', 'border']));
		const badge = mark?.querySelector('[data-slot="ceremony-mark-badge"]');
		expect(badge?.querySelector('[data-testid="step-icon"]')).not.toBeNull();
		expect(badge?.className.split(/\s+/u)).toEqual(
			expect.arrayContaining(['absolute', '-right-1', '-bottom-1', 'size-5']),
		);
		expect(screen.getByRole('heading', { level: 1, name: 'Sign in to Switchboard' })).toBeTruthy();
	});
});

describe('CSP-safe OtpInput and ToastRegion primitives', () => {
	it('sanitizes pasted non-digits and injects zero <style> tags on OtpInput', () => {
		const onChange = vi.fn();
		render(
			createElement(OtpInput, { id: 'test-otp', value: '', ariaLabel: '6-digit code', onChange }),
		);

		const input = screen.getByLabelText('6-digit code');
		expect(input.getAttribute('inputmode')).toBe('numeric');
		expect(input.getAttribute('autocomplete')).toBe('one-time-code');
		fireEvent.change(input, { target: { value: '12ab34567' } });
		expect(onChange).toHaveBeenCalledWith('123456');
		expect(document.querySelectorAll('style').length).toBe(0);
	});

	it('renders a 6-digit OtpInput as two groups of three fixed-size slots, never stretched', () => {
		const { container } = render(
			createElement(OtpInput, { value: '1234', ariaLabel: '6-digit code', onChange: vi.fn() }),
		);

		const otp = container.querySelector('[data-slot="otp-input"]');
		const otpClasses = otp?.className.split(/\s+/u) ?? [];
		expect(otpClasses).toContain('w-fit');
		expect(otpClasses).not.toContain('w-full');
		expect(container.querySelector('.grid-cols-6')).toBeNull();
		const groups = [...container.querySelectorAll('[data-slot="otp-group"]')];
		expect(groups.map((group) => group.querySelectorAll('[data-slot="otp-slot"]').length)).toEqual([
			3, 3,
		]);
		expect(groups[0]?.nextElementSibling?.getAttribute('data-slot')).toBe('otp-separator');
		const slots = [...container.querySelectorAll('[data-slot="otp-slot"]')];
		expect(slots.map((slot) => slot.textContent)).toEqual(['1', '2', '3', '4', '', '']);
		for (const slot of slots) {
			const slotClasses = slot.className.split(/\s+/u);
			expect(slotClasses).toEqual(expect.arrayContaining(['w-11', 'h-12', 'shrink-0']));
		}
	});

	it('renders an OtpInput of another length as one ungrouped row', () => {
		const { container } = render(
			createElement(OtpInput, { value: '', length: 4, ariaLabel: 'PIN', onChange: vi.fn() }),
		);

		expect(container.querySelectorAll('[data-slot="otp-slot"]')).toHaveLength(4);
		expect(container.querySelector('[data-slot="otp-group"]')).toBeNull();
		expect(container.querySelector('[data-slot="otp-separator"]')).toBeNull();
	});

	it('renders and dismisses toasts without injecting any <style> tag', () => {
		render(createElement(ToastRegion));

		act(() => {
			toast.success('Workspace created');
		});
		expect(screen.getByText('Workspace created')).toBeTruthy();
		expect(document.querySelectorAll('style').length).toBe(0);

		fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
		expect(screen.queryByText('Workspace created')).toBeNull();
	});

	it('renders the default primary button on the solid blue token with white text', () => {
		const defaultClasses = buttonVariants({}).split(/\s+/u);
		expect(defaultClasses).toContain('bg-primary-solid');
		expect(defaultClasses).toContain('text-primary-solid-foreground');
		expect(defaultClasses).not.toContain('bg-primary');
		expect(defaultClasses).not.toContain('text-primary-foreground');
	});

	it('sizes ceremony lg and xl buttons to >=40px and >=44px at the 14px root font-size', () => {
		expect(buttonVariants({ size: 'lg' }).split(/\s+/u)).toContain('h-12');
		expect(buttonVariants({ size: 'xl' }).split(/\s+/u)).toContain('h-13');
	});
});

/**
 * Consumer packages may not restyle design-system components (`shadcn/no-restyle`), so each
 * treatment they used to add by className is now a prop. These pin the class each prop owns.
 */
describe('Design-system props that replace consumer className restyles', () => {
	function classesOf(element: Element | null): readonly string[] {
		if (element === null) {
			throw new Error('element not rendered');
		}
		return (element.getAttribute('class') ?? '').split(/\s+/u);
	}

	it('adds the phone hitbox only when Button phoneHitbox is set', () => {
		render(
			createElement(
				'div',
				null,
				createElement(Button, { phoneHitbox: true }, 'With hitbox'),
				createElement(Button, null, 'Without hitbox'),
			),
		);
		expect(classesOf(screen.getByRole('button', { name: 'With hitbox' }))).toContain(
			'sb-phone-hitbox',
		);
		expect(classesOf(screen.getByRole('button', { name: 'Without hitbox' }))).not.toContain(
			'sb-phone-hitbox',
		);
	});

	it('squares the right edge for Button shape="split-left" and tints Button variant="composer-cancel"', () => {
		expect(buttonVariants({ shape: 'split-left' }).split(/\s+/u)).toContain('rounded-r-none');
		const cancelClasses = buttonVariants({ variant: 'composer-cancel' }).split(/\s+/u);
		expect(cancelClasses).toEqual(
			expect.arrayContaining(['bg-composer-tint', 'text-composer', 'border-composer-border']),
		);
	});

	it('draws the Owner Style R2 red outline refusal, unified solid red stop, and ringed armed step-up', () => {
		const destructiveOutline = buttonVariants({ variant: 'destructive-outline' }).split(/\s+/u);
		expect(destructiveOutline).toEqual(
			expect.arrayContaining([
				'bg-transparent',
				'text-destructive-outline-text',
				'border-destructive-border',
				'hover:bg-destructive-tint',
				'hover:border-destructive-outline-text/75',
				'active:bg-destructive-surface/30',
			]),
		);
		expect(destructiveOutline).not.toContain('bg-destructive-surface');
		expect(destructiveOutline).not.toContain('bg-destructive-surface/45');
		expect(destructiveOutline).not.toContain('text-destructive-foreground');
		const positiveOutline = buttonVariants({ variant: 'positive-outline' }).split(/\s+/u);
		expect(positiveOutline).toEqual(
			expect.arrayContaining([
				'bg-transparent',
				'text-positive',
				'border-positive-border',
				'hover:bg-positive-tint',
			]),
		);
		expect(positiveOutline).not.toContain('bg-positive-tint');
		const destructive = buttonVariants({ variant: 'destructive' }).split(/\s+/u);
		expect(destructive).toEqual(
			expect.arrayContaining([
				'bg-destructive-surface',
				'text-destructive-foreground',
				'border-destructive-border',
				'font-semibold',
				'hover:bg-destructive-surface-hover',
				'active:bg-destructive-surface-hover/90',
			]),
		);
		expect(destructive).not.toContain('text-destructive');
		expect(buttonVariants({ variant: 'destructive-solid' }).split(/\s+/u)).toEqual(
			expect.arrayContaining([
				'bg-destructive-solid',
				'text-destructive-foreground',
				'border-destructive/75',
				'font-semibold',
				'ring-2',
				'ring-destructive-border',
				'hover:bg-destructive-surface-hover',
				'active:bg-destructive-surface-hover/90',
			]),
		);
	});

	it('tints Button variant="warning" amber and fills Button variant="warning-solid" with the solid amber token', () => {
		const tintClasses = buttonVariants({ variant: 'warning' }).split(/\s+/u);
		expect(tintClasses).toEqual(
			expect.arrayContaining(['bg-warning-tint', 'text-warning', 'border-warning-border']),
		);
		expect(tintClasses.some((className) => className.includes('destructive'))).toBe(false);
		const solidClasses = buttonVariants({ variant: 'warning-solid' }).split(/\s+/u);
		expect(solidClasses).toEqual(
			expect.arrayContaining(['bg-warning-solid', 'text-warning-foreground']),
		);
		expect(solidClasses.some((className) => className.includes('destructive'))).toBe(false);
	});

	it('confirms ConfirmActionButton tone="neutral" in secondary grey and tone="destructive" in red', () => {
		render(
			createElement(
				'div',
				null,
				createElement(
					ConfirmActionButton,
					{
						variant: 'secondary',
						tone: 'neutral',
						state: 'confirmed',
						confirmedLabel: 'Declined',
					},
					'Decline',
				),
				createElement(
					ConfirmActionButton,
					{
						variant: 'ghost-destructive',
						tone: 'destructive',
						state: 'confirmed',
						confirmedLabel: 'Aborted',
					},
					'Abort turn',
				),
			),
		);
		const declined = screen.getByRole('button', { name: 'Declined' });
		expect(classesOf(declined)).toContain('bg-elevated');
		expect(declined.className).not.toContain('destructive');
		expect(classesOf(screen.getByRole('button', { name: 'Aborted' }))).toContain(
			'bg-destructive-surface',
		);
	});

	it('forwards ConfirmedDestructiveButton phoneHitbox and wraps its label only when wrap is set', () => {
		const dialogProps = {
			armedLabel: 'Confirm remove',
			dialogTitle: 'Remove?',
			dialogConsequences: ['Access ends.'] as const,
			dialogReversibility: 'Register again.',
			dialogDescription: 'Removes it.',
			dialogConfirmLabel: 'Remove',
			onConfirm: vi.fn(),
		};
		render(
			createElement(
				'div',
				null,
				createElement(ConfirmedDestructiveButton, {
					...dialogProps,
					label: 'Remove wrapped',
					phoneHitbox: true,
					wrap: true,
				}),
				createElement(ConfirmedDestructiveButton, { ...dialogProps, label: 'Remove plain' }),
			),
		);
		const wrapped = classesOf(screen.getByRole('button', { name: 'Remove wrapped' }));
		expect(wrapped).toEqual(
			expect.arrayContaining(['sb-phone-hitbox', 'whitespace-normal', 'h-auto', 'max-w-full']),
		);
		const plain = classesOf(screen.getByRole('button', { name: 'Remove plain' }));
		expect(plain).not.toContain('sb-phone-hitbox');
		expect(plain).not.toContain('whitespace-normal');
		expect(plain).toContain('bg-destructive-surface');
	});

	it('lets ConfirmedDestructiveButton rest as clear red outline and arm into ringed solid red', () => {
		render(
			createElement(ConfirmedDestructiveButton, {
				label: 'Remove passkey',
				armedLabel: 'Confirm remove',
				variant: 'destructive-outline',
				armDelayMs: 0,
				dialogTitle: 'Remove passkey?',
				dialogConsequences: ['Passkey stops working.'],
				dialogReversibility: 'Register again.',
				dialogDescription: 'Removes the passkey.',
				dialogConfirmLabel: 'Remove passkey',
				onConfirm: vi.fn(),
			}),
		);
		const button = screen.getByRole('button', { name: 'Remove passkey' });
		expect(button.getAttribute('data-sb-confirm-phase')).toBe('idle');
		expect(classesOf(button)).toEqual(
			expect.arrayContaining([
				'bg-transparent',
				'text-destructive-outline-text',
				'border-destructive-border',
			]),
		);

		fireEvent.click(button);
		expect(button.getAttribute('data-sb-confirm-phase')).toBe('armed');
		expect(classesOf(button)).toEqual(
			expect.arrayContaining([
				'bg-destructive-solid',
				'text-destructive-foreground',
				'ring-2',
				'ring-destructive-border',
			]),
		);
		expect(classesOf(button)).not.toContain('bg-transparent');
	});

	it('fixes the table layout and compacts header and cell padding through Table props', () => {
		const { container } = render(
			createElement(
				Table,
				{ layout: 'fixed' },
				createElement(
					TableHeader,
					null,
					createElement(TableRow, null, createElement(TableHead, { density: 'compact' }, 'Name')),
				),
				createElement(
					TableBody,
					null,
					createElement(
						TableRow,
						null,
						createElement(TableCell, { density: 'compact' }, 'Compact'),
						createElement(TableCell, null, 'Default'),
					),
				),
			),
		);
		expect(classesOf(container.querySelector('[data-slot="table"]'))).toContain('table-fixed');
		const head = classesOf(container.querySelector('[data-slot="table-head"]'));
		expect(head).toEqual(expect.arrayContaining(['px-2.5', 'sm:px-3']));
		expect(head).not.toContain('px-4');
		const [compactCell, defaultCell] = [
			...container.querySelectorAll('[data-slot="table-cell"]'),
		].map((cell) => classesOf(cell));
		expect(compactCell).toEqual(expect.arrayContaining(['px-2.5', 'sm:px-3']));
		expect(compactCell).not.toContain('px-4');
		expect(defaultCell).toContain('px-4');
	});

	it('widens a right-side SheetContent from sm up only when size="lg"', () => {
		function renderedSheetClasses(size: 'default' | 'lg' | undefined): readonly string[] {
			render(
				createElement(
					Sheet,
					{ open: true },
					createElement(SheetContent, size === undefined ? null : { size }, 'Body'),
				),
			);
			const classes = classesOf(document.querySelector('[data-slot="sheet-content"]'));
			cleanup();
			return classes;
		}

		const defaultSheet = renderedSheetClasses(undefined);
		expect(defaultSheet).toContain('max-w-md');
		expect(defaultSheet).not.toContain('sm:max-w-lg');
		expect(renderedSheetClasses('lg')).toEqual(expect.arrayContaining(['max-w-md', 'sm:max-w-lg']));
	});

	it('lays TabsList out as two full-width columns by default, inline per tab, fitted, or concentric workbench', () => {
		function renderTabsList(
			label: string,
			layout: 'inline' | 'fit' | 'workbench' | undefined,
		): void {
			render(
				createElement(
					Tabs,
					{ defaultValue: 'one' },
					createElement(
						TabsList,
						layout === undefined ? { 'aria-label': label } : { layout, 'aria-label': label },
						createElement(TabsTrigger, { value: 'one' }, 'One'),
						createElement(TabsTrigger, { value: 'two' }, 'Two'),
					),
				),
			);
		}
		renderTabsList('Default tabs', undefined);
		renderTabsList('Inline tabs', 'inline');
		renderTabsList('Fit tabs', 'fit');
		renderTabsList('Workbench tabs', 'workbench');

		const defaultList = classesOf(screen.getByRole('tablist', { name: 'Default tabs' }));
		expect(defaultList).toEqual(expect.arrayContaining(['w-full', 'grid-cols-2']));
		expect(defaultList).not.toContain('grid-flow-col');
		expect(defaultList).not.toContain('w-fit');

		const inline = classesOf(screen.getByRole('tablist', { name: 'Inline tabs' }));
		expect(inline).toEqual(expect.arrayContaining(['w-auto', 'grid-flow-col', 'grid-cols-none']));
		expect(inline).not.toContain('grid-cols-2');
		expect(inline).not.toContain('w-full');

		const fit = classesOf(screen.getByRole('tablist', { name: 'Fit tabs' }));
		expect(fit).toEqual(expect.arrayContaining(['w-fit', 'shrink-0', 'grid-cols-2']));
		expect(fit).not.toContain('w-full');
		expect(fit).not.toContain('grid-flow-col');

		const workbench = classesOf(screen.getByRole('tablist', { name: 'Workbench tabs' }));
		expect(workbench).toContain('rounded-md');
		expect(workbench).not.toContain('rounded-lg');
	});

	it('draws the bordered, tinted right half of a split button for DropdownMenuTrigger variant="positive-split"', () => {
		render(
			createElement(
				DropdownMenu,
				null,
				createElement(DropdownMenuTrigger, {
					variant: 'positive-split',
					'aria-label': 'More allow scopes',
				}),
			),
		);
		const trigger = classesOf(screen.getByRole('button', { name: 'More allow scopes' }));
		expect(trigger).toEqual(
			expect.arrayContaining([
				'rounded-r-md',
				'border-y',
				'border-r',
				'border-positive-border',
				'bg-positive-tint',
			]),
		);
	});

	it('titles an AlertDialog as a destructive warning by default and as a neutral ceremony heading with tone="ceremony"', () => {
		render(
			createElement(
				AlertDialog,
				{ open: true },
				createElement(
					AlertDialogContent,
					null,
					createElement(AlertDialogTitle, null, 'Remove passkey?'),
					createElement(AlertDialogTitle, { tone: 'ceremony' }, "Confirm it's you"),
				),
			),
		);
		const destructiveTitle = classesOf(screen.getByText('Remove passkey?'));
		expect(destructiveTitle).toEqual(expect.arrayContaining(['text-base', 'text-destructive']));
		expect(destructiveTitle).not.toContain('text-foreground');

		const ceremonyTitle = classesOf(screen.getByText("Confirm it's you"));
		expect(ceremonyTitle).toEqual(
			expect.arrayContaining(['text-lg', 'tracking-tight', 'text-foreground']),
		);
		expect(ceremonyTitle).not.toContain('text-destructive');
		expect(ceremonyTitle).not.toContain('text-base');
	});
});
