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

it('starts a local workspace draft without an agent turn or a prepared write', () => {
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
	try {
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
