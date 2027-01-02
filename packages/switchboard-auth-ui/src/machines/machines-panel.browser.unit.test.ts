import '@agent-collaboration/switchboard-ui/topology.css';
import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { cdp, page, userEvent, type Locator } from 'vitest/browser';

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
function checkWorkspaceHitboxes(): void {
	const actions = Array.from(
		row(longMachine).element().querySelectorAll('[data-machine-workspace-row] button'),
	);
	expect(actions.length).toBeGreaterThanOrEqual(3);
	const boxes = actions.map((action: Element): DOMRect => {
		expect(action.classList).toContain('sb-phone-hitbox');
		const hitbox = getComputedStyle(action, '::after');
		expect(hitbox.minWidth).toBe('44px');
		expect(hitbox.minHeight).toBe('44px');
		const rect = action.getBoundingClientRect();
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

it('keeps 44px action targets separate in a forced phone frame on desktop', async (): Promise<void> => {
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
	checkWorkspaceHitboxes();
});

const sizes = [
	{ width: 1440, height: 900 },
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
			checkWorkspaceHitboxes();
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
			expect(labels.item(1).getAttribute('data-sb-chip-family')).toBe('status');
			expect(labels.item(1).classList).toContain(
				machine === retired ? 'text-destructive' : 'text-positive',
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

it('renders each machine as a separated card with workspace access above metadata and keeps workspace names on one line at 440px', async (): Promise<void> => {
	await page.viewport(440, 956);
	const studio: OrganizationMachineSummary = {
		...laptop,
		label: 'Studio Mac',
		enrollmentId: 'enr-studio-card',
		allowedWorkspaces: [
			{
				workspaceId: 'ws-release-ops',
				workspaceName: 'Release Operations',
				state: 'active',
				updatedAtMillis: 2,
			},
			{
				workspaceId: 'ws-sb',
				workspaceName: 'Switchboard',
				state: 'withdrawn',
				updatedAtMillis: 1,
			},
		],
	};
	panel({
		view: { kind: 'ready', machines: [studio, desktop], knownWorkspaces: [] },
		onToggleWorkspaceAllowance: vi.fn(),
		onRevoke: vi.fn(),
		onCopyId: vi.fn(),
	});

	const list = page.getByRole('list', { name: 'Machines' }).element();
	expect(list.closest('[data-slot="card"]')).toBeNull();
	const studioCard = row(studio).element();
	const desktopCard = row(desktop).element();
	expect(Number.parseFloat(getComputedStyle(studioCard).borderTopWidth)).toBeGreaterThan(0);
	expect(Number.parseFloat(getComputedStyle(desktopCard).borderTopWidth)).toBeGreaterThan(0);
	expect(Number.parseFloat(getComputedStyle(studioCard).borderTopLeftRadius)).toBeGreaterThan(0);
	expect(desktopCard.getBoundingClientRect().top).toBeGreaterThan(
		studioCard.getBoundingClientRect().bottom,
	);

	// Workspace access sits above the enrollment metadata footer.
	const workspaceSection = studioCard.querySelector('[data-machine-workspace-access]');
	const metadataFooter = studioCard.querySelector('[data-machine-metadata]');
	if (!workspaceSection || !metadataFooter)
		throw new Error('Missing workspace access or metadata footer');
	expect(workspaceSection.getBoundingClientRect().bottom).toBeLessThanOrEqual(
		metadataFooter.getBoundingClientRect().top + 1,
	);

	// Workspace name "Release Operations" stays on one single line at 440px phone width.
	const wsRow = row(studio).getByRole('listitem', { name: 'Release Operations', exact: true });
	const wsLabel = wsRow.getByText('Release Operations', { exact: true }).element();
	const range = document.createRange();
	range.selectNodeContents(wsLabel);
	expect(range.getClientRects()).toHaveLength(1);
	await expect.element(wsRow).toHaveTextContent('Granted');
	await expect
		.element(row(studio).getByRole('listitem', { name: 'Switchboard', exact: true }))
		.toHaveTextContent('No access');
	checkWidths();
});

it('filters the loaded page by state and copies full IDs from compact labels', async (): Promise<void> => {
	const onCopyId = vi.fn();
	panel({ onCopyId });
	await expect
		.element(page.getByRole('tab', { name: 'Active (2)' }))
		.toHaveAttribute('aria-selected', 'true');
	for (const [name, count] of [
		['Active (2)', '2'],
		['Revoked (1)', '1'],
		['All (3)', '3'],
	] as const) {
		const tab = page.getByRole('tab', { name, exact: true }).element();
		expect(tab.textContent).toBe(name);
		const digits = tab.querySelector('.tabular-nums');
		expect(digits?.textContent).toBe(count);
		expect(digits?.closest('.font-mono')).toBeNull();
	}
	await expect.element(page.getByText('…12345678')).toBeVisible();
	await userEvent.click(row().getByRole('button', { name: 'Copy machine ID' }));
	await userEvent.click(row().getByRole('button', { name: 'Copy enrollment ID' }));
	expect(onCopyId.mock.calls).toEqual([[laptop.machineId], [laptop.enrollmentId]]);
	await userEvent.click(page.getByRole('tab', { name: 'Revoked (1)' }));
	await expect.element(page.getByText(retired.label)).toBeVisible();
	await expect.element(page.getByText(laptop.label)).not.toBeInTheDocument();
	await userEvent.click(page.getByRole('tab', { name: 'All (3)' }));
	expect(document.querySelectorAll('li')).toHaveLength(3);
	// `⌘K` searches machines, so the page repeats neither a search box nor a subtitle.
	expect(page.getByRole('searchbox').elements()).toHaveLength(0);
	expect(document.body.textContent).not.toContain('Manage enrolled machines');
});

it('leaves controlled filters with the host and requests the next page once', async (): Promise<void> => {
	const onLoadMore = vi.fn(),
		onClearFocus = vi.fn(),
		onStateFilterChange = vi.fn();
	const render = panel({
		view: { ...view, hasMore: true },
		stateFilter: 'active',
		focusedEnrollmentId: laptop.enrollmentId,
		onClearFocus,
		onStateFilterChange,
		onLoadMore,
		pageTitleFromHost: true,
	});
	await expect.element(page.getByRole('heading', { name: 'Machines' })).not.toBeInTheDocument();
	// One machine under its action: clearing it, or choosing another state, is the host's to apply.
	await expect.element(row()).toBeVisible();
	expect(document.querySelectorAll('li')).toHaveLength(1);
	await expect.element(page.getByText(`Filtered: ${laptop.label}`)).toBeVisible();
	await userEvent.click(button(`Clear filter: ${laptop.label}`));
	expect(onClearFocus).toHaveBeenCalledOnce();
	await userEvent.click(page.getByRole('tab', { name: 'Revoked (1)' }));
	expect(onStateFilterChange).toHaveBeenCalledExactlyOnceWith('revoked');
	expect(onClearFocus).toHaveBeenCalledTimes(2);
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

it.each([
	{ width: 1280, height: 800 },
	{ width: 390, height: 844 },
])(
	'leaves the title, view switch and Refresh to the host at $width px, and retries failed reads',
	async ({ width, height }) => {
		await page.viewport(width, height);
		const onRefresh = vi.fn();
		const render = panel({
			controlsFromHost: true,
			pageTitleFromHost: true,
			renderTopologyMap,
			onRefresh,
		});
		// No hidden copy either: the phone top bar holds the one switch.
		expect(document.querySelector('[aria-label="Machines view"]')).toBeNull();
		await expect.element(page.getByRole('button', { name: 'Refresh' })).not.toBeInTheDocument();
		render({ view: { kind: 'unavailable', message: 'Offline' } });
		await userEvent.click(page.getByRole('button', { name: 'Retry' }));
		expect(onRefresh).toHaveBeenCalledOnce();
	},
);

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
		// Selected machine sits inside its bordered outer Card without double-bordering the row itself.
		const outerCard = inspector.element().closest('[data-slot="card"]');
		if (!outerCard) throw new Error('Missing outer Card for Selected machine');
		expect(Number.parseFloat(getComputedStyle(outerCard).borderTopWidth)).toBeGreaterThan(0);
		expect(Number.parseFloat(getComputedStyle(row(laptop).element()).borderTopWidth)).toBe(0);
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
		const connectedMapBadge = graph.getByText('Connected', { exact: true }).element();
		expect(connectedMapBadge.getAttribute('data-sb-chip-family')).toBe('status');
		expect(connectedMapBadge.classList).toContain('text-positive');
		const revokedMapBadge = graph.getByText('Revoked', { exact: true }).element();
		expect(revokedMapBadge.getAttribute('data-sb-chip-family')).toBe('status');
		expect(revokedMapBadge.classList).toContain('text-destructive');
		expect(revokedMapBadge.querySelector('[aria-hidden="true"]')).toBeNull();
		render({ focusedEnrollmentId: laptop.enrollmentId, onClearFocus: vi.fn() });
		await expect.element(graph.getByText('Research', { exact: true })).not.toBeInTheDocument();
		await expect.element(graph.getByText(desktop.label, { exact: true })).not.toBeInTheDocument();
		await expect.element(inspector).toHaveTextContent(laptop.label);
		for (const [name, label, confirmation] of [
			['Design', 'Withdraw access', 'Confirm withdraw'],
			['Support', 'Grant access', 'Confirm grant'],
		] as const) {
			const workspace = inspector.getByRole('listitem', { name, exact: true });
			await userEvent.click(workspace.getByRole('button', { name: label }));
			await userEvent.click(workspace.getByRole('button', { name: confirmation }));
		}
		expect(onToggleWorkspaceAllowance.mock.calls).toEqual([
			[{ enrollmentId: laptop.enrollmentId, workspaceId: 'w1', nextState: 'withdrawn' }],
			[{ enrollmentId: laptop.enrollmentId, workspaceId: 'w2', nextState: 'active' }],
		]);
		await openPanelDialog('Revoke');
		await userEvent.click(button('Revoke machine'));
		expect(onRevoke).toHaveBeenCalledExactlyOnceWith(laptop.enrollmentId);
		expect(renderMap.mock.calls.every(([context]) => context.machines.length > 0)).toBe(true);
		await expect.element(button('Load more')).toBeVisible();
		render({ focusedEnrollmentId: null });
		await expect.element(inspector).toHaveTextContent(desktop.label);
		await userEvent.click(tabs.getByRole('tab', { name: 'List' }));
		await expect
			.element(page.getByRole('list', { name: 'Machines' }))
			.toHaveTextContent(retired.label);
		expect(document.querySelector('[data-sb-topology-canvas]')).toBeNull();
	},
);

it('refits readable topology nodes into the canvas when resized from 1280px desktop to 390px phone without remounting', async (): Promise<void> => {
	await page.viewport(1280, 800);
	const studio: OrganizationMachineSummary = {
		...desktop,
		machineId: 'studio',
		enrollmentId: 'enr-studio',
		label: 'Studio',
	};
	panel({
		view: { kind: 'ready', machines: [desktop, studio], knownWorkspaces: [] },
		renderTopologyMap,
		onRevoke: vi.fn(),
		onToggleWorkspaceAllowance: vi.fn(),
	});
	const tabs = page.getByRole('tablist', { name: 'Machines view' });
	await userEvent.click(tabs.getByRole('tab', { name: 'Map' }));
	const graph = page.getByRole('region', { name: 'Machines topology map' });
	await expect.element(graph.getByText(desktop.label, { exact: true })).toBeVisible();

	function countReadableNodesInCanvas(): number {
		const canvas = document.querySelector('[data-sb-topology-canvas]');
		if (canvas === null) return 0;
		const canvasRect = canvas.getBoundingClientRect();
		let readable = 0;
		for (const node of canvas.querySelectorAll('.react-flow__node')) {
			const rect = node.getBoundingClientRect();
			const width = Math.min(rect.right, canvasRect.right) - Math.max(rect.left, canvasRect.left);
			const height = Math.min(rect.bottom, canvasRect.bottom) - Math.max(rect.top, canvasRect.top);
			if (width >= 100 && height >= 40) readable += 1;
		}
		return readable;
	}

	await expect.poll(countReadableNodesInCanvas).toBeGreaterThanOrEqual(2);
	await page.viewport(390, 844);
	await expect.poll(countReadableNodesInCanvas).toBeGreaterThanOrEqual(2);
});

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
	const workspace = (name: string): Locator => row().getByRole('listitem', { name, exact: true });
	const action = (name: string, label: string): Locator =>
		workspace(name).getByRole('button', { name: label, exact: true });
	await expect.element(workspace('Design')).toHaveTextContent('Granted');
	await expect.element(workspace('Support')).toHaveTextContent('No access');
	const withdraw = action('Design', 'Withdraw access');
	await userEvent.click(withdraw);
	await userEvent.keyboard('{Escape}');
	await userEvent.click(withdraw);
	await userEvent.keyboard('{Tab}');
	await userEvent.click(withdraw);
	await userEvent.click(action('Research', 'Grant access'));
	await expect.element(withdraw).toBeVisible();
	expect(onToggleWorkspaceAllowance).not.toHaveBeenCalled();
	await userEvent.click(withdraw);
	await userEvent.click(action('Design', 'Confirm withdraw'));
	await userEvent.click(action('Research', 'Grant access'));
	expect(onToggleWorkspaceAllowance).toHaveBeenCalledOnce();
	await userEvent.click(action('Research', 'Confirm grant'));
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
	await expect.element(workspace('Research').getByText('Granting…')).toBeVisible();
	expect(document.querySelectorAll('[data-machine-workspace-row] button:enabled')).toHaveLength(0);
	await expect.element(row().getByRole('button', { name: 'Revoke' })).toBeDisabled();
	const operation = {
		kind: 'failed',
		message: 'Try again',
		retryAction: { kind: 'allowance', ...grant },
	} satisfies MachinesPanelProps['operation'];
	render({ operation });
	await userEvent.click(button('Retry'));
	expect(onToggleWorkspaceAllowance).toHaveBeenCalledTimes(2);
	await userEvent.click(button('Confirm grant'));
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
	expect(document.querySelectorAll('[data-machine-workspace-row] button:enabled')).toHaveLength(0);
	render({ view, authority: stepUp, stepUpSlot: createElement('p', null, 'Passkey prompt') });
	await expect.element(page.getByText('Passkey prompt')).toBeVisible();
	await expect.element(row().getByRole('button', { name: 'Withdraw access' })).toBeDisabled();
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

function advanceArmTimer(milliseconds: number): void {
	flushSync(() => {
		vi.advanceTimersByTime(milliseconds);
	});
}

it('rejects a rapid grant double press and forgets a completed arm when the row becomes disabled', async () => {
	const onToggleWorkspaceAllowance = vi.fn();
	const render = panel({ armDelayMs: 180, onToggleWorkspaceAllowance });
	const grant = row().getByRole('listitem', { name: 'Research', exact: true }).getByRole('button');
	await expect.element(grant).toHaveTextContent('Grant access');
	const control = grant.element();
	if (!(control instanceof HTMLButtonElement)) throw new Error('Missing grant control');
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
	try {
		const press = (): void => flushSync(() => control.click());

		press();
		press();
		expect(control.dataset['sbConfirmPhase']).toBe('arming');
		expect(onToggleWorkspaceAllowance).not.toHaveBeenCalled();
		advanceArmTimer(180);
		expect(control.dataset['sbConfirmPhase']).toBe('armed');
		render({ operation: busy });
		expect(control.disabled).toBe(true);
		expect(control.dataset['sbConfirmPhase']).toBe('idle');
		render({ operation: { kind: 'idle' } });
		expect(control.disabled).toBe(false);
		expect(control.textContent).toContain('Grant access');
		press();
		advanceArmTimer(179);
		press();
		expect(onToggleWorkspaceAllowance).not.toHaveBeenCalled();
		advanceArmTimer(1);
		press();
		expect(onToggleWorkspaceAllowance).toHaveBeenCalledExactlyOnceWith({
			enrollmentId: laptop.enrollmentId,
			workspaceId: 'w3',
			nextState: 'active',
		});
	} finally {
		vi.useRealTimers();
	}
});

it('pins resting red-outline vs solid-red tones and preserves keyboard :focus-visible outline while armed', async () => {
	panel({
		onToggleWorkspaceAllowance: vi.fn(),
		onRevoke: vi.fn(),
	});

	const designRow = row().getByRole('listitem', { name: 'Design', exact: true });
	const withdrawButton = designRow.getByRole('button', { name: 'Withdraw access', exact: true });
	const withdrawEl = withdrawButton.element();
	if (!(withdrawEl instanceof HTMLButtonElement)) throw new Error('Missing Withdraw access button');

	// Resting Withdraw access: clear red outline (transparent background, #f87171 text, visible border).
	const restingWithdraw = getComputedStyle(withdrawEl);
	expect(restingWithdraw.color).toBe('rgb(248, 113, 113)');
	expect(restingWithdraw.backgroundColor).toBe('rgba(0, 0, 0, 0)');
	expect(restingWithdraw.borderTopColor).not.toBe('rgba(0, 0, 0, 0)');

	// Resting Revoke: solid red (#b91c1c background, white text).
	const revokeButton = row().getByRole('button', { name: 'Revoke', exact: true });
	const revokeEl = revokeButton.element();
	if (!(revokeEl instanceof HTMLButtonElement)) throw new Error('Missing Revoke button');
	const restingRevoke = getComputedStyle(revokeEl);
	expect(restingRevoke.backgroundColor).toBe('rgb(185, 28, 28)');
	expect(restingRevoke.color).toBe('rgb(255, 255, 255)');

	// Keyboard focus + arm Withdraw access via Tab then Enter.
	while (document.activeElement !== withdrawEl) {
		await userEvent.tab();
		if (document.activeElement === document.body) {
			throw new Error('Could not tab to Withdraw access button');
		}
	}
	expect(withdrawEl.matches(':focus-visible')).toBe(true);
	await userEvent.keyboard('{Enter}');
	expect(withdrawEl.dataset['sbConfirmPhase']).toBe('armed');
	expect(withdrawEl.textContent).toContain('Confirm withdraw');
	expect(withdrawEl.matches(':focus-visible')).toBe(true);
	await Promise.all(withdrawEl.getAnimations().map((animation) => animation.finished));

	const armedWithdraw = getComputedStyle(withdrawEl);
	expect(armedWithdraw.backgroundColor).toBe('rgb(185, 28, 28)');
	expect(armedWithdraw.color).toBe('rgb(255, 255, 255)');
	expect(armedWithdraw.outlineStyle).toBe('solid');
	expect(armedWithdraw.outlineWidth).toBe('2px');
	expect(armedWithdraw.outlineOffset).toBe('2px');
	expect(armedWithdraw.outlineColor).toBe('rgb(143, 152, 168)');

	// Disarm Withdraw access, then keyboard focus + arm Revoke via Space.
	await userEvent.keyboard('{Escape}');
	expect(withdrawEl.dataset['sbConfirmPhase']).toBe('idle');
	while (document.activeElement !== revokeEl) {
		await userEvent.tab({ shift: true });
		if (document.activeElement === document.body) {
			throw new Error('Could not shift-tab to Revoke button');
		}
	}
	expect(revokeEl.matches(':focus-visible')).toBe(true);
	await userEvent.keyboard(' ');
	expect(revokeEl.dataset['sbConfirmPhase']).toBe('armed');
	expect(revokeEl.textContent).toContain('Confirm revoke');
	expect(revokeEl.matches(':focus-visible')).toBe(true);
	await Promise.all(revokeEl.getAnimations().map((animation) => animation.finished));

	const armedRevoke = getComputedStyle(revokeEl);
	expect(armedRevoke.backgroundColor).toBe('rgb(185, 28, 28)');
	expect(armedRevoke.color).toBe('rgb(255, 255, 255)');
	expect(armedRevoke.outlineStyle).toBe('solid');
	expect(armedRevoke.outlineWidth).toBe('2px');
	expect(armedRevoke.outlineOffset).toBe('2px');
	expect(armedRevoke.outlineColor).toBe('rgb(143, 152, 168)');
});

interface EmulateMediaSession {
	readonly send: (
		method: 'Emulation.setEmulatedMedia',
		params: { readonly features: readonly { readonly name: string; readonly value: string }[] },
	) => Promise<unknown>;
}

function canEmulateMedia(session: unknown): session is EmulateMediaSession {
	return (
		typeof session === 'object' &&
		session !== null &&
		'send' in session &&
		typeof session.send === 'function'
	);
}

it('preserves keyboard :focus-visible outline during arming and under prefers-reduced-motion: reduce', async () => {
	panel({
		armDelayMs: 180,
		onToggleWorkspaceAllowance: vi.fn(),
		onRevoke: vi.fn(),
	});

	const designRow = row().getByRole('listitem', { name: 'Design', exact: true });
	const withdrawEl = designRow
		.getByRole('button', { name: 'Withdraw access', exact: true })
		.element();
	if (!(withdrawEl instanceof HTMLButtonElement)) throw new Error('Missing Withdraw access button');

	// Verify arming phase keeps :focus-visible outline visible while pulse animation is active.
	while (document.activeElement !== withdrawEl) {
		await userEvent.tab();
		if (document.activeElement === document.body) {
			throw new Error('Could not tab to Withdraw access button');
		}
	}
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
	try {
		await userEvent.keyboard('{Enter}');
		expect(withdrawEl.dataset['sbConfirmPhase']).toBe('arming');
		expect(withdrawEl.matches(':focus-visible')).toBe(true);
		await Promise.all(withdrawEl.getAnimations().map((animation) => animation.finished));
		expect(withdrawEl.dataset['sbConfirmPhase']).toBe('arming');
		const armingStyle = getComputedStyle(withdrawEl);
		expect(armingStyle.outlineStyle).toBe('solid');
		expect(armingStyle.outlineWidth).toBe('2px');
		expect(armingStyle.outlineOffset).toBe('2px');
		expect(armingStyle.outlineColor).toBe('rgb(143, 152, 168)');
		advanceArmTimer(180);
		expect(withdrawEl.dataset['sbConfirmPhase']).toBe('armed');
	} finally {
		vi.useRealTimers();
	}

	// Verify prefers-reduced-motion: reduce disables animation while preserving the outline.
	const session = cdp();
	if (!canEmulateMedia(session)) {
		throw new Error('Chromium media emulation requires a CDP session');
	}
	await session.send('Emulation.setEmulatedMedia', {
		features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
	});
	try {
		await expect
			.poll(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
			.toBe(true);
		expect(withdrawEl.dataset['sbConfirmPhase']).toBe('armed');
		expect(withdrawEl.matches(':focus-visible')).toBe(true);
		const reducedStyle = getComputedStyle(withdrawEl);
		expect(reducedStyle.animationName).toBe('none');
		expect(reducedStyle.outlineStyle).toBe('solid');
		expect(reducedStyle.outlineWidth).toBe('2px');
		expect(reducedStyle.outlineOffset).toBe('2px');
		expect(reducedStyle.outlineColor).toBe('rgb(143, 152, 168)');
	} finally {
		await session.send('Emulation.setEmulatedMedia', { features: [] });
	}
});
