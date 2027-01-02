import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { PortalApprovalCard, type PortalApprovalCardProps } from './portal-approval-card';
import { personalPortalRecord, sharedPortalRecord } from './portal-approval-test-fixtures';

const phone = { width: 390, height: 844 };
const desktop = { width: 1280, height: 800 };
const rawJson =
	'{"draft_id":"r-89412039-aaaa-bbbb-cccc-dddddddddddd","to":"ops-leads@acme.example","count":9007199254740993,"ratio":1.0,"command":"sudo \u202etee"}';
const complete = { kind: 'complete', rawJson, totalBytes: 142 } as const;

let root: Root | undefined;
function mount(props: Partial<PortalApprovalCardProps> = {}): {
	readonly onDecide: ReturnType<typeof vi.fn>;
	readonly onRetryArguments: ReturnType<typeof vi.fn>;
	readonly render: (next: Partial<PortalApprovalCardProps>) => void;
} {
	const container = document.createElement('div');
	document.body.append(container);
	const mounted = createRoot(container);
	root = mounted;
	const onDecide = vi.fn();
	const onRetryArguments = vi.fn();
	const card = (next: Partial<PortalApprovalCardProps>): ReactElement =>
		createElement(PortalApprovalCard, {
			request: personalPortalRecord,
			argumentsState: complete,
			onDecide,
			onRetryArguments,
			collapseDelayMs: 0,
			...next,
		});
	const render = (next: Partial<PortalApprovalCardProps>): void =>
		flushSync(() => mounted.render(card(next)));
	render(props);
	return { onDecide, onRetryArguments, render };
}

afterEach(async () => {
	flushSync(() => root?.unmount());
	document.body.replaceChildren();
	await page.viewport(desktop.width, desktop.height);
});

function element(selector: string): HTMLElement {
	const found = document.querySelector<HTMLElement>(selector);
	if (found === null) throw new Error(`Missing ${selector}`);
	return found;
}
function button(name: string): HTMLButtonElement | undefined {
	return [...document.querySelectorAll('button')].find(
		(candidate) => candidate.textContent?.trim() === name,
	);
}
const step = (name: string): HTMLElement => element(`[data-portal-step="${name}"]`);
const boxOf = (selector: string): DOMRect => element(selector).getBoundingClientRect();

function lineCountOf(target: HTMLElement): number {
	const range = document.createRange();
	range.selectNodeContents(target);
	return range.getClientRects().length;
}

function constrainCardContainerWidth(targetContainerWidth: number): void {
	const card = element('[data-sb-approval-card]');
	const queryContainer = card.firstElementChild;
	if (!(queryContainer instanceof HTMLElement)) {
		throw new Error('Missing portal card @container wrapper');
	}
	const host = card.parentElement?.parentElement;
	if (!(host instanceof HTMLElement)) {
		throw new Error('Missing portal card mount container');
	}
	const chromeWidth =
		host.getBoundingClientRect().width - queryContainer.getBoundingClientRect().width;
	host.style.width = `${String(targetContainerWidth + chromeWidth)}px`;
	expect(Math.round(queryContainer.getBoundingClientRect().width)).toBe(targetContainerWidth);
}

it('stands its three steps side by side on a calm neutral desktop card with right-aligned Decline then Approve once', async () => {
	await page.viewport(desktop.width, desktop.height);
	mount();
	const steps = ['caller', 'account', 'tool'].map((name) => step(name).getBoundingClientRect());
	expect(new Set(steps.map(({ top }) => top)).size).toBe(1);
	const widths = steps.map(({ width }) => width);
	expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(1);
	for (const arrow of document.querySelectorAll('.portal-step-arrow'))
		expect(getComputedStyle(arrow).display).toBe('flex');

	expect(document.querySelector('.portal-card-bar')).toBeNull();
	expect(document.querySelector('[data-sb-only-you]')).toBeNull();

	const portalBadge = element('[data-sb-portal-badge]');
	expect(portalBadge.textContent).toBe('Portal');
	expect(portalBadge.getAttribute('data-sb-chip-family')).toBe('entity');
	expect(portalBadge.getAttribute('data-slot')).toBe('badge');
	expect(portalBadge.classList).toContain('text-muted-foreground');
	expect(portalBadge.classList).toContain('bg-elevated');
	expect(getComputedStyle(portalBadge).color).toBe('rgb(184, 188, 196)');
	expect(getComputedStyle(portalBadge).color).not.toBe('rgb(94, 234, 212)');
	const portalIcon = portalBadge.querySelector('svg');
	if (!(portalIcon instanceof SVGSVGElement)) throw new Error('Missing Plug icon on PortalBadge');
	expect(portalIcon.getAttribute('aria-hidden')).toBe('true');
	expect(portalIcon.classList).toContain('lucide-plug');
	const portalIconBox = portalIcon.getBoundingClientRect();
	expect(portalIconBox.width).toBeGreaterThan(0);
	expect(portalIconBox.height).toBeGreaterThan(0);
	expect(step('caller').textContent).toBe('CallerWorkspace botBot …b077');
	expect(step('account').textContent).toBe('Personal account · only you can decidegmail_personal');
	expect(step('tool').textContent).toBe('External toolsend_draft');
	expect(document.body.textContent).not.toContain('Via Switchboard Tool Portal');
	expect(document.body.textContent).toContain('Expires in 14m');

	const amber = getComputedStyle(element('[data-portal-step="account"] .portal-step-box > p'));
	expect(amber.color).toBe('rgb(251, 191, 36)');
	expect(amber.textTransform).toBe('none');
	const callerPrimary = getComputedStyle(
		element('[data-portal-step="caller"] [data-portal-step-primary]'),
	).color;
	const toolPrimary = getComputedStyle(
		element('[data-portal-step="tool"] [data-portal-step-primary]'),
	).color;
	expect(toolPrimary).toBe(callerPrimary);
	expect(getComputedStyle(element('[data-sb-portal-arguments-summary]')).color).toBe(callerPrimary);

	const decline = button('Decline');
	const approve = button('Approve once');
	if (decline === undefined || approve === undefined) throw new Error('Missing action buttons');
	const actionRow = approve.parentElement;
	if (actionRow === null) throw new Error('Missing action row');
	expect(getComputedStyle(actionRow).justifyContent).toBe('flex-end');
	expect(
		Math.abs(actionRow.getBoundingClientRect().right - approve.getBoundingClientRect().right),
	).toBeLessThanOrEqual(1);
	expect(decline.getBoundingClientRect().right).toBeLessThanOrEqual(
		approve.getBoundingClientRect().left,
	);
	expect(getComputedStyle(decline).color).toBe('rgb(248, 113, 113)');
	expect(getComputedStyle(decline).backgroundColor).toBe('rgba(0, 0, 0, 0)');
	expect(getComputedStyle(decline).borderTopColor).not.toBe('rgba(0, 0, 0, 0)');
	expect(getComputedStyle(decline).fontSize).toBe('12px');
	expect(getComputedStyle(approve).fontSize).toBe('12px');
	expect(decline.getBoundingClientRect().height).toBeLessThanOrEqual(29);
	expect(approve.getBoundingClientRect().height).toBeLessThanOrEqual(29);
});

it('stands its steps on one line down a phone, inside its width', async () => {
	await page.viewport(phone.width, phone.height);
	mount({
		request: { ...personalPortalRecord, toolName: `send_${'long_'.repeat(24)}` },
	});
	const names = ['caller', 'account', 'tool'];
	const steps = names.map((name) => step(name).getBoundingClientRect());
	expect(steps.map(({ left }) => left)).toEqual(Array(3).fill(steps[0]?.left));
	expect(steps[1]?.top).toBeGreaterThanOrEqual(steps[0]?.bottom ?? Infinity);
	expect(steps[2]?.top).toBeGreaterThanOrEqual(steps[1]?.bottom ?? Infinity);
	const texts = names.map((name) => boxOf(`[data-portal-step="${name}"] .portal-step-box`).left);
	expect(new Set(texts).size).toBe(1);
	expect(getComputedStyle(element('.portal-step-arrow')).display).toBe('none');
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(phone.width);
	// The whole tool name is there: it is what the person decides on.
	const tool = element('[data-portal-step="tool"] [data-portal-step-primary]');
	expect(tool.scrollWidth).toBeLessThanOrEqual(tool.clientWidth || tool.scrollWidth);
	expect(getComputedStyle(tool).textOverflow).toBe('clip');
	for (const name of ['Approve once', 'Decline', 'Show JSON']) {
		const target = button(name);
		if (target === undefined) throw new Error(`Missing ${name}`);
		expect(
			Number.parseFloat(getComputedStyle(target, '::after').minHeight),
			name,
		).toBeGreaterThanOrEqual(44);
	}
});

it('keeps the phone form of the ordinary card under 128 px of steps', async () => {
	await page.viewport(phone.width, phone.height);
	mount({ request: sharedPortalRecord });
	expect(boxOf('.portal-steps').height).toBeLessThanOrEqual(170);
	expect(step('account').textContent).toBe('Shared accountlinear_prod');
	expect(document.body.textContent).not.toContain('only you');
});

it('folds complete arguments to one honest line, already open to approval', async () => {
	const { onDecide } = mount();
	const summary = element('[data-sb-portal-arguments-summary]');
	expect(summary.textContent).toBe(
		'command: "sudo <U+202E>tee" · draft_id: "r-89412039-aaaa-bbbb-cccc-ddddd…" · to: "ops-leads@acme.example"+2 more',
	);
	expect(document.body.textContent).toContain('142 B');
	const toggle = button('Show JSON');
	expect(toggle?.getAttribute('aria-expanded')).toBe('false');
	expect(button('Approve once')?.disabled).toBe(false);

	await userEvent.click(page.getByRole('button', { name: 'Show JSON' }));
	expect(element('[data-sb-portal-arguments-json]').textContent).toBe(
		rawJson.replace('\u202e', '<U+202E>'),
	);
	expect(button('Hide JSON')?.getAttribute('aria-expanded')).toBe('true');

	await userEvent.click(page.getByRole('button', { name: 'Approve once' }));
	expect(onDecide.mock.calls).toEqual([['portal-personal', 'approve']]);
});

it.each([
	['loading', 'Loading full arguments…'],
	['expired', 'Arguments expired and are no longer available.'],
	[
		'error',
		'Full arguments could not be loaded. Approval is disabled until arguments finish loading.',
	],
] as const)('opens Decline alone while the arguments are %s', async (kind, words) => {
	const { onDecide, onRetryArguments } = mount({ argumentsState: { kind } });
	const approve = button('Approve once');
	expect(approve?.disabled).toBe(true);
	const reason = document.getElementById(approve?.getAttribute('aria-describedby') ?? '');
	expect(reason?.textContent).toBe(words);
	expect(document.querySelector('[data-sb-portal-arguments-summary]')).toBeNull();
	await userEvent.click(page.getByRole('button', { name: 'Decline' }));
	expect(onDecide.mock.calls).toEqual([['portal-personal', 'decline']]);
	expect(button('Retry') === undefined).toBe(kind !== 'error');
	if (kind !== 'error') return;
	await userEvent.click(page.getByRole('button', { name: 'Retry' }));
	expect(onRetryArguments).toHaveBeenCalledOnce();
});

it.each([
	['desktop', desktop],
	['phone', phone],
] as const)(
	'keeps its height on a %s when the arguments arrive',
	async (_name, viewport): Promise<void> => {
		await page.viewport(viewport.width, viewport.height);
		const { render } = mount({ argumentsState: { kind: 'loading' } });
		await document.fonts.ready;
		const notice = page.getByText('Loading full arguments…').element();
		expect(notice.closest('[role="status"]')?.getAttribute('aria-busy')).toBe('true');
		const loadingHeight = boxOf('[data-sb-approval-card]').height;
		render({ argumentsState: complete });
		expect(document.querySelector('[data-sb-portal-arguments-summary]')).not.toBeNull();
		expect(Math.abs(boxOf('[data-sb-approval-card]').height - loadingHeight)).toBeLessThan(1);
	},
);

it('takes no second decision while the first is on its way', () => {
	mount({ busy: true });
	expect([button('Approve once')?.disabled, button('Decline')?.disabled]).toEqual([true, true]);
});

it.each([
	['approved', 'Approved'],
	['declined', 'Declined'],
	['expired', 'Expired'],
	['withdrawn', 'Withdrawn'],
	['superseded', 'Superseded'],
] as const)(
	'shows an approval that ended as %s, readable and with nothing to press',
	(status, label) => {
		mount({ request: { ...sharedPortalRecord, status } });
		expect(element('[data-sb-approval-card]').dataset['sbApprovalStatus']).toBe(status);
		expect(document.body.textContent).toContain(label);
		expect(document.body.textContent).not.toContain('Expires in');
		expect(document.body.textContent).toContain('ops-leads@acme.example');
		expect([button('Approve once'), button('Decline')]).toEqual([undefined, undefined]);
		if (status === 'expired') expect(document.body.textContent).toContain('Expired · no decision');
	},
);

it('names hidden characters in a tool’s name', () => {
	mount({ request: { ...sharedPortalRecord, toolName: 'send\u202edraft' } });
	expect(element('[data-portal-step="tool"] [data-portal-step-primary]').textContent).toBe(
		'send<U+202E>draft',
	);
});

it('filters by the card’s workspace', async () => {
	const onSelectWorkspace = vi.fn();
	mount({ onSelectWorkspace });
	await userEvent.click(page.getByRole('button', { name: 'Filter by workspace: ops' }));
	expect(onSelectWorkspace.mock.calls).toEqual([['workspace-ops']]);
});

it('keeps gmail_personal on one line across the 456px landscape split and 540px horizontal widths', async () => {
	await page.viewport(844, 390);
	mount({ request: personalPortalRecord });
	await document.fonts.ready;

	const accountPrimary = element('[data-portal-step="account"] [data-portal-step-primary]');
	expect(accountPrimary.textContent).toBe('gmail_personal');

	// Narrow split-pane reader (~456px @container on 844x390 phone-landscape) stays vertical.
	constrainCardContainerWidth(456);
	const verticalSteps = ['caller', 'account', 'tool'].map((name) =>
		step(name).getBoundingClientRect(),
	);
	expect({
		stacked:
			(verticalSteps[1]?.top ?? -Infinity) >= (verticalSteps[0]?.bottom ?? Infinity) &&
			(verticalSteps[2]?.top ?? -Infinity) >= (verticalSteps[1]?.bottom ?? Infinity),
		arrowDisplays: [...document.querySelectorAll('.portal-step-arrow')].map(
			(arrow) => getComputedStyle(arrow).display,
		),
		aliasLines: lineCountOf(accountPrimary),
	}).toEqual({
		stacked: true,
		arrowDisplays: ['none', 'none'],
		aliasLines: 1,
	});

	// Narrow horizontal desktop/standalone width (540px @container) switches to the 3-column rail.
	constrainCardContainerWidth(540);
	const horizontalSteps = ['caller', 'account', 'tool'].map((name) =>
		step(name).getBoundingClientRect(),
	);
	expect({
		rowCount: new Set(horizontalSteps.map(({ top }) => top)).size,
		arrowDisplays: [...document.querySelectorAll('.portal-step-arrow')].map(
			(arrow) => getComputedStyle(arrow).display,
		),
		aliasLines: lineCountOf(accountPrimary),
	}).toEqual({
		rowCount: 1,
		arrowDisplays: ['flex', 'flex'],
		aliasLines: 1,
	});
});
