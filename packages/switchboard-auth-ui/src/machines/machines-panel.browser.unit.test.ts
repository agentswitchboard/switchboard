import '@agent-collaboration/switchboard-ui/topology.css';
import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent, type Locator } from 'vitest/browser';

import {
	MachineRevokePicker,
	MachinesPanel,
	type MachineRevokePickerProps,
	type MachineAllowanceChange,
	type MachinesPanelProps,
	type MachinesTopologyRenderContext,
	type OrganizationMachineSummary,
} from './index';
import { MachinesTopologyMap } from './machines-topology-map';

const laptop: OrganizationMachineSummary = {
	machineId: 'machine-12345678',
	enrollmentId: 'enrollment-87654321',
	label: 'Field laptop',
	state: 'active',
	enrollmentGeneration: 3,
	presence: { kind: 'connected', connectedSinceMillis: 1 },
	createdAtMillis: 0,
	updatedAtMillis: 2,
	allowedWorkspaces: [
		{ workspaceId: 'w1', workspaceName: 'Design', state: 'active', updatedAtMillis: 2 },
		{ workspaceId: 'w2', workspaceName: 'Support', state: 'active', updatedAtMillis: 1 },
		{ workspaceId: 'w2', state: 'withdrawn', updatedAtMillis: 1 },
	],
};
const desktop: OrganizationMachineSummary = {
	...laptop,
	label: 'Office desktop',
	machineId: 'desk',
	enrollmentId: 'enr-desk',
	presence: { kind: 'offline', lastSeenAtMillis: null },
	allowedWorkspaces: [],
};
const retired: OrganizationMachineSummary = {
	...desktop,
	label: 'Old computer',
	enrollmentId: 'retired',
	state: 'revoked',
	presence: { kind: 'unknown' },
};
const machines = [laptop, desktop, retired];
const view = {
	kind: 'ready',
	machines,
	knownWorkspaces: [{ workspaceId: 'w3', workspaceName: 'Research' }],
} satisfies MachinesPanelProps['view'];
const manager = { kind: 'can_manage' } satisfies MachinesPanelProps['authority'];
const observer = {
	kind: 'read_only',
	reason: 'Observer',
} satisfies MachinesPanelProps['authority'];
const stepUp = {
	kind: 'step_up_required',
	reason: 'Verify your identity',
} satisfies MachinesPanelProps['authority'];
const busy = {
	kind: 'revoking',
	enrollmentId: laptop.enrollmentId,
} satisfies MachinesPanelProps['operation'];
const revoked = { ...laptop, state: 'revoked' } satisfies OrganizationMachineSummary;
const retryRevoke = {
	kind: 'failed',
	message: 'Interrupted',
	retryAction: { kind: 'revoke', enrollmentId: laptop.enrollmentId },
} satisfies MachinesPanelProps['operation'];

let root: Root | undefined;
function mount<Props extends object>(
	component: (props: Props) => ReactElement,
	props: Props,
): (next: Partial<Props>) => void {
	const container = document.createElement('div');
	container.className = 'mx-auto w-full max-w-5xl p-4';
	document.body.append(container);
	const mounted = createRoot(container);
	root = mounted;
	const render = (next: Partial<Props>): void =>
		flushSync((): void => mounted.render(createElement(component, { ...props, ...next })));
	render({});
	return render;
}
function panel(
	props: Partial<MachinesPanelProps> = {},
): (next: Partial<MachinesPanelProps>) => void {
	return mount<MachinesPanelProps>(MachinesPanel, {
		view,
		authority: manager,
		armDelayMs: 0,
		...props,
	});
}
function picker(
	props: Partial<MachineRevokePickerProps> = {},
): (next: Partial<MachineRevokePickerProps>) => void {
	return mount<MachineRevokePickerProps>(MachineRevokePicker, {
		machines,
		authority: manager,
		armDelayMs: 0,
		onRevoke: vi.fn(),
		...props,
	});
}
afterEach(async (): Promise<void> => {
	root?.unmount();
	root = undefined;
	document.body.replaceChildren();
	await page.viewport(1280, 800);
});
const button = (name: string): Locator => page.getByRole('button', { name, exact: true });
function row(machine: OrganizationMachineSummary = laptop): Locator {
	const element = document.querySelector(`[data-machine-row="${machine.enrollmentId}"]`);
	if (!element) throw new Error(`Missing machine row for ${machine.label}`);
	return page.elementLocator(element);
}
const dialog = (): Locator => page.getByRole('alertdialog');
const selectMachine = (): Locator => page.getByRole('radio', { name: /Field laptop/u });
function checkWidths(): void {
	for (const element of [
		document.documentElement,
		...document.querySelectorAll(
			'[data-slot="card"],li,button,[role="radiogroup"],[role="alertdialog"]',
		),
	]) {
		expect(element.scrollWidth, element.outerHTML.slice(0, 120)).toBeLessThanOrEqual(
			element.clientWidth,
		);
	}
	expect(document.querySelector('a[href]:not([href^="https://"])')).toBeNull();
}

const longMachine: OrganizationMachineSummary = {
	...laptop,
	label: 'Workstation'.repeat(9),
	allowedWorkspaces: [
		...laptop.allowedWorkspaces,
		{
			workspaceId: 'long',
			workspaceName: 'Engineering'.repeat(8),
			state: 'active',
			updatedAtMillis: 2,
		},
	],
};
function checkChipHitboxes(): void {
	const chips = Array.from(
		row(longMachine).element().querySelectorAll('[data-slot="toggle-chip"]'),
	);
	expect(chips.length).toBeGreaterThanOrEqual(3);
	const boxes = chips.map((chip: Element): DOMRect => {
		expect(chip.classList).toContain('sb-phone-hitbox');
		const hitbox = getComputedStyle(chip, '::after');
		expect(hitbox.minWidth).toBe('44px');
		expect(hitbox.minHeight).toBe('44px');
		const rect = chip.getBoundingClientRect();
		const hitWidth = Math.max(44, rect.width);
		const hitHeight = Math.max(44, rect.height);
		return new DOMRect(
			rect.left + (rect.width - hitWidth) / 2,
			rect.top + (rect.height - hitHeight) / 2,
			hitWidth,
			hitHeight,
		);
	});
	expect(new Set(boxes.map((box: DOMRect): number => box.top)).size).toBeGreaterThan(1);
	for (const [index, first] of boxes.entries()) {
		for (const second of boxes.slice(index + 1)) {
			expect(
				first.right <= second.left ||
					second.right <= first.left ||
					first.bottom <= second.top ||
					second.bottom <= first.top,
			).toBe(true);
		}
	}
}

it('keeps 44px chip targets separate in a forced phone frame on desktop', async (): Promise<void> => {
	await page.viewport(1280, 800);
	mount(
		(props: MachinesPanelProps): ReactElement =>
			createElement(
				'div',
				{ 'data-sb-phone': 'true', className: 'sb-phone-frame' },
				createElement(MachinesPanel, props),
			),
		{
			view: { ...view, machines: [longMachine] },
			authority: manager,
			onToggleWorkspaceAllowance: vi.fn(),
		},
	);
	await expect.element(page.getByText(longMachine.label)).toBeVisible();
	checkChipHitboxes();
});

const sizes = [
	{ width: 1280, height: 800 },
	{ width: 390, height: 844 },
];

it.each(sizes)(
	'fits long machine and workspace names at $width px',
	async ({ width, height }): Promise<void> => {
		await page.viewport(width, height);
		panel({
			view: { ...view, machines: [longMachine, retired] },
			stateFilter: 'all',
			onRefresh: vi.fn(),
			onEnrollMachine: vi.fn(),
			onToggleWorkspaceAllowance: vi.fn(),
			onRevoke: vi.fn(),
			onCopyId: vi.fn(),
		});
		await expect.element(page.getByText(longMachine.label)).toBeVisible();
		if (width === 390) {
			checkChipHitboxes();
			const title = row(longMachine).getByRole('heading', { name: longMachine.label }).element();
			const icon = title.previousElementSibling;
			if (!(icon instanceof SVGSVGElement)) throw new Error('Missing machine icon');
			const lineHeight = Number.parseFloat(getComputedStyle(title).lineHeight);
			const titleBox = title.getBoundingClientRect();
			const iconBox = icon.getBoundingClientRect();
			expect(titleBox.height).toBeGreaterThan(lineHeight);
			expect(iconBox.top).toBeGreaterThanOrEqual(titleBox.top);
			expect(iconBox.bottom).toBeLessThanOrEqual(titleBox.top + lineHeight);
		}
		await expect.element(page.getByText('Status unknown')).toBeVisible();
		for (const machine of [longMachine, retired]) {
			const badges = row(machine).element().querySelector('[data-machine-badges]');
			if (!badges) throw new Error('Missing machine badges');
			expect(badges.scrollWidth).toBeLessThanOrEqual(badges.clientWidth);
			const labels = badges.querySelectorAll('[data-slot="badge"]');
			expect(labels).toHaveLength(2);
			expect(labels.item(1).textContent).toBe(machine === retired ? 'Revoked' : 'Active');
			expect(labels.item(1).classList).toContain(
				machine === retired ? 'text-muted-foreground' : 'text-positive',
			);
		}
		await expect.element(page.getByText('Enrollment gen 3').first()).toBeVisible();
		await expect
			.element(row(retired).getByRole('button', { name: 'Revoke', exact: true }))
			.not.toBeInTheDocument();
		checkWidths();
	},
);

it.each(sizes)(
	'keeps the picker and its confirmation within $width px',
	async ({ width, height }): Promise<void> => {
		await page.viewport(width, height);
		picker({ machines: [longMachine] });
		await userEvent.click(page.getByRole('radio'));
		checkWidths();
		await armPicker();
		await expect.element(dialog()).toBeVisible();
		checkWidths();
	},
);

it('filters the loaded page, clears empty results and copies full IDs from compact labels', async (): Promise<void> => {
	const onCopyId = vi.fn();
	panel({ onCopyId });
	await expect
		.element(page.getByRole('tab', { name: 'Active (2)' }))
		.toHaveAttribute('aria-selected', 'true');
	await expect.element(page.getByText('…12345678')).toBeVisible();
	await userEvent.click(row().getByRole('button', { name: 'Copy machine ID' }));
	await userEvent.click(row().getByRole('button', { name: 'Copy enrollment ID' }));
	expect(onCopyId.mock.calls).toEqual([[laptop.machineId], [laptop.enrollmentId]]);
	await userEvent.click(page.getByRole('tab', { name: 'Revoked (1)' }));
	await expect.element(page.getByText(retired.label)).toBeVisible();
	await expect.element(page.getByText(laptop.label)).not.toBeInTheDocument();
	await userEvent.click(page.getByRole('tab', { name: 'All (3)' }));
	const search = page.getByLabelText('Search machines');
	const checkSearch = async (query: string): Promise<void> => {
		await userEvent.fill(search, query);
		await expect.element(row()).toBeVisible();
		expect(document.querySelectorAll('li')).toHaveLength(1);
	};
	await checkSearch('LAPTOP');
	await checkSearch('design');
	await checkSearch('87654321');
	await userEvent.click(button('Clear search'));
	expect(document.querySelectorAll('li')).toHaveLength(3);
	await userEvent.fill(search, 'missing');
	await expect.element(page.getByText('No machines match your filter.')).toBeVisible();
	await userEvent.click(button('Clear filters'));
	await expect.element(search).toHaveValue('');
	expect(document.querySelectorAll('li')).toHaveLength(3);
});

it('leaves controlled filters with the host and requests the next page once', async (): Promise<void> => {
	const onLoadMore = vi.fn(),
		onSearchQueryChange = vi.fn(),
		onStateFilterChange = vi.fn();
	const render = panel({
		view: { ...view, hasMore: true },
		stateFilter: 'active',
		searchQuery: 'Field',
		onSearchQueryChange,
		onStateFilterChange,
		onLoadMore,
		pageTitleFromHost: true,
	});
	await expect.element(page.getByRole('heading', { name: 'Machines' })).not.toBeInTheDocument();
	await userEvent.click(page.getByRole('tab', { name: 'Revoked (1)' }));
	expect(onStateFilterChange).toHaveBeenCalledExactlyOnceWith('revoked');
	await userEvent.click(button('Clear search'));
	expect(onSearchQueryChange).toHaveBeenCalledExactlyOnceWith('');
	await expect.element(row()).toBeVisible();
	await userEvent.click(button('Load more'));
	expect(onLoadMore).toHaveBeenCalledOnce();
	render({ view: { ...view, hasMore: true, loadingMore: true } });
	await expect.element(button('Loading…')).toBeDisabled();
	await expect.element(button('Loading…').getByRole('status')).toBeVisible();
});

function renderTopologyMap(context: MachinesTopologyRenderContext): ReactElement {
	return createElement(MachinesTopologyMap, { organizationName: 'Example Org', ...context });
}

it('shows view tabs only for a ready inventory with a map renderer and respects controlled mode', async (): Promise<void> => {
	const onViewModeChange = vi.fn();
	const render = panel({ viewMode: 'list', onViewModeChange });
	const tabs = page.getByRole('tablist', { name: 'Machines view' });
	await expect.element(tabs).not.toBeInTheDocument();
	render({ view: { kind: 'loading' }, renderTopologyMap });
	await expect.element(tabs).not.toBeInTheDocument();
	render({ view: { kind: 'unavailable', message: 'Unavailable' }, renderTopologyMap });
	await expect.element(tabs).not.toBeInTheDocument();
	render({ view: { ...view, machines: [] }, renderTopologyMap });
	await expect.element(tabs).not.toBeInTheDocument();
	render({ renderTopologyMap });
	await userEvent.click(tabs.getByRole('tab', { name: 'Map' }));
	expect(onViewModeChange).toHaveBeenCalledExactlyOnceWith('map');
	await expect
		.element(tabs.getByRole('tab', { name: 'List' }))
		.toHaveAttribute('aria-selected', 'true');
	await expect.element(page.getByRole('list', { name: 'Machines' })).toBeVisible();
});

it('uses hosted controls on desktop, keeps phone view tabs and retries failed reads', async () => {
	const onRefresh = vi.fn();
	const render = panel({ controlsFromHost: true, renderTopologyMap, onRefresh });
	await page.viewport(1280, 800);
	const tabs = page.getByRole('tablist', { name: 'Machines view' });
	await expect.element(tabs).not.toBeInTheDocument();
	const hiddenTabs = document.querySelector<HTMLElement>('[aria-label="Machines view"]');
	if (!hiddenTabs) throw new Error('Expected mounted Machines view tablist');
	const wrapper = hiddenTabs.closest('[data-slot="tabs"]')?.parentElement;
	if (!wrapper) throw new Error('Expected a responsive wrapper around the Machines tabs');
	expect(getComputedStyle(wrapper).display).toBe('none');
	await expect.element(page.getByRole('button', { name: 'Refresh' })).not.toBeInTheDocument();
	await page.viewport(390, 844);
	await expect.element(tabs).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Refresh' })).not.toBeInTheDocument();
	render({ view: { kind: 'unavailable', message: 'Offline' } });
	await userEvent.click(page.getByRole('button', { name: 'Retry' }));
	expect(onRefresh).toHaveBeenCalledOnce();
});

it('shows the direct map empty state without mounting a canvas', async (): Promise<void> => {
	mount(MachinesTopologyMap, { organizationName: 'Example Org', machines: [] });
	await expect.element(page.getByText('No machines to map.')).toBeVisible();
	expect(document.querySelector('[data-sb-topology-canvas]')).toBeNull();
});

it.each(sizes)(
	'selects real graph nodes and manages the selected enrollment at $width px',
	async ({ width, height }): Promise<void> => {
		await page.viewport(width, height);
		const onRevoke = vi.fn(),
			onCopyId = vi.fn(),
			onToggleWorkspaceAllowance = vi.fn(),
			onLoadMore = vi.fn();
		const renderMap = vi.fn(renderTopologyMap);
		const render = panel({
			view: { ...view, hasMore: true },
			renderTopologyMap: renderMap,
			onRevoke,
			onCopyId,
			onToggleWorkspaceAllowance,
			onLoadMore,
		});
		const tabs = page.getByRole('tablist', { name: 'Machines view' });
		await userEvent.click(tabs.getByRole('tab', { name: 'Map' }));
		const inspector = page.getByRole('list', { name: 'Selected machine' });
		await expect.element(inspector).toHaveTextContent(laptop.label);
		const canvas = document.querySelector('[data-sb-topology-canvas]');
		if (!canvas) throw new Error('Missing topology canvas');
		const graph = page.getByRole('region', { name: 'Machines topology map' });
		await expect.element(graph.getByText(desktop.label, { exact: true })).toBeVisible();
		await expect.element(graph.getByText('Research', { exact: true })).not.toBeInTheDocument();
		expect(canvas.getBoundingClientRect().height).toBeGreaterThan(0);
		checkWidths();
		await userEvent.click(graph.getByText(desktop.label, { exact: true }));
		await expect.element(inspector).toHaveTextContent(desktop.label);
		await userEvent.click(inspector.getByRole('button', { name: 'Copy enrollment ID' }));
		expect(onCopyId).toHaveBeenCalledExactlyOnceWith(desktop.enrollmentId);
		const filtered = renderMap.mock.lastCall?.[0].machines;
		render({ operation: { kind: 'succeeded', summary: 'Access updated' } });
		expect(renderMap.mock.lastCall?.[0].machines).toBe(filtered);
		await expect.element(inspector).toHaveTextContent(desktop.label);
		await userEvent.click(button('Load more'));
		expect(onLoadMore).toHaveBeenCalledOnce();
		await userEvent.click(page.getByRole('tab', { name: 'All (3)' }));
		await expect.element(graph.getByText('Research', { exact: true })).toBeVisible();
		const search = page.getByLabelText('Search machines');
		await userEvent.fill(search, 'Field');
		await expect.element(graph.getByText('Research', { exact: true })).not.toBeInTheDocument();
		await expect.element(graph.getByText(desktop.label, { exact: true })).not.toBeInTheDocument();
		await expect.element(inspector).toHaveTextContent(laptop.label);
		await userEvent.click(inspector.getByRole('button', { name: 'Design', exact: true }));
		await userEvent.click(inspector.getByRole('button', { name: 'Support', exact: true }));
		expect(onToggleWorkspaceAllowance.mock.calls).toEqual([
			[{ enrollmentId: laptop.enrollmentId, workspaceId: 'w1', nextState: 'withdrawn' }],
			[{ enrollmentId: laptop.enrollmentId, workspaceId: 'w2', nextState: 'active' }],
		]);
		await openPanelDialog('Revoke');
		await userEvent.click(button('Revoke machine'));
		expect(onRevoke).toHaveBeenCalledExactlyOnceWith(laptop.enrollmentId);
		await userEvent.fill(search, 'missing');
		await expect.element(page.getByText('No machines match your filter.')).toBeVisible();
		expect(renderMap.mock.calls.every(([context]) => context.machines.length > 0)).toBe(true);
		await expect.element(inspector).not.toBeInTheDocument();
		await expect.element(button('Load more')).toBeVisible();
		await userEvent.click(button('Clear filters'));
		await expect.element(inspector).toHaveTextContent(desktop.label);
		await userEvent.click(tabs.getByRole('tab', { name: 'List' }));
		await expect
			.element(page.getByRole('list', { name: 'Machines' }))
			.toHaveTextContent(retired.label);
		expect(document.querySelector('[data-sb-topology-canvas]')).toBeNull();
	},
);

async function armPicker(): Promise<void> {
	await userEvent.click(button('Revoke selected machine'));
	await expect.element(dialog()).not.toBeInTheDocument();
	await userEvent.click(button('Confirm revoke'));
}
async function checkDialog(): Promise<void> {
	await expect.element(dialog()).toHaveAccessibleName('Revoke Field laptop?');
	await expect.element(dialog()).toHaveTextContent(laptop.enrollmentId);
	await expect.element(dialog()).toHaveTextContent('Design');
	await expect.element(dialog()).not.toHaveTextContent('Support');
}

async function openPanelDialog(label: string): Promise<void> {
	await userEvent.click(row().getByRole('button', { name: label }));
	await expect.element(dialog()).not.toBeInTheDocument();
	await userEvent.click(button('Confirm revoke'));
	await checkDialog();
}

it('requires arming and final consent, with no effect on cancel', async (): Promise<void> => {
	const onRevoke = vi.fn();
	const render = panel({ onRevoke });
	await openPanelDialog('Revoke');
	await userEvent.click(button('Cancel'));
	await expect.element(dialog()).not.toBeInTheDocument();
	await openPanelDialog('Revoke');
	expect(onRevoke).not.toHaveBeenCalled();
	await userEvent.click(button('Revoke machine'));
	expect(onRevoke).toHaveBeenCalledExactlyOnceWith(laptop.enrollmentId);
	render({ operation: busy });
	await expect.element(button('Revoking…')).toBeDisabled();
	await expect.element(button('Revoke')).toBeDisabled();
});

it('withdraws confirmation permanently when the enrollment becomes revoked', async (): Promise<void> => {
	const onRevoke = vi.fn();
	const render = panel({ onRevoke });
	await openPanelDialog('Revoke');
	render({ view: { ...view, machines: [revoked] } });
	await expect.element(dialog()).not.toBeInTheDocument();
	render({ view });
	await expect.element(dialog()).not.toBeInTheDocument();
	expect(onRevoke).not.toHaveBeenCalled();
});

it('guards retry with both confirmation steps and withdraws it when the target disappears', async (): Promise<void> => {
	const onRevoke = vi.fn();
	const render = panel({ onRevoke, operation: retryRevoke });
	await userEvent.click(button('Retry'));
	await expect.element(dialog()).not.toBeInTheDocument();
	await userEvent.click(button('Confirm revoke'));
	await checkDialog();
	render({ view: { ...view, machines: [desktop] } });
	await expect.element(dialog()).not.toBeInTheDocument();
	await expect.element(button('Retry')).not.toBeInTheDocument();
	expect(onRevoke).not.toHaveBeenCalled();
});

it('changes exactly one workspace, locks every mutation while pending and retries only current targets', async (): Promise<void> => {
	const onToggleWorkspaceAllowance = vi.fn();
	const render = panel({ onToggleWorkspaceAllowance, onRevoke: vi.fn() });
	const toggle = (name: string): Locator => row().getByRole('button', { name, exact: true });
	await expect.element(toggle('Design')).toHaveAttribute('aria-pressed', 'true');
	await expect.element(toggle('Support')).toHaveAttribute('aria-pressed', 'false');
	await userEvent.click(toggle('Design'));
	await userEvent.click(toggle('Research'));
	const remove = {
		enrollmentId: laptop.enrollmentId,
		workspaceId: 'w1',
		nextState: 'withdrawn',
	} satisfies MachineAllowanceChange;
	const grant = {
		...remove,
		workspaceId: 'w3',
		nextState: 'active',
	} satisfies MachineAllowanceChange;
	expect(onToggleWorkspaceAllowance.mock.calls).toEqual([[remove], [grant]]);
	render({ operation: { kind: 'updating_allowance', ...grant } });
	await expect.element(toggle('Research').getByRole('status')).toBeVisible();
	expect(document.querySelectorAll('[aria-pressed]:enabled')).toHaveLength(0);
	await expect.element(row().getByRole('button', { name: 'Revoke' })).toBeDisabled();
	const operation = {
		kind: 'failed',
		message: 'Try again',
		retryAction: { kind: 'allowance', ...grant },
	} satisfies MachinesPanelProps['operation'];
	render({ operation });
	await userEvent.click(button('Retry'));
	expect(onToggleWorkspaceAllowance.mock.calls).toEqual([[remove], [grant], [grant]]);
	render({ operation, view: { ...view, knownWorkspaces: [] } });
	await expect.element(button('Retry')).not.toBeInTheDocument();
	render({ operation, authority: observer });
	await expect.element(button('Retry')).not.toBeInTheDocument();
});

it('distinguishes loading, failure, empty list, read-only access and passkey verification', async (): Promise<void> => {
	const onRefresh = vi.fn(),
		onRequestStepUp = vi.fn(),
		onEnrollMachine = vi.fn();
	const render = panel({
		view: { kind: 'loading' },
		onRefresh,
		onRequestStepUp,
		onEnrollMachine,
		onToggleWorkspaceAllowance: vi.fn(),
		onRevoke: vi.fn(),
	});
	await expect.element(page.getByRole('status', { name: 'Loading machines' })).toBeVisible();
	render({ view: { kind: 'unavailable', message: 'List unavailable' } });
	await userEvent.click(button('Retry'));
	expect(onRefresh).toHaveBeenCalledOnce();
	render({ view: { ...view, machines: [] } });
	await expect.element(page.getByText('No machines enrolled yet.')).toBeVisible();
	await userEvent.click(button('Enroll machine').last());
	expect(onEnrollMachine).toHaveBeenCalledOnce();
	render({ view, authority: observer, operation: retryRevoke });
	await expect.element(page.getByText('Read-only access')).toBeVisible();
	await expect.element(button('Retry')).not.toBeInTheDocument();
	await expect.element(row().getByRole('button', { name: 'Revoke' })).toBeDisabled();
	expect(document.querySelectorAll('[aria-pressed]:enabled')).toHaveLength(0);
	render({ view, authority: stepUp, stepUpSlot: createElement('p', null, 'Passkey prompt') });
	await expect.element(page.getByText('Passkey prompt')).toBeVisible();
	await expect.element(row().getByRole('button', { name: 'Design' })).toBeDisabled();
	await userEvent.click(button('Verify with passkey'));
	expect(onRequestStepUp).toHaveBeenCalledOnce();
	render({ view, operation: { kind: 'succeeded', summary: 'Updated access' } });
	await expect.element(page.getByRole('status')).toHaveTextContent('Updated access');
});

it('selects only active machines by name and confirms the exact enrollment', async (): Promise<void> => {
	const onRevoke = vi.fn();
	picker({ onRevoke });
	await expect.element(page.getByText(retired.label)).not.toBeInTheDocument();
	await expect.element(button('Enter enrollment ID manually')).not.toBeInTheDocument();
	await expect.element(button('Revoke selected machine')).toBeDisabled();
	await userEvent.fill(page.getByLabelText('Search active machines'), 'design');
	await expect.element(page.getByText(desktop.label)).not.toBeInTheDocument();
	await userEvent.click(selectMachine());
	await expect.element(selectMachine()).toHaveAttribute('aria-checked', 'true');
	await armPicker();
	await checkDialog();
	expect(onRevoke).not.toHaveBeenCalled();
	await userEvent.click(button('Revoke machine'));
	expect(onRevoke).toHaveBeenCalledExactlyOnceWith(laptop.enrollmentId);
});

it.each([
	{ authority: observer },
	{ authority: stepUp },
	{ operation: busy },
	{ machines: [revoked] },
	{ machines: [] },
])(
	'withdraws picker consent on a stale selection or loss of authority %#',
	async (update): Promise<void> => {
		const onRevoke = vi.fn();
		const render = picker({ onRevoke });
		await userEvent.click(selectMachine());
		await armPicker();
		await checkDialog();
		render(update);
		await expect.element(dialog()).not.toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: /Revoke selected machine|Revoking…/u }))
			.toBeDisabled();
		render({});
		await expect.element(dialog()).not.toBeInTheDocument();
		expect(onRevoke).not.toHaveBeenCalled();
	},
);

it('retries an unavailable picker and refuses a list containing only revoked machines', async (): Promise<void> => {
	const onRetryLoad = vi.fn();
	const render = picker({ loading: true, onRetryLoad });
	await expect.element(page.getByRole('status', { name: 'Loading machines' })).toBeVisible();
	render({ loading: false, unavailableMessage: 'List unavailable' });
	await userEvent.click(button('Retry'));
	expect(onRetryLoad).toHaveBeenCalledOnce();
	render({ loading: false, machines: [retired] });
	await expect.element(page.getByText('No active machines to revoke.')).toBeVisible();
	await expect.element(page.getByRole('radio')).not.toBeInTheDocument();
});

it('validates manual IDs, rejects known revoked machines and requires explicit consent', async (): Promise<void> => {
	const onRevoke = vi.fn();
	const render = picker({
		onRevoke,
		allowManualEnrollmentId: true,
		validateManualId: (id: string): boolean => id.length > 3,
	});
	const input = page.getByLabelText('Enrollment ID');
	await expect.element(input).not.toBeInTheDocument();
	await userEvent.click(button('Enter enrollment ID manually'));
	await userEvent.fill(input, 'bad');
	await expect.element(button('Revoke selected machine')).toBeDisabled();
	await userEvent.fill(input, retired.enrollmentId);
	await expect.element(button('Revoke selected machine')).toBeDisabled();
	const reason = page.getByRole('status').filter({ hasText: 'This machine is already revoked.' });
	await expect.element(reason).toBeVisible();
	await userEvent.fill(input, '  external  ');
	await expect.element(reason).not.toBeInTheDocument();
	await expect.element(button('Revoke selected machine')).toBeEnabled();
	render({ manualInvalid: true });
	await expect.element(button('Revoke selected machine')).toBeDisabled();
	render({ manualInvalid: false });
	await armPicker();
	await expect.element(dialog()).toHaveTextContent('external');
	expect(onRevoke).not.toHaveBeenCalled();
	await userEvent.click(button('Revoke machine'));
	expect(onRevoke).toHaveBeenCalledExactlyOnceWith('external');
});
