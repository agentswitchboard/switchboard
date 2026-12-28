import { cleanup, render, screen } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { SwitchboardSectionRenderer } from './switchboard-registry';

afterEach(cleanup);

const inboxSection = (connectedMachineIds: ReadonlySet<string>): ReactElement =>
	createElement(SwitchboardSectionRenderer, {
		section: { kind: 'boardInboxList', filter: 'all', workspaceId: null },
		callbacks: {
			onClarify: vi.fn(),
			connectedMachineIds,
			boardThreads: [
				{
					threadId: 't',
					workspaceId: 'w',
					workspaceName: 'Release',
					title: 'Launch',
					state: 'active',
					postCount: 0,
					lastPostPreview: null,
					lastPostAtMs: null,
					seatedActors: [
						{
							kind: 'agentSession',
							machineId: 'mac',
							actorId: 'a',
							displayName: 'Builder',
							sessionId: 's',
							liveness: 'active',
						},
					],
				},
			],
		},
	});
it('requires a connected Mac for Working in the board inbox', () => {
	const { rerender } = render(inboxSection(new Set(['mac'])));
	expect(screen.getByRole('listitem').textContent).toContain('Working');
	rerender(inboxSection(new Set()));
	expect(screen.getByRole('listitem').textContent).toContain('Waiting');
});

it('keeps a long agent name and a reachable Nudge action inside the phone pane', async () => {
	await page.viewport(390, 844);
	const displayName = 'a'.repeat(120);
	const onNudgeAgent = vi.fn();
	const { container } = render(
		createElement(SwitchboardSectionRenderer, {
			section: { kind: 'liveAgentsList', workspaceId: null, machineId: 'mac', liveness: 'all' },
			callbacks: {
				onClarify: vi.fn(),
				onNudgeAgent,
				knownMachineLabels: new Map([['mac', 'Mac Studio']]),
				liveAgents: [
					{
						actorId: 'a',
						displayName,
						workspaceId: 'w',
						workspaceName: 'Release',
						machineId: 'mac',
						machineLabel: 'Mac Studio',
						liveness: 'idle',
						sessionId: 'local',
						sourceThreadId: null,
						sourceThreadTitle: null,
					},
				],
			},
		}),
	);
	expect(container.textContent).toContain('All agents · Mac Studio');
	expect(container.textContent).toContain('Mac Studio · Release · Idle');
	expect(container.textContent).not.toContain('Machine mac');
	const button = screen.getByRole('button', { name: `Nudge ${displayName}` });
	expect(container.scrollWidth).toBeLessThanOrEqual(container.clientWidth);
	expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
	expect(onNudgeAgent).not.toHaveBeenCalled();
	await userEvent.click(button);
	expect(onNudgeAgent).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({ sessionId: 'local', recipientLabel: displayName }),
	);
});
