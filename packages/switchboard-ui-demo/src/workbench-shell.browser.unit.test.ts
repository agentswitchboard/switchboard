import '@agent-collaboration/switchboard-ui/topology.css';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { SwitchboardPrototypeApp } from './prototype-app';

const originalUrl = window.location.href;
let root: Root | undefined;

function mountDemo(query: string): void {
	const container = document.createElement('div');
	document.body.append(container);
	const url = new URL(originalUrl);
	for (const [key, value] of new URLSearchParams(`clean=1&viewport=desktop&${query}`)) {
		url.searchParams.set(key, value);
	}
	window.history.replaceState(null, '', url);
	const mounted = createRoot(container);
	root = mounted;
	flushSync((): void => {
		mounted.render(createElement(SwitchboardPrototypeApp));
	});
}

afterEach(async (): Promise<void> => {
	root?.unmount();
	document.body.replaceChildren();
	window.history.replaceState(null, '', originalUrl);
	await page.viewport(1280, 800);
});

function requiredElement(selector: string): HTMLElement {
	const element = document.querySelector(selector);
	if (!(element instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
	return element;
}

describe('Agent navigation and Machines in the prototype', () => {
	it('folds the open pane on the approvals chip and reopens the same draft', async () => {
		await page.viewport(1440, 900);
		mountDemo('route=workspaces&open=1');
		const input = page.getByRole('textbox', { name: 'Ask the agent' });
		await userEvent.fill(input, 'New workspace called Caldera');
		await userEvent.keyboard('{Enter}');
		const name = page.getByRole('textbox', { name: 'Name', exact: true });
		await expect.element(name).toHaveValue('Caldera');
		const pane = requiredElement('[data-wb-pane-slot] [data-agent-presentation="pane"]');
		expect(getComputedStyle(pane).backgroundColor).toBe('rgb(27, 30, 38)');
		expect(getComputedStyle(pane).boxShadow).not.toBe('none');
		expect(getComputedStyle(requiredElement('[data-demo-workspace-draft]')).backgroundColor).toBe(
			'rgb(39, 45, 56)',
		);
		expect(getComputedStyle(requiredElement('[data-agent-input-slot] form')).backgroundColor).toBe(
			'rgb(20, 23, 29)',
		);
		await userEvent.fill(name, 'Caldera preview');

		await userEvent.click(page.getByRole('button', { name: '6 approvals' }));

		const heading = page.elementLocator(requiredElement('[data-approvals-reader-header]'));
		await expect.element(heading).toBeVisible();
		const top = heading.element().getBoundingClientRect().top;
		expect(top).toBeGreaterThanOrEqual(52);
		expect(top).toBeLessThan(120);
		const surface = requiredElement('[data-agent-surface]').getBoundingClientRect();
		expect([surface.width, surface.height]).toEqual([0, 0]);
		await userEvent.click(page.getByRole('button', { name: 'Draft · New workspace' }));
		await expect.element(name).toHaveValue('Caldera preview');
	});

	it.each(['floating', 'docked'])(
		'keeps the %s agent open on navigation',
		async (location: string) => {
			await page.viewport(1440, 900);
			mountDemo(`route=workspaces&open=1&loc=${location}`);
			await userEvent.click(page.getByRole('button', { name: '6 approvals' }));
			await expect
				.element(page.elementLocator(requiredElement('[data-approvals-reader-header]')))
				.toBeVisible();
			const surface = requiredElement('[data-agent-surface]');
			expect(surface.dataset['agentLocation']).toBe(location);
			expect(surface.dataset['agentOpenness']).toBe('open');
		},
	);

	it('renders the Machines graph above the phone tab bar at 390×844', async () => {
		await page.viewport(390, 844);
		mountDemo('route=machines&viewport=phone');

		await expect
			.poll(() => document.querySelector('.react-flow__node')?.getBoundingClientRect().height ?? 0)
			.toBeGreaterThan(0);
		const canvas = requiredElement('[data-sb-topology-canvas]');
		expect(canvas.getBoundingClientRect().height).toBeGreaterThanOrEqual(450);
		expect(
			requiredElement('[data-sb-topology-canvas] .react-flow').getBoundingClientRect().height,
		).toBeGreaterThan(0);
		const nodes = canvas.querySelectorAll('.react-flow__node');
		expect(nodes.length).toBeGreaterThan(0);
		await expect.element(page.elementLocator(requiredElement('.react-flow__node'))).toBeVisible();
		for (const graphNode of nodes) {
			expect(graphNode.getBoundingClientRect().height).toBeGreaterThan(0);
		}
		expect(document.querySelectorAll('[title]')).toHaveLength(0);
	});

	it.each([1440, 1920, 2560])(
		'fits Machines below the top bar at %ipx and makes room for the open pane',
		async (width: number) => {
			await page.viewport(width, 900);
			mountDemo('route=machines');
			await expect
				.poll(() => document.querySelector('.react-flow__node')?.getBoundingClientRect().width ?? 0)
				.toBeGreaterThan(0);
			const canvas = requiredElement('[data-sb-topology-canvas]');
			expect(document.querySelectorAll('[title]')).toHaveLength(0);
			const main = requiredElement('main').getBoundingClientRect();
			const bounds = canvas.getBoundingClientRect();
			expect(bounds.width).toBeGreaterThanOrEqual(main.width * 0.75);
			expect(bounds.height).toBeGreaterThanOrEqual(main.height * 0.75);
			expect(Math.abs(bounds.left - 56 - 6)).toBeLessThanOrEqual(1);
			expect(Math.abs(bounds.bottom - window.innerHeight + 6)).toBeLessThanOrEqual(1);
			const actions = requiredElement('[data-sb-topbar-right]');
			expect(actions.textContent).toContain('Enrolled Machines');
			expect(actions.textContent).toContain('Enroll Mac');
			const viewport = requiredElement('.react-flow__viewport');
			const transform = (): DOMMatrixReadOnly =>
				new DOMMatrixReadOnly(getComputedStyle(viewport).transform);
			await expect.poll(() => transform().e).toBeGreaterThan(0);
			expect(transform().a).toBeLessThanOrEqual(1.05);

			await userEvent.keyboard('{Control>}k{/Control}');
			const pane = requiredElement('[data-agent-presentation="pane"]');
			await Promise.all(pane.getAnimations().map((animation: Animation) => animation.finished));
			const openBounds = canvas.getBoundingClientRect();
			expect(openBounds.left).toBeCloseTo(pane.getBoundingClientRect().left, 0);
			expect(openBounds.top).toBeGreaterThanOrEqual(pane.getBoundingClientRect().bottom);
			expect(openBounds.height).toBeGreaterThan(0);
			expect(openBounds.bottom).toBeCloseTo(bounds.bottom, 0);
		},
	);
});

function expectPhoneApprovalsToFit(): void {
	expect(document.documentElement.scrollWidth - window.innerWidth).toBeLessThanOrEqual(0);
	for (const control of document.querySelectorAll('button, a, [role="button"]')) {
		if (control.querySelector('svg') === null || control.textContent?.trim()) continue;
		expect(control.hasAttribute('title')).toBe(false);
		expect(control.querySelector('[title]')).toBeNull();
	}
}

async function openAndClosePhoneAgentIsland(): Promise<void> {
	await userEvent.keyboard('{Control>}k{/Control}');
	await expect.element(page.getByRole('textbox', { name: 'Ask the agent' })).toHaveFocus();
	expect(requiredElement('[data-agent-surface]').dataset['agentPresentation']).toBe('pane');
	await userEvent.keyboard('{Escape}');
	await expect
		.poll(() => requiredElement('[data-agent-surface]').dataset['agentOpenness'])
		.toBe('folded');
}

function currentParams(): URLSearchParams {
	return new URLSearchParams(window.location.search);
}

describe('Approvals workbench', () => {
	it('selects in place, jumps from Queue and keeps the same request in Single', async () => {
		await page.viewport(1440, 900);
		mountDemo('route=approvals');
		const reader = requiredElement('[data-wb-pane="reader"]');
		const header = requiredElement('[data-approvals-reader-header]');
		const context = requiredElement('[data-wb-pane="inspector"]');
		const view = page.getByRole('group', { name: 'Approvals view' });
		const all = view.getByRole('button', { name: 'View all' });
		await expect.element(all).toHaveAttribute('aria-pressed', 'true');
		expect(currentParams().has('view')).toBe(false);
		expect(header.querySelectorAll('button')).toHaveLength(1);
		expect(header.querySelector('[data-wb-inspector-toggle]')).not.toBeNull();
		expect(header.textContent).toBe('');
		expect(header.offsetHeight).toBeGreaterThanOrEqual(48);
		expect(header.offsetHeight).toBeLessThanOrEqual(50);
		const cards = (): Element[] => [...reader.querySelectorAll('[data-approvals-card-item]')];
		expect(cards()).toHaveLength(6);
		const stack = requiredElement('[data-approvals-stack]');
		expect(stack.scrollHeight).toBeGreaterThan(stack.clientHeight);
		const admission = requiredElement('[data-sb-approval-kind="sessionAdmission"] h2');
		const initialScroll = stack.scrollTop;
		await userEvent.click(page.elementLocator(admission));
		expect(context.textContent).toContain('release-lead');
		expect(requiredElement('[data-approval-row][aria-pressed="true"]').textContent).toContain(
			'Admit local',
		);
		expect(stack.scrollTop).toBe(initialScroll);

		const join = requiredElement('[data-approvals-card-item="apr-session-join"]');
		const row = page.elementLocator(requiredElement('[data-approval-row="apr-session-join"]'));
		await userEvent.click(row);
		await expect
			.poll(() => join.getBoundingClientRect().top)
			.toBeLessThan(header.getBoundingClientRect().bottom + 20);
		expect(join.getBoundingClientRect().top).toBeGreaterThanOrEqual(
			header.getBoundingClientRect().bottom,
		);
		expect(join.dataset['approvalsCardSelected']).toBe('true');
		expect(currentParams().get('selected')).toBe('apr-session-join');
		await userEvent.click(view.getByRole('button', { name: 'Single' }));
		expect(cards()).toEqual([join]);
		expect(currentParams().get('view')).toBe('single');
		await userEvent.click(all);
		expect(cards()).toHaveLength(6);
		expect(currentParams().has('view')).toBe(false);
	});

	it('opens a machine link and replaces the URL as the queue changes without adding history', async () => {
		await page.viewport(1440, 900);
		mountDemo('route=approvals&machine=mac-studio-01&loc=docked');
		const historyLength = window.history.length;
		const queue = requiredElement('[data-wb-pane="list"]');
		expect(queue.textContent).toContain('Machine: Mac Studio M2 Ultra');
		expect(queue.querySelectorAll('[data-approval-row]')).toHaveLength(4);
		const search = page.getByRole('searchbox', { name: 'Search approvals' });
		await userEvent.fill(search, 'release');
		await expect.poll(() => currentParams().get('q')).toBe('release');
		await expect.element(search).toHaveFocus();
		await userEvent.click(page.getByRole('button', { name: /Allow direct CLI session/u }));
		await expect.poll(() => currentParams().get('selected')).toBe('apr-session-join');
		await userEvent.click(page.getByRole('button', { name: 'Kind', exact: true }));
		await userEvent.click(page.getByRole('menuitemradio', { name: 'CLI session' }));
		await expect.poll(() => currentParams().get('kind')).toBe('CLI session');
		await userEvent.click(page.getByRole('tab', { name: 'All 7' }));
		await expect.poll(() => currentParams().get('tab')).toBe('all');
		expect(currentParams().get('machine')).toBe('mac-studio-01');
		await userEvent.click(page.getByRole('button', { name: 'Clear Machine filter' }));
		await expect.poll(() => currentParams().has('machine')).toBe(false);
		expect(currentParams().get('clean')).toBe('1');
		expect(currentParams().get('loc')).toBe('docked');
		expect(window.history.length).toBe(historyLength);
	});

	it('opens the pending machine queue from the inspector and closes the sheet', async () => {
		await page.viewport(1440, 900);
		mountDemo('route=machines');
		await userEvent.click(page.getByRole('button', { name: /Enrolled Machines/u }));
		await userEvent.click(page.getByRole('button', { name: 'Inspect', exact: true }).first());
		await userEvent.click(page.getByRole('button', { name: 'Review pending approvals' }));
		await expect.element(page.getByRole('button', { name: 'Clear Machine filter' })).toBeVisible();
		await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
		const params = new URLSearchParams(window.location.search);
		expect(params.get('route')).toBe('approvals');
		expect(params.get('machine')).toBe('mac-studio-01');
	});

	it('opens the linked admission from Boards when another request expires first', async () => {
		await page.viewport(1440, 900);
		mountDemo('route=workspaces&tab=boards');
		const linkedId = requiredElement('[data-linked-approval]').dataset['linkedApproval'];
		await userEvent.click(page.getByRole('button', { name: 'Review', exact: true }));
		await expect.element(page.getByRole('button', { name: 'Approve admission' })).toBeVisible();
		const params = new URLSearchParams(window.location.search);
		expect(params.get('route')).toBe('approvals');
		expect(params.has('tab')).toBe(false);
		expect(params.get('selected')).toBe(linkedId);
		expect(
			requiredElement('[data-approvals-card-selected="true"] [data-sb-approval-card]').dataset[
				'sbApprovalStatus'
			],
		).toBe('waiting');
	});

	it('filters without losing search focus and opens the selected request’s related thread', async () => {
		await page.viewport(1440, 900);
		mountDemo('route=approvals');
		const queue = requiredElement('[data-wb-pane="list"]');
		const reader = requiredElement('[data-wb-pane="reader"]');
		const context = requiredElement('[data-wb-pane="inspector"]');
		expect(reader.textContent).toContain('Elevate running session to full access?');
		expect(context.textContent).toContain('ops-runner');
		expect(page.getByRole('heading', { name: 'Approvals', exact: true }).elements()).toHaveLength(
			0,
		);
		const rows = (): Element[] => [...queue.querySelectorAll('[data-approval-row]')];
		expect(rows()).toHaveLength(6);
		await userEvent.click(page.getByRole('tab', { name: 'Decided 1' }));
		expect(rows()).toHaveLength(1);
		await userEvent.click(page.getByRole('tab', { name: 'All 7' }));
		expect(rows()).toHaveLength(7);
		await userEvent.click(page.getByRole('tab', { name: 'Waiting 6' }));

		const search = page.getByRole('searchbox', { name: 'Search approvals' });
		await userEvent.fill(search, 'cli-release');
		await expect.element(search).toHaveFocus();
		expect(rows()).toHaveLength(1);
		expect(queue.textContent).toContain('CLI session');
		await userEvent.clear(search);
		await userEvent.click(page.getByRole('button', { name: 'Kind', exact: true }));
		const menu = page.getByRole('menu', { name: 'Kind' });
		await expect.element(menu).toBeVisible();
		expect(document.body.contains(menu.element())).toBe(true);
		expect(requiredElement('[data-sb-frame]').contains(menu.element())).toBe(false);
		const bounds = menu.element().getBoundingClientRect();
		expect(bounds.top).toBeGreaterThanOrEqual(0);
		expect(bounds.bottom).toBeLessThanOrEqual(window.innerHeight);
		expect(bounds.right).toBeLessThanOrEqual(window.innerWidth);
		await userEvent.click(menu.getByRole('menuitemradio', { name: 'CLI session' }));
		expect(rows()).toHaveLength(1);
		expect(queue.textContent).toContain('Kind: CLI session');
		await userEvent.click(page.getByRole('button', { name: 'Clear Kind filter' }));
		expect(rows()).toHaveLength(6);
		await userEvent.click(
			page.getByRole('button', { name: /Admit local chat session to workspace/u }),
		);
		expect(reader.textContent).toContain('Approve admission');
		expect(context.textContent).toContain('release-lead');
		await userEvent.click(page.getByRole('button', { name: /Related thread/u }));
		await expect
			.element(page.getByRole('heading', { name: 'DEL-03 staging target confirmation' }))
			.toBeVisible();
	});

	it('prepares only the waiting admission and leaves arming and the E2 dialog to the person', async () => {
		await page.viewport(1440, 900);
		mountDemo('route=approvals');
		await userEvent.fill(page.getByRole('searchbox', { name: 'Search approvals' }), 'ops-runner');
		await userEvent.keyboard('{Control>}k{/Control}');
		const ask = page.getByRole('textbox', { name: 'Ask the agent' });
		await expect.element(ask).toHaveFocus();
		expect(requiredElement('[data-wb-main]').contains(ask.element())).toBe(true);
		await userEvent.fill(ask, 'approve the default-test admission');
		await userEvent.keyboard('{Enter}');
		await expect.element(page.getByText('Prepared by the agent. Press to confirm.')).toBeVisible();
		expect(
			requiredElement('[data-sb-approval-kind="sessionAdmission"]').dataset['sbApprovalStatus'],
		).toBe('waiting');
		expect(requiredElement('[data-agent-surface-exchange]').textContent).toContain(
			"I don't approve for you",
		);
		expect(document.querySelector('[data-sb-step-up-dialog]')).toBeNull();
		await userEvent.click(page.getByRole('button', { name: 'Approve admission' }));
		expect(document.querySelector('[data-sb-step-up-dialog]')).toBeNull();
		await userEvent.click(page.getByRole('button', { name: 'Confirm with passkey' }));
		const dialog = page.getByRole('alertdialog', { name: 'Confirm your session decision' });
		await expect.element(dialog).toBeVisible();
		expect(dialog.element().hasAttribute('data-sb-step-up-dialog')).toBe(true);
		expect(dialog.element().textContent).toContain('default-test');
		expect(
			requiredElement('[data-approvals-card-selected="true"] [data-sb-approval-card]').dataset[
				'sbApprovalStatus'
			],
		).toBe('waiting');
	});

	it('moves between the phone queue and detail without horizontal scrolling and opens the agent from both', async () => {
		await page.viewport(390, 844);
		mountDemo('route=approvals&viewport=phone');
		expect(document.querySelector('[data-wb-pane="reader"]')).toBeNull();
		const view = page.elementLocator(requiredElement('[data-demo-phone-approvals-bar]'));
		await expect
			.element(view.getByRole('button', { name: 'View all' }))
			.toHaveAttribute('aria-pressed', 'true');
		await userEvent.click(view.getByRole('button', { name: 'Single' }));
		expect(currentParams().get('view')).toBe('single');
		expectPhoneApprovalsToFit();
		await openAndClosePhoneAgentIsland();
		await userEvent.click(
			page.getByRole('button', { name: /Admit local chat session to workspace/u }),
		);
		await expect.element(page.getByRole('button', { name: 'Approve admission' })).toBeVisible();
		expect(document.querySelectorAll('[data-approvals-card-item]')).toHaveLength(1);
		await userEvent.click(view.getByRole('button', { name: 'View all' }));
		expect(document.querySelectorAll('[data-approvals-card-item]')).toHaveLength(6);
		expectPhoneApprovalsToFit();
		await openAndClosePhoneAgentIsland();
		await userEvent.click(page.getByRole('button', { name: 'Back to Queue' }));
		expect(document.querySelector('[data-wb-pane="reader"]')).toBeNull();
		await expect.element(page.getByRole('searchbox', { name: 'Search approvals' })).toBeVisible();
		expectPhoneApprovalsToFit();
	});
});
