// @vitest-environment jsdom
/// <reference lib="es2024.promise" />
import { agentSurfacePlacementStorageKey } from '@agent-collaboration/switchboard-genui/agent-surface-placement';
import { act, createElement, Profiler, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import { AgentSurfaceHost } from './agent-surface-host';
import {
	AgentSurfaceHostHarness,
	createScriptedTransport,
} from './agent-surface-host-test-harness';

const organization = {
	organizationId: organizationIdSchema.parse('019f0000-0000-7000-8000-0000000000a1'),
	organizationName: 'Research',
	role: 'owner',
} as const;

function createInMemoryStorage(): Storage {
	const entries = new Map<string, string>();
	return {
		get length(): number {
			return entries.size;
		},
		key: (index: number): string | null => Array.from(entries.keys())[index] ?? null,
		getItem: (key: string): string | null => entries.get(key) ?? null,
		setItem(key: string, value: string): void {
			entries.set(key, value);
		},
		removeItem(key: string): void {
			entries.delete(key);
		},
		clear(): void {
			entries.clear();
		},
	};
}

it.each(['transfer', 'submit', 'fold', 'legacy-floating'])(
	'handles %s while the first ask is loading under StrictMode',
	async (method) => {
		let idSequence = 0;
		function nextSyntheticId(): string {
			idSequence += 1;
			return `019f0000-0000-7000-8000-${String(idSequence).padStart(12, '0')}`;
		}
		const delayed = Promise.withResolvers<{ default: typeof AgentSurfaceHost }>();
		const { transport, answers } = createScriptedTransport();
		const container = document.createElement('div');
		document.body.append(container);
		const root = createRoot(container);
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
		const storage = createInMemoryStorage();
		vi.stubGlobal('localStorage', storage);
		const personId = 'person-synthetic-avery';
		const placementKey = agentSurfacePlacementStorageKey(personId, organization.organizationId);
		const folded = method === 'fold';
		let lateEdit = false;
		let tracking = false;
		const commits: boolean[] = [];
		function editDuringTransfer(): void {
			if (!tracking) return;
			const active = document.activeElement;
			commits.push(
				active instanceof HTMLInputElement &&
					active.isConnected &&
					active.hasAttribute('data-agent-surface-autofocus'),
			);
			if (
				method === 'transfer' &&
				!lateEdit &&
				active instanceof HTMLInputElement &&
				container.querySelector('[data-agent-surface-portal]') &&
				!active.closest('[data-agent-surface-portal]')
			) {
				active.setRangeText('!', active.value.length, active.value.length, 'preserve');
				lateEdit = true;
			}
		}
		try {
			if (method === 'legacy-floating') {
				storage.setItem(
					placementKey,
					JSON.stringify({
						location: 'floating',
						openness: 'folded',
						floatingOrigin: { xPercent: 42, yPercent: 24 },
					}),
				);
			}
			await act(async () =>
				root.render(
					createElement(
						StrictMode,
						null,
						createElement(
							Profiler,
							{ id: 'handoff', onRender: editDuringTransfer },
							createElement(AgentSurfaceHostHarness, {
								deferred: true,
								loadHost: () => delayed.promise,
								navigation: {
									personId,
									page: '/approvals',
									activeOrganization: organization,
									choices: [organization],
									destinations: ['/approvals'],
									showOrganizationAdmin: false,
								},
								createId: nextSyntheticId,
								transport,
								onNavigate: vi.fn(),
							}),
						),
					),
				),
			);
			const opener = container.querySelector('input[aria-label="Filter approvals"]');
			if (!(opener instanceof HTMLInputElement)) throw new Error('Missing page field');
			act(() => opener.focus());
			act(() => {
				window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
			});
			const boot = document.activeElement;
			if (!(boot instanceof HTMLInputElement) || boot === opener)
				throw new Error('Missing initial focus');
			act(() => {
				boot.setRangeText('Explain this request');
				boot.dispatchEvent(new Event('input', { bubbles: true }));
			});
			if (method === 'submit' || method === 'fold') {
				act(() => {
					boot.dispatchEvent(
						new KeyboardEvent('keydown', {
							key: method === 'submit' ? 'Enter' : 'Escape',
							bubbles: true,
						}),
					);
				});
			}
			if (method === 'submit')
				expect(
					container.querySelectorAll(
						'button[aria-label="Agent is thinking"] [data-agent-working] > span',
					),
				).toHaveLength(3);
			const transfers: EventTarget[] = [];
			boot.addEventListener('blur', (event) => {
				// jsdom omits the native change a browser sends when leaving an edited field.
				boot.dispatchEvent(new Event('change', { bubbles: true }));
				if (boot.isConnected && event.relatedTarget) transfers.push(event.relatedTarget);
			});
			boot.setSelectionRange(2, 6);
			tracking = !folded;
			await act(async () => {
				delayed.resolve({ default: AgentSurfaceHost });
				await delayed.promise;
			});
			tracking = false;
			const real = container.querySelector(
				'[data-agent-surface-portal] input[data-agent-surface-autofocus]',
			);
			if (!(real instanceof HTMLInputElement)) throw new Error('Missing mounted input');
			expect(boot.isConnected).toBe(false);
			expect(document.activeElement).toBe(folded ? opener : real);
			expect(real.value).toBe(
				method === 'transfer'
					? 'Explain this request!'
					: method === 'submit'
						? ''
						: 'Explain this request',
			);
			if (method === 'transfer') {
				expect(lateEdit).toBe(true);
				expect(transfers).toEqual([real]);
				expect([real.selectionStart, real.selectionEnd]).toEqual([2, 6]);
			}
			if (!folded) {
				expect(commits.length).toBeGreaterThan(0);
				expect(commits.every(Boolean)).toBe(true);
			}
			if (method === 'legacy-floating') {
				const mountedSurface = container.querySelector('[data-agent-surface]');
				expect(mountedSurface?.getAttribute('data-agent-location')).toBe('pane');
				expect(mountedSurface?.getAttribute('data-agent-presentation')).toBe('pane');
				expect(mountedSurface?.hasAttribute('data-agent-x')).toBe(false);
				expect(mountedSurface?.hasAttribute('data-agent-y')).toBe(false);
			}
			expect(answers.map(({ request }) => request.prompt)).toEqual(
				method === 'submit' ? ['Explain this request'] : [],
			);
			if (method === 'submit') expect(answers[0]?.signal.aborted).toBe(false);
		} finally {
			await act(async () => root.unmount());
			container.remove();
			vi.unstubAllGlobals();
		}
	},
);

it('contains a rejected command-bar preload and allows a later preparation to retry', async () => {
	const loadHost = vi
		.fn<() => Promise<{ default: typeof AgentSurfaceHost }>>()
		.mockRejectedValueOnce(new Error('chunk unavailable'))
		.mockResolvedValue({ default: AgentSurfaceHost });
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	try {
		await act(async () =>
			root.render(
				createElement(AgentSurfaceHostHarness, {
					navigation: {
						personId: 'person-synthetic-avery',
						page: '/approvals',
						activeOrganization: organization,
						choices: [organization],
						destinations: ['/approvals'],
						showOrganizationAdmin: false,
					},
					loadHost,
					deferred: true,
					transport: createScriptedTransport().transport,
					createId: () => 'synthetic-id',
					onNavigate: vi.fn(),
				}),
			),
		);
		await act(async () =>
			container
				.querySelector('[data-sb-agent-trigger]')
				?.dispatchEvent(new Event('pointerdown', { bubbles: true })),
		);
		await act(async () =>
			container
				.querySelector('[data-sb-agent-trigger]')
				?.dispatchEvent(new Event('pointerdown', { bubbles: true })),
		);
		expect(loadHost).toHaveBeenCalledTimes(2);
		expect(container.querySelector('[data-agent-surface]')).toBeNull();
		expect(container.querySelector('[data-agent-surface-portal]')).toBeNull();
	} finally {
		await act(async () => root.unmount());
		container.remove();
		vi.unstubAllGlobals();
	}
});
