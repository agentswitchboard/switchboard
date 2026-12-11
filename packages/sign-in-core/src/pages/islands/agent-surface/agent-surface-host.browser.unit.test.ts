import {
	agentSurfacePlacementStorageKey,
	agentTaskStorageKey,
	createAgentTaskStore,
	type AgentTask,
} from '@agent-collaboration/switchboard-genui';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
}

/** A compose transport whose answers the test streams frame by frame. */
function createScriptedTransport(): {
	readonly transport: AgentAskTransport;
	readonly answers: ScriptedAnswer[];
} {
	const answers: ScriptedAnswer[] = [];
	const transport: AgentAskTransport = (request, signal) => {
		const queued: AgentAskStreamEvent[] = [];
		let wake: (() => void) | null = null;
		answers.push({
			request,
			signal,
			push: (event): void => {
				queued.push(event);
				wake?.();
			},
		});
		return {
			async *[Symbol.asyncIterator](): AsyncGenerator<AgentAskStreamEvent> {
				while (!signal.aborted) {
					const next = queued.shift();
					if (next !== undefined) {
						yield next;
						if (next.kind === 'done') return;
						continue;
					}
					await new Promise<void>((resolve) => {
						wake = resolve;
						signal.addEventListener('abort', () => resolve(), { once: true });
					});
					wake = null;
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
	await userEvent.fill(askInput(), prompt);
	await userEvent.keyboard('{Enter}');
	await expect.poll(() => scripted.answers.length).toBeGreaterThan(0);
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

function storedTask(organizationId: string): unknown {
	const serialized = localStorage.getItem(agentTaskStorageKey(PERSON_ID, organizationId));
	return serialized === null ? null : JSON.parse(serialized);
}

describe('AgentSurfaceHost in real Chromium (unmounted per D32)', () => {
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
		expect(scripted.answers).toHaveLength(0);
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(storedTask(NORTH.organizationId)).toBeNull();
	});

	it('sends exactly one ask on Enter with nothing selected and stores the task (R2)', async () => {
		// Arrange
		mountHost();
		await openWithShortcut();

		// Act
		const answer = await askAndStream('new workspace for the staging Macs');

		// Assert
		expect(scripted.answers).toHaveLength(1);
		expect(answer.request.prompt).toBe('new workspace for the staging Macs');
		expect(answer.request.organizationId).toBe(NORTH.organizationId);
		expect(storedTask(NORTH.organizationId)).toMatchObject({
			kind: 'active',
			task: { state: { kind: 'working' } },
		});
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
		await expect
			.element(page.getByRole('button', { name: 'Filter or ask… ⌘K' }))
			.toHaveAttribute('aria-expanded', 'false');
		await openWithShortcut();
		await expect.element(askInput()).toHaveValue('unsent words');
	});

	it('keeps one streaming answer through pane, floating and docked, then folds to “Draft waiting” (R4, R5, R8)', async () => {
		// Arrange
		mountHost();
		await openWithShortcut();
		const answer = await askAndStream('new workspace for the staging Macs');
		answer.push({ kind: 'reply-delta', textDelta: 'Drafting a workspace' });
		await expect.element(page.getByText('Drafting a workspace')).toBeVisible();

		// Act: move the open surface while the answer streams.
		await userEvent.click(page.getByRole('button', { name: 'Float' }));
		expect(surface().dataset['agentPresentation']).toBe('floating');
		await userEvent.click(page.getByRole('button', { name: 'Dock' }));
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

		await userEvent.click(page.getByRole('button', { name: 'Fold', exact: true }));
		await expect
			.element(page.getByRole('button', { name: 'Draft waiting · New workspace · ⌘K' }))
			.toBeVisible();
		expect(surface().dataset['agentPresentation']).toBe('dock-strip');
	});

	it('walks input, exchange, fields, actions, then location and fold controls; folding returns focus (R8)', async () => {
		// Arrange
		mountHost();
		const pageField = page.getByRole('textbox', { name: 'Filter approvals' });
		await userEvent.click(pageField);
		await openWithShortcut();
		await finishNewWorkspaceDraft(await askAndStream('new workspace for the staging Macs'));
		await userEvent.click(askInput());

		// Act + Assert
		const order = [
			'Task exchange',
			'Name',
			'Description',
			'Cancel',
			'Pane',
			'Float',
			'Dock',
			'Fold',
		];
		for (const name of order) {
			await userEvent.keyboard('{Tab}');
			const active = document.activeElement;
			const label = active?.getAttribute('aria-label') ?? (active?.textContent ?? '').trim();
			expect(label).toBe(name);
		}
		await userEvent.keyboard('{Enter}');
		await expect.element(pageField).toHaveFocus();
	});

	it('restores the folded draft on the next page with the same values (R6)', async () => {
		// Arrange
		const firstPage = mountHost();
		await openWithShortcut();
		await finishNewWorkspaceDraft(await askAndStream('new workspace for the staging Macs'));
		await userEvent.fill(page.getByRole('textbox', { name: 'Description' }), 'Edited by Avery');
		await expect
			.poll(() => JSON.stringify(storedTask(NORTH.organizationId)))
			.toContain('Edited by Avery');

		// Act: the next page load.
		firstPage.unmount();
		mountHost();

		// Assert
		await expect
			.element(page.getByRole('button', { name: 'Draft waiting · New workspace · ⌘K' }))
			.toBeVisible();
		await openWithShortcut();
		await expect.element(page.getByRole('textbox', { name: 'Name' })).toHaveValue('staging-macs');
		await expect
			.element(page.getByRole('textbox', { name: 'Description' }))
			.toHaveValue('Edited by Avery');
		await expect.element(page.getByText('new workspace for the staging Macs')).toBeVisible();
	});

	it('restores an answer cut off by a page load as interrupted with Retry, never resumed (R6)', async () => {
		// Arrange
		const firstPage = mountHost();
		await openWithShortcut();
		const answer = await askAndStream('new workspace for the staging Macs');
		answer.push({ kind: 'reply-delta', textDelta: 'Half an ans' });
		await expect.element(page.getByText('Half an ans')).toBeVisible();

		// Act
		firstPage.unmount();
		mountHost();

		// Assert
		await expect
			.element(page.getByRole('button', { name: 'Interrupted · Retry · ⌘K' }))
			.toBeVisible();
		await openWithShortcut();
		await expect.element(page.getByRole('button', { name: 'Retry' })).toBeVisible();
		expect(document.body.textContent).not.toContain('Half an ans');
		expect(scripted.answers).toHaveLength(1);
	});

	it('shows “No longer available” with Cancel when the draft’s target is gone (R6)', async () => {
		// Arrange: a ready draft acting on an approval that has since expired.
		const store = createAgentTaskStore({
			storage: localStorage,
			personId: PERSON_ID,
			organizationId: NORTH.organizationId,
		});
		await store.startTask({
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
		mountHost({ isTargetAvailable: (): boolean => false });

		// Assert
		await expect
			.element(page.getByRole('button', { name: 'No longer available · ⌘K' }))
			.toBeVisible();
		await openWithShortcut();
		await expect.element(page.getByText('No longer available', { exact: true })).toBeVisible();
		await userEvent.click(page.getByRole('button', { name: 'Cancel' }));
		await expect.poll(() => storedTask(NORTH.organizationId)).toMatchObject({ kind: 'ended' });
	});

	it('shows another tab’s edit on focus, and “Updated in another tab” when both edit (R6)', async () => {
		// Arrange
		mountHost();
		await openWithShortcut();
		await finishNewWorkspaceDraft(await askAndStream('new workspace for the staging Macs'));
		const otherTab = createAgentTaskStore({
			storage: localStorage,
			personId: PERSON_ID,
			organizationId: NORTH.organizationId,
		});
		const readOtherTab = (): AgentTask => {
			const snapshot = otherTab.read();
			if (snapshot.kind !== 'active') throw new Error('No active task');
			return snapshot.task;
		};
		const withName = (task: AgentTask, value: string): AgentTask => {
			if (task.draft === null) throw new Error('No draft');
			return {
				...task,
				draft: {
					...task.draft,
					fields: { ...task.draft.fields, name: { value, filledBy: 'person' } },
				},
			};
		};

		// Act: the other tab edits; this tab is focused again.
		await otherTab.saveTask(withName(readOtherTab(), 'from-other-tab'));
		window.dispatchEvent(new Event('focus'));

		// Assert
		await expect.element(page.getByRole('textbox', { name: 'Name' })).toHaveValue('from-other-tab');

		// Act: the other tab edits again before this tab saves its own change.
		await otherTab.saveTask(withName(readOtherTab(), 'other-tab-wins'));
		await userEvent.type(page.getByRole('textbox', { name: 'Description' }), '!');

		// Assert: one value is kept, and this tab says so.
		await expect
			.poll(() => document.querySelector('[data-agent-surface-notice]')?.textContent ?? '')
			.toContain('Updated in another tab');
		await expect.poll(liveRegionText).toBe('Updated in another tab');
		await expect.element(page.getByRole('textbox', { name: 'Name' })).toHaveValue('other-tab-wins');
		expect(JSON.stringify(storedTask(NORTH.organizationId))).toContain('other-tab-wins');
	});

	it('drops a late answer for a task another tab cancelled; it never comes back (R6, D29)', async () => {
		// Arrange
		const firstPage = mountHost();
		await openWithShortcut();
		const answer = await askAndStream('new workspace for the staging Macs');
		const snapshot = createAgentTaskStore({
			storage: localStorage,
			personId: PERSON_ID,
			organizationId: NORTH.organizationId,
		}).read();
		if (snapshot.kind !== 'active') throw new Error('No active task');

		// Act: the other tab cancels; this tab's answer completes afterwards.
		await createAgentTaskStore({
			storage: localStorage,
			personId: PERSON_ID,
			organizationId: NORTH.organizationId,
		}).endTask(snapshot.task.taskId);
		answer.push({ kind: 'reply-delta', textDelta: 'Late answer' });
		answer.push({ kind: 'done' });

		// Assert
		await expect
			.poll(() => storedTask(NORTH.organizationId))
			.toEqual({
				kind: 'ended',
				taskId: snapshot.task.taskId,
			});
		firstPage.unmount();
		mountHost();
		await expect.element(page.getByRole('button', { name: 'Ask Switchboard · ⌘K' })).toBeVisible();
	});

	it('keeps each organization’s draft to itself and drops a late answer after a switch (R7)', async () => {
		// Arrange: a draft in North, and a second ask still streaming.
		const host = mountHost();
		await openWithShortcut();
		await finishNewWorkspaceDraft(await askAndStream('new workspace for the staging Macs'));
		const lateAnswer = await askAndStream('also add a description');

		// Act: switch to South, then North's answer arrives.
		host.rerender({ navigation: navigationIn(SOUTH) });
		lateAnswer.push({ kind: 'fill', fieldId: 'name', value: 'leaked-name' });
		lateAnswer.push({ kind: 'done' });

		// Assert
		await expect.element(page.getByRole('button', { name: 'Ask Switchboard · ⌘K' })).toBeVisible();
		expect(lateAnswer.signal.aborted).toBe(true);
		expect(document.body.textContent).not.toContain('leaked-name');
		expect(storedTask(SOUTH.organizationId)).toBeNull();

		host.rerender({ navigation: navigationIn(NORTH) });

		await expect
			.element(page.getByRole('button', { name: /^Interrupted · Retry|^Draft waiting/u }))
			.toBeVisible();
		expect(JSON.stringify(storedTask(NORTH.organizationId))).toContain('staging-macs');
		expect(JSON.stringify(storedTask(NORTH.organizationId))).not.toContain('leaked-name');
	});

	it('clears every task, draft and placement of the person on sign-out (R7)', async () => {
		// Arrange
		const host = mountHost();
		await openWithShortcut();
		await askAndStream('new workspace for the staging Macs');
		await userEvent.click(page.getByRole('button', { name: 'Float' }));
		host.rerender({ navigation: navigationIn(SOUTH) });
		await openWithShortcut();
		await userEvent.click(page.getByRole('button', { name: 'Dock' }));
		localStorage.setItem('switchboard:compose-draft:v1:unrelated', '{}');
		expect(
			localStorage.getItem(agentSurfacePlacementStorageKey(PERSON_ID, SOUTH.organizationId)),
		).not.toBeNull();

		// Act
		clearAgentSurfaceForPerson(localStorage, PERSON_ID);

		// Assert
		const remaining = Object.keys(localStorage);
		expect(remaining.filter((storedKey) => storedKey.startsWith('switchboard:agent-'))).toEqual([]);
		expect(remaining).toContain('switchboard:compose-draft:v1:unrelated');
	});

	it('replaces the Workbench inspector while docked and restores it when the surface leaves (R4)', async () => {
		// Arrange
		mountHost({ page: 'workbench' });
		await expect.element(page.getByText('Inspector content')).toBeVisible();
		await openWithShortcut();
		expect(requireElement('[data-wb-pane-slot]').contains(surface())).toBe(true);

		// Act
		await userEvent.click(page.getByRole('button', { name: 'Dock' }));

		// Assert
		expect(document.body.textContent).not.toContain('Inspector content');
		expect(requireElement('[data-wb-surface="dock-override"]').contains(surface())).toBe(true);
		await userEvent.click(page.getByRole('button', { name: 'Fold', exact: true }));
		expect(requireElement('[data-sb-workbench-grid]').dataset['wbDockOverrideMode']).toBe('folded');

		await userEvent.click(page.getByRole('button', { name: 'Ask Switchboard · ⌘K' }));
		await userEvent.click(page.getByRole('button', { name: 'Pane' }));

		await expect.element(page.getByText('Inspector content')).toBeVisible();
		expect(requireElement('[data-wb-pane-slot]').contains(surface())).toBe(true);
		expect(document.querySelector('[data-wb-surface="dock-override"]')).toBeNull();
	});
});
