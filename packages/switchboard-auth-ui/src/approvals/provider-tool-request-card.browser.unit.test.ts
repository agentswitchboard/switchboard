import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { ProviderApprovalCard } from './approval-cards';
import type { ApprovalRequestRecord, OfferedOption } from './approval-schema';
import { ApprovalsWorkbenchPanel } from './approvals-workbench-panel';
import { ProviderQuestionCard } from './provider-question-card';
import { ProviderToolRequestCard } from './provider-tool-request-card';
import { QUESTION_ANSWER_MAX_BYTES } from './question-answer';
import { toolRequest, toolRequestOptions } from './tool-request-test-fixtures';

const phone = { width: 390, height: 844 };
const desktop = { width: 1280, height: 800 };
const hintWords = 'Scroll to the end of the request to enable Allow.';
const longText = Array.from({ length: 400 }, (_, index) => `line ${String(index + 1)}`).join('\n');
const lastingAllow = {
	id: 4,
	label: 'Always allow',
	effect: 'allow',
	lasts: { kind: 'keptUntilChanged', kept: 'agentRulesFile' },
} as const satisfies OfferedOption;

const timedAllow = {
	id: 5,
	label: 'Allow for 10 min',
	effect: 'allow',
	lasts: { kind: 'forDuration', durationMinutes: 10, kept: 'nowhere' },
} as const satisfies OfferedOption;

let root: Root | undefined;

function mount(element: ReactElement): (next: ReactElement) => void {
	const container = document.createElement('div');
	container.style.padding = '0 16px';
	document.body.append(container);
	const mounted = createRoot(container);
	root = mounted;
	const render = (next: ReactElement): void => flushSync(() => mounted.render(next));
	render(element);
	return render;
}

afterEach(async () => {
	root?.unmount();
	document.body.replaceChildren();
	window.scrollTo(0, 0);
	await page.viewport(desktop.width, desktop.height);
});

function button(name: string): HTMLButtonElement {
	const found = [...document.querySelectorAll('button')].find(
		(candidate) => candidate.textContent?.trim() === name || candidate.ariaLabel === name,
	);
	if (found === undefined) throw new Error(`Missing button ${name}`);
	return found;
}

function hint(): HTMLElement | null {
	return document.querySelector<HTMLElement>('[data-sb-allow-locked-hint]');
}

function scrollToEnd(): void {
	document
		.querySelector('[data-sb-approval-request-end]')
		?.scrollIntoView({ block: 'center', behavior: 'instant' });
}

function focusCard(): void {
	document.querySelector<HTMLElement>('[data-sb-approval-card]')?.focus({ preventScroll: true });
}

function expectWholeWithinViewport(): void {
	const { clientWidth, scrollWidth } = document.documentElement;
	expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
	const card = document.querySelector<HTMLElement>('[data-sb-approval-card]');
	if (card === null) throw new Error('Missing card');
	const edge = card.getBoundingClientRect().right + 1;
	for (const element of card.querySelectorAll<HTMLElement>('*')) {
		const style = getComputedStyle(element);
		expect(['auto', 'scroll']).not.toContain(style.overflowY);
		expect(['auto', 'scroll']).not.toContain(style.overflowX);
		if (element.matches('[data-sb-literal-text], button')) {
			expect(element.scrollHeight).toBeLessThanOrEqual(element.clientHeight + 2);
			expect(element.getBoundingClientRect().right).toBeLessThanOrEqual(edge);
		}
	}
}

// First in this file, while the card's code has not been loaded by the panel yet.
it('keeps the opened request in place when the cards above it finish loading', async () => {
	await page.viewport(phone.width, phone.height);
	// Safari does not correct the scroll position when content above it grows.
	document.documentElement.style.setProperty('overflow-anchor', 'none');
	try {
		mount(
			createElement(ApprovalsWorkbenchPanel, {
				organizationId: 'org',
				organizationName: 'Example',
				requests: Array.from({ length: 6 }, (_, index) =>
					toolRequest({ texts: [longText] }, `request-${String(index)}`),
				),
				pendingLogins: [],
				nextOperationId: () => 'operation',
				onDecide: vi.fn(),
			}),
		);
		document.querySelector<HTMLElement>('[data-approval-row="request-4"]')?.click();
		await expect.poll(() => document.querySelectorAll('[data-sb-approval-card]').length).toBe(6);
		const opened = document.querySelector<HTMLElement>('[data-approvals-card-item="request-4"]');
		if (opened === null) throw new Error('Missing opened request');
		const margin = Number.parseFloat(getComputedStyle(opened).scrollMarginTop);
		await expect
			.poll(() => Math.abs(opened.getBoundingClientRect().top - margin))
			.toBeLessThanOrEqual(2);
	} finally {
		document.documentElement.style.removeProperty('overflow-anchor');
	}
});

describe.each([
	['a phone', phone],
	['a desktop', desktop],
])('Allow on %s', (_name, viewport) => {
	it('stays off, by click and by key, until the end of a long request was in view', async () => {
		await page.viewport(viewport.width, viewport.height);
		const onSelectOption = vi.fn();
		const card = (id: string): ReactElement =>
			createElement(ProviderToolRequestCard, {
				request: toolRequest(
					{ texts: [longText], options: [...toolRequestOptions, lastingAllow, timedAllow] },
					id,
				),
				onSelectOption,
			});
		const render = mount(card('first'));

		expect(button('Allow').disabled).toBe(true);
		expect(button('Allow').getAttribute('aria-disabled')).toBe('true');
		expect(button('Allow').getAttribute('aria-describedby')).toBe(hint()?.id);
		expect(button('More allow scopes').disabled).toBe(true);
		expect(button('Allow for 10 min').disabled).toBe(true);
		expect(hint()?.textContent).toBe(hintWords);
		expect(hint()?.checkVisibility({ visibilityProperty: true })).toBe(true);
		button('Allow').click();
		focusCard();
		for (const key of ['1', '4', '5']) await userEvent.keyboard(key);
		for (const name of ['Allow', 'Allow for 10 min', 'More allow scopes']) {
			button(name).focus({ preventScroll: true });
			await userEvent.keyboard('{Enter}');
			await userEvent.keyboard(' ');
		}
		focusCard();
		expect(onSelectOption).not.toHaveBeenCalled();
		expect(document.querySelector('[role="alertdialog"]')).toBeNull();

		// Declining and aborting never wait.
		expect([button('Decline').disabled, button('Abort').disabled]).toEqual([false, false]);
		await userEvent.keyboard('2');
		await userEvent.keyboard('3');
		expect(onSelectOption.mock.calls).toEqual([
			['first', 2, 'decline'],
			['first', 3, 'abort'],
		]);

		const before = hint()?.getBoundingClientRect().height;
		scrollToEnd();
		await expect.poll(() => button('Allow').disabled).toBe(false);
		expect(button('More allow scopes').disabled).toBe(false);
		expect(button('Allow for 10 min').disabled).toBe(false);
		// The hint leaves its line in place, so no button moves under a finger.
		expect(hint()?.checkVisibility({ visibilityProperty: true })).toBe(false);
		expect(hint()?.getBoundingClientRect().height).toBe(before);
		window.scrollTo(0, 0);
		expect(button('Allow').disabled).toBe(false);
		onSelectOption.mockClear();
		focusCard();
		await userEvent.keyboard('1');
		await userEvent.click(button('Allow'));
		expect(onSelectOption.mock.calls).toEqual([
			['first', 1, 'allow'],
			['first', 1, 'allow'],
		]);

		// Another request, even one just as long and under a reader who is at the end, starts over.
		scrollToEnd();
		onSelectOption.mockClear();
		render(card('second'));
		expect(button('Allow').disabled).toBe(true);
		await new Promise((resolve) => {
			requestAnimationFrame(() => requestAnimationFrame(resolve));
		});
		expect(button('Allow').disabled).toBe(true);
		focusCard();
		await userEvent.keyboard('1');
		expect(onSelectOption).not.toHaveBeenCalled();
		scrollToEnd();
		await expect.poll(() => button('Allow').disabled).toBe(false);
	});

	it('is on at once for a request that fits, without a hint', async () => {
		await page.viewport(viewport.width, viewport.height);
		mount(
			createElement(ProviderToolRequestCard, {
				request: toolRequest({ changes: [] }),
				onSelectOption: vi.fn(),
			}),
		);
		expect(button('Allow').disabled).toBe(false);
		expect(hint()).toBeNull();
	});

	it('waits for the end of a long approval from an older Mac too', async () => {
		await page.viewport(viewport.width, viewport.height);
		mount(
			createElement(ProviderApprovalCard, {
				request: {
					kind: 'providerApproval',
					requestId: 'old',
					expiresLabel: 'Expires in 5m',
					status: 'waiting',
					offer: { title: 'Run', subject: longText, options: [...toolRequestOptions] },
				},
				onSelectOption: vi.fn(),
			}),
		);
		expect(button('Allow').disabled).toBe(true);
		expectWholeWithinViewport();
		scrollToEnd();
		await expect.poll(() => button('Allow').disabled).toBe(false);
	});
});

it('chooses by digit only from inside the card, without a modifier and never twice', async () => {
	const onSelectOption = vi.fn();
	mount(
		createElement(
			'div',
			null,
			createElement('input', { 'aria-label': 'Outside' }),
			createElement(ProviderToolRequestCard, {
				request: toolRequest({ changes: [], options: [...toolRequestOptions, lastingAllow] }),
				onSelectOption,
			}),
		),
	);
	await userEvent.click(page.getByLabelText('Outside'));
	await userEvent.keyboard('1');
	focusCard();
	await userEvent.keyboard('{Control>}2{/Control}');
	await userEvent.keyboard('7');
	expect(onSelectOption).not.toHaveBeenCalled();

	// The menu opens over the card, so its keys are its own, also before the focus moves into it.
	await userEvent.click(button('More allow scopes'));
	await expect.element(page.getByRole('menuitem', { name: 'Always allow' })).toBeVisible();
	button('More allow scopes').dispatchEvent(
		new KeyboardEvent('keydown', { key: '2', bubbles: true, cancelable: true }),
	);
	expect(onSelectOption).not.toHaveBeenCalled();
	await userEvent.keyboard('2');
	expect(onSelectOption).not.toHaveBeenCalled();
	await userEvent.keyboard('{Escape}');
	await expect.element(page.getByRole('menuitem')).not.toBeInTheDocument();
	focusCard();

	// A lasting permission asks first, and a digit typed in that dialog chooses nothing.
	await userEvent.keyboard('4');
	const dialog = page.getByRole('alertdialog');
	await expect.element(dialog).toBeVisible();
	expect(dialog.element().textContent).toContain('Edit two files');
	expect(dialog.element().textContent).toContain('write_to_file');
	await userEvent.keyboard('1');
	expect(onSelectOption).not.toHaveBeenCalled();
	await expect.element(page.getByRole('button', { name: 'Allow persistently' })).toBeEnabled();
	await userEvent.click(page.getByRole('button', { name: 'Allow persistently' }));
	expect(onSelectOption.mock.calls).toEqual([['tool-request', 4, 'allow']]);
});

it.each([
	['a name with a hidden character', 'arg\u202ename', 'Input · arg<U+202E>name'],
	['a name like one of the dialog’s own', 'Saved in', 'Input · Saved in'],
	['a blank name', ' \n', 'Input'],
	['an empty name', '', 'Input'],
])('confirms a lasting permission with %s shown for what it is', async (_name, member, label) => {
	mount(
		createElement(ProviderToolRequestCard, {
			request: toolRequest({
				title: 'Run\u200b it',
				tool: 'tool\u3164',
				input: { kind: 'reported', json: JSON.stringify({ [member]: 'val\u202etext' }) },
				changes: [],
				options: [...toolRequestOptions, lastingAllow],
			}),
			onSelectOption: vi.fn(),
		}),
	);
	focusCard();
	await userEvent.keyboard('4');
	const dialog = page.getByRole('alertdialog');
	await expect.element(dialog).toBeVisible();
	const texts = (selector: string): (string | null)[] =>
		Array.from(dialog.element().querySelectorAll(selector), (element) => element.textContent);
	expect(texts('dt')).toEqual(['Tool', label, 'Saved in']);
	expect(texts('dd')).toEqual(['tool<U+3164>', 'val<U+202E>text', 'Rules file']);
	expect(dialog.element().textContent).toContain('Run<U+200B> it');
});

it('starts the next request at its beginning when one card at a time is shown', async () => {
	const requests = ['first', 'second'].map((id) =>
		toolRequest({ title: `Request ${id}`, texts: [longText] }, id),
	);
	const container = document.createElement('div');
	container.className = 'flex h-dvh min-w-0 flex-col';
	document.body.append(container);
	const mounted = createRoot(container);
	root = mounted;
	flushSync(() =>
		mounted.render(
			createElement(ApprovalsWorkbenchPanel, {
				organizationId: 'org',
				organizationName: 'Example',
				requests,
				pendingLogins: [],
				nextOperationId: () => 'operation',
				onDecide: vi.fn(),
				viewMode: 'focus',
			}),
		),
	);
	await expect.element(page.getByRole('button', { name: 'Allow', exact: true })).toBeDisabled();
	scrollToEnd();
	await expect.poll(() => button('Allow').disabled).toBe(false);
	document.querySelector<HTMLElement>('[data-approval-row="second"]')?.click();
	await expect
		.poll(() =>
			document.querySelector('[data-sb-approval-card]')?.getAttribute('data-sb-approval-card'),
		)
		.toBe('second');
	await new Promise((resolve) => {
		requestAnimationFrame(() => requestAnimationFrame(resolve));
	});
	expect(button('Allow').disabled).toBe(true);
});

it('shows a new, an old and an unknown kind side by side', async () => {
	const requests: ApprovalRequestRecord[] = [
		toolRequest({}, 'new'),
		{
			kind: 'providerApproval',
			requestId: 'old',
			expiresLabel: 'Expires in 5m',
			status: 'waiting',
			offer: { title: 'Run', options: [...toolRequestOptions] },
		},
		{
			kind: 'unknownApproval',
			rawKind: 'futureRequest',
			requestId: 'unknown',
			expiresLabel: 'Expires in 5m',
			status: 'waiting',
		},
	];
	await page.viewport(phone.width, phone.height);
	mount(
		createElement(ApprovalsWorkbenchPanel, {
			organizationId: 'org',
			organizationName: 'Example',
			requests,
			pendingLogins: [],
			nextOperationId: () => 'operation',
			onDecide: vi.fn(),
			selectedRequestId: 'new',
		}),
	);
	await expect.poll(() => document.querySelectorAll('[data-sb-approval-card]').length).toBe(3);
	const buttonsOf = (id: string): number =>
		document.querySelectorAll(`[data-sb-approval-card="${id}"] button`).length;
	expect([buttonsOf('new'), buttonsOf('old'), buttonsOf('unknown')]).toEqual([3, 3, 0]);
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(phone.width);
});

describe('a very large request on a phone', () => {
	it.each([
		['1 MB of unbroken text', { texts: ['x'.repeat(1_000_000)] }],
		['1 MB of lines', { texts: ['one short line\n'.repeat(66_667)] }],
		[
			'5,000 changes',
			{
				changes: Array.from({ length: 5000 }, (_, index) => ({
					path: `/src/${'deep-folder/'.repeat(8)}file-${String(index)}.ts`,
					oldText: `before ${String(index)}`,
					newText: `after ${String(index)}`,
				})),
			},
		],
	])('shows %s whole, without overflow or a scroll area', async (_name, offer) => {
		await page.viewport(phone.width, phone.height);
		const started = performance.now();
		mount(
			createElement(ProviderToolRequestCard, {
				request: toolRequest(offer),
				onSelectOption: vi.fn(),
			}),
		);
		// Forces the layout, so the time covers what a person waits for.
		expect(button('Allow').disabled).toBe(true);
		expect(document.documentElement.scrollHeight).toBeGreaterThan(50_000);
		expect(performance.now() - started).toBeLessThan(5000);
		expectWholeWithinViewport();
		if ('changes' in offer) {
			expect(document.querySelectorAll('[data-sb-tool-change]')).toHaveLength(5000);
		} else {
			expect(document.querySelector('[data-sb-literal-text="tool-text"]')?.textContent).toBe(
				offer.texts[0],
			);
		}
		scrollToEnd();
		await expect.poll(() => button('Allow').disabled).toBe(false);
	});
});

it('wraps long names, paths and button labels instead of cutting them', async () => {
	await page.viewport(phone.width, phone.height);
	const long =
		'Yes, and don’t ask again for commands that start with git-push-to-the-remote '.repeat(4);
	mount(
		createElement(ProviderToolRequestCard, {
			request: toolRequest({
				title: 'T'.repeat(400),
				tool: 'n'.repeat(400),
				input: { kind: 'reported', json: JSON.stringify({ ['k'.repeat(400)]: 'v'.repeat(400) }) },
				locations: [{ path: '/p'.repeat(200), line: 7 }],
				attachments: [{ kind: 'resource', name: 'a'.repeat(400), size: 5 }],
				options: toolRequestOptions.map((option) => ({ ...option, label: long + option.label })),
			}),
			onSelectOption: vi.fn(),
		}),
	);
	expectWholeWithinViewport();
});

it('says that a question answer is too long, by how much, and does not send it', async () => {
	const onSubmit = vi.fn();
	mount(
		createElement(ProviderQuestionCard, {
			request: {
				kind: 'providerQuestion',
				requestId: 'question',
				expiresLabel: 'Expires in 5m',
				status: 'waiting',
				offer: {
					prompt: 'Notes?',
					fields: [{ kind: 'text', fieldId: 1, label: 'Notes', required: true }],
				},
			},
			onSubmit,
			onDecline: vi.fn(),
		}),
	);
	const envelope = JSON.stringify({
		kind: 'answered',
		fields: [{ fieldId: 1, value: { kind: 'text', value: '' } }],
	}).length;
	// Counted as encoded: `命` is one character and three bytes.
	const longest = `命${'x'.repeat(QUESTION_ANSWER_MAX_BYTES - envelope - 3)}`;
	const input = page.getByLabelText('Notes');
	await input.fill(`${longest}xx`);
	const alert = page.getByRole('alert');
	await expect.element(alert).toHaveTextContent('Your answer is 2 bytes too long to send.');
	expect(button('Submit answer').disabled).toBe(true);
	expect(button('Decline').disabled).toBe(false);
	await input.fill(longest);
	await expect.element(alert).not.toBeInTheDocument();
	await userEvent.click(button('Submit answer'));
	expect(onSubmit).toHaveBeenCalledWith('question', { 1: longest });
});
