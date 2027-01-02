/// <reference lib="es2024.promise" />
import {
	AgentSurfacePlacementSchema,
	decideAgentAsk,
	agentSurfacePlacementStorageKey,
	createAgentTaskMemory,
	createAgentTaskStore,
	type AgentTaskMemory,
} from '@agent-collaboration/switchboard-genui';
import type { CDPSession } from '@vitest/browser-playwright';
import { createElement, StrictMode, Profiler } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { cdp, page, userEvent } from 'vitest/browser';

import {
	signedInNavigationStateSchema,
	type SignedInNavigationState,
} from '#sign-in-core/contracts/sign-in-navigation';
import {
	AgentSurfaceHostHarness,
	createScriptedTransport,
	type ScriptedAnswer,
	type AgentSurfaceHostHarnessProps,
} from '#sign-in-core/pages/islands/agent-surface/agent-surface-host-test-harness';
import { clearAgentSurfaceForPerson } from '#sign-in-core/pages/islands/agent-surface/agent-surface-lifecycle';
import { scriptedBoardCentral } from '#sign-in-core/pages/islands/board-central-test-harness';

import type { AgentLocalSearch } from './agent-local-search';
import { AgentSurfaceHost } from './agent-surface-host';
import { publicAgentLocation, type PublishedAgentLocationInput } from './use-agent-location';

const DESKTOP_VIEWPORT = { width: 1440, height: 900 } as const;
const PERSON_ID = 'person-synthetic-avery';
const PLACEMENT_KEY_PREFIX = `switchboard:agent-surface:v1:${PERSON_ID}:`;
const NORTH = {
	organizationId: '019f0000-0000-7000-8000-0000000000a1',
	organizationName: 'North Organization',
	role: 'owner',
} as const;
const SOUTH = {
	organizationId: '019f0000-0000-7000-8000-0000000000b2',
	organizationName: 'South Organization',
	role: 'owner',
} as const;
function navigationIn(organization: typeof NORTH | typeof SOUTH): SignedInNavigationState {
	return signedInNavigationStateSchema.parse({
		page: '/approvals',
		destinations: ['/approvals', '/me', '/people'],
		activeOrganization: organization,
		choices: [NORTH, SOUTH],
		showOrganizationAdmin: true,
		accountEmail: 'avery@example.invalid',
		personId: PERSON_ID,
	});
}
let idSequence = 0;
function nextSyntheticId(): string {
	idSequence += 1;
	return `019f0000-0000-7000-8000-${idSequence.toString(16).padStart(12, '0')}`;
}
const mountedRoots: Root[] = [];
let scripted = createScriptedTransport();
const navigatedTo: string[] = [];
let storageWrites: MockInstance<(key: string, value: string) => void>;
let lockRequests: MockInstance;
function mountHost(
	overrides: Partial<AgentSurfaceHostHarnessProps> = {},
	observeCommit?: () => void,
): {
	readonly rerender: (next: Partial<AgentSurfaceHostHarnessProps>) => void;
	readonly unmount: () => void;
} {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	const base: AgentSurfaceHostHarnessProps = {
		navigation: navigationIn(NORTH),
		transport: scripted.transport,
		onNavigate: (href): void => {
			navigatedTo.push(href);
		},
		createId: nextSyntheticId,
	};
	const render = (next: Partial<AgentSurfaceHostHarnessProps>): void => {
		flushSync(() => {
			const host = createElement(AgentSurfaceHostHarness, { ...base, ...overrides, ...next });
			root.render(
				observeCommit
					? createElement(
							StrictMode,
							null,
							createElement(Profiler, { id: 'agent', onRender: observeCommit }, host),
						)
					: host,
			);
		});
	};
	render({});
	return {
		rerender: render,
		unmount: (): void => {
			root.unmount();
			container.remove();
		},
	};
}
beforeEach(() => {
	localStorage.clear();
	scripted = createScriptedTransport();
	navigatedTo.length = 0;
	storageWrites = vi.spyOn(Storage.prototype, 'setItem');
	lockRequests = vi.spyOn(navigator.locks, 'request');
});
afterEach(async () => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	localStorage.clear();
	vi.restoreAllMocks();
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
});
function supportsMediaEmulation(session: unknown): session is Pick<CDPSession, 'send'> {
	return (
		typeof session === 'object' &&
		session !== null &&
		'send' in session &&
		typeof session.send === 'function'
	);
}
function requireElement(selector: string): HTMLElement {
	const element = document.querySelector(selector);
	if (!(element instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
	return element;
}
function surface(): HTMLElement {
	return requireElement('[data-agent-surface]');
}
function liveRegionText(): string {
	return requireElement('[data-agent-surface] [role="status"]').textContent ?? '';
}
const askInput = (): ReturnType<typeof page.getByRole> =>
	page.getByRole('combobox', { name: 'Ask Switchboard' });
function pressCommandK(): void {
	const shortcut = new KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true });
	window.dispatchEvent(shortcut);
	expect(shortcut.defaultPrevented).toBe(true);
}
function focusedAsk(): HTMLInputElement {
	const input = document.activeElement;
	if (
		!(input instanceof HTMLInputElement) ||
		!input.isConnected ||
		!input.hasAttribute('data-agent-surface-autofocus')
	)
		throw new Error('Expected a connected, focused ask input');
	expect(input.enterKeyHint).toBe('send');
	return input;
}

async function openWithShortcut(): Promise<void> {
	await userEvent.keyboard('{Control>}k{/Control}');
	await expect.element(askInput()).toHaveFocus();
}
async function askAndStream(prompt: string): Promise<ScriptedAnswer> {
	const asked = scripted.answers.length;
	await userEvent.fill(askInput(), prompt);
	await userEvent.keyboard('{Enter}');
	await expect.poll(() => scripted.answers.length).toBe(asked + 1);
	const answer = scripted.answers.at(-1);
	if (answer === undefined) throw new Error('No ask was sent');
	return answer;
}
async function finishNewWorkspaceDraft(answer: ScriptedAnswer): Promise<void> {
	answer.push({
		type: 'propose-card',
		cardKind: 'createWorkspace',
		targetRef: null,
		preparedActionId: null,
	});
	answer.push({ type: 'fill', fieldId: 'name', value: 'staging-macs' });
	answer.push({ type: 'fill', fieldId: 'description', value: 'Mac runners' });
	answer.push({ type: 'done' });
	await expect
		.element(page.getByRole('textbox', { name: 'Workspace name' }))
		.toHaveValue('staging-macs');
}
async function askForDraft(): Promise<void> {
	await finishNewWorkspaceDraft(await askAndStream('new workspace for the staging Macs'));
}
function parsesAsPlacement(serialized: string): boolean {
	try {
		const parsed: unknown = JSON.parse(serialized);
		return AgentSurfacePlacementSchema.safeParse(parsed).success;
	} catch {
		return false;
	}
}
function expectNoTaskInBrowserStorage(taskTexts: readonly string[]): void {
	const writes = storageWrites.mock.calls.map(([storedKey, value]) => ({ storedKey, value }));
	expect(writes.filter(({ storedKey }) => !storedKey.startsWith(PLACEMENT_KEY_PREFIX))).toEqual([]);
	expect(writes.filter(({ value }) => !parsesAsPlacement(value))).toEqual([]);
	for (const text of taskTexts) {
		expect(writes.filter(({ value }) => value.includes(text))).toEqual([]);
		expect(
			Object.keys(localStorage).filter(
				(storedKey) => localStorage.getItem(storedKey)?.includes(text) === true,
			),
		).toEqual([]);
	}
	expect(lockRequests).not.toHaveBeenCalled();
}
const RESTING_TRIGGER_NAME = /^Ask Switchboard…\s*⌘K$/u;
function restingTrigger(): ReturnType<typeof page.getByRole> {
	return page.getByRole('button', { name: RESTING_TRIGGER_NAME });
}
function draftChip(): ReturnType<typeof page.getByRole> {
	return page.getByRole('button', { name: /Draft · New workspace/u });
}
async function expectFoldedInPane(): Promise<void> {
	await expect.poll(() => surface().dataset['agentOpenness']).toBe('folded');
	expect(surface().dataset['agentPresentation']).toBe('pane-line');
	const rect = surface().getBoundingClientRect();
	expect(rect.width).toBe(0);
	expect(rect.height).toBe(0);
	expect(document.querySelector('[data-agent-surface-reopen]')).toBeNull();
	await expect.element(restingTrigger()).toHaveAttribute('aria-expanded', 'false');
}
function openLocationMenu(): Element | null {
	return document.querySelector('[data-slot="dropdown-menu-content"]');
}
async function moveTo(location: 'In pane' | 'Dock'): Promise<void> {
	await expect.poll(openLocationMenu).toBeNull();
	await userEvent.click(page.getByRole('button', { name: 'Agent location' }));
	const menu = page.getByRole('menu', { name: 'Agent location' });
	await expect.element(menu).toBeVisible();
	await userEvent.click(menu.getByRole('menuitemradio', { name: location }));
	await expect.poll(openLocationMenu).toBeNull();
}
async function tabTo(name: string): Promise<void> {
	await userEvent.keyboard('{Tab}');
	const active = document.activeElement;
	const label =
		(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
			? active.labels?.[0]?.textContent
			: null) ??
		active?.getAttribute('aria-label') ??
		(active?.textContent ?? '').trim();
	expect(label).toBe(name);
}

describe('AgentSurfaceHost in real Chromium (task in memory per D20)', () => {
	it.each([true, false])(
		'opens the phone sheet from a scrolled page without moving it (deferred: %s)',
		async (deferred) => {
			await page.viewport(390, 844);
			mountHost({ deferred });
			const main = requireElement('main');
			const spacer = document.createElement('div');
			spacer.className = 'min-h-screen';
			main.append(spacer, spacer.cloneNode());
			window.scrollTo({ top: 500, behavior: 'instant' });
			expect(window.scrollY).toBeGreaterThan(200);

			await userEvent.click(page.getByRole('button', { name: 'Ask Switchboard' }));
			await expect.element(askInput()).toHaveFocus();
			await Promise.all(
				surface()
					.getAnimations({ subtree: true })
					.map((animation) => animation.finished),
			);
			expect(surface().dataset['agentPresentation']).toBe('sheet');
			const rect = surface().getBoundingClientRect();
			expect(rect.top).toBeGreaterThanOrEqual(0);
			expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight);
			expect(window.scrollY).toBe(500);
			expect(document.activeElement).toBe(askInput().element());
		},
	);

	it.each(['body', 'page field'])(
		'opens a deferred phone sheet on the first tap with %s focus and returns to the phone trigger',
		async (initialFocus) => {
			await page.viewport(390, 844);
			mountHost({ deferred: true });
			const trigger = requireElement('[data-sb-phone-agent-fab]');
			expect(document.querySelector('[data-agent-surface]')).toBeNull();
			const previouslyFocused =
				initialFocus === 'body'
					? document.body
					: requireElement('input[aria-label="Filter approvals"]');
			if (initialFocus === 'page field') previouslyFocused.focus();
			expect(document.activeElement).toBe(previouslyFocused);
			// A tap need not focus the button before the click handler runs.
			trigger.click();
			await expect.element(askInput()).toHaveFocus();
			const actions = requireElement('[data-agent-quick-actions]');
			expect(
				Array.from(actions.querySelectorAll('button'), (button) => button.textContent?.trim()),
			).toEqual(['Approvals', 'New workspace', 'Security']);
			expect(actions.scrollWidth).toBeLessThanOrEqual(actions.clientWidth);
			await userEvent.click(page.getByRole('button', { name: 'Minimize', exact: true }));
			await expect.poll(() => document.activeElement).toBe(trigger);
		},
	);
	it('returns focus to the phone trigger when the sheet closes before the agent loads', async () => {
		await page.viewport(390, 844);
		const delayed = Promise.withResolvers<{ default: typeof AgentSurfaceHost }>();
		mountHost({ deferred: true, loadHost: () => delayed.promise });
		const trigger = requireElement('[data-sb-phone-agent-fab]');
		trigger.click();
		const boot = focusedAsk();
		expect(boot.isConnected).toBe(true);
		expect(document.querySelector('[data-agent-quick-actions]')).toBeNull();
		await userEvent.keyboard('{Escape}');
		expect(document.activeElement).toBe(trigger);
		await expect.poll(() => getComputedStyle(trigger).opacity).toBe('1');
		// Loading late must not take the focus back.
		delayed.resolve({ default: AgentSurfaceHost });
		await expect.poll(() => boot.isConnected).toBe(false);
		expect(document.activeElement).toBe(trigger);
	});
	it('navigates and folds from quick actions, and opens an empty workspace draft locally for admins', async () => {
		const host = mountHost({
			navigation: { ...navigationIn(NORTH), showOrganizationAdmin: false },
		});
		await openWithShortcut();
		const actions = page.elementLocator(requireElement('[data-agent-quick-actions]'));
		expect(actions.element().textContent).not.toContain('New workspace');
		await userEvent.click(actions.getByRole('button', { name: 'Approvals', exact: true }));
		await expectFoldedInPane();
		await openWithShortcut();
		await userEvent.click(actions.getByRole('button', { name: 'Security', exact: true }));
		await expectFoldedInPane();
		expect(navigatedTo).toEqual(['/approvals', '/me']);
		host.rerender({ navigation: navigationIn(NORTH) });
		await openWithShortcut();
		await userEvent.click(page.getByRole('button', { name: 'New workspace', exact: true }));
		await expect.element(page.getByRole('textbox', { name: 'Workspace name' })).toHaveValue('');
		expect(document.querySelector('[data-agent-quick-actions]')).toBeNull();
		expect(scripted.answers).toHaveLength(0);
		expect(navigatedTo).toEqual(['/approvals', '/me']);
	});
	it('opens with ⌘K from a page field without changing it, and the page stays clickable (R1)', async () => {
		mountHost();
		const pageField = page.getByRole('textbox', { name: 'Filter approvals' });
		await userEvent.click(pageField);
		await openWithShortcut();
		await expect.element(pageField).toHaveValue('pending');
		await expect
			.element(page.getByRole('button', { name: 'Agent open · Esc to fold' }))
			.toHaveAttribute('aria-expanded', 'true');
		expect(requireElement('main').inert).toBe(false);
		await userEvent.click(page.getByRole('button', { name: 'Open approval' }));
		expect(requireElement('[data-test-approvals-opened]').textContent).toBe('1');
		expect(surface().dataset['agentOpenness']).toBe('open');
	});
	it.each(['keyboard', 'pointer', 'settle'])(
		'restores ask focus after %s while retaining Cancel',
		async (method) => {
			mountHost();
			await openWithShortcut();
			const answer = await askAndStream('Explain this queue');
			const stop = page.getByRole('button', { name: 'Stop', exact: true });
			await expect.element(stop).toBeEnabled();
			expect(stop.elements()).toHaveLength(1);
			await expect.element(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
			if (method === 'pointer') await userEvent.click(stop);
			else {
				const button = stop.element();
				if (!(button instanceof HTMLButtonElement)) throw new Error('Missing Stop');
				button.focus();
				expect(document.activeElement).toBe(button);
				if (method === 'keyboard') await userEvent.keyboard('{Enter}');
				else {
					answer.push({ type: 'reply', textDelta: 'All clear' });
					answer.push({ type: 'done' });
				}
			}
			await expect.element(page.getByRole('button', { name: 'Send message' })).toBeDisabled();
			await expect.element(askInput()).toHaveFocus();
			expect(answer.signal.aborted).toBe(method !== 'settle');
		},
	);
	it('keeps the thinking signal steady with reduced motion and clears the row on the first text', async () => {
		const session: unknown = cdp();
		if (!supportsMediaEmulation(session))
			throw new Error('Chromium media emulation requires a CDP session');
		await session.send('Emulation.setEmulatedMedia', {
			features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
		});
		try {
			mountHost();
			await openWithShortcut();
			const answer = await askAndStream('Explain my current workspace');
			await expect.poll(() => document.querySelectorAll('[data-agent-working]').length).toBe(1);
			for (const node of document.querySelectorAll('[data-agent-working] > span'))
				expect(getComputedStyle(node).animationName).toBe('none');
			answer.push({ type: 'reply', textDelta: 'Here it is.' });
			await expect.poll(() => document.querySelector('[data-agent-thinking]')).toBeNull();
		} finally {
			await session.send('Emulation.setEmulatedMedia', { features: [] });
		}
	});
	it('shows “Go to Approvals” for “appro” with no network call and goes there on Enter (R2)', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch');
		mountHost();
		await openWithShortcut();
		await userEvent.fill(askInput(), 'appro');
		await expect.element(page.getByRole('option', { name: 'Go to Approvals' })).toBeVisible();
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(scripted.answers).toHaveLength(0);
		// The first match is highlighted as it appears, so Enter alone goes there.
		await expect
			.element(page.getByRole('option', { name: 'Go to Approvals' }))
			.toHaveAttribute('aria-selected', 'true');
		await userEvent.keyboard('{Enter}');
		expect(navigatedTo).toEqual(['/approvals']);
		await expectFoldedInPane();
		expect(scripted.answers).toHaveLength(0);
		expect(fetchSpy).not.toHaveBeenCalled();
		await userEvent.keyboard('{Escape}');
		await expectFoldedInPane();
		expect(draftChip().elements()).toEqual([]);
	});
	it('uses the send button for a selected match or a new message and marks incoming fields in place', async () => {
		mountHost();
		await openWithShortcut();
		const send = page.getByRole('button', { name: 'Send message' });
		await expect.element(send).toBeDisabled();
		await userEvent.fill(askInput(), 'appro');
		await userEvent.click(page.getByRole('button', { name: 'Open Go to Approvals' }));
		expect(navigatedTo).toEqual(['/approvals']);
		expect(scripted.answers).toHaveLength(0);
		await openWithShortcut();
		await userEvent.fill(askInput(), 'Draft a workspace');
		askInput()
			.element()
			.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
		await userEvent.keyboard('{Enter}');
		await userEvent.click(send);
		expect(scripted.answers).toHaveLength(0);
		askInput()
			.element()
			.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
		const sendColor = getComputedStyle(send.element()).backgroundColor;
		await userEvent.click(send);
		const working = page.getByRole('button', { name: 'Stop' });
		await expect.element(working).toBeEnabled();
		const button = working.element();
		const dots = document.querySelectorAll('[data-agent-thinking] [data-agent-working] > span');
		expect(dots).toHaveLength(3);
		expect(getComputedStyle(button).opacity).toBe('1');
		expect(button.classList.contains('bg-elevated')).toBe(true);
		expect(button.classList.contains('text-foreground')).toBe(true);
		await expect.poll(() => getComputedStyle(button).backgroundColor).not.toBe(sendColor);
		const stopIcon = button.querySelector('svg.lucide-square');
		if (!stopIcon) throw new Error('Missing Stop icon');
		const fill = getComputedStyle(stopIcon).fill;
		expect(fill).toBe(getComputedStyle(button).color);
		expect(fill).not.toBe(getComputedStyle(button).backgroundColor);
		for (const dot of dots) {
			const panel = dot.closest('[data-agent-surface]');
			if (!panel) throw new Error('Thinking signal is outside the agent surface');
			expect(getComputedStyle(dot).backgroundColor).not.toBe(
				getComputedStyle(panel).backgroundColor,
			);
		}
		await expect.element(page.getByText('Thinking…', { exact: true })).toBeVisible();
		expect(requireElement('[data-agent-thinking]').hasAttribute('aria-live')).toBe(false);
		expect(scripted.answers).toHaveLength(1);
		const answer = scripted.answers[0];
		if (!answer) throw new Error('Missing submitted ask');
		expect(answer.request.prompt).toBe('Draft a workspace');
		answer.push({
			type: 'propose-card',
			cardKind: 'createWorkspace',
			targetRef: null,
			preparedActionId: 'create',
		});
		answer.push({ type: 'fill', fieldId: 'name', value: 'qa' });
		await expect.element(page.getByText('Agent · New workspace')).toBeVisible();
		const marker = '[data-sb-card-field="name"] [data-agent-field-incoming]';
		await expect.poll(() => document.querySelector(marker)?.textContent).toBe('');
		expect(requireElement(marker).querySelector('[aria-label="Filled by agent"]')).not.toBeNull();
		expect(surface().textContent).not.toContain('Workspace name incoming');
		answer.push({ type: 'done' });
		await expect.poll(() => document.querySelector(marker)).toBeNull();
		await expect.element(page.getByRole('img', { name: 'Filled by agent' })).toBeVisible();
		await userEvent.click(page.getByRole('button', { name: 'Cancel' }));
		await openWithShortcut();
		await expect.element(page.getByText('Agent · Ask anything')).toBeVisible();
	});
	it('sends exactly one ask on Enter with nothing selected and starts the task in memory only (R2, D20)', async () => {
		mountHost();
		await openWithShortcut();
		const answer = await askAndStream('new workspace for the staging Macs');
		expect(scripted.answers).toHaveLength(1);
		expect(answer.request.prompt).toBe('new workspace for the staging Macs');
		expect(answer.request.organizationId).toBe(NORTH.organizationId);
		await expect.element(page.getByRole('log', { name: 'Task exchange' })).toBeVisible();
		expectNoTaskInBrowserStorage(['new workspace for the staging Macs']);
	});
	it('opens the card slot only when the draft arrives, labelling You and Agent and inviting a reply (Rule 9)', async () => {
		mountHost();
		await openWithShortcut();
		const answer = await askAndStream('new workspace for the staging Macs');
		answer.push({ type: 'reply', textDelta: 'Drafting a workspace' });
		await expect.element(page.getByText('Drafting a workspace')).toBeVisible();
		expect(document.querySelector('[data-agent-card-slot]')).toBeNull();
		await expect.element(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
		expect(requireElement('[data-agent-you] [data-agent-who]').textContent).toBe('You');
		expect(requireElement('[data-agent-says] [data-agent-who]').textContent).toBe('Agent');
		await expect.element(askInput()).toHaveAttribute('placeholder', 'Waiting for the agent…');
		await finishNewWorkspaceDraft(answer);
		const cardSlot = requireElement('[data-agent-card-slot]');
		expect(cardSlot.querySelector('[data-agent-task-card]')).not.toBeNull();
		expect(getComputedStyle(cardSlot).animationName).toBe('agent-card-slot-open');
		expect(getComputedStyle(requireElement('[data-agent-card-reveal] > *')).animationName).toBe(
			'agent-card-grow',
		);
		expect(requireElement('[data-agent-says] [data-agent-who]').textContent).toBe('Agent');
		await expect
			.element(askInput())
			.toHaveAttribute('placeholder', 'Reply, or edit the card directly…');
	});
	it('keeps a reply with no card out of the card slot, with Cancel still in reach (Rule 9)', async () => {
		mountHost();
		await openWithShortcut();
		const answer = await askAndStream('what can you do here?');
		answer.push({ type: 'reply', textDelta: 'I can draft workspaces.' });
		answer.push({ type: 'done' });
		await expect.poll(liveRegionText).toBe('Answer ready');
		expect(document.querySelector('[data-agent-card-slot]')).toBeNull();
		expect(requireElement('[data-agent-says]').textContent).toBe('AgentI can draft workspaces.');
		await expect.element(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
		await expect
			.element(askInput())
			.toHaveAttribute('placeholder', 'Ask, or tell me what to fill…');
	});
	it('folds on Escape keeping unsent text, and leaves a confirm dialog’s Escape to the dialog (R3)', async () => {
		mountHost();
		await openWithShortcut();
		await userEvent.fill(askInput(), 'unsent words');
		const confirm = document.createElement('div');
		confirm.setAttribute('role', 'alertdialog');
		document.body.append(confirm);
		await userEvent.keyboard('{Escape}');
		expect(surface().dataset['agentOpenness']).toBe('open');
		confirm.remove();
		await userEvent.click(askInput());
		await userEvent.keyboard('{Escape}');
		expect(surface().dataset['agentOpenness']).toBe('folded');
		await expect.element(restingTrigger()).toHaveAttribute('aria-expanded', 'false');
		await openWithShortcut();
		await expect.element(askInput()).toHaveValue('unsent words');
	});
	it('keeps one streaming answer through pane and docked, then folds out of the dock to the draft chip (R4, R5, R8)', async () => {
		mountHost();
		await openWithShortcut();
		const answer = await askAndStream('new workspace for the staging Macs');
		answer.push({ type: 'reply', textDelta: 'Drafting a workspace' });
		await expect.element(page.getByText('Drafting a workspace')).toBeVisible();
		await moveTo('Dock');
		expect(surface().dataset['agentPresentation']).toBe('dock-column');
		expect(requireElement('[data-agent-header]').hasAttribute('data-agent-drag-handle')).toBe(
			false,
		);
		expect(surface().hasAttribute('data-agent-x')).toBe(false);
		expect(surface().hasAttribute('data-agent-y')).toBe(false);
		answer.push({ type: 'reply', textDelta: ' for the staging Macs.' });
		await expect
			.element(page.getByText('Drafting a workspace for the staging Macs.'))
			.toBeVisible();
		expect(scripted.answers).toHaveLength(1);
		expect(answer.signal.aborted).toBe(false);
		await finishNewWorkspaceDraft(answer);
		await expect.poll(liveRegionText).toBe('Agent filled Name and Description');
		await expect.element(page.getByRole('img', { name: 'Filled by agent' }).first()).toBeVisible();
		expect(draftChip().elements()).toEqual([]);
		await userEvent.click(page.getByRole('button', { name: 'Minimize', exact: true }));
		await expectFoldedInPane();
		expect(surface().dataset['agentLocation']).toBe('docked');
		expect(requireElement('[data-sb-agent-dock]').getBoundingClientRect().width).toBe(0);
		await expect.element(draftChip()).toBeVisible();
		expect(
			localStorage.getItem(agentSurfacePlacementStorageKey(PERSON_ID, NORTH.organizationId)),
		).toContain('docked');
		expectNoTaskInBrowserStorage(['staging-macs', 'Drafting a workspace']);
		await userEvent.click(draftChip());
		await expect.poll(() => surface().dataset['agentPresentation']).toBe('dock-column');
		await expect
			.element(page.getByRole('textbox', { name: 'Workspace name' }))
			.toHaveValue('staging-macs');
	});
	it('walks input, exchange, fields, actions, then location and minimize controls; minimizing returns focus (R8)', async () => {
		mountHost();
		const pageField = page.getByRole('textbox', { name: 'Filter approvals' });
		await userEvent.click(pageField);
		await openWithShortcut();
		await askForDraft();
		await userEvent.click(askInput());
		await tabTo('Task exchange');
		await tabTo('Workspace name');
		await tabTo('Description');
		await tabTo('Cancel');
		await tabTo('Create workspace');
		await tabTo('Agent location');
		await tabTo('Minimize');
		await userEvent.keyboard('{Enter}');
		await expect.element(pageField).toHaveFocus();
	});
	it('keeps the edited draft and exchange through fold and reopen, without writing them to browser storage (R6, D20)', async () => {
		mountHost();
		await openWithShortcut();
		await askForDraft();
		await userEvent.fill(page.getByRole('textbox', { name: 'Description' }), 'Edited by Avery');
		await userEvent.keyboard('{Escape}');
		await expectFoldedInPane();
		await expect.element(draftChip()).toBeVisible();
		await userEvent.click(page.getByRole('button', { name: 'Open approval' }));
		await openWithShortcut();
		expect(draftChip().elements()).toEqual([]);
		await expect
			.element(page.getByRole('textbox', { name: 'Workspace name' }))
			.toHaveValue('staging-macs');
		await expect
			.element(page.getByRole('textbox', { name: 'Description' }))
			.toHaveValue('Edited by Avery');
		await expect.element(page.getByText('new workspace for the staging Macs')).toBeVisible();
		expectNoTaskInBrowserStorage(['Edited by Avery', 'staging-macs', 'new workspace']);
	});
	it('starts the next page load with no task: nothing was kept in the browser (D20)', async () => {
		const firstPage = mountHost();
		await openWithShortcut();
		await askForDraft();
		firstPage.unmount();
		mountHost();
		await expectFoldedInPane();
		expect(draftChip().elements()).toEqual([]);
		expectNoTaskInBrowserStorage(['staging-macs']);
	});
	it('blocks asks and another Create until Check again settles the saved workspace attempt (R19)', async () => {
		const taskMemory = createAgentTaskMemory();
		const store = createAgentTaskStore({
			memory: taskMemory,
			personId: PERSON_ID,
			organizationId: NORTH.organizationId,
		});
		const checkSent = Promise.withResolvers<void>();
		const releaseCheck = Promise.withResolvers<void>();
		const central = scriptedBoardCentral({
			organizationId: NORTH.organizationId,
			script: (frame) => {
				if (central.sent.length === 1) return 'close';
				checkSent.resolve();
				const { operationId, name, description } = frame.request.envelope.body;
				return releaseCheck.promise.then(() => ({
					result: 'created',
					workspace: { workspaceId: operationId, name, description, state: 'active' },
				}));
			},
		});
		mountHost({ taskMemory, personLink: central.ports });
		await openWithShortcut();
		await askForDraft();
		const create = page.getByRole('button', { name: 'Create workspace' });
		await userEvent.fill(askInput(), 'rename it');
		await userEvent.click(create);
		const check = page.getByRole('button', { name: 'Check again' });
		await expect.element(check).toBeVisible();
		await expect.element(create).toBeDisabled();
		const saved = store.read();
		if (saved.kind !== 'active') throw new Error('Missing unconfirmed task');
		const attempt = saved.task.draft?.commitAttempt;
		if (!attempt) throw new Error('Missing create attempt');
		expect(saved.task.state.kind).toBe('unconfirmed');
		expect(saved.task.draft?.phase).toBe('unconfirmed');
		expect(decideAgentAsk(saved.task, 'rename it', nextSyntheticId)).toEqual({
			kind: 'refuse',
			reason: 'unconfirmed',
		});
		await expect.element(askInput()).toBeDisabled();
		await expect.element(askInput()).toHaveAttribute('placeholder', 'Check the result below');
		await expect.element(page.getByRole('button', { name: 'Send message' })).toBeDisabled();
		await expect
			.element(page.getByText('We couldn’t confirm whether the workspace was created.'))
			.toBeVisible();
		askInput()
			.element()
			.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		expect(scripted.answers).toHaveLength(1);
		expect(store.read()).toEqual(saved);
		expect(central.sent).toHaveLength(1);
		await userEvent.click(check);
		await expect.element(check).toBeDisabled();
		await expect
			.element(page.getByText('Checking whether the workspace was created…'))
			.toBeVisible();
		await checkSent.promise;
		expect(central.sent).toHaveLength(2);
		releaseCheck.resolve();
		await expectFoldedInPane();
		expect(
			central.sent.map((frame) => [frame.request.call, frame.request.envelope.body['operationId']]),
		).toEqual([
			['createOrganizationWorkspace', attempt.attemptId],
			['createOrganizationWorkspace', attempt.attemptId],
		]);
		expect(store.read()).toEqual({ kind: 'ended', taskId: saved.task.taskId });
		expect(draftChip().elements()).toEqual([]);
	});
	it('shows “No longer available” with Cancel when the draft’s target is gone (R6)', async () => {
		const taskMemory = createAgentTaskMemory();
		createAgentTaskStore({
			memory: taskMemory,
			personId: PERSON_ID,
			organizationId: NORTH.organizationId,
		}).startTask({
			taskId: nextSyntheticId(),
			state: { kind: 'ready' },
			turns: [],
			draft: {
				cardKind: 'approvalDecision',
				targetRef: 'approval-expired',
				fields: {},
				phase: 'ready',
				preparedActionId: null,
				commitAttempt: null,
				lastCommitError: null,
			},
			viewHandoff: null,
		});
		mountHost({ taskMemory, isTargetAvailable: (): boolean => false });
		await expectFoldedInPane();
		await expect.element(draftChip()).toBeVisible();
		await openWithShortcut();
		await expect.element(page.getByText('No longer available', { exact: true })).toBeVisible();
		await userEvent.click(page.getByRole('button', { name: 'Cancel' }));
		await expectFoldedInPane();
		expect(draftChip().elements()).toEqual([]);
	});
	it('drops a late answer for a task cancelled while it streamed; the task never comes back (R6, D29)', async () => {
		scripted = createScriptedTransport({ deliverAfterAbort: true });
		const taskMemory = createAgentTaskMemory();
		mountHost({ taskMemory });
		await openWithShortcut();
		const answer = await askAndStream('new workspace for the staging Macs');
		answer.push({ type: 'reply', textDelta: 'Half an answer' });
		await expect.element(page.getByText('Half an answer')).toBeVisible();
		await userEvent.click(page.getByRole('button', { name: 'Cancel' }));
		expect(answer.signal.aborted).toBe(true);
		const deliveredBeforeLateFrames = answer.deliveredCount();
		answer.push({
			type: 'propose-card',
			cardKind: 'createWorkspace',
			targetRef: null,
			preparedActionId: null,
		});
		answer.push({ type: 'fill', fieldId: 'name', value: 'late-name' });
		answer.push({ type: 'done' });
		await answer.finished;
		expect(answer.deliveredCount()).toBeGreaterThan(deliveredBeforeLateFrames);
		await expect.element(page.getByRole('log', { name: 'Task exchange' })).not.toBeInTheDocument();
		expect(document.body.textContent).not.toContain('late-name');
		const snapshot = createAgentTaskStore({
			memory: taskMemory,
			personId: PERSON_ID,
			organizationId: NORTH.organizationId,
		}).read();
		expect(snapshot.kind).toBe('ended');
		await expectFoldedInPane();
		expect(draftChip().elements()).toEqual([]);
	});
	it('keeps each organization’s draft to itself and drops a late answer after a switch (R7)', async () => {
		scripted = createScriptedTransport({ deliverAfterAbort: true });
		const host = mountHost();
		await openWithShortcut();
		await askForDraft();
		const lateAnswer = await askAndStream('also add a description');
		host.rerender({ navigation: navigationIn(SOUTH) });
		expect(lateAnswer.signal.aborted).toBe(true);
		const deliveredBeforeLateFrames = lateAnswer.deliveredCount();
		lateAnswer.push({ type: 'fill', fieldId: 'name', value: 'leaked-name' });
		lateAnswer.push({ type: 'done' });
		await lateAnswer.finished;
		expect(lateAnswer.deliveredCount()).toBeGreaterThan(deliveredBeforeLateFrames);
		await expectFoldedInPane();
		expect(draftChip().elements()).toEqual([]);
		expect(document.body.textContent).not.toContain('leaked-name');
		await openWithShortcut();
		expect(document.querySelector('[role="log"]')).toBeNull();
		host.rerender({ navigation: navigationIn(NORTH) });
		await expectFoldedInPane();
		await expect.element(draftChip()).toBeVisible();
		await openWithShortcut();
		await expect
			.element(page.getByRole('textbox', { name: 'Workspace name' }))
			.toHaveValue('staging-macs');
		await expect.element(page.getByRole('button', { name: 'Retry' })).toBeVisible();
		expect(document.body.textContent).not.toContain('leaked-name');
		expectNoTaskInBrowserStorage(['staging-macs', 'leaked-name']);
	});
	it('forgets every task and draft and clears every placement of the person on sign-out (R7)', async () => {
		const taskMemory: AgentTaskMemory = createAgentTaskMemory();
		const host = mountHost({ taskMemory });
		await openWithShortcut();
		await askForDraft();
		await moveTo('Dock');
		host.rerender({ navigation: navigationIn(SOUTH) });
		await openWithShortcut();
		await finishNewWorkspaceDraft(await askAndStream('south workspace'));
		await moveTo('Dock');
		localStorage.setItem('switchboard:compose-draft:v1:unrelated', '{}');
		expect(
			localStorage.getItem(agentSurfacePlacementStorageKey(PERSON_ID, SOUTH.organizationId)),
		).not.toBeNull();
		host.unmount();
		clearAgentSurfaceForPerson({ storage: localStorage, taskMemory, personId: PERSON_ID });
		const remaining = Object.keys(localStorage);
		expect(remaining.filter((storedKey) => storedKey.startsWith('switchboard:agent-'))).toEqual([]);
		expect(remaining).toContain('switchboard:compose-draft:v1:unrelated');
		for (const organization of [NORTH, SOUTH]) {
			expect(
				createAgentTaskStore({
					memory: taskMemory,
					personId: PERSON_ID,
					organizationId: organization.organizationId,
				}).read(),
			).toEqual({ kind: 'none' });
		}
		mountHost({ taskMemory });
		await expectFoldedInPane();
		expect(draftChip().elements()).toEqual([]);
	});
	it.each([
		{
			method: 'phone',
			storedLocation: 'pane',
			workbench: false,
			slot: '[data-agent-presentation="sheet"]',
		},
		{ method: 'desktop', storedLocation: 'pane', workbench: false, slot: '[data-sb-agent-pane]' },
		{
			method: 'shortcut',
			storedLocation: 'floating',
			workbench: false,
			slot: '[data-sb-agent-pane]',
		},
		{ method: 'desktop', storedLocation: 'docked', workbench: false, slot: '[data-sb-agent-dock]' },
		{ method: 'shortcut', storedLocation: 'pane', workbench: true, slot: '[data-wb-pane-slot]' },
		{
			method: 'shortcut',
			storedLocation: 'docked',
			workbench: true,
			slot: '[data-wb-surface="dock-override"]',
		},
		{
			method: 'phone',
			storedLocation: 'floating',
			workbench: true,
			slot: '[data-agent-presentation="sheet"]',
		},
	])(
		'hands a live draft directly between connected inputs via $method in $slot (stored $storedLocation)',
		async ({ method, storedLocation, workbench, slot }) => {
			await page.viewport(method === 'phone' ? 393 : 1440, 900);
			localStorage.setItem(
				agentSurfacePlacementStorageKey(PERSON_ID, NORTH.organizationId),
				JSON.stringify(
					storedLocation === 'floating'
						? {
								location: 'floating',
								openness: 'folded',
								floatingOrigin: { xPercent: 20, yPercent: 40 },
							}
						: {
								location: storedLocation,
								openness: 'folded',
							},
				),
			);
			const delayed = Promise.withResolvers<{ default: typeof AgentSurfaceHost }>();
			const commits: boolean[] = [];
			let tracking = false;
			let lateEdit = false;
			mountHost(
				{
					deferred: true,
					page: workbench ? 'workbench' : 'approvals',
					loadHost: () => delayed.promise,
				},
				() => {
					if (tracking) {
						const active = document.activeElement;
						// The host has already read initialInputText. Exercise the live DOM read, too.
						if (
							!lateEdit &&
							active instanceof HTMLInputElement &&
							document.querySelector('[data-agent-surface-portal]') &&
							!active.closest('[data-agent-surface-portal]')
						) {
							active.setRangeText('!', active.value.length, active.value.length, 'preserve');
							lateEdit = true;
						}
						commits.push(
							active instanceof HTMLInputElement &&
								active.isConnected &&
								active.hasAttribute('data-agent-surface-autofocus'),
						);
					}
				},
			);
			if (method === 'shortcut') pressCommandK();
			else
				requireElement(
					method === 'phone'
						? '[data-sb-phone-agent-fab]'
						: '[data-sb-top-bar="desktop"] [data-sb-agent-trigger]',
				).click();
			const boot = focusedAsk();
			expect(boot.closest(slot)).not.toBeNull();
			await userEvent.fill(page.elementLocator(boot), 'first draft');
			boot.blur();
			pressCommandK();
			expect(focusedAsk()).toBe(boot);
			await userEvent.keyboard('{End} now');
			expect(boot.value).toBe('first draft now');
			boot.setSelectionRange(2, 8);
			const transfers: boolean[] = [];
			const observeFocus = (event: FocusEvent): void => {
				transfers.push(
					event.relatedTarget === boot &&
						boot.isConnected &&
						document.activeElement === event.target,
				);
			};
			document.addEventListener('focus', observeFocus, true);
			try {
				tracking = true;
				delayed.resolve({ default: AgentSurfaceHost });
				await expect.poll(() => boot.isConnected).toBe(false);
				const real = focusedAsk();
				expect(real.closest(slot)).not.toBeNull();
				expect(lateEdit).toBe(true);
				expect(real.value).toBe('first draft now!');
				expect(surface().dataset['agentBooted']).toBe('true');
				expect([real.selectionStart, real.selectionEnd]).toEqual([2, 8]);
				expect(transfers).toEqual([true]);
				expect(commits.length).toBeGreaterThan(0);
				expect(commits.every(Boolean)).toBe(true);
				expect(document.querySelectorAll('[data-agent-surface]')).toHaveLength(1);
			} finally {
				tracking = false;
				document.removeEventListener('focus', observeFocus, true);
			}
		},
	);

	it('keeps an unsent draft across Escape and retires the folded loading shell', async () => {
		const delayed = Promise.withResolvers<{ default: typeof AgentSurfaceHost }>();
		mountHost({ deferred: true, loadHost: () => delayed.promise });
		const opener = requireElement('[aria-label="Filter approvals"]');
		opener.focus();
		pressCommandK();
		const boot = focusedAsk();
		await userEvent.fill(page.elementLocator(boot), 'keep this');
		await userEvent.keyboard('{Escape}');
		expect(document.activeElement).toBe(opener);
		delayed.resolve({ default: AgentSurfaceHost });
		await expect
			.poll(
				() =>
					document.querySelector('[data-agent-surface-portal] [data-agent-openness="folded"]') !==
					null,
			)
			.toBe(true);
		expect(document.querySelectorAll('[data-agent-surface-autofocus]')).toHaveLength(1);
		expect(boot.isConnected).toBe(false);
		expect(document.activeElement).toBe(opener);
		pressCommandK();
		expect(focusedAsk().value).toBe('keep this');
		expect(surface().dataset['agentBooted']).toBeUndefined();
		expect(scripted.answers).toHaveLength(0);
	});

	it.each(['Enter', 'Send'])(
		'submits once under StrictMode via %s before the host loads',
		async (method) => {
			const delayed = Promise.withResolvers<{ default: typeof AgentSurfaceHost }>();
			mountHost({ deferred: true, loadHost: () => delayed.promise }, () => {});
			pressCommandK();
			const boot = focusedAsk();
			await userEvent.fill(page.elementLocator(boot), 'Explain the queue');
			boot.dispatchEvent(
				new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }),
			);
			expect(boot.readOnly).toBe(false);
			if (method === 'Enter') await userEvent.keyboard('{Enter}{Enter}');
			else await userEvent.click(page.getByRole('button', { name: 'Send message', exact: true }));
			expect(boot.readOnly).toBe(true);
			expect(
				requireElement('button[aria-label="Agent is thinking"] [data-agent-working]').children,
			).toHaveLength(3);
			expect(scripted.answers).toHaveLength(0);
			delayed.resolve({ default: AgentSurfaceHost });
			await expect.element(askInput()).toHaveValue('');
			await expect.poll(() => scripted.answers.length).toBe(1);
			expect(scripted.answers[0]?.request.prompt).toBe('Explain the queue');
			expect(scripted.answers[0]?.signal.aborted).toBe(false);
		},
	);

	it.each(['shortcut', 'trigger'])(
		'focuses a docked Workbench synchronously on %s reopen',
		async (method) => {
			await page.viewport(1440, 900);
			localStorage.setItem(
				agentSurfacePlacementStorageKey(PERSON_ID, NORTH.organizationId),
				JSON.stringify({ location: 'docked', openness: 'folded' }),
			);
			mountHost({ page: 'workbench', deferred: true });
			await openWithShortcut();
			await userEvent.keyboard('{Escape}');
			await expect.element(page.getByText('Inspector content')).toBeVisible();
			if (method === 'shortcut') {
				window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }));
			} else {
				requireElement('[data-sb-agent-trigger="resting"]:not([aria-label])').click();
			}
			expect(document.activeElement).toBe(
				requireElement('[data-wb-surface="dock-override"] [data-agent-surface-autofocus]'),
			);
		},
	);
	it('replaces the Workbench inspector while docked and restores it when the surface leaves (R4)', async () => {
		mountHost({ page: 'workbench' });
		await expect.element(page.getByText('Inspector content')).toBeVisible();
		await openWithShortcut();
		expect(requireElement('[data-wb-pane-slot]').contains(surface())).toBe(true);
		await moveTo('Dock');
		expect(document.body.textContent).not.toContain('Inspector content');
		expect(requireElement('[data-wb-surface="dock-override"]').contains(surface())).toBe(true);
		await userEvent.click(page.getByRole('button', { name: 'Minimize', exact: true }));
		await expectFoldedInPane();
		expect(surface().dataset['agentLocation']).toBe('docked');
		await expect.element(page.getByText('Inspector content')).toBeVisible();
		expect(document.querySelector('[data-wb-surface="dock-override"]')).toBeNull();
		expect(
			requireElement('[data-sb-workbench-grid]').dataset['wbDockOverrideMode'],
		).toBeUndefined();
		await openWithShortcut();
		expect(surface().dataset['agentPresentation']).toBe('dock-column');
		expect(requireElement('[data-wb-surface="dock-override"]').contains(surface())).toBe(true);
		await moveTo('In pane');
		await expect.element(page.getByText('Inspector content')).toBeVisible();
		expect(requireElement('[data-wb-pane-slot]').contains(surface())).toBe(true);
		expect(document.querySelector('[data-wb-surface="dock-override"]')).toBeNull();
	});
});

describe('grounded agent answers', () => {
	const approvals: PublishedAgentLocationInput = {
		page: 'approvals',
		selection: null,
		listFilter: null,
		visibleItems: [],
		availableCardKinds: ['approvalDecision'],
	};
	it('forwards the current waiting rows and opens an approval without sending browser-only data', async () => {
		const onOpenApproval = vi.fn();
		const publication: PublishedAgentLocationInput = {
			...approvals,
			pendingApprovalsState: 'loaded',
			pendingApprovals: [
				{
					id: 'admit',
					kind: 'session-action',
					badgeLabel: 'Session admission',
					title: 'Admit build session?',
				},
				{
					id: 'WDJB-MJHT',
					kind: 'machine-login',
					title: 'Build host A',
					href: '/device?user_code=WDJB-MJHT',
				},
			],
			onOpenApproval,
		};
		expect(publicAgentLocation(publication)).toEqual({
			...approvals,
			knownThreads: [],
			knownLiveAgents: [],
		});
		scripted = createScriptedTransport({ mode: 'show' });
		const host = mountHost({ publication });
		await openWithShortcut();
		const answer = await askAndStream('What is waiting?');
		answer.push({
			type: 'section',
			section: { kind: 'approvalSummaryList', filter: 'all', workspaceId: null },
		});
		answer.push({ type: 'done' });
		await expect.element(page.getByText('2 pending', { exact: true })).toBeVisible();
		host.rerender({
			publication: {
				...publication,
				pendingApprovalsState: 'partial',
				pendingApprovals: publication.pendingApprovals?.slice(0, 1) ?? [],
			},
		});
		await expect.element(page.getByText('1+ pending', { exact: true })).toBeVisible();
		await userEvent.click(page.getByRole('button', { name: 'Open Admit build session?' }));
		expect(onOpenApproval).toHaveBeenCalledWith('admit');
		await expectFoldedInPane();
	});
	it('submits a clarification as a new visible ask and follows a published Machines action', async () => {
		scripted = createScriptedTransport({ mode: 'clarify' });
		mountHost({
			publication: approvals,
			navigation: {
				...navigationIn(NORTH),
				destinations: ['/approvals', '/machines'],
				showMachines: false,
			},
		});
		await openWithShortcut();
		const answer = await askAndStream('Machine reciews');
		const choice = {
			targetKind: 'general',
			targetTitle: 'Machines',
			targetSubtitle: null,
			actionLabel: 'Show',
			refinedPrompt: 'Show enrolled machines',
			destructive: false,
		} as const;
		answer.push({
			type: 'section',
			section: {
				kind: 'clarifyChoices',
				question: 'Which list?',
				choices: [
					choice,
					{ ...choice, targetTitle: 'Approvals', refinedPrompt: 'Show pending approvals' },
				],
			},
		});
		answer.push({ type: 'done' });
		await answer.finished;
		await userEvent.click(page.getByRole('button', { name: 'Show Machines' }));
		await expect.poll(() => scripted.answers.length).toBe(2);
		const followup = scripted.answers[1];
		if (!followup) throw new Error('Expected a second ask');
		expect(followup.request.prompt).toBe(choice.refinedPrompt);
		expect(document.querySelectorAll('[data-agent-you]').item(1)?.textContent).toBe(
			'You' + choice.refinedPrompt,
		);
		expect(navigatedTo).toEqual([]);
		followup.push({ type: 'view-action', action: { kind: 'go-to-page', page: 'machines' } });
		followup.push({ type: 'done' });
		await expect.poll(() => navigatedTo).toEqual(['/machines']);
	});
	it('offers Machines locally by route admission even without enrollment rights', async () => {
		const host = mountHost();
		await openWithShortcut();
		await userEvent.fill(askInput(), 'hosts');
		expect(page.getByRole('option', { name: 'Go to Machines' }).elements()).toEqual([]);
		host.rerender({
			navigation: {
				...navigationIn(NORTH),
				destinations: ['/approvals', '/machines'],
				showMachines: false,
			},
		});
		await expect.element(page.getByRole('option', { name: 'Go to Machines' })).toBeVisible();
		await userEvent.keyboard('{Enter}');
		expect(navigatedTo).toEqual(['/machines']);
		expect(scripted.answers).toHaveLength(0);
	});
	it.each([
		{ width: 390, height: 844, presentation: 'sheet' },
		{ width: 900, height: 700, presentation: 'dock-drawer' },
	])(
		'keeps inspection out of the transcript and Escape inside the drawer at $width px',
		async ({ width, height, presentation }) => {
			await page.viewport(width, height);
			localStorage.setItem(
				agentSurfacePlacementStorageKey(PERSON_ID, NORTH.organizationId),
				JSON.stringify({ location: 'docked', openness: 'folded' }),
			);
			scripted = createScriptedTransport({ mode: 'detail-drawer' });
			mountHost();
			await openWithShortcut();
			expect(surface().dataset['agentPresentation']).toBe(presentation);
			const answer = await askAndStream('Inspect the build host');
			answer.push({
				type: 'section',
				section: {
					kind: 'keyValueList',
					title: 'Host details',
					items: [{ label: 'Name', value: 'Build host A', monospace: false }],
				},
			});
			await expect.element(page.getByText('Preparing inspection details…')).toBeVisible();
			expect(document.querySelector('[data-agent-detail-drawer]')).toBeNull();
			expect(surface().textContent).not.toContain('Build host A');
			answer.push({ type: 'done' });
			const dialog = page.getByRole('dialog', { name: 'Host details' });
			await expect.element(dialog).toBeVisible();
			await expect.element(dialog.getByText('Build host A')).toBeVisible();
			expect(surface().textContent).not.toContain('Build host A');
			await userEvent.keyboard('{Escape}');
			const reopen = page.getByRole('button', { name: 'Open details' });
			await expect.element(reopen).toHaveFocus();
			expect(surface().dataset['agentOpenness']).toBe('open');
			await userEvent.click(reopen);
			await expect.element(dialog).toBeVisible();
			expect(scripted.answers).toHaveLength(1);
		},
	);
	it('hands drawer-11 focus to the prepared removal draft without confirming it', async () => {
		scripted = createScriptedTransport({ mode: 'detail-drawer' });
		mountHost();
		await openWithShortcut();
		const answer = await askAndStream('Inspect the build key before removal');
		answer.push({
			type: 'propose-card',
			cardKind: 'removePasskey',
			targetRef: 'pk-yubikey-01',
			preparedActionId: null,
		});
		answer.push({ type: 'fill', fieldId: 'passkeyId', value: 'pk-yubikey-01' });
		answer.push({
			type: 'section',
			section: {
				kind: 'keyValueList',
				title: 'Key details',
				items: [{ label: 'Name', value: 'Build key', monospace: false }],
			},
		});
		answer.push({ type: 'done' });
		await userEvent.click(page.getByRole('button', { name: 'Review removal' }));
		await expect.poll(() => document.querySelector('[data-agent-detail-drawer]')).toBeNull();
		await expect
			.poll(() => requireElement('[data-agent-task-card]').contains(document.activeElement))
			.toBe(true);
		expect(document.querySelector('[role="alertdialog"]')).toBeNull();
		expect(surface().dataset['agentOpenness']).toBe('open');
	});
});

describe('⌘K over the page’s own items (R19)', () => {
	const machines = Array.from({ length: 9 }, (_, index) => ({
		label: `Build host ${String(index + 1)}`,
		searchText: `Build host ${String(index + 1)}\nDesign`,
		target: { kind: 'select-item', itemKind: 'machine', itemId: `e-${String(index + 1)}` },
	})) satisfies AgentLocalSearch['items'];

	function mountMachines(overrides: Partial<AgentLocalSearch> = {}): {
		readonly onSelectItem: ReturnType<typeof vi.fn<AgentLocalSearch['onSelectItem']>>;
		readonly onLoad: ReturnType<typeof vi.fn<() => void>>;
	} {
		const onSelectItem = vi.fn<AgentLocalSearch['onSelectItem']>();
		const onLoad = vi.fn<() => void>();
		mountHost({
			publication: {
				page: 'machines',
				selection: null,
				listFilter: null,
				visibleItems: [],
				availableCardKinds: [],
				localSearch: {
					items: machines,
					scopeLabel: '9 machines loaded',
					loadMore: { label: 'Load more', pending: false, onLoad },
					onSelectItem,
					...overrides,
				},
			},
		});
		return { onSelectItem, onLoad };
	}

	const options = (): string[] =>
		page
			.getByRole('option')
			.elements()
			.map((option) => option.textContent ?? '');
	const highlighted = (): string | undefined =>
		document.querySelector('[role="option"][aria-selected="true"]')?.textContent ?? undefined;

	it.each([
		{ width: 1280, height: 800 },
		{ width: 390, height: 844 },
	])(
		'lists every match, scrolls to the highlighted one and opens it with no ask at $width px',
		async ({ width, height }) => {
			await page.viewport(width, height);
			const { onSelectItem } = mountMachines();
			await openWithShortcut();
			await userEvent.fill(askInput(), 'design');
			await expect.poll(() => options()).toHaveLength(10);
			expect(options().at(-1)).toBe('Ask Switchboard');
			expect(highlighted()).toBe('Build host 1');
			await userEvent.keyboard('{ArrowDown>8/}');
			expect(highlighted()).toBe('Build host 9');
			const list = requireElement('[role="listbox"]').getBoundingClientRect();
			const row = requireElement('[role="option"][aria-selected="true"]').getBoundingClientRect();
			expect(row.top).toBeGreaterThanOrEqual(list.top - 1);
			expect(row.bottom).toBeLessThanOrEqual(list.bottom + 1);
			await userEvent.keyboard('{Enter}');
			expect(onSelectItem).toHaveBeenCalledExactlyOnceWith('machine', 'e-9');
			expect(scripted.answers).toHaveLength(0);
			if (width === 390) expect(surface().dataset['agentOpenness']).toBe('folded');
		},
	);

	it('says what was searched, loads more, and asks a question that matches nothing', async () => {
		const { onLoad } = mountMachines();
		await openWithShortcut();
		await userEvent.fill(askInput(), 'Which host is slowest?');
		await expect.element(page.getByText('No match in the 9 machines loaded')).toBeVisible();
		await userEvent.click(page.getByRole('button', { name: 'Load more' }));
		expect(onLoad).toHaveBeenCalledOnce();
		await expect.element(askInput()).toHaveFocus();
		expect(highlighted()).toBe('Ask Switchboard');
		await userEvent.keyboard('{Enter}');
		expect(scripted.answers.map((answer) => answer.request.prompt)).toEqual([
			'Which host is slowest?',
		]);
	});

	it.each(['ada@example.invalid', 'who is ada@exa'])(
		'never asks %s on Enter; only the Ask row does',
		async (text) => {
			mountMachines();
			await openWithShortcut();
			await userEvent.fill(askInput(), text);
			await expect.element(page.getByText('No match in the 9 machines loaded')).toBeVisible();
			expect(highlighted()).toBeUndefined();
			await expect.element(page.getByRole('button', { name: 'Send message' })).toBeDisabled();
			await userEvent.keyboard('{Enter}');
			expect(scripted.answers).toHaveLength(0);
			await expect.element(askInput()).toHaveValue(text);
			await userEvent.click(page.getByRole('option', { name: 'Ask Switchboard' }));
			expect(scripted.answers).toHaveLength(1);
		},
	);

	it('asks about an open draft card instead of opening the machine it names', async () => {
		const { onSelectItem } = mountMachines();
		await openWithShortcut();
		await userEvent.click(page.getByRole('button', { name: 'New workspace', exact: true }));
		await expect.element(page.getByRole('textbox', { name: 'Workspace name' })).toBeVisible();
		expect(scripted.answers).toHaveLength(0);
		await userEvent.fill(askInput(), 'Build host 3');
		await expect.poll(() => options()).toEqual(['Build host 3']);
		expect(highlighted()).toBeUndefined();
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => scripted.answers.length).toBe(1);
		expect(scripted.answers[0]?.request.prompt).toBe('Build host 3');
		expect(onSelectItem).not.toHaveBeenCalled();
	});

	it('sends a reply that happens to name a machine while a task is open', async () => {
		scripted = createScriptedTransport({ mode: 'show' });
		const { onSelectItem } = mountMachines();
		await openWithShortcut();
		const answer = await askAndStream('What is slow?');
		answer.push({ type: 'reply', textDelta: 'Two hosts are busy.' });
		answer.push({ type: 'done' });
		await expect.poll(liveRegionText).toBe('Answer ready');
		await userEvent.fill(askInput(), 'Build host 3');
		await expect.poll(() => options()).toEqual(['Build host 3']);
		expect(highlighted()).toBeUndefined();
		await userEvent.keyboard('{Enter}');
		expect(onSelectItem).not.toHaveBeenCalled();
		await expect.poll(() => scripted.answers.length).toBe(2);
		expect(scripted.answers[1]?.request.prompt).toBe('Build host 3');
	});
});
