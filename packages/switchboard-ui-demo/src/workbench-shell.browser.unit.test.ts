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

		const heading = page.getByRole('heading', { name: 'Approvals', exact: true });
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
				.element(page.getByRole('heading', { name: 'Approvals', exact: true }))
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
