import {
	AgentSurfacePlacementSchema,
	agentSurfacePlacementStorageKey,
	createAgentTaskMemory,
	createAgentTaskStore,
	type AgentTaskMemory,
} from '@agent-collaboration/switchboard-genui';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import {
	signedInNavigationStateSchema,
	type SignedInNavigationState,
} from '#sign-in-core/contracts/sign-in-navigation';
import type {
	AgentAskRequest,
	AgentAskStreamEvent,
	AgentAskTransport,
} from '#sign-in-core/pages/islands/agent-surface/agent-ask-transport';
import {
	AgentSurfaceHostHarness,
	type AgentSurfaceHostHarnessProps,
} from '#sign-in-core/pages/islands/agent-surface/agent-surface-host-test-harness';
import { clearAgentSurfaceForPerson } from '#sign-in-core/pages/islands/agent-surface/agent-surface-lifecycle';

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

interface ScriptedAnswer {
	readonly request: AgentAskRequest;
	readonly signal: AbortSignal;
	readonly push: (event: AgentAskStreamEvent) => void;
	/** How many events have been handed to the host so far. */
	readonly deliveredCount: () => number;
	/** Resolves once the host has stopped reading this answer (it finished or let go of it). */
	readonly finished: Promise<void>;
}

/**
 * A compose transport whose answers the test streams frame by frame. With `deliverAfterAbort`, it
 * models a network that keeps delivering after the host aborted: events pushed after the abort are
 * still handed to the host, so a test can prove the host itself drops a late answer.
 */
function createScriptedTransport(options: { readonly deliverAfterAbort?: boolean } = {}): {
	readonly transport: AgentAskTransport;
	readonly answers: ScriptedAnswer[];
} {
	const deliverAfterAbort = options.deliverAfterAbort === true;
	const answers: ScriptedAnswer[] = [];
	const transport: AgentAskTransport = (request, signal) => {
		const queued: AgentAskStreamEvent[] = [];
		let wake: (() => void) | null = null;
		let delivered = 0;
		let markFinished: () => void = (): void => {};
		const finished = new Promise<void>((resolve) => {
			markFinished = resolve;
		});
		answers.push({
			request,
			signal,
			push: (event): void => {
				queued.push(event);
				wake?.();
			},
			deliveredCount: (): number => delivered,
			finished,
		});
		return {
			async *[Symbol.asyncIterator](): AsyncGenerator<AgentAskStreamEvent> {
				try {
					while (deliverAfterAbort || !signal.aborted) {
						const next = queued.shift();
						if (next !== undefined) {
							delivered += 1;
							yield next;
							if (next.kind === 'done') return;
							continue;
						}
						await new Promise<void>((resolve) => {
							wake = resolve;
							if (!deliverAfterAbort) {
								signal.addEventListener('abort', () => resolve(), { once: true });
							}
						});
						wake = null;
					}
				} finally {
					markFinished();
				}
			},
		};
	};
	return { transport, answers };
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
/** Web Lock requests made while the test runs (D20: none). */
let lockRequests: MockInstance;

function mountHost(overrides: Partial<AgentSurfaceHostHarnessProps> = {}): {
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
			root.render(createElement(AgentSurfaceHostHarness, { ...base, ...overrides, ...next }));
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
	answer.push({ kind: 'propose-card', cardKind: 'create-workspace', targetRef: null });
	answer.push({ kind: 'fill', fieldId: 'name', value: 'staging-macs' });
	answer.push({ kind: 'fill', fieldId: 'description', value: 'Mac runners' });
	answer.push({ kind: 'done' });
	await expect.element(page.getByRole('textbox', { name: 'Name' })).toHaveValue('staging-macs');
}

function parsesAsPlacement(serialized: string): boolean {
	try {
		const parsed: unknown = JSON.parse(serialized);
		return AgentSurfacePlacementSchema.safeParse(parsed).success;
	} catch {
		return false;
	}
}

/**
 * D20: the task, its exchange and its draft never reach browser storage, and no Web Lock is taken.
 * Every write in the test's whole history (not just what storage holds at the end) must be this
 * person's placement key with a value that is exactly a placement, and none may carry task text.
 */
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

/** The top bar's `Draft · New workspace` chip (Rule 2, D34): only while a draft waits, folded. */
function draftChip(): ReturnType<typeof page.getByRole> {
	return page.getByRole('button', { name: /Draft · New workspace/u });
}

/** Rule 1: folded in the pane, nothing shows on the page; the trigger rests. */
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

/** Picks a location from the surface header's menu (Rule 6) and waits for the menu to close. */
async function moveTo(location: 'In pane' | 'Float' | 'Dock'): Promise<void> {
	await expect.poll(openLocationMenu).toBeNull();
	await userEvent.click(page.getByRole('button', { name: 'Agent location' }));
	const menu = page.getByRole('menu', { name: 'Agent location' });
	await expect.element(menu).toBeVisible();
	await userEvent.click(menu.getByRole('menuitemradio', { name: location }));
	await expect.poll(openLocationMenu).toBeNull();
}

describe('AgentSurfaceHost in real Chromium (unmounted per D32; task in memory per D20)', () => {
	it('opens with ⌘K from a page field without changing it, and the page stays clickable (R1)', async () => {
		// Arrange
		mountHost();
		const pageField = page.getByRole('textbox', { name: 'Filter approvals' });
		await userEvent.click(pageField);

		// Act
		await openWithShortcut();

		// Assert
		await expect.element(pageField).toHaveValue('pending');
		await expect
			.element(page.getByRole('button', { name: 'Agent open · Esc to fold' }))
			.toHaveAttribute('aria-expanded', 'true');
		expect(requireElement('main').inert).toBe(false);
		await userEvent.click(page.getByRole('button', { name: 'Open approval' }));
		expect(requireElement('[data-test-approvals-opened]').textContent).toBe('1');
		expect(surface().dataset['agentOpenness']).toBe('open');
	});

	it('shows “Go to Approvals” for “appro” with no network call and goes there on Enter (R2)', async () => {
		// Arrange
		const fetchSpy = vi.spyOn(globalThis, 'fetch');
		mountHost();
		await openWithShortcut();

		// Act
		await userEvent.fill(askInput(), 'appro');

		// Assert
		await expect.element(page.getByRole('option', { name: 'Go to Approvals' })).toBeVisible();
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(scripted.answers).toHaveLength(0);

		await userEvent.keyboard('{ArrowDown}');
		await userEvent.keyboard('{Enter}');

		expect(navigatedTo).toEqual(['/approvals']);
		await expectFoldedInPane();
		expect(scripted.answers).toHaveLength(0);
		expect(fetchSpy).not.toHaveBeenCalled();
		await userEvent.keyboard('{Escape}');
		await expectFoldedInPane();
		expect(draftChip().elements()).toEqual([]);
	});

	it('sends exactly one ask on Enter with nothing selected and starts the task in memory only (R2, D20)', async () => {
		// Arrange
		mountHost();
		await openWithShortcut();

		// Act
		const answer = await askAndStream('new workspace for the staging Macs');

		// Assert
		expect(scripted.answers).toHaveLength(1);
		expect(answer.request.prompt).toBe('new workspace for the staging Macs');
		expect(answer.request.organizationId).toBe(NORTH.organizationId);
		await expect.element(page.getByRole('log', { name: 'Task exchange' })).toBeVisible();
		expectNoTaskInBrowserStorage(['new workspace for the staging Macs']);
	});

	it('opens the card slot only when the draft arrives, labelling You and Agent and inviting a reply (Rule 9)', async () => {
		// Arrange: an ask whose answer is held before it proposes a card.
		mountHost();
		await openWithShortcut();
		const answer = await askAndStream('new workspace for the staging Macs');
		answer.push({ kind: 'reply-delta', textDelta: 'Drafting a workspace' });
		await expect.element(page.getByText('Drafting a workspace')).toBeVisible();

		// Assert: streaming, no card yet; Cancel stays in reach and the speakers are labelled.
		expect(document.querySelector('[data-agent-card-slot]')).toBeNull();
		await expect.element(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
		expect(requireElement('[data-agent-you] [data-agent-who]').textContent).toBe('You');
		expect(requireElement('[data-agent-says] [data-agent-who]').textContent).toBe('Agent');
		await expect.element(askInput()).toHaveAttribute('placeholder', 'Ask, or go to a page…');

		// Act: the agent proposes and fills the card, and finishes.
		await finishNewWorkspaceDraft(answer);

		// Assert: the slot mounts with the card, unfolding now, and the input invites a reply.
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
		// Arrange
		mountHost();
		await openWithShortcut();
		const answer = await askAndStream('what can you do here?');

		// Act: the answer is only a reply.
		answer.push({ kind: 'reply-delta', textDelta: 'I can draft workspaces.' });
		answer.push({ kind: 'done' });

		// Assert
		await expect.poll(liveRegionText).toBe('Answer ready');
		expect(document.querySelector('[data-agent-card-slot]')).toBeNull();
		expect(requireElement('[data-agent-says]').textContent).toBe('AgentI can draft workspaces.');
		await expect.element(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
		await expect.element(askInput()).toHaveAttribute('placeholder', 'Ask, or go to a page…');
	});

	it('folds on Escape keeping unsent text, and leaves a confirm dialog’s Escape to the dialog (R3)', async () => {
		// Arrange
		mountHost();
		await openWithShortcut();
		await userEvent.fill(askInput(), 'unsent words');
		const confirm = document.createElement('div');
		confirm.setAttribute('role', 'alertdialog');
		document.body.append(confirm);

		// Act + Assert: a dialog is open, so Escape does not fold the surface.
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

	it('keeps one streaming answer through pane, floating and docked, then folds out of the dock to the draft chip (R4, R5, R8)', async () => {
		// Arrange
		mountHost();
		await openWithShortcut();
		const answer = await askAndStream('new workspace for the staging Macs');
		answer.push({ kind: 'reply-delta', textDelta: 'Drafting a workspace' });
		await expect.element(page.getByText('Drafting a workspace')).toBeVisible();

		// Act: move the open surface while the answer streams.
		await moveTo('Float');
		expect(surface().dataset['agentPresentation']).toBe('floating');
		await moveTo('Dock');
		expect(surface().dataset['agentPresentation']).toBe('dock-column');
		answer.push({ kind: 'reply-delta', textDelta: ' for the staging Macs.' });

		// Assert: the same answer kept streaming; nothing restarted.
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
		// R5: folded docked leaves nothing on the page (no strip or tab); the draft waits as the chip.
		await expectFoldedInPane();
		expect(surface().dataset['agentLocation']).toBe('docked');
		expect(requireElement('[data-sb-agent-dock]').getBoundingClientRect().width).toBe(0);
		await expect.element(draftChip()).toBeVisible();
		// The placement may be kept; the draft and exchange may not.
		expect(
			localStorage.getItem(agentSurfacePlacementStorageKey(PERSON_ID, NORTH.organizationId)),
		).toContain('docked');
		expectNoTaskInBrowserStorage(['staging-macs', 'Drafting a workspace']);

		// Reopened from the chip: back in the dock with the draft as it was.
		await userEvent.click(draftChip());
		await expect.poll(() => surface().dataset['agentPresentation']).toBe('dock-column');
		await expect.element(page.getByRole('textbox', { name: 'Name' })).toHaveValue('staging-macs');
	});

	it('walks input, exchange, fields, actions, then location and minimize controls; minimizing returns focus (R8)', async () => {
		// Arrange
		mountHost();
		const pageField = page.getByRole('textbox', { name: 'Filter approvals' });
		await userEvent.click(pageField);
		await openWithShortcut();
		await finishNewWorkspaceDraft(await askAndStream('new workspace for the staging Macs'));
		await userEvent.click(askInput());

		// Act + Assert
		const order = ['Task exchange', 'Name', 'Description', 'Cancel', 'Agent location', 'Minimize'];
		for (const name of order) {
			await userEvent.keyboard('{Tab}');
			const active = document.activeElement;
			const label = active?.getAttribute('aria-label') ?? (active?.textContent ?? '').trim();
			expect(label).toBe(name);
		}
		await userEvent.keyboard('{Enter}');
		await expect.element(pageField).toHaveFocus();
	});

	it('keeps the edited draft and exchange through fold and reopen, without writing them to browser storage (R6, D20)', async () => {
		// Arrange
		mountHost();
		await openWithShortcut();
		await finishNewWorkspaceDraft(await askAndStream('new workspace for the staging Macs'));
		await userEvent.fill(page.getByRole('textbox', { name: 'Description' }), 'Edited by Avery');

		// Act: folded in the pane, only the top-bar chip says a draft waits.
		await userEvent.keyboard('{Escape}');
		await expectFoldedInPane();
		await expect.element(draftChip()).toBeVisible();
		await userEvent.click(page.getByRole('button', { name: 'Open approval' }));
		await openWithShortcut();

		// Assert
		expect(draftChip().elements()).toEqual([]);
		await expect.element(page.getByRole('textbox', { name: 'Name' })).toHaveValue('staging-macs');
		await expect
			.element(page.getByRole('textbox', { name: 'Description' }))
			.toHaveValue('Edited by Avery');
		await expect.element(page.getByText('new workspace for the staging Macs')).toBeVisible();
		expectNoTaskInBrowserStorage(['Edited by Avery', 'staging-macs', 'new workspace']);
	});

	it('starts the next page load with no task: nothing was kept in the browser (D20)', async () => {
		// Arrange
		const firstPage = mountHost();
		await openWithShortcut();
		await finishNewWorkspaceDraft(await askAndStream('new workspace for the staging Macs'));
		firstPage.unmount();

		// Act: a page load brings a new page's memory.
		mountHost();

		// Assert
		await expectFoldedInPane();
		expect(draftChip().elements()).toEqual([]);
		expectNoTaskInBrowserStorage(['staging-macs']);
	});

	it('shows “No longer available” with Cancel when the draft’s target is gone (R6)', async () => {
		// Arrange: a ready draft acting on an approval that has since expired.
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
				cardKind: 'approve-request',
				targetRef: 'approval-expired',
				fields: {},
				phase: 'ready',
				preparedActionId: null,
				commitAttempt: null,
				lastCommitError: null,
			},
			viewHandoff: null,
		});

		// Act
		mountHost({ taskMemory, isTargetAvailable: (): boolean => false });

		// Assert: folded in the pane, the draft waits only as the top-bar chip.
		await expectFoldedInPane();
		await expect.element(draftChip()).toBeVisible();
		await openWithShortcut();
		await expect.element(page.getByText('No longer available', { exact: true })).toBeVisible();
		await userEvent.click(page.getByRole('button', { name: 'Cancel' }));
		await userEvent.keyboard('{Escape}');
		await expectFoldedInPane();
		expect(draftChip().elements()).toEqual([]);
	});

	it('drops a late answer for a task cancelled while it streamed; the task never comes back (R6, D29)', async () => {
		// Arrange: a network that keeps delivering after the host aborts.
		scripted = createScriptedTransport({ deliverAfterAbort: true });
		const taskMemory = createAgentTaskMemory();
		mountHost({ taskMemory });
		await openWithShortcut();
		const answer = await askAndStream('new workspace for the staging Macs');
		answer.push({ kind: 'reply-delta', textDelta: 'Half an answer' });
		await expect.element(page.getByText('Half an answer')).toBeVisible();

		// Act: Cancel, then the answer's late frames reach the host anyway.
		await userEvent.click(page.getByRole('button', { name: 'Cancel' }));
		expect(answer.signal.aborted).toBe(true);
		const deliveredBeforeLateFrames = answer.deliveredCount();
		answer.push({ kind: 'propose-card', cardKind: 'create-workspace', targetRef: null });
		answer.push({ kind: 'fill', fieldId: 'name', value: 'late-name' });
		answer.push({ kind: 'done' });
		await answer.finished;

		// Assert: the host was handed a late frame and dropped it.
		expect(answer.deliveredCount()).toBeGreaterThan(deliveredBeforeLateFrames);
		await expect.element(page.getByRole('log', { name: 'Task exchange' })).not.toBeInTheDocument();
		expect(document.body.textContent).not.toContain('late-name');
		const snapshot = createAgentTaskStore({
			memory: taskMemory,
			personId: PERSON_ID,
			organizationId: NORTH.organizationId,
		}).read();
		expect(snapshot.kind).toBe('ended');
		await userEvent.keyboard('{Escape}');
		await expectFoldedInPane();
		expect(draftChip().elements()).toEqual([]);
	});

	it('keeps each organization’s draft to itself and drops a late answer after a switch (R7)', async () => {
		// Arrange: a draft in North, and a second ask still streaming over a network that keeps
		// delivering after the host aborts.
		scripted = createScriptedTransport({ deliverAfterAbort: true });
		const host = mountHost();
		await openWithShortcut();
		await finishNewWorkspaceDraft(await askAndStream('new workspace for the staging Macs'));
		const lateAnswer = await askAndStream('also add a description');

		// Act: switch to South, then North's late frames reach the host anyway.
		host.rerender({ navigation: navigationIn(SOUTH) });
		expect(lateAnswer.signal.aborted).toBe(true);
		const deliveredBeforeLateFrames = lateAnswer.deliveredCount();
		lateAnswer.push({ kind: 'fill', fieldId: 'name', value: 'leaked-name' });
		lateAnswer.push({ kind: 'done' });
		await lateAnswer.finished;

		// Assert: the host was handed a late frame; South shows nothing of North's.
		expect(lateAnswer.deliveredCount()).toBeGreaterThan(deliveredBeforeLateFrames);
		await expectFoldedInPane();
		expect(draftChip().elements()).toEqual([]);
		expect(document.body.textContent).not.toContain('leaked-name');
		await openWithShortcut();
		expect(document.querySelector('[role="log"]')).toBeNull();

		// Back in North: its draft, folded; the answer cut off by the switch offers Retry.
		host.rerender({ navigation: navigationIn(NORTH) });

		await expectFoldedInPane();
		await expect.element(draftChip()).toBeVisible();
		await openWithShortcut();
		await expect.element(page.getByRole('textbox', { name: 'Name' })).toHaveValue('staging-macs');
		await expect.element(page.getByRole('button', { name: 'Retry' })).toBeVisible();
		expect(document.body.textContent).not.toContain('leaked-name');
		expectNoTaskInBrowserStorage(['staging-macs', 'leaked-name']);
	});

	it('forgets every task and draft and clears every placement of the person on sign-out (R7)', async () => {
		// Arrange: a task and a placement in North and in South.
		const taskMemory: AgentTaskMemory = createAgentTaskMemory();
		const host = mountHost({ taskMemory });
		await openWithShortcut();
		await finishNewWorkspaceDraft(await askAndStream('new workspace for the staging Macs'));
		await moveTo('Float');
		host.rerender({ navigation: navigationIn(SOUTH) });
		await openWithShortcut();
		await finishNewWorkspaceDraft(await askAndStream('south workspace'));
		await moveTo('Dock');
		localStorage.setItem('switchboard:compose-draft:v1:unrelated', '{}');
		expect(
			localStorage.getItem(agentSurfacePlacementStorageKey(PERSON_ID, SOUTH.organizationId)),
		).not.toBeNull();
		host.unmount();

		// Act
		clearAgentSurfaceForPerson({ storage: localStorage, taskMemory, personId: PERSON_ID });

		// Assert: no placement is left, and the same page's memory holds no task for them.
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

	it('replaces the Workbench inspector while docked and restores it when the surface leaves (R4)', async () => {
		// Arrange
		mountHost({ page: 'workbench' });
		await expect.element(page.getByText('Inspector content')).toBeVisible();
		await openWithShortcut();
		expect(requireElement('[data-wb-pane-slot]').contains(surface())).toBe(true);

		// Act
		await moveTo('Dock');

		// Assert
		expect(document.body.textContent).not.toContain('Inspector content');
		expect(requireElement('[data-wb-surface="dock-override"]').contains(surface())).toBe(true);

		// Folded (R5): no strip; the inspector comes back and the hidden surface waits in the reader.
		await userEvent.click(page.getByRole('button', { name: 'Minimize', exact: true }));
		await expectFoldedInPane();
		expect(surface().dataset['agentLocation']).toBe('docked');
		await expect.element(page.getByText('Inspector content')).toBeVisible();
		expect(document.querySelector('[data-wb-surface="dock-override"]')).toBeNull();
		expect(
			requireElement('[data-sb-workbench-grid]').dataset['wbDockOverrideMode'],
		).toBeUndefined();

		// Reopened: docked again in the inspector's place.
		await openWithShortcut();
		expect(surface().dataset['agentPresentation']).toBe('dock-column');
		expect(requireElement('[data-wb-surface="dock-override"]').contains(surface())).toBe(true);
		await moveTo('In pane');

		await expect.element(page.getByText('Inspector content')).toBeVisible();
		expect(requireElement('[data-wb-pane-slot]').contains(surface())).toBe(true);
		expect(document.querySelector('[data-wb-surface="dock-override"]')).toBeNull();
	});
});
