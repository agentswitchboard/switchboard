// @vitest-environment jsdom

import { createAgentTaskMemory } from '@agent-collaboration/switchboard-genui';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { signedInNavigationStateSchema } from '#sign-in-core/contracts/sign-in-navigation';

import {
	AgentSurfaceHostHarness,
	createScriptedTransport,
} from './agent-surface-host-test-harness';
import { AGENT_TASK_PHASE_PRESENTATION, AgentSurfaceAskInput } from './agent-surface-panels';

function mountDraftHost(): {
	readonly root: ReturnType<typeof createRoot>;
	readonly container: HTMLDivElement;
	readonly taskMemory: ReturnType<typeof createAgentTaskMemory>;
	readonly personId: string;
	readonly organizationId: string;
	readonly scripted: ReturnType<typeof createScriptedTransport>;
	readonly renderHost: () => void;
} {
	const organizationId = '019f0000-0000-7000-8000-0000000000a1';
	const activeOrganization = { organizationId, organizationName: 'Research', role: 'owner' };
	const personId = 'person-avery';
	const navigation = signedInNavigationStateSchema.parse({
		personId,
		activeOrganization,
		choices: [activeOrganization],
		page: '/approvals',
		destinations: ['/approvals', '/me'],
		showOrganizationAdmin: true,
	});
	const taskMemory = createAgentTaskMemory();
	const scripted = createScriptedTransport();
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	function renderHost(): void {
		flushSync(() =>
			root.render(
				createElement(AgentSurfaceHostHarness, {
					navigation,
					taskMemory,
					transport: scripted.transport,
					onNavigate: vi.fn(),
					createId: () => '019f0000-0000-7000-8000-0000000000a2',
				}),
			),
		);
		flushSync(() => {
			window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 'k' }));
		});
	}
	renderHost();
	return { root, container, taskMemory, personId, organizationId, scripted, renderHost };
}

it('starts a local workspace draft without an agent turn or a prepared write', () => {
	const { root, container, taskMemory, personId, organizationId, scripted } = mountDraftHost();
	try {
		const action = Array.from(
			container.querySelectorAll<HTMLButtonElement>('[data-agent-quick-actions] button'),
		).find((button) => button.textContent?.trim() === 'New workspace');
		if (!action) throw new Error('Missing New workspace quick action');
		flushSync(() => action.click());
		expect(taskMemory.read(personId, organizationId)).toMatchObject({
			kind: 'active',
			task: {
				state: { kind: 'ready' },
				turns: [],
				draft: {
					cardKind: 'createWorkspace',
					fields: {},
					phase: 'ready',
					preparedActionId: null,
					commitAttempt: null,
				},
			},
		});
		expect(scripted.answers).toHaveLength(0);
	} finally {
		root.unmount();
		container.remove();
	}
});

it('keeps a full task on cancel and discards its conversation and draft only on confirmation', () => {
	const { root, container, taskMemory, personId, organizationId, scripted, renderHost } =
		mountDraftHost();
	const nativeConfirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
	const click = (label: string, scope: ParentNode = document): void => {
		const button = Array.from(scope.querySelectorAll('button')).find(
			(item) => item.textContent?.trim() === label,
		);
		if (!button) throw new Error(`Missing ${label}`);
		flushSync(() => button.click());
	};
	try {
		click('New workspace');
		const record = taskMemory.read(personId, organizationId);
		if (record?.kind !== 'active') throw new Error('Missing draft');
		flushSync(() => root.render(null));
		taskMemory.write(personId, organizationId, {
			kind: 'active',
			task: {
				...record.task,
				turns: Array.from({ length: 20 }, (_, index) => ({
					turnId: `019f0000-0000-7000-8000-${String(index).padStart(12, '0')}`,
					ask: 'Draft a workspace',
					reply: { state: 'complete', text: 'Ready' },
				})),
			},
		});
		renderHost();
		const input = container.querySelector<HTMLInputElement>('[data-agent-surface-autofocus]');
		if (!input) throw new Error('Missing ask input');
		flushSync(() => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
				input,
				'One more change',
			);
			input.dispatchEvent(new Event('input', { bubbles: true }));
		});
		flushSync(() => {
			input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		});
		click('New task');
		const dialog = document.querySelector('[role="alertdialog"]');
		if (!dialog) throw new Error('Missing discard dialog');
		expect(dialog.textContent).toContain('Discard draft and start a new task?');
		click('Cancel', dialog);
		expect(taskMemory.read(personId, organizationId)).toMatchObject({
			kind: 'active',
			task: {
				draft: record.task.draft,
				turns: expect.arrayContaining([expect.objectContaining({ ask: 'Draft a workspace' })]),
			},
		});
		expect(input.value).toBe('One more change');
		vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
		try {
			click('New task');
			flushSync(() => {
				vi.advanceTimersByTime(150);
			});
			click('Discard draft');
		} finally {
			vi.useRealTimers();
		}
		expect(taskMemory.read(personId, organizationId)).toEqual({
			kind: 'ended',
			taskId: record.task.taskId,
		});
		expect(input.value).toBe('');
		expect(container.querySelector('[data-sb-card-kind]')).toBeNull();
		expect(nativeConfirm).not.toHaveBeenCalled();
		expect(scripted.answers).toHaveLength(0);
	} finally {
		nativeConfirm.mockRestore();
		root.unmount();
		container.remove();
	}
});

it('offers Stop only while working and describes every unavailable input', () => {
	const phases = AGENT_TASK_PHASE_PRESENTATION;
	expect(
		Object.entries(phases)
			.filter(([, value]) => value.submitAriaLabel === 'Stop')
			.map(([phase]) => phase),
	).toEqual(['working']);
	expect(phases.ready.inputDisabled).toBe(false);
	expect(phases.interrupted.inputDisabled).toBe(false);
	expect(phases.working).toMatchObject({
		inputDisabled: true,
		placeholder: 'Waiting for the agent…',
	});
	expect(phases.committing).toMatchObject({ inputDisabled: true, placeholder: 'Saving…' });
	expect(phases.unconfirmed).toMatchObject({
		inputDisabled: true,
		placeholder: 'Check the result below',
	});
	expect(phases['no-longer-available']).toMatchObject({
		inputDisabled: true,
		placeholder: 'Cancel the draft below',
	});
});

it.each(['stop', 'settle'])(
	'returns focused Stop to the ask field on %s without sending again',
	(ending) => {
		const host = document.body.appendChild(document.createElement('div'));
		const root = createRoot(host);
		const onStop = vi.fn();
		const onSubmitAsk = vi.fn();
		function render(phase: 'working' | 'ready'): void {
			flushSync(() =>
				root.render(
					createElement(AgentSurfaceAskInput, {
						phase,
						hasDraft: false,
						value: '',
						matches: [],
						selectedMatchIndex: null,
						onValueChange: vi.fn(),
						onSelectMatchIndex: vi.fn(),
						onChooseMatch: vi.fn(),
						onSubmitAsk,
						onStop,
					}),
				),
			);
		}
		try {
			render('working');
			const stop = host.querySelector('button');
			const input = host.querySelector('input');
			if (!stop || !input) throw new Error('Missing ask controls');
			expect(stop.getAttribute('aria-label')).toBe('Stop');
			expect(stop.disabled).toBe(false);
			stop.focus();
			expect(document.activeElement).toBe(stop);
			if (ending === 'stop') {
				flushSync(() => stop.click());
				expect(document.activeElement).toBe(input);
			}
			render('ready');
			expect(document.activeElement).toBe(input);
			expect(stop.getAttribute('aria-label')).toBe('Send message');
			expect(stop.disabled).toBe(true);
			expect(onStop).toHaveBeenCalledTimes(ending === 'stop' ? 1 : 0);
			expect(onSubmitAsk).not.toHaveBeenCalled();
		} finally {
			root.unmount();
			host.remove();
		}
	},
);
