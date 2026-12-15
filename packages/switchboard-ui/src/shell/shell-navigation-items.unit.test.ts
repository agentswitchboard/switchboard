// @vitest-environment jsdom
import {
	CompassIcon,
	ExternalLinkIcon,
	FolderIcon,
	PlugIcon,
	SparklesIcon,
	TerminalIcon,
	WrenchIcon,
	type LucideIcon,
} from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';

import {
	isUnmodifiedPrimaryClick,
	MAX_PHONE_TAB_COLUMNS,
	partitionPhoneTabItems,
	resolveSecurityMenuItem,
	resolveShellNavItems,
	type ExtraNavDescriptor,
	type ExtraNavIcon,
	type PrimaryClickEventLike,
	type ResolvedShellNavItem,
} from './shell-navigation-items';

const primaryClick: PrimaryClickEventLike = {
	defaultPrevented: false,
	button: 0,
	metaKey: false,
	ctrlKey: false,
	shiftKey: false,
	altKey: false,
};

describe('isUnmodifiedPrimaryClick', (): void => {
	it('accepts a plain primary click with or without an anchor', (): void => {
		expect(isUnmodifiedPrimaryClick(primaryClick)).toBe(true);
		expect(isUnmodifiedPrimaryClick({ ...primaryClick, currentTarget: null })).toBe(true);
	});

	it.each([
		{ metaKey: true },
		{ ctrlKey: true },
		{ shiftKey: true },
		{ altKey: true },
		{ button: 1 },
		{ button: 2 },
		{ defaultPrevented: true },
	])('leaves %j alone', (change: Partial<PrimaryClickEventLike>): void => {
		expect(isUnmodifiedPrimaryClick({ ...primaryClick, ...change })).toBe(false);
	});

	it.each([
		['', true],
		['_self', true],
		[' _SeLf ', true],
		['_blank', false],
		['_parent', false],
		['_top', false],
		['preview', false],
	] satisfies [string, boolean][])(
		'checks the anchor target "%s"',
		(target: string, expected: boolean): void => {
			const anchor = document.createElement('a');
			anchor.target = target;
			expect(isUnmodifiedPrimaryClick({ ...primaryClick, currentTarget: anchor })).toBe(expected);
		},
	);
});

it('resolves the account action from the host override, route handler or security URL', (): void => {
	const shell = {
		organizationName: 'Example',
		account: { name: 'Ada', email: 'ada@example.test', roleLabel: 'Owner' },
		onSignOut: vi.fn(),
	};
	const href = 'https://auth.example.test/me';
	const linked = { ...shell, routeHrefs: { security: href } };
	const routed = { ...linked, onSelectRoute: vi.fn() };
	expect(resolveSecurityMenuItem(shell)).toEqual({ kind: 'hidden' });
	expect(resolveSecurityMenuItem(linked)).toEqual({ kind: 'document', href });
	expect(resolveSecurityMenuItem(routed)).toEqual({ kind: 'route' });
	expect(resolveSecurityMenuItem({ ...routed, securityMenuItem: { kind: 'hidden' } })).toEqual({
		kind: 'hidden',
	});
});

const guide = {
	kind: 'document',
	id: 'guide',
	label: 'Guide',
	href: '/guide',
} satisfies ExtraNavDescriptor;
const tools = {
	kind: 'spa',
	id: 'tools',
	label: 'Tools',
	href: '/tools',
	onSelect: vi.fn(),
} satisfies ExtraNavDescriptor;

function itemId(item: ResolvedShellNavItem): string {
	return item.id;
}

function activeIds(items: readonly ResolvedShellNavItem[]): string[] {
	return items.filter((item: ResolvedShellNavItem): boolean => item.isActive).map(itemId);
}

describe('resolveShellNavItems', (): void => {
	it('uses the first visible label without selecting it, or the product name for no items', (): void => {
		const result = resolveShellNavItems({ visibleRoutes: [], extraNavItems: [guide, tools] });
		expect(result.activeLabel).toBe('Guide');
		expect(activeIds(result.items)).toEqual([]);
		expect(resolveShellNavItems({ visibleRoutes: ['people'] }).activeLabel).toBe('People');
		expect(resolveShellNavItems({ visibleRoutes: [] }).activeLabel).toBe('Switchboard');
	});

	it('preserves core order, filters routes and keeps the title of a hidden active route', (): void => {
		const { items, activeLabel } = resolveShellNavItems({
			activeRoute: 'machines',
			visibleRoutes: ['security', 'people', 'people'],
			routeHrefs: { people: '/people' },
			extraNavItems: [tools, guide],
		});

		expect(activeLabel).toBe('Machines');
		expect(items.map(itemId)).toEqual(['people', 'security', 'tools', 'guide']);
		expect(items[0]).toMatchObject({ kind: 'core', label: 'People', href: '/people' });
		expect(items[1]?.href).toBeUndefined();
		expect(items[2]).toMatchObject({
			kind: 'extra-spa',
			href: '/tools',
			onSelect: tools.onSelect,
			icon: CompassIcon,
		});
		expect(items[3]).toMatchObject({
			kind: 'extra-document',
			href: '/guide',
			icon: ExternalLinkIcon,
		});
		expect(activeIds(items)).toEqual([]);
	});

	it('discards blank and duplicate ids before choosing the first active extra', (): void => {
		const { items, activeLabel } = resolveShellNavItems({
			activeRoute: 'people',
			extraNavItems: [
				{ ...guide, id: '', active: true },
				{ ...guide, id: '  ', active: true },
				{ ...guide, id: 'people', active: true },
				tools,
				{ ...guide, id: 'tools', active: true },
				{ ...guide, active: true },
				{ ...tools, id: 'more', active: true },
			],
		});

		expect(items.map(itemId)).toEqual([
			'approvals',
			'workspaces',
			'machines',
			'people',
			'security',
			'tools',
			'guide',
			'more',
		]);
		expect(activeIds(items)).toEqual(['guide']);
		expect(activeLabel).toBe('Guide');
	});

	it('keeps the core selection when only rejected entries claim activity', (): void => {
		const { items, activeLabel } = resolveShellNavItems({
			activeRoute: 'workspaces',
			extraNavItems: [guide, { ...tools, id: 'guide', active: true }],
		});
		expect(activeLabel).toBe('Workspaces');
		expect(activeIds(items)).toEqual(['workspaces']);
	});

	it.each([
		['compass', CompassIcon],
		['folder', FolderIcon],
		['plug', PlugIcon],
		['sparkles', SparklesIcon],
		['terminal', TerminalIcon],
		['wrench', WrenchIcon],
		['external-link', ExternalLinkIcon],
	] satisfies [ExtraNavIcon, LucideIcon][])(
		'resolves the %s icon',
		(icon: ExtraNavIcon, expected: LucideIcon): void => {
			const { items } = resolveShellNavItems({
				activeRoute: 'people',
				visibleRoutes: [],
				extraNavItems: [{ ...guide, icon }],
			});
			expect(items[0]?.icon).toBe(expected);
		},
	);
});

describe('partitionPhoneTabItems', (): void => {
	const { items } = resolveShellNavItems({
		activeRoute: 'approvals',
		extraNavItems: [tools, guide, { ...guide, id: 'more' }],
	});

	it.each([0, 1, 2, 3, 4, 5, 6, 7, 8])(
		'keeps the first five of %i destinations in order',
		(count: number): void => {
			const input = items.slice(0, count);
			const { tabItems, overflowItems } = partitionPhoneTabItems(input);

			expect(MAX_PHONE_TAB_COLUMNS).toBe(5);
			expect(tabItems).toHaveLength(Math.min(count, 5));
			expect(overflowItems).toHaveLength(Math.max(0, count - 5));
			expect([...tabItems, ...overflowItems]).toEqual(input);
		},
	);
});
