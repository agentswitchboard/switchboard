import { cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { SwitchboardSectionRenderer } from './switchboard-registry';

afterEach(cleanup);

it('keeps a long agent name and a reachable Nudge action inside the phone pane', async () => {
	await page.viewport(390, 844);
	const displayName = 'a'.repeat(120);
	const onNudgeAgent = vi.fn();
	const { container } = render(
		createElement(SwitchboardSectionRenderer, {
			section: { kind: 'liveAgentsList', workspaceId: null, machineId: null, liveness: 'all' },
			callbacks: {
				onClarify: vi.fn(),
				onNudgeAgent,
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
	const button = screen.getByRole('button', { name: `Nudge ${displayName}` });
	expect(container.scrollWidth).toBeLessThanOrEqual(container.clientWidth);
	expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
	expect(onNudgeAgent).not.toHaveBeenCalled();
	await userEvent.click(button);
	expect(onNudgeAgent).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({ sessionId: 'local', recipientLabel: displayName }),
	);
});
