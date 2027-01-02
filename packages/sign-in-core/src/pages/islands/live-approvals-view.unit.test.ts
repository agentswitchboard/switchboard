// @vitest-environment jsdom
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
	AgentLocationProvider,
	publicAgentLocation,
	useCurrentAgentLocation,
	type PublishedAgentLocation,
} from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import {
	organizationId,
	agentSessionId,
	allowDeclineId,
	allowOptionId,
	approvalId,
	card,
	cardButton,
	chooseFilter,
	click,
	decidedAllowDeclineView,
	declineOptionId,
	endedAllowDeclineId,
	pageButton,
	personId,
	providerApprovalView,
	renderLiveApprovals,
	shownStatus,
	standInCentral,
	statusOptions,
	statusWords,
	timedOutAllowDecline,
	unmountLiveApprovals,
	useLiveApprovalsRoot,
	waitingAllowDecline,
	type ScriptedReply,
} from '#sign-in-core/pages/islands/live-approvals-test-harness';
import { decisionOutcomeWords } from '#sign-in-core/pages/islands/live-approvals-view';
import { maxPersonApprovalPages } from '#sign-in-core/pages/islands/person-approvals-calls';
import {
	sharedPortalApproval,
	personalPortalApproval,
	endedPortalApproval,
} from '#sign-in-core/person-link/mcp-tool-approval-test-fixtures';
import { admissionApproval } from '#sign-in-core/person-link/session-approvals-test-fixtures';

import {
	createStandInApprovalLeases,
	orderedLeaseRows,
} from '../../../../sign-in-test-support/src/test-fixtures/stand-in-approval-leases';
import { approvalsMachineLabelsQuery } from './approval-directory-queries';
import { personApprovalsListQuery } from './approval-list-queries';
import { machinesKnownWorkspacesQuery } from './known-workspaces-query';
import { LiveApprovalsView } from './live-approvals-view';
import { signedInPersonLink } from './live-switchboard-shell';
import { createLiveTopics } from './live-topics';
import { workspaceEntry } from './organization-admin-test-harness';
import { PersonLinkQueryFailure, type PersonLinkQueryError } from './person-link-query-factories';
import { createPersonLinkStore, PersonLinkStoreProvider } from './person-link-store';
import { observeWaitingApprovals } from './waiting-approval-observer';

useLiveApprovalsRoot();

it('refreshes both deadlines every 30 seconds without fetching again and stops on unmount', async () => {
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	try {
		let elapsed = 0;
		const central = standInCentral({
			views: [providerApprovalView],
			sessionApproval: () => ({
				kind: 'answer',
				body: { result: 'page', approvals: [admissionApproval], next: null },
			}),
		});
		await renderLiveApprovals({
			ports: central.ports,
			now: () => Date.parse('2026-11-23T12:00:30Z') + elapsed,
		});
		// Both directory reads start independently of the approval sources.
		await React.act(async () => {
			await vi.dynamicImportSettled();
		});
		expect(central.calls.map(({ call, body }) => [call, body['filter']])).toEqual([
			['listPersonApprovals', 'waiting'],
			['listOrganizationMachines', undefined],
		]);
		expect(central.workspaceCalls).toHaveLength(1);
		const callCount = central.calls.length;
		expect(card(approvalId)?.textContent).toContain('Expires in 59m');
		expect(card(admissionApproval.approvalId)?.textContent).toContain('Expires in 8m');
		await React.act(async () => {
			elapsed = 30_000;
			vi.advanceTimersByTime(elapsed);
		});
		expect(card(admissionApproval.approvalId)?.textContent).toContain('Expires in 7m');
		await React.act(async () => {
			elapsed = 90_000;
			vi.advanceTimersByTime(60_000);
		});
		expect(card(approvalId)?.textContent).toContain('Expires in 58m');
		expect(central.calls).toHaveLength(callCount);
		expect(central.sessionCalls).toHaveLength(1);
		await unmountLiveApprovals();
		expect(vi.getTimerCount()).toBe(0);
	} finally {
		vi.useRealTimers();
	}
});

it('accepts a decision while history is held, before the post-decision read', async () => {
	const held = Promise.withResolvers<ScriptedReply>();
	const central = standInCentral({
		views: [waitingAllowDecline, timedOutAllowDecline],
		list: (body) =>
			body['filter'] === 'all' ? { kind: 'held', release: held.promise } : undefined,
		decide: () => {
			central.views.set(allowDeclineId, decidedAllowDeclineView(allowDeclineId, allowOptionId));
			return {
				kind: 'answer',
				body: {
					kind: 'savedDecision',
					decision: {
						by: { kind: 'person', personId },
						answer: { kind: 'approval', optionId: allowOptionId },
					},
				},
			};
		},
	});
	await renderLiveApprovals({ ports: central.ports });
	expect(central.approvalCalls.map((sent) => sent.body['filter'])).toEqual(['waiting']);
	expect(central.sessionCalls).toHaveLength(1);
	await chooseFilter('Status', 'All');
	expect(central.approvalCalls.at(-1)?.body['filter']).toBe('all');
	const allow = cardButton(allowDeclineId, 'Allow');
	expect(allow?.disabled).toBe(false);
	await click(allow);
	expect(allow?.disabled).toBe(true);
	await React.act(async () => {
		held.resolve({
			kind: 'answer',
			body: {
				kind: 'page',
				items: [waitingAllowDecline, timedOutAllowDecline],
				next: null,
			},
		});
	});
	expect(central.approvalCalls[2]?.call).toBe('decidePersonApproval');
	await chooseFilter('Status', 'All');
	expect(card(allowDeclineId)?.getAttribute('data-sb-approval-status')).toBe('decided');
	expect(card(endedAllowDeclineId)?.getAttribute('data-sb-approval-status')).toBe('timedOut');
});

it.each(['refusal', 'disconnect'])(
	'keeps waiting cards actionable after a history %s failure',
	async (failure) => {
		const central = standInCentral({
			views: [waitingAllowDecline, timedOutAllowDecline],
			list: (body) =>
				body['filter'] !== 'all'
					? undefined
					: failure === 'refusal'
						? { kind: 'refuse', reason: { kind: 'notPermitted' } }
						: { kind: 'close' },
		});
		await renderLiveApprovals({ ports: central.ports });
		await chooseFilter('Status', 'All');
		expect(statusWords()).toBe('Older approval history could not be loaded right now.');
		expect(cardButton(allowDeclineId, 'Allow')?.disabled).toBe(false);
		await click(cardButton(allowDeclineId, 'Allow'));
		expect(central.decisions()).toHaveLength(1);
		expect(card(allowDeclineId)?.getAttribute('data-sb-approval-status')).toBe('expired');
	},
);

it('leaves reconnect to the keeper when a disconnect overtakes the two directory imports', async () => {
	const central = standInCentral({ views: [] });
	const openPersonLink = vi.fn(central.ports.openPersonLink);
	const store = createPersonLinkStore({
		organizationId,
		ports: { ...central.ports, openPersonLink },
	});
	try {
		const snapshot = store.getSnapshot();
		const directoryStore = { ...store, getSnapshot: vi.fn(store.getSnapshot) };
		const labels = approvalsMachineLabelsQuery(directoryStore, central.ports.nextId);
		const workspaces = machinesKnownWorkspacesQuery(directoryStore, central.ports.nextId);
		const started = Promise.allSettled([labels.queryFn(), workspaces.queryFn()]);
		directoryStore.getSnapshot.mockReturnValue({ ...snapshot, status: 'reconnecting' });
		const failure = { status: 'rejected', reason: { detail: { kind: 'unavailable' } } };
		expect(await started).toMatchObject([failure, failure]);
		expect(openPersonLink).not.toHaveBeenCalled();
		// A new read requested during reconnect may still open the link.
		await Promise.all([labels.queryFn(), workspaces.queryFn()]);
		expect(openPersonLink).toHaveBeenCalledOnce();
		expect(central.calls.map(({ call }) => call)).toEqual(['listOrganizationMachines']);
		expect(central.workspaceCalls).toHaveLength(1);
	} finally {
		store.close();
	}
});

it.each([
	{ badge: true, lapse: false },
	{ badge: false, lapse: false },
	{ badge: true, lapse: true },
])(
	'recovers Waiting on link reopen without a click (badge $badge, authority lapse $lapse)',
	async ({ badge, lapse }) => {
		const lifecycle = signedInPersonLink.lifecycle;
		if (!lifecycle) throw new Error('Missing link lifecycle');
		const counts: number[] = [];
		let lapsed = false;
		let listings = 0;
		const refusal = {
			kind: 'refuse',
			reason: { kind: 'authorityLapsed', cause: 'expired' },
		} as const;
		const central = standInCentral({
			views: [waitingAllowDecline],
			list: (body) => {
				if (body['filter'] !== 'waiting') throw new Error('Unexpected history');
				listings++;
				if (lapsed) return refusal;
				return !lapse && listings === 1 ? { kind: 'close' } : undefined;
			},
			sessionApproval: () =>
				lapsed ? refusal : { kind: 'answer', body: { result: 'page', approvals: [], next: null } },
			portal: () => (lapsed ? refusal : undefined),
			listMachines: () =>
				lapsed ? refusal : { kind: 'answer', body: { machines: [], next: null } },
			listWorkspaces: () =>
				lapsed ? refusal : { kind: 'answer', body: { workspaces: [], next: null } },
		});
		const openPersonLink = vi.fn(central.ports.openPersonLink);
		vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
		try {
			await renderLiveApprovals({
				pendingLogins: [],
				ports: {
					...central.ports,
					openPersonLink,
					lifecycle: { ...lifecycle, isVisible: () => true, random: () => 0.5 },
				},
				...(badge ? { waitingCounts: counts } : {}),
			});
			if (lapse) {
				expect(card(allowDeclineId)).not.toBeNull();
				lapsed = true;
				await click(pageButton('Refresh'));
				await React.act(async () => {
					await vi.advanceTimersByTimeAsync(0);
				});
				lapsed = false;
			}
			expect(card(allowDeclineId)).toBeNull();
			expect(statusWords()).toContain('Approvals are unavailable');
			const attempts = listings;
			expect(attempts).toBe(lapse ? 2 : 1);
			await React.act(async () => {
				await vi.advanceTimersByTimeAsync(5000);
			});
			expect(openPersonLink.mock.calls.length).toBeGreaterThan(1);
			expect(listings).toBeGreaterThan(attempts);
		} finally {
			vi.useRealTimers();
		}
		await React.act(async () => {
			await vi.dynamicImportSettled();
		});
		await vi.waitFor(() => expect(card(allowDeclineId)).not.toBeNull());
		expect(statusWords()).not.toContain('Approvals are unavailable');
		if (badge) expect(counts.at(-1)).toBe(1);
	},
);

it.each([
	{ outcome: { kind: 'link-refused', reason: { kind: 'notPermitted' } } },
	{ outcome: { kind: 'unavailable' } },
] satisfies { readonly outcome: PersonLinkQueryError }[])(
	'preserves a returned $outcome.kind outcome in the Waiting query',
	async ({ outcome }) => {
		const central = standInCentral({ views: [] });
		const store = createPersonLinkStore({ organizationId, ports: central.ports });
		try {
			// The checked link normally throws. Exercise the loader's returned failure path too.
			vi.spyOn(store.checked, 'call').mockResolvedValue(outcome);
			const read = personApprovalsListQuery(store, 'waiting').queryFn();
			await expect(read).rejects.toBeInstanceOf(PersonLinkQueryFailure);
			await expect(read).rejects.toMatchObject({ detail: outcome });
		} finally {
			store.close();
		}
	},
);

const cachedApprovalTime = (): number => Date.parse('2026-11-23T12:00:30Z');

async function withCachedWaitingFailure(
	list: () => ScriptedReply | undefined,
	exercise: (statuses: readonly string[]) => Promise<void>,
): Promise<void> {
	const central = standInCentral({
		views: [waitingAllowDecline],
		list,
		sessionApproval: () => ({
			kind: 'answer',
			body: { result: 'page', approvals: [], next: null },
		}),
	});
	const now = cachedApprovalTime;
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	const statuses: string[] = [];
	const stop = observeWaitingApprovals({ store, now, onCount: () => undefined });
	try {
		// Join the shell's read before the route exists. Keep its observer mounted across navigation.
		const query = personApprovalsListQuery(store, 'waiting');
		await expect(store.queryClient.fetchQuery(query)).rejects.toThrow();
		expect(store.queryClient.getQueryState(query.queryKey)).toMatchObject({
			status: 'error',
			data: undefined,
			fetchStatus: 'idle',
		});
		expect(central.approvalCalls).toHaveLength(1);
		await React.act(async () =>
			root.render(
				React.createElement(
					PersonLinkStoreProvider,
					{ value: store },
					React.createElement(
						React.Profiler,
						{
							id: 'approvals',
							onRender: (): void => {
								statuses.push(statusWords());
							},
						},
						React.createElement(LiveApprovalsView, {
							organizationId,
							organizationName: 'Research',
							personLink: central.ports,
							pendingLogins: [],
							now,
						}),
					),
				),
			),
		);
		await exercise(statuses);
	} finally {
		await React.act(async () => root.unmount());
		stop();
		store.close();
		container.remove();
	}
}

it('recovers a cached Waiting failure on back-navigation without flashing unavailable', async () => {
	const held = Promise.withResolvers<ScriptedReply>();
	const list = vi.fn((): ScriptedReply => ({ kind: 'held', release: held.promise }));
	list.mockReturnValueOnce({ kind: 'refuse', reason: { kind: 'centralFault' } });
	await withCachedWaitingFailure(list, async (statuses) => {
		expect(statuses.length).toBeGreaterThan(0);
		expect(statuses.join('')).not.toContain('Approvals are unavailable');
		expect(document.querySelector('[aria-label="Loading approvals"]')).not.toBeNull();
		expect(list).toHaveBeenCalledTimes(2);
		await React.act(async () => {
			held.resolve({
				kind: 'answer',
				body: { kind: 'page', items: [waitingAllowDecline], next: null },
			});
		});
		await React.act(async () => {
			await vi.dynamicImportSettled();
		});
		expect(cardButton(allowDeclineId, 'Allow')?.disabled).toBe(false);
		expect(statuses.join('')).not.toContain('Approvals are unavailable');
		expect(statusWords()).toBe('');
		expect(list).toHaveBeenCalledTimes(2);
	});
});

it('tries a cached Waiting failure once on back-navigation and recovers on inline Retry', async () => {
	const fault: ScriptedReply = { kind: 'refuse', reason: { kind: 'centralFault' } };
	const list = vi.fn((): ScriptedReply | undefined => undefined);
	list.mockReturnValueOnce(fault).mockReturnValueOnce(fault);
	await withCachedWaitingFailure(list, async () => {
		expect(list).toHaveBeenCalledTimes(2);
		expect(statusWords()).toBe('Approvals are unavailable right now. Refresh to try again.');
		await click(pageButton('Retry'));
		expect(list).toHaveBeenCalledTimes(3);
		expect(cardButton(allowDeclineId, 'Allow')?.disabled).toBe(false);
		expect(statusWords()).toBe('');
		expect(pageButton('Retry')).toBeUndefined();
	});
});

it('keeps a cached Waiting refusal on back-navigation without retrying', async () => {
	const list = vi.fn((): ScriptedReply => ({ kind: 'refuse', reason: { kind: 'notPermitted' } }));
	await withCachedWaitingFailure(list, async () => {
		expect(statusWords()).toBe(
			'You do not have permission to decide approvals in this organization.',
		);
		expect(list).toHaveBeenCalledOnce();
		expect(pageButton('Retry')).toBeUndefined();
	});
});

async function renderRecoveredInbox(
	heldDecision?: Promise<ScriptedReply>,
): Promise<ReturnType<typeof standInCentral>> {
	const lifecycle = signedInPersonLink.lifecycle;
	if (!lifecycle) throw new Error('Missing link lifecycle');
	let listings = 0;
	const central = standInCentral({
		views: [
			waitingAllowDecline,
			timedOutAllowDecline,
			{
				kind: 'providerQuestion',
				requestId: approvalId,
				sessionId: agentSessionId,
				offer: {
					prompt: 'Plan the release',
					fields: [{ kind: 'text', fieldId: 1, label: 'Notes', description: null, required: true }],
				},
				state: { kind: 'waiting', status: 'pending' },
				window: providerApprovalView.window,
			},
		],
		list: (body) => {
			if (body['filter'] !== 'waiting') return undefined;
			listings++;
			return listings === 1 ? { kind: 'close' } : undefined;
		},
		sessionApproval: () => ({
			kind: 'answer',
			body: { result: 'page', approvals: [], next: null },
		}),
		...(heldDecision
			? { decide: (): ScriptedReply => ({ kind: 'held', release: heldDecision }) }
			: {}),
	});
	vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
	try {
		await renderLiveApprovals({
			ports: {
				...central.ports,
				lifecycle: { ...lifecycle, isVisible: () => true, random: () => 0.5 },
			},
			pendingLogins: [],
		});
		expect(statusWords()).toContain('Approvals are unavailable');
		expect(listings).toBe(1);
		await React.act(async () => {
			await vi.advanceTimersByTimeAsync(5000);
		});
	} finally {
		vi.useRealTimers();
	}
	await React.act(async () => {
		await vi.dynamicImportSettled();
	});
	await vi.waitFor(() => expect(card(allowDeclineId)).not.toBeNull());
	expect(listings).toBe(2);
	expect(statusWords()).toBe('');
	return central;
}

async function refreshRecoveredInbox(central: ReturnType<typeof standInCentral>): Promise<void> {
	await click(pageButton('Refresh'));
	expect(
		central.approvalCalls.filter(
			({ call, body }) => call === 'listPersonApprovals' && body['filter'] === 'waiting',
		),
	).toHaveLength(3);
	expect(statusWords()).toBe('');
	expect(pageButton('Refresh')?.disabled).toBe(false);
}

it('keeps a typed answer on the same question card when Refresh succeeds after reconnect', async () => {
	const central = await renderRecoveredInbox();
	const field = card(approvalId)?.querySelector('input');
	if (!(field instanceof HTMLInputElement)) throw new Error('Missing provider question field');
	await React.act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
			field,
			'Use the Friday window',
		);
		field.dispatchEvent(new Event('input', { bubbles: true }));
	});
	expect(field.value).toBe('Use the Friday window');

	await refreshRecoveredInbox(central);

	const refreshed = card(approvalId)?.querySelector('input');
	expect(refreshed?.value).toBe('Use the Friday window');
	expect(refreshed).toBe(field);
});

it('keeps the Decided filter when Refresh succeeds after reconnect', async () => {
	const central = await renderRecoveredInbox();
	await chooseFilter('Status', 'Decided');
	expect(shownStatus()).toBe('Decided 1');

	await refreshRecoveredInbox(central);

	expect(shownStatus()).toBe('Decided 1');
	expect(card(endedAllowDeclineId)).not.toBeNull();
	expect(card(allowDeclineId)).toBeNull();
});

it('keeps a decision locked on the same card through Refresh after reconnect and settles it once', async () => {
	const release = Promise.withResolvers<ScriptedReply>();
	const central = await renderRecoveredInbox(release.promise);
	const allow = cardButton(allowDeclineId, 'Allow');
	await click(allow);
	expect(central.decisions()).toHaveLength(1);
	expect(allow?.disabled).toBe(true);

	await refreshRecoveredInbox(central);
	const pending = cardButton(allowDeclineId, 'Allow');
	expect(pending?.disabled).toBe(true);
	central.views.set(allowDeclineId, decidedAllowDeclineView(allowDeclineId, allowOptionId));
	await React.act(async () => {
		release.resolve({
			kind: 'answer',
			body: {
				kind: 'savedDecision',
				decision: {
					by: { kind: 'person', personId },
					answer: { kind: 'approval', optionId: allowOptionId },
				},
			},
		});
		await release.promise;
	});
	await vi.waitFor(() =>
		expect(card(allowDeclineId)?.getAttribute('data-sb-approval-status')).toBe('decided'),
	);
	expect(central.decisions()).toHaveLength(1);
	expect(pending).toBe(allow);
});

it('keeps All when Refresh succeeds after the filter was selected while unavailable', async () => {
	let listings = 0;
	const central = standInCentral({
		views: [waitingAllowDecline],
		list: (body) => {
			if (body['filter'] !== 'waiting') return undefined;
			listings++;
			return listings === 1 ? { kind: 'refuse', reason: { kind: 'centralFault' } } : undefined;
		},
		sessionApproval: () => ({
			kind: 'answer',
			body: { result: 'page', approvals: [], next: null },
		}),
	});
	await renderLiveApprovals({ ports: central.ports, pendingLogins: [] });
	expect(statusWords()).toContain('Approvals are unavailable');
	await chooseFilter('Status', 'All');
	expect(shownStatus()).toBe('All');
	expect(listings).toBe(1);

	await click(pageButton('Refresh'));

	expect(listings).toBe(2);
	expect(statusWords()).toBe('');
	expect(shownStatus()).toBe('All 1');
	expect(card(allowDeclineId)).not.toBeNull();
});

it('shows machine logins in Waiting and reports only Central requests to the shell', async () => {
	// Arrange
	const central = standInCentral({
		views: [providerApprovalView, waitingAllowDecline, timedOutAllowDecline],
	});
	const waitingCounts: number[] = [];

	// Act
	await renderLiveApprovals({ ports: central.ports, waitingCounts });
	await vi.waitFor(() => {
		expect(document.querySelectorAll('[data-sb-approval-card]')).toHaveLength(3);
	});

	// Assert
	expect(shownStatus()).toBe('Waiting 3');
	expect(card(endedAllowDeclineId)).toBeNull();
	expect(cardButton(allowDeclineId, 'Allow')?.disabled).toBe(false);
	await chooseFilter('Status', 'Decided');
	expect(shownStatus()).toBe('Decided 1');
	expect(card(endedAllowDeclineId)?.getAttribute('data-sb-approval-status')).toBe('timedOut');
	expect(card(endedAllowDeclineId)?.querySelector('time')?.dateTime).toBe(
		timedOutAllowDecline.window.deadline,
	);
	expect(cardButton(endedAllowDeclineId, 'Allow')).toBeUndefined();
	expect(card(allowDeclineId)).toBeNull();
	expect(card('WDJB-MJHT')).toBeNull();
	await chooseFilter('Status', 'Waiting');
	const machineLogins = card('WDJB-MJHT');
	expect(machineLogins?.getAttribute('data-sb-approval-kind')).toBe('machineLogin');
	expect(document.querySelector('[data-approval-row="WDJB-MJHT"]')?.textContent).toContain(
		'build-mac',
	);
	expect(machineLogins?.textContent).toContain('build-mac');
	expect(machineLogins?.querySelector('a[href="/device?user_code=WDJB-MJHT"]')?.textContent).toBe(
		'Review',
	);
	// `/approvals` never repeats the page heading or squats a machine-code entry form.
	expect([...document.querySelectorAll('h1')].map((heading) => heading.textContent)).toEqual([
		'Approvals',
	]);
	expect(document.querySelector('input[name="user_code"]')).toBeNull();
	expect(document.body.textContent).not.toContain('Code shown on your machine');
	expect(waitingCounts.at(-1)).toBe(2);
	// Waiting requests are listed on their own first; the history listing adds only the ended one.
	expect(central.approvalCalls).toStrictEqual([
		{ call: 'listPersonApprovals', body: { filter: 'waiting', limit: 100 } },
		{ call: 'listPersonApprovals', body: { filter: 'all', limit: 100 } },
	]);
	expect(document.querySelector('[data-sb-live-approvals-more-waiting]')).toBeNull();
});

it('says more waiting requests remain when the waiting listing stops with central offering more', async () => {
	// Arrange: the waiting listing names a fresh cursor on every page.
	let waitingPages = 0;
	const central = standInCentral({
		views: [waitingAllowDecline, timedOutAllowDecline],
		list: (body) => {
			if (body['filter'] !== 'waiting') return undefined;
			waitingPages += 1;
			return {
				kind: 'answer',
				body: {
					kind: 'page',
					items: [waitingAllowDecline],
					next: `019a3dce-2000-7000-8000-${(0x900 + waitingPages).toString(16).padStart(12, '0')}`,
				},
			};
		},
	});
	const waitingCounts: number[] = [];

	// Act
	await renderLiveApprovals({ ports: central.ports, waitingCounts });

	// Assert
	await vi.waitFor(() => {
		expect(card(allowDeclineId)).not.toBeNull();
	});
	expect(document.querySelector('[data-sb-live-approvals-more-waiting]')?.textContent?.trim()).toBe(
		'Showing the newest waiting approvals; more waiting requests are available.',
	);
	await chooseFilter('Status', 'Decided');
	expect(shownStatus()).toBe('Decided 1');
	expect(card(endedAllowDeclineId)).not.toBeNull();
	expect(statusWords()).toBe('');
	expect(waitingCounts.at(-1)).toBe(1);
	expect((await statusOptions())[0]).toBe('Waiting (2+)');
	expect(waitingPages).toBe(maxPersonApprovalPages);
	expect(central.approvalCalls.filter((sent) => sent.call === 'readPersonApproval')).toHaveLength(
		0,
	);
	expect(central.approvalCalls.every((sent) => sent.body['limit'] === 100)).toBe(true);
});

it('decides a provider approval with one tap, locks the card in flight, then shows it resolved', async () => {
	// Arrange
	const release = Promise.withResolvers<ScriptedReply>();
	const central = standInCentral({
		views: [providerApprovalView, waitingAllowDecline],
		decide: () => ({ kind: 'held', release: release.promise }),
	});
	const waitingCounts: number[] = [];
	await renderLiveApprovals({ ports: central.ports, waitingCounts });
	await vi.waitFor(() => {
		expect(card(approvalId)).not.toBeNull();
	});
	const allowOnce = card(approvalId)?.querySelector<HTMLButtonElement>(
		'button[aria-keyshortcuts="1"]',
	);

	// Act: one tap, and central holds its reply.
	await click(allowOnce ?? undefined);
	await vi.waitFor(() => {
		expect(central.decisions()).toHaveLength(1);
	});
	const lockedWhileHeld = allowOnce?.disabled;
	if (providerApprovalView.kind !== 'providerApproval') throw new Error('Expected a tool approval');
	central.views.set(approvalId, {
		...providerApprovalView,
		state: {
			kind: 'ended',
			ending: { kind: 'giver', decision: { by: { kind: 'person', personId }, answer: 1 } },
			endedAt: '2026-11-23T12:01:00Z',
			delivery: { kind: 'owed' },
		},
	});
	await React.act(async () => {
		release.resolve({
			kind: 'answer',
			body: {
				kind: 'savedDecision',
				decision: { by: { kind: 'person', personId }, answer: { kind: 'approval', optionId: 1 } },
			},
		});
		await release.promise;
	});

	// Assert
	await vi.waitFor(() => {
		expect(card(approvalId)?.getAttribute('data-sb-approval-status')).toBe('decided');
	});
	expect(lockedWhileHeld).toBe(true);
	const [decided] = central.decisions();
	expect(central.decisions()).toHaveLength(1);
	expect(decided?.['requestId']).toBe(approvalId);
	expect(decided?.['answer']).toStrictEqual({ kind: 'approval', optionId: 1 });
	expect(z.uuidv7().safeParse(decided?.['operationId']).success).toBe(true);
	expect(central.approvalCalls.at(-1)).toStrictEqual({
		call: 'readPersonApproval',
		body: { requestId: approvalId },
	});
	expect(statusWords()).toBe('');
	expect(waitingCounts.at(-1)).toBe(1);
});

it.each<{ readonly second: 'Allow' | 'Decline'; readonly sameOperation: boolean }>([
	{ second: 'Allow', sameOperation: true },
	{ second: 'Decline', sameOperation: false },
])(
	'after no reply, sending $second reuses the operation ID: $sameOperation',
	async ({ second, sameOperation }) => {
		// Arrange: the first decision's link closes before central answers.
		let decides = 0;
		const central = standInCentral({
			views: [waitingAllowDecline],
			decide: (body) => {
				decides += 1;
				if (decides === 1) return { kind: 'close' };
				const answer = z
					.object({ kind: z.literal('approval'), optionId: z.number().int() })
					.parse(body['answer']);
				central.views.set(allowDeclineId, decidedAllowDeclineView(allowDeclineId, answer.optionId));
				return {
					kind: 'answer',
					body: {
						kind: 'savedDecision',
						decision: { by: { kind: 'person', personId }, answer },
					},
				};
			},
		});
		await renderLiveApprovals({ ports: central.ports });
		await vi.waitFor(() => {
			expect(cardButton(allowDeclineId, 'Allow')).toBeDefined();
		});

		// Act
		await click(cardButton(allowDeclineId, 'Allow'));
		await vi.waitFor(() => {
			expect(statusWords()).toBe(
				'Switchboard did not answer. Your decision is safe to send again.',
			);
		});
		await click(cardButton(allowDeclineId, second));

		// Assert
		await vi.waitFor(() => {
			expect(card(allowDeclineId)?.getAttribute('data-sb-approval-status')).not.toBe('waiting');
		});
		const [first, retried] = central.decisions();
		expect(retried?.['operationId'] === first?.['operationId']).toBe(sameOperation);
		expect(retried?.['answer']).toStrictEqual({
			kind: 'approval',
			optionId: second === 'Allow' ? allowOptionId : declineOptionId,
		});
		expect(statusWords()).toBe('');
	},
);

async function expectUnavailableQueue(): Promise<void> {
	const text = document.body.textContent;
	for (const message of [
		'Nothing is waiting on you.',
		'No decided approvals yet.',
		'No approvals yet.',
		'No approvals match.',
		'Agent tool requests and questions',
		'Waiting 0',
		'Decided 0',
		'All 0',
	])
		expect(text).not.toContain(message);
	expect(await statusOptions()).toEqual(['Waiting', 'Decided', 'All']);
}

it('keeps all tabs neutral when Central refuses and no machine login is pending', async () => {
	const central = standInCentral({
		views: [],
		list: () => ({ kind: 'refuse', reason: { kind: 'notPermitted' } }),
	});
	await renderLiveApprovals({ ports: central.ports, pendingLogins: [] });
	expect(statusWords()).toBe(
		'You do not have permission to decide approvals in this organization.',
	);
	await expectUnavailableQueue();
	await chooseFilter('Status', 'Decided');
	await expectUnavailableQueue();
	await chooseFilter('Status', 'All');
	await expectUnavailableQueue();
});

it('keeps the pending login above a compact loading row until approvals arrive', async (): Promise<void> => {
	const held = Promise.withResolvers<ScriptedReply>();
	const central = standInCentral({
		views: [],
		list: (body) =>
			body['filter'] === 'waiting' ? { kind: 'held', release: held.promise } : undefined,
	});
	await renderLiveApprovals({ ports: central.ports });
	const queue = document.querySelector('[aria-label="Approval queue"]');
	expect(queue?.querySelectorAll('[data-approval-row]')).toHaveLength(1);
	const loading = queue?.nextElementSibling;
	expect(loading?.getAttribute('aria-label')).toBe('Loading approvals');
	expect(loading?.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(1);
	await React.act(async () => {
		held.resolve({ kind: 'answer', body: { kind: 'page', items: [], next: null } });
	});
	expect(document.querySelector('[aria-label="Loading approvals"]')).toBeNull();
	expect(central.approvalCalls.map(({ call, body }) => [call, body['filter']])).toEqual([
		['listPersonApprovals', 'waiting'],
	]);
	await chooseFilter('Status', 'All');
	expect(central.approvalCalls.map(({ call }) => call)).toEqual([
		'listPersonApprovals',
		'listPersonApprovals',
	]);
});

const shownRowIds = (): readonly (string | null)[] =>
	Array.from(document.querySelectorAll('[data-approval-row]'), (row) =>
		row.getAttribute('data-approval-row'),
	);

it.each(['personSessionApproval', 'mcpPerson'] as const)(
	'shows every source together in order once a late %s answers, and keeps them through Refresh',
	async (late): Promise<void> => {
		// Arrange: each source has one waiting approval, and one source answers last.
		const pages = {
			listPersonApprovals: { kind: 'page', items: [providerApprovalView], next: null },
			personSessionApproval: { result: 'page', approvals: [admissionApproval], next: null },
			mcpPerson: { result: 'approvals', approvals: [sharedPortalApproval], next: null },
		} as const;
		let held = Promise.withResolvers<ScriptedReply>();
		const reply = (source: keyof typeof pages): ScriptedReply =>
			source === late
				? { kind: 'held', release: held.promise }
				: { kind: 'answer', body: pages[source] };
		const central = standInCentral({
			views: [providerApprovalView],
			list: () => reply('listPersonApprovals'),
			sessionApproval: () => reply('personSessionApproval'),
			portal: ({ operation }) =>
				operation === 'listMcpToolApprovals' ? reply('mcpPerson') : undefined,
		});
		const release = async (): Promise<void> => {
			await React.act(async () => held.resolve({ kind: 'answer', body: pages[late] }));
			await React.act(async () => {
				await vi.dynamicImportSettled();
			});
		};

		// Act
		await renderLiveApprovals({ ports: central.ports });

		// Assert: a pending login never waits; the approvals wait for the last source.
		expect(shownRowIds()).toEqual(['WDJB-MJHT']);
		expect(card('WDJB-MJHT')).not.toBeNull();
		await release();
		const everyRow = [
			admissionApproval.approvalId,
			sharedPortalApproval.approvalId,
			approvalId,
			'WDJB-MJHT',
		];
		expect(shownRowIds()).toEqual(everyRow);

		// A Refresh that has not answered yet blanks nothing.
		held = Promise.withResolvers<ScriptedReply>();
		await click(pageButton('Refresh'));
		expect(pageButton('Refresh')?.disabled).toBe(true);
		expect(shownRowIds()).toEqual(everyRow);
		expect(card(approvalId)).not.toBeNull();
		await release();
		expect(shownRowIds()).toEqual(everyRow);
	},
);

it.each(['personSessionApproval', 'mcpPerson'] as const)(
	'shows the other sources once %s fails, and keeps them while Refresh asks again',
	async (failing): Promise<void> => {
		let held = Promise.withResolvers<ScriptedReply>();
		const fault: ScriptedReply = { kind: 'refuse', reason: { kind: 'centralFault' } };
		const central = standInCentral({
			views: [providerApprovalView],
			sessionApproval: () =>
				failing === 'personSessionApproval'
					? { kind: 'held', release: held.promise }
					: {
							kind: 'answer',
							body: { result: 'page', approvals: [admissionApproval], next: null },
						},
			portal: () =>
				failing === 'mcpPerson'
					? { kind: 'held', release: held.promise }
					: {
							kind: 'answer',
							body: { result: 'approvals', approvals: [sharedPortalApproval], next: null },
						},
		});
		await renderLiveApprovals({ ports: central.ports, pendingLogins: [] });
		expect(shownRowIds()).toEqual([]);

		await React.act(async () => {
			held.resolve(fault);
		});

		const otherRows = [
			failing === 'mcpPerson' ? admissionApproval.approvalId : sharedPortalApproval.approvalId,
			approvalId,
		];
		await vi.waitFor(() => expect(shownRowIds()).toEqual(otherRows));
		expect(statusWords()).toContain('approvals are unavailable right now.');

		// The failed source kept no answer, so it is loading again. The others still show.
		held = Promise.withResolvers<ScriptedReply>();
		await click(pageButton('Refresh'));
		expect(pageButton('Refresh')?.disabled).toBe(true);
		expect(shownRowIds()).toEqual(otherRows);
		await React.act(async () => held.resolve(fault));
	},
);

it('withholds empty copy while loading and shows zero counts after a successful empty listing', async () => {
	const held = Promise.withResolvers<ScriptedReply>();
	const central = standInCentral({
		views: [],
		list: (body) =>
			body['filter'] === 'waiting' ? { kind: 'held', release: held.promise } : undefined,
	});
	await renderLiveApprovals({ ports: central.ports, pendingLogins: [] });
	const loading = document.querySelector(
		'[data-wb-pane="list"] [aria-label="Loading approvals"][aria-busy="true"]',
	);
	expect(loading?.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(3);
	expect(
		document.querySelector('[data-approvals-stack] [role="status"]:has([data-slot="skeleton"])')
			?.textContent,
	).toContain('Loading approvals…');
	expect(document.body.textContent).not.toContain('Nothing is waiting on you.');
	expect(document.body.textContent).not.toContain('Agent tool requests and questions');
	await React.act(async () => {
		held.resolve({ kind: 'answer', body: { kind: 'page', items: [], next: null } });
	});
	expect(document.body.textContent).toContain('Nothing is waiting on you.');
	expect(document.body.textContent).toContain('Agent tool requests and questions');
	expect(shownStatus()).toBe('Waiting 0');
	await chooseFilter('Status', 'Decided');
	expect(shownStatus()).toBe('Decided 0');
	expect(document.body.textContent).toContain('No decided approvals yet.');
	await chooseFilter('Status', 'All');
	expect(document.body.textContent).toContain('No approvals yet.');
});

it('says the person may not decide approvals and still shows their machine logins', async () => {
	// Arrange
	const central = standInCentral({
		views: [waitingAllowDecline],
		list: () => ({ kind: 'refuse', reason: { kind: 'notPermitted' } }),
		portal: () => ({ kind: 'refuse', reason: { kind: 'notPermitted' } }),
	});
	const waitingCounts: number[] = [];

	// Act
	await renderLiveApprovals({ ports: central.ports, waitingCounts });

	// Assert
	await vi.waitFor(() => {
		expect(statusWords()).toBe(
			'You do not have permission to decide approvals in this organization.',
		);
	});
	expect(card(allowDeclineId)).toBeNull();
	expect(document.querySelectorAll('[data-approval-row]')).toHaveLength(1);
	expect(card('WDJB-MJHT')?.textContent).toContain('build-mac');
	await expectUnavailableQueue();
	// A refusal to this person contributes no waiting items to the shared badge.
	expect(waitingCounts.at(-1)).toBe(0);
	expect(central.approvalCalls).toHaveLength(1);
});

it('marks Decided and All as lower bounds when only provider history has more pages', async (): Promise<void> => {
	let historyPages = 0;
	const central = standInCentral({
		views: [waitingAllowDecline, timedOutAllowDecline],
		sessionApproval: () => ({
			kind: 'answer',
			body: { result: 'page', approvals: [], next: null },
		}),
		list: (body) => {
			if (body['filter'] !== 'all') return undefined;
			historyPages += 1;
			return {
				kind: 'answer',
				body: {
					kind: 'page',
					items: [timedOutAllowDecline],
					next: `019a3dce-2000-7000-8000-${String(historyPages).padStart(12, '0')}`,
				},
			};
		},
	});

	await renderLiveApprovals({ ports: central.ports, pendingLogins: [] });

	expect(historyPages).toBe(0);
	await chooseFilter('Status', 'Decided');
	expect(historyPages).toBe(maxPersonApprovalPages);
	expect(statusWords()).toBe('');
	expect(await statusOptions()).toEqual(['Waiting (1)', 'Decided (1+)', 'All (2+)']);
	await chooseFilter('Status', 'Decided');
	expect(card(endedAllowDeclineId)).not.toBeNull();
});

it('removes list Retry when a failed decision notice replaces a session list outage', async (): Promise<void> => {
	const central = standInCentral({
		views: [waitingAllowDecline],
		sessionApproval: () => ({ kind: 'refuse', reason: { kind: 'centralFault' } }),
		decide: () => ({ kind: 'refuse', reason: { kind: 'centralFault' } }),
	});
	await renderLiveApprovals({ ports: central.ports, pendingLogins: [] });
	expect(statusWords()).toBe('Session approvals are unavailable right now. Refresh to try again.');
	expect(pageButton('Retry')?.disabled).toBe(false);

	await click(cardButton(allowDeclineId, 'Allow'));

	expect(central.decisions()).toHaveLength(1);
	expect(statusWords()).toBe('Switchboard did not answer. Your decision is safe to send again.');
	expect(pageButton('Retry')).toBeUndefined();
	expect(cardButton(allowDeclineId, 'Allow')?.disabled).toBe(false);
});

it('shows a Waiting refusal without Retry during a session list outage', async (): Promise<void> => {
	const central = standInCentral({
		views: [],
		list: () => ({ kind: 'refuse', reason: { kind: 'notPermitted' } }),
		sessionApproval: () => ({ kind: 'refuse', reason: { kind: 'centralFault' } }),
	});

	await renderLiveApprovals({ ports: central.ports, pendingLogins: [] });

	expect(central.sessionCalls).toHaveLength(1);
	expect(statusWords()).toBe(
		'You do not have permission to decide approvals in this organization.',
	);
	expect(pageButton('Retry')).toBeUndefined();
});

it('keeps partial counts when the session listing is unavailable', async () => {
	const central = standInCentral({
		views: [waitingAllowDecline],
		sessionApproval: () => ({ kind: 'refuse', reason: { kind: 'centralFault' } }),
	});
	await renderLiveApprovals({ ports: central.ports, pendingLogins: [] });
	await vi.waitFor(() =>
		expect(statusWords()).toBe(
			'Session approvals are unavailable right now. Refresh to try again.',
		),
	);
	expect(await statusOptions()).toEqual(['Waiting (1+)', 'Decided', 'All (1+)']);
});

it('hides waiting and focused approvals when Refresh fails after a successful read', async () => {
	let failRefresh = false;
	const central = standInCentral({
		views: [waitingAllowDecline, providerApprovalView],
		list: () => (failRefresh ? { kind: 'refuse', reason: { kind: 'centralFault' } } : undefined),
		read: () => (failRefresh ? { kind: 'refuse', reason: { kind: 'centralFault' } } : undefined),
	});
	await renderLiveApprovals({
		ports: central.ports,
		focusedApprovalId: approvalId,
		pendingLogins: [],
	});
	expect(cardButton(allowDeclineId, 'Allow')?.disabled).toBe(false);
	expect(cardButton(approvalId, 'Allow once')?.disabled).toBe(false);

	failRefresh = true;
	await click(pageButton('Refresh'));

	expect(statusWords()).toBe('Approvals are unavailable right now. Refresh to try again.');
	await expectUnavailableQueue();
	expect(card(allowDeclineId)).toBeNull();
	expect(card(approvalId)).toBeNull();
	expect(document.querySelector('[data-approval-row]')).toBeNull();
	expect(document.querySelector('[data-sb-focused-approval="unavailable"]')).not.toBeNull();
});

it('says approvals are unavailable when central does not answer, and Refresh loads them', async () => {
	// Arrange: the first listing's link closes; later ones answer.
	let listings = 0;
	const central = standInCentral({
		views: [waitingAllowDecline],
		list: () => {
			listings += 1;
			return listings === 1 ? { kind: 'close' } : undefined;
		},
	});
	await renderLiveApprovals({ ports: central.ports, pendingLogins: [] });
	await vi.waitFor(() => {
		expect(statusWords()).toBe('Approvals are unavailable right now. Refresh to try again.');
	});
	await expectUnavailableQueue();
	expect(card(allowDeclineId)).toBeNull();

	// Act
	const refresh = pageButton('Refresh');
	await vi.waitFor(() => {
		expect(refresh?.disabled).toBe(false);
	});
	await click(refresh);

	// Assert
	await vi.waitFor(() => {
		expect(card(allowDeclineId)).not.toBeNull();
	});
	expect(statusWords()).toBe('');
	// The reconnect joins Refresh, then reads Waiting once more to cover the gap.
	expect(listings).toBe(3);
	await chooseFilter('Status', 'All');
	expect(listings).toBe(4);
	expect(shownStatus()).toBe('All 1');
	// With no machine login waiting, `/approvals` shows no machine-login card at all.
	expect(document.querySelector('[data-sb-approval-kind="machineLogin"]')).toBeNull();
	expect(document.querySelector('[data-sb-view="pending-machine-logins"]')).toBeNull();
});

it.each([
	{ outcome: { kind: 'tooLate' }, words: 'This request ended before your decision arrived.' },
	{
		outcome: {
			kind: 'alreadyDecided',
			by: { kind: 'person', personId },
			at: '2026-11-23T12:01:00Z',
		},
		words: 'This request was already decided.',
	},
	{
		outcome: { kind: 'invalid', reason: { kind: 'invalidAnswer', reason: { kind: 'wrongKind' } } },
		words: 'That answer is not valid for this request. Refresh and try again.',
	},
	{
		outcome: {
			kind: 'invalid',
			reason: { kind: 'invalidAnswer', reason: { kind: 'missingRequiredField', fieldId: 1 } },
		},
		words: 'Fill in all required fields and try again.',
	},
	{
		outcome: {
			kind: 'invalid',
			reason: { kind: 'invalidApprovalEnding', reason: { kind: 'bindingMismatch' } },
		},
		words: 'Switchboard could not accept this decision. Refresh to check the request.',
	},
	{ outcome: { kind: 'notVisible' }, words: 'This request is no longer visible to you.' },
	{
		outcome: { kind: 'operationConflict' },
		words: 'That decision conflicts with an earlier one. Choose again.',
	},
] as const)('tells the person central answered $outcome.kind', async ({ outcome, words }) => {
	// Arrange
	const central = standInCentral({
		views: [waitingAllowDecline],
		decide: () => ({ kind: 'answer', body: outcome }),
	});
	await renderLiveApprovals({ ports: central.ports });
	await vi.waitFor(() => {
		expect(cardButton(allowDeclineId, 'Decline')).toBeDefined();
	});

	// Act
	await click(cardButton(allowDeclineId, 'Decline'));

	// Assert
	await vi.waitFor(() => {
		expect(statusWords()).toBe(words);
	});
	expect(decisionOutcomeWords(outcome)).toBe(words);
	expect(central.decisions()).toHaveLength(1);
});

it('reveals loaded decisions in place and keeps machine codes and request bodies out of agent location', async () => {
	const central = standInCentral({
		views: [providerApprovalView, waitingAllowDecline, timedOutAllowDecline],
	});
	let read: () => PublishedAgentLocation | null = vi.fn();
	await renderLiveApprovals({
		ports: central.ports,
		captureLocation: (get) => {
			read = get;
		},
	});
	const sent = central.approvalCalls.length;
	expect(read()?.visibleItems.map((item) => item.itemId)).toEqual([approvalId, allowDeclineId]);
	expect(JSON.stringify(publicAgentLocation(requirePublication(read)))).not.toContain(
		'pnpm db:migrate',
	);
	expect(read()?.availableCardKinds).toEqual(['approvalDecision']);
	const setFilter = async (value: string, label: string): Promise<void> => {
		await React.act(async () =>
			read()?.onViewAction?.({ kind: 'set-filter', filterId: 'approvals', value }),
		);
		expect(read()?.listFilter).toEqual({ filterId: 'approvals', label });
		expect(pageButton('Reset')).toBeDefined();
	};
	await setFilter('machine-login', 'waiting, machines');
	expect(read()?.selection).toBeNull();
	expect(read()?.visibleItems).toEqual([]);
	expect(JSON.stringify(publicAgentLocation(requirePublication(read)))).not.toContain('WDJB-MJHT');
	expect(card('WDJB-MJHT')).not.toBeNull();
	expect(card(approvalId)).toBeNull();
	await click(pageButton('Reset'));
	expect(pageButton('Reset')).toBeUndefined();
	expect(card(approvalId)).not.toBeNull();
	await setFilter('decided', 'decided');
	expect(central.approvalCalls.slice(sent).map((item) => item.body['filter'])).toEqual(['all']);
	const afterHistory = central.approvalCalls.length;
	expect(read()?.selection?.itemId).toBe(endedAllowDeclineId);
	await setFilter('all', 'all');
	expect(document.querySelectorAll('[data-approval-row]')).toHaveLength(4);
	await setFilter('waiting', 'waiting');
	// `all` is a status and `all-types` a type, so neither disturbs the other.
	await setFilter('agent', 'waiting, agent');
	expect(card('WDJB-MJHT')).toBeNull();
	await setFilter('all', 'all, agent');
	await setFilter('all-types', 'all');
	await setFilter('waiting', 'waiting');
	await setFilter('portal', 'waiting, portal');
	expect(document.querySelectorAll('[data-approval-row]')).toHaveLength(0);
	await setFilter('all-types', 'waiting');
	// A word that names no filter changes nothing.
	await React.act(async () =>
		read()?.onViewAction?.({ kind: 'set-filter', filterId: 'approvals', value: 'tool-portal' }),
	);
	expect(read()?.listFilter?.label).toBe('waiting');
	expect(card(endedAllowDeclineId)).toBeNull();
	await React.act(async () =>
		read()?.onViewAction?.({
			kind: 'open-detail',
			itemKind: 'approval',
			itemId: endedAllowDeclineId,
		}),
	);
	expect(
		card(endedAllowDeclineId)
			?.closest('[data-approvals-card-item]')
			?.getAttribute('data-approvals-card-selected'),
	).toBe('true');
	expect(read()?.selection?.itemId).toBe(endedAllowDeclineId);
	await React.act(async () =>
		read()?.onViewAction?.({ kind: 'select-item', itemKind: 'approval', itemId: allowDeclineId }),
	);
	expect(read()?.selection).toEqual({
		itemKind: 'approval',
		itemId: allowDeclineId,
		title: 'Tool approval',
	});
	expect(
		document
			.querySelector('[data-approval-row][aria-pressed="true"]')
			?.getAttribute('data-approval-row'),
	).toBe(allowDeclineId);
	expect(central.approvalCalls).toHaveLength(afterHistory);
});

it('searches every loaded approval locally, sends a machine login to its device page and offers history', async () => {
	const central = standInCentral({
		views: [providerApprovalView, waitingAllowDecline, timedOutAllowDecline],
	});
	let read: () => PublishedAgentLocation | null = vi.fn();
	await renderLiveApprovals({
		ports: central.ports,
		captureLocation: (get) => {
			read = get;
		},
	});
	const search = (): NonNullable<PublishedAgentLocation['localSearch']> => {
		const found = read()?.localSearch;
		if (!found) throw new Error('Missing local search');
		return found;
	};
	expect(search().scopeLabel).toBe('3 waiting approvals loaded');
	const login = search().items.find((item) => item.label === 'build-mac');
	expect(login?.target).toEqual({ kind: 'navigate', href: '/device?user_code=WDJB-MJHT' });
	expect(JSON.stringify(publicAgentLocation(requirePublication(read)))).not.toContain('WDJB-MJHT');

	// Load decided history without leaving Waiting, then open a decided approval it found.
	expect(search().loadMore?.label).toBe('Load decided history');
	await React.act(async () => search().loadMore?.onLoad());
	expect(central.approvalCalls.at(-1)?.body['filter']).toBe('all');
	expect(shownStatus()).toBe('Waiting 3');
	expect(search().scopeLabel).toBe('4 approvals loaded');
	expect(search().loadMore).toBeUndefined();
	await React.act(async () => search().onSelectItem('approval', endedAllowDeclineId));
	expect(read()?.selection?.itemId).toBe(endedAllowDeclineId);
});

it('D150 keeps provider titles local before and after selecting the approval', async () => {
	if (providerApprovalView.kind !== 'providerApproval') throw new Error('Expected a tool approval');
	const title =
		'curl -H "Authorization: Bearer sb_synth_bearer_123" https://internal.example.invalid/run?token=synth_query_456 && cat /private/ops/key';
	const central = standInCentral({
		views: [{ ...providerApprovalView, offer: { ...providerApprovalView.offer, title } }],
	});
	let read: () => PublishedAgentLocation | null = vi.fn();
	await renderLiveApprovals({
		ports: central.ports,
		captureLocation: (get) => {
			read = get;
		},
	});

	const checkPublication = (): void => {
		const location = publicAgentLocation(requirePublication(read));
		for (const fragment of ['curl', 'sb_synth_bearer_123', 'synth_query_456', '/private/ops/key']) {
			expect(JSON.stringify(location)).not.toContain(fragment);
		}
		expect(location.visibleItems.find((item) => item.itemId === approvalId)?.title).toBe(
			'Tool approval',
		);
	};
	expect(card(approvalId)?.textContent).toContain(title);
	checkPublication();
	await React.act(async () =>
		read()?.onViewAction?.({ kind: 'select-item', itemKind: 'approval', itemId: approvalId }),
	);
	checkPublication();
	expect(publicAgentLocation(requirePublication(read)).selection).toEqual({
		itemKind: 'approval',
		itemId: approvalId,
		title: 'Tool approval',
	});
});

function requirePublication(read: () => PublishedAgentLocation | null): PublishedAgentLocation {
	const location = read();
	if (!location) throw new Error('Missing agent location');
	return location;
}
it('publishes waiting workspaces across filters and keeps device links and summaries browser-local', async () => {
	const held = Promise.withResolvers<ScriptedReply>();
	const central = standInCentral({
		views: [],
		sessionApproval: () => ({ kind: 'held', release: held.promise }),
	});
	let read: () => PublishedAgentLocation | null = vi.fn();
	await renderLiveApprovals({
		ports: central.ports,
		captureLocation: (get) => {
			read = get;
		},
	});
	expect(read()?.pendingApprovalsState).toBe('loading');
	await React.act(async () =>
		held.resolve({
			kind: 'answer',
			body: { result: 'page', approvals: [admissionApproval], next: null },
		}),
	);
	const workspace = {
		itemKind: 'workspace',
		itemId: admissionApproval.workspaceId,
		title: admissionApproval.workspaceName,
	};
	expect(read()?.pendingApprovalsState).toBe('loaded');
	expect(read()?.visibleItems).toEqual([
		workspace,
		{ itemKind: 'approval', itemId: admissionApproval.approvalId, title: 'Session admission' },
	]);
	const pending = read()?.pendingApprovals;
	expect(pending?.map((item) => item.kind)).toEqual(['session-action', 'machine-login']);
	async function checkFilter(value: 'decided' | 'machine-login'): Promise<void> {
		await React.act(async () =>
			read()?.onViewAction?.({ kind: 'set-filter', filterId: 'approvals', value }),
		);
		const location = requirePublication(read);
		expect(location.visibleItems).toEqual([workspace]);
		expect(location.pendingApprovals).toEqual(pending);
		const published = publicAgentLocation(location);
		expect(published).not.toHaveProperty('pendingApprovals');
		expect(published).not.toHaveProperty('pendingApprovalsState');
		expect(published).not.toHaveProperty('onOpenApproval');
		expect(JSON.stringify(published)).not.toContain('WDJB-MJHT');
	}
	await checkFilter('decided');
	await checkFilter('machine-login');
	await React.act(async () => read()?.onOpenApproval?.(admissionApproval.approvalId));
	expect(read()?.selection?.itemId).toBe(admissionApproval.approvalId);
});
it.each([
	{ canList: false, canListSessions: true, canListPortal: false, expected: 'partial' },
	{ canList: true, canListSessions: false, canListPortal: false, expected: 'partial' },
	{ canList: true, canListSessions: true, canListPortal: false, expected: 'partial' },
	{ canList: false, canListSessions: false, canListPortal: true, expected: 'partial' },
	{ canList: true, canListSessions: true, canListPortal: true, expected: 'loaded' },
	{ canList: false, canListSessions: false, canListPortal: false, expected: 'unavailable' },
])(
	'reports $expected with Central=$canList, sessions=$canListSessions and Portal=$canListPortal',
	async ({ canList, canListSessions, canListPortal, expected }) => {
		const central = standInCentral({
			views: [waitingAllowDecline],
			list: () => (canList ? undefined : { kind: 'refuse', reason: { kind: 'notPermitted' } }),
			portal: () =>
				canListPortal ? undefined : { kind: 'refuse', reason: { kind: 'centralFault' } },
			sessionApproval: () =>
				canListSessions
					? { kind: 'answer', body: { result: 'page', approvals: [admissionApproval], next: null } }
					: { kind: 'refuse', reason: { kind: 'centralFault' } },
		});
		let read: () => PublishedAgentLocation | null = vi.fn();
		await renderLiveApprovals({
			ports: central.ports,
			captureLocation: (get) => {
				read = get;
			},
		});
		expect(read()?.pendingApprovalsState).toBe(expected);
	},
);
it.each(['waiting', 'session'] as const)(
	'publishes partial approvals when only the %s listing reaches its page limit',
	async (truncated) => {
		let waitingPages = 0;
		let sessionPages = 0;
		const central = standInCentral({
			views: [waitingAllowDecline],
			list: (body) => {
				if (truncated !== 'waiting' || body['filter'] !== 'waiting') return undefined;
				waitingPages += 1;
				return {
					kind: 'answer',
					body: {
						kind: 'page',
						items: waitingPages === 1 ? [waitingAllowDecline] : [],
						next: `019a3dce-2000-7000-8000-${String(waitingPages).padStart(12, '0')}`,
					},
				};
			},
			sessionApproval: () => {
				sessionPages += 1;
				return {
					kind: 'answer',
					body: {
						result: 'page',
						approvals: sessionPages === 1 ? [admissionApproval] : [],
						next:
							truncated === 'session'
								? {
										ownerPersonId: admissionApproval.ownerPersonId,
										approvalId: `01890f2e-7b4c-7cc0-98c4-000000000${String(300 + sessionPages)}`,
									}
								: null,
					},
				};
			},
		});
		let read: () => PublishedAgentLocation | null = vi.fn();
		await renderLiveApprovals({
			ports: central.ports,
			captureLocation: (get) => {
				read = get;
			},
		});

		expect(document.querySelector('[data-sb-live-approvals-more-waiting]') !== null).toBe(
			truncated === 'waiting',
		);
		expect(pageButton('Load more session approvals') !== undefined).toBe(truncated === 'session');
		expect(requirePublication(read).pendingApprovalsState).toBe('partial');
	},
);

it('reserves ten distinct workspace slots ahead of a full queue', async () => {
	const approvals = Array.from({ length: 50 }, (_, index) => ({
		...admissionApproval,
		approvalId: `01890f2e-7b4c-7cc0-98c4-${String(index + 1).padStart(12, '0')}`,
		workspaceId: `01890f2e-7b4c-7cc0-98c4-${String(101 + (index % 11)).padStart(12, '0')}`,
	}));
	const central = standInCentral({
		views: [waitingAllowDecline],
		sessionApproval: () => ({ kind: 'answer', body: { result: 'page', approvals, next: null } }),
	});
	let read: () => PublishedAgentLocation | null = vi.fn();
	await renderLiveApprovals({
		ports: central.ports,
		captureLocation: (get) => {
			read = get;
		},
	});
	const { visibleItems, pendingApprovals } = requirePublication(read);
	expect(pendingApprovals).toHaveLength(52);
	expect(visibleItems).toHaveLength(50);
	expect(
		new Set(
			visibleItems
				.slice(0, 10)
				.filter((item) => item.itemKind === 'workspace')
				.map((item) => item.itemId),
		).size,
	).toBe(10);
	expect(visibleItems.slice(10).every((item) => item.itemKind === 'approval')).toBe(true);
});

it('renders a warm Waiting row on the first commit and requests history only on demand', async () => {
	const central = standInCentral({
		views: [waitingAllowDecline, timedOutAllowDecline],
		sessionApproval: () => ({
			kind: 'answer',
			body: { result: 'page', approvals: [], next: null },
		}),
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	const view = React.createElement(
		PersonLinkStoreProvider,
		{ value: store },
		React.createElement(LiveApprovalsView, {
			organizationId,
			organizationName: 'Research',
			personLink: central.ports,
			pendingLogins: [],
		}),
	);
	try {
		await React.act(async () => root.render(view));
		await React.act(async () => {
			await vi.dynamicImportSettled();
		});
		expect(cardButton(allowDeclineId, 'Allow')?.disabled).toBe(false);
		await React.act(async () => root.render(null));
		await React.act(async () => {
			flushSync(() => root.render(view));
			expect(cardButton(allowDeclineId, 'Allow')?.disabled).toBe(false);
			expect(container.querySelector('[aria-label="Loading approvals"]')).toBeNull();
		});
		expect(central.approvalCalls.map((sent) => sent.body['filter'])).toEqual(['waiting']);
		expect(central.sessionCalls).toHaveLength(1);
		await chooseFilter('Status', 'Decided');
		expect(card(endedAllowDeclineId)).not.toBeNull();
		await chooseFilter('Status', 'Waiting');
		await chooseFilter('Status', 'Decided');
		expect(central.approvalCalls.map((sent) => sent.body['filter'])).toEqual(['waiting', 'all']);
	} finally {
		await React.act(async () => root.unmount());
		store.close();
		container.remove();
	}
});

it('keeps the same timed pass form open when the initial Waiting read settles', async () => {
	const held = Promise.withResolvers<ScriptedReply>();
	const central = standInCentral({
		views: [],
		list: (body) =>
			body['filter'] === 'waiting' ? { kind: 'held', release: held.promise } : undefined,
		leaseReply: createStandInApprovalLeases('2026-11-23T12:00:00Z'),
	});
	await renderLiveApprovals({ ports: central.ports });
	expect(document.querySelector('[aria-label="Loading approvals"]')).not.toBeNull();
	await click(pageButton('Timed passes'));
	await vi.waitFor(() => expect(pageButton('8h')).toBeDefined());
	const preset = pageButton('8h');
	await click(pageButton('Session'));
	const sessionOption = `[data-slot="drawer-body"] option[value="${agentSessionId}"]`;
	expect(document.querySelector(sessionOption)).toBeNull();
	await React.act(async () => {
		held.resolve({
			kind: 'answer',
			body: { kind: 'page', items: [providerApprovalView], next: null },
		});
	});
	expect(document.querySelector('[aria-label="Loading approvals"]')).toBeNull();
	expect(pageButton('8h')).toBe(preset);
	expect(document.querySelector(sessionOption)).not.toBeNull();
});

it('loads timed passes only on demand and restores the duration on reopening', async () => {
	const central = standInCentral({
		views: [providerApprovalView],
		leaseReply: createStandInApprovalLeases('2026-11-23T12:00:00Z'),
	});
	const key = 'sb:approval-lease-duration-preset:v1';
	const values = new Map<string, string>();
	vi.stubGlobal('localStorage', {
		getItem: (name: string): string | null => values.get(name) ?? null,
		setItem: (name: string, value: string): void => {
			values.set(name, value);
		},
		removeItem: (name: string): void => {
			values.delete(name);
		},
	});

	await renderLiveApprovals({ ports: central.ports });
	await vi.waitFor(() => expect(central.workspaceCalls).toHaveLength(1));
	expect(central.calls.map((row) => row.call)).not.toContain('listApprovalLeases');
	await click(pageButton('Timed passes'));
	// Presets render while the lease and workspace queries are still loading.
	await vi.waitFor(() => {
		expect(central.calls.some(({ call }) => call === 'listApprovalLeases')).toBe(true);
		expect(central.workspaceCalls.some(({ call }) => call === 'listOrganizationWorkspaces')).toBe(
			true,
		);
		const drawer = document.querySelector('[data-slot="drawer-body"]');
		expect(drawer?.textContent).toContain('No active timed passes.');
		expect(drawer?.textContent).toContain('No active workspaces available.');
	});
	expect(central.calls.filter((row) => row.call === 'listApprovalLeases')).toEqual([
		{ call: 'listApprovalLeases', body: { includeEnded: false, limit: 50 } },
		{ call: 'listApprovalLeases', body: { includeEnded: true, limit: 50 } },
	]);
	expect(central.workspaceCalls).toHaveLength(1);
	await click(pageButton('8h'));
	expect(window.localStorage.getItem(key)).toBe('8h');
	await click(pageButton('Close'));
	await click(pageButton('Timed passes'));
	await vi.waitFor(() => expect(pageButton('8h')?.getAttribute('aria-pressed')).toBe('true'));
});
it('attributes a pass decision in the inbox and the lost decision race', async () => {
	const by = {
		kind: 'approvalLease',
		issuerPersonId: personId,
		targetKind: 'topSession',
		approvalGrantLeaseId: approvalId,
	} as const;
	const at = '2026-11-23T12:00:00Z';
	expect(decisionOutcomeWords({ kind: 'alreadyDecided', by, at })).toBe(
		'This request was auto-approved by an active timed pass.',
	);
	const central = standInCentral({
		views: [
			{
				...providerApprovalView,
				state: {
					kind: 'ended',
					endedAt: at,
					delivery: { kind: 'owed' },
					ending: { kind: 'standing', ending: { kind: 'decided', by } },
				},
			},
		],
	});
	await renderLiveApprovals({ ports: central.ports, focusedApprovalId: approvalId });
	expect(card(approvalId)?.textContent).toContain('Auto-approved by pass');
	expect(document.querySelector('[data-approval-row]')?.textContent).toContain(
		'Session pass · …000000d1',
	);
});

it.each(['Refresh', 'permission loss'])(
	'keeps both cached approval lists through background failure until %s',
	async (next) => {
		let fault = false,
			denied = false;
		const central = standInCentral({
			views: [waitingAllowDecline],
			list: () =>
				denied
					? { kind: 'refuse', reason: { kind: 'notPermitted' } }
					: fault
						? { kind: 'refuse', reason: { kind: 'centralFault' } }
						: undefined,
			sessionApproval: () =>
				denied
					? { kind: 'answer', body: { result: 'refused', reason: { kind: 'notMember' } } }
					: fault
						? { kind: 'refuse', reason: { kind: 'centralFault' } }
						: {
								kind: 'answer',
								body: { result: 'page', approvals: [admissionApproval], next: null },
							},
		});
		const store = createPersonLinkStore({ organizationId, ports: central.ports });
		const container = document.body.appendChild(document.createElement('div'));
		const root = createRoot(container);
		const background = async (): Promise<void> =>
			React.act(async () => {
				await store.queryClient.invalidateQueries(
					{
						predicate: ({ queryKey }) =>
							queryKey[3] === 'listPersonApprovals' || queryKey[3] === 'personSessionApproval',
					},
					{ cancelRefetch: false },
				);
			});
		try {
			await React.act(async () =>
				root.render(
					React.createElement(
						PersonLinkStoreProvider,
						{ value: store },
						React.createElement(LiveApprovalsView, {
							organizationId,
							organizationName: 'Research',
							personLink: central.ports,
							pendingLogins: [],
							now: () => Date.parse('2026-11-23T12:00:30Z'),
						}),
					),
				),
			);
			await React.act(async () => {
				await vi.dynamicImportSettled();
			});
			expect(card(allowDeclineId)).not.toBeNull();
			expect(card(admissionApproval.approvalId)).not.toBeNull();
			fault = true;
			await background();
			expect(
				central.approvalCalls.filter(
					(sent) => sent.call === 'listPersonApprovals' && sent.body['filter'] === 'waiting',
				),
			).toHaveLength(2);
			expect(central.sessionCalls).toHaveLength(2);
			expect.soft(card(allowDeclineId)).not.toBeNull();
			expect.soft(card(admissionApproval.approvalId)).not.toBeNull();
			if (next === 'Refresh') {
				await click(pageButton('Refresh'));
				expect(statusWords()).toContain('unavailable');
			} else {
				denied = true;
				await background();
			}
			expect(card(allowDeclineId)).toBeNull();
			expect(card(admissionApproval.approvalId)).toBeNull();
		} finally {
			await React.act(async () => root.unmount());
			store.close();
			container.remove();
		}
	},
);

async function withApprovalNotices(
	central: ReturnType<typeof standInCentral>,
	focusedApprovalId: string | undefined,
	exercise: (notify: () => Promise<void>) => Promise<void>,
): Promise<void> {
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const topics = createLiveTopics({
		queryClient: store.queryClient,
		scope: store.getSnapshot(),
		isActive: store.isActive,
		isVisible: () => true,
	});
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	try {
		await React.act(async () =>
			root.render(
				React.createElement(
					PersonLinkStoreProvider,
					{ value: store },
					React.createElement(LiveApprovalsView, {
						organizationId,
						organizationName: 'Research',
						personLink: central.ports,
						pendingLogins: [],
						...(focusedApprovalId ? { focusedApprovalId } : {}),
						now: () => Date.parse('2026-11-23T12:00:30Z'),
					}),
				),
			),
		);
		await React.act(async () => {
			await vi.dynamicImportSettled();
		});
		await exercise(async () =>
			React.act(async () => {
				topics.markChanged(['approvals']);
				await vi.dynamicImportSettled();
			}),
		);
	} finally {
		await React.act(async () => root.unmount());
		topics.close();
		store.close();
		container.remove();
	}
}

it('keeps Waiting unavailable after a failed Refresh until a live notice succeeds', async () => {
	let failing = false;
	const central = standInCentral({
		views: [waitingAllowDecline],
		list: () => (failing ? { kind: 'refuse', reason: { kind: 'centralFault' } } : undefined),
	});
	await withApprovalNotices(central, undefined, async (notify) => {
		expect(card(allowDeclineId)).not.toBeNull();
		failing = true;
		await click(pageButton('Refresh'));
		expect(card(allowDeclineId)).toBeNull();
		expect(statusWords()).toContain('Approvals are unavailable');

		await notify();
		expect(central.approvalCalls).toHaveLength(3);
		expect(card(allowDeclineId)).toBeNull();
		expect(statusWords()).toContain('Approvals are unavailable');
		await notify();
		expect(card(allowDeclineId)).toBeNull();

		failing = false;
		await notify();
		expect(central.approvalCalls).toHaveLength(5);
		expect(card(allowDeclineId)).not.toBeNull();
		expect(statusWords()).not.toContain('Approvals are unavailable');
	});
});

it('keeps automatically recovered approvals through a failed notice until an explicit Refresh fails', async () => {
	const lifecycle = signedInPersonLink.lifecycle;
	if (!lifecycle) throw new Error('Missing link lifecycle');
	let listings = 0;
	let failing = false;
	const central = standInCentral({
		views: [waitingAllowDecline],
		list: () => {
			listings++;
			if (listings === 1) return { kind: 'close' };
			return failing ? { kind: 'refuse', reason: { kind: 'centralFault' } } : undefined;
		},
		sessionApproval: () => ({
			kind: 'answer',
			body: { result: 'page', approvals: [], next: null },
		}),
	});
	const ports = {
		...central.ports,
		lifecycle: { ...lifecycle, isVisible: () => true, random: () => 0.5 },
	};
	vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
	try {
		await withApprovalNotices({ ...central, ports }, undefined, async (notify) => {
			expect(statusWords()).toContain('Approvals are unavailable');
			expect(card(allowDeclineId)).toBeNull();
			expect(listings).toBe(1);
			await React.act(async () => {
				await vi.advanceTimersByTimeAsync(5000);
			});
			vi.useRealTimers();
			await React.act(async () => {
				await vi.dynamicImportSettled();
			});
			await vi.waitFor(() => expect(card(allowDeclineId)).not.toBeNull());
			expect(listings).toBe(2);

			failing = true;
			await notify();
			expect(listings).toBe(3);
			expect(card(allowDeclineId)).not.toBeNull();
			expect(statusWords()).not.toContain('Approvals are unavailable');

			await click(pageButton('Refresh'));
			expect(card(allowDeclineId)).toBeNull();
			expect(statusWords()).toContain('Approvals are unavailable');
			await notify();
			expect(listings).toBe(5);
			expect(card(allowDeclineId)).toBeNull();
			expect(statusWords()).toContain('Approvals are unavailable');

			failing = false;
			await click(pageButton('Refresh'));
			expect(listings).toBe(6);
			expect(card(allowDeclineId)).not.toBeNull();
			expect(statusWords()).not.toContain('Approvals are unavailable');
		});
	} finally {
		vi.useRealTimers();
	}
});

it.each(['person', 'portal'])(
	'keeps a focused %s approval through a failed notice until permission loss',
	async (source) => {
		const id = source === 'person' ? approvalId : sharedPortalApproval.approvalId;
		let failure: ScriptedReply | undefined;
		let reads = 0;
		function direct(answer: object): ScriptedReply {
			reads++;
			return failure ?? { kind: 'answer', body: answer };
		}
		const central = standInCentral({
			views: [],
			read: () =>
				source === 'person' ? direct({ kind: 'request', view: providerApprovalView }) : undefined,
			portal: (body) =>
				source === 'portal' && body['operation'] === 'readMcpToolApproval'
					? direct({ result: 'approval', approval: sharedPortalApproval })
					: undefined,
		});
		await withApprovalNotices(central, id, async (notify) => {
			expect(card(id)).not.toBeNull();
			failure = { kind: 'refuse', reason: { kind: 'centralFault' } };
			await notify();
			expect(reads).toBe(2);
			expect.soft(card(id)).not.toBeNull();
			failure = { kind: 'refuse', reason: { kind: 'notPermitted' } };
			await notify();
			expect(reads).toBe(3);
			expect(card(id)).toBeNull();
		});
	},
);

it.each(['Refresh', 'permission loss'])(
	'keeps Portal waiting and both decided lists through a failed notice until %s',
	async (next) => {
		const decided = endedPortalApproval(personalPortalApproval, 'declined');
		let failure: ScriptedReply | undefined;
		const central = standInCentral({
			views: [waitingAllowDecline, decidedAllowDeclineView(endedAllowDeclineId, allowOptionId)],
			list: (body) => (body['filter'] === 'all' ? failure : undefined),
			portal: (body) =>
				body['operation'] === 'listMcpToolApprovals'
					? (failure ?? {
							kind: 'answer',
							body: {
								result: 'approvals',
								approvals: body['filter'] === 'waiting' ? [sharedPortalApproval] : [decided],
								next: null,
							},
						})
					: undefined,
		});
		await withApprovalNotices(central, undefined, async (notify) => {
			await chooseFilter('Status', 'All');
			await React.act(async () => {
				await vi.dynamicImportSettled();
			});
			const ids = [sharedPortalApproval.approvalId, decided.approvalId, endedAllowDeclineId];
			for (const id of ids) expect(card(id)).not.toBeNull();
			failure = { kind: 'refuse', reason: { kind: 'centralFault' } };
			await notify();
			expect(
				central.portalCalls.filter(({ body }) => body['operation'] === 'listMcpToolApprovals'),
			).toHaveLength(4);
			expect(central.approvalCalls.filter(({ body }) => body['filter'] === 'all')).toHaveLength(2);
			for (const id of ids) expect.soft(card(id), id).not.toBeNull();
			expect.soft(statusWords()).toBe('');
			if (next === 'Refresh') {
				await click(pageButton('Refresh'));
				expect(statusWords()).toContain('Portal approvals are unavailable');
				expect(document.body.textContent).toContain('Older approval history could not be loaded');
			} else {
				failure = { kind: 'refuse', reason: { kind: 'notPermitted' } };
				await notify();
			}
			for (const id of ids) expect(card(id)).toBeNull();
			expect(card(allowDeclineId)).not.toBeNull();
		});
	},
);

function contextText(): string | null | undefined {
	return document.querySelector('aside[aria-label="Context"]')?.textContent;
}
it.each(['person', 'portal', 'person with Waiting unavailable'])(
	'distinguishes pending, failed and empty history during a held automatic retry (%s)',
	async (source) => {
		const first = Promise.withResolvers<ScriptedReply>();
		const retry = Promise.withResolvers<ScriptedReply>();
		let reads = 0;
		function history(): ScriptedReply {
			reads++;
			return { kind: 'held', release: reads === 1 ? first.promise : retry.promise };
		}
		const central = standInCentral({
			views: [waitingAllowDecline],
			list: (body) => {
				if (body['filter'] === 'all') return source === 'portal' ? undefined : history();
				return source === 'person with Waiting unavailable'
					? { kind: 'refuse', reason: { kind: 'centralFault' } }
					: undefined;
			},
			portal: (body) => {
				if (source === 'portal' && body['filter'] === 'all') return history();
				if (
					source === 'person with Waiting unavailable' &&
					body['operation'] === 'listMcpToolApprovals' &&
					body['filter'] === 'waiting'
				)
					return {
						kind: 'answer',
						body: { result: 'approvals', approvals: [sharedPortalApproval], next: null },
					};
				return undefined;
			},
		});
		await withApprovalNotices(central, undefined, async (notify) => {
			const empty = 'No related decisions found.';
			const unavailable = 'History unavailable. Refresh to try again.';
			expect(contextText()).toContain(empty);
			await chooseFilter('Status', 'All');
			expect(reads).toBe(1);
			expect.soft(contextText()).toContain('Loading earlier decisions…');
			expect.soft(contextText()).not.toContain(empty);
			await React.act(async () =>
				first.resolve({ kind: 'refuse', reason: { kind: 'centralFault' } }),
			);
			expect(contextText()).toContain(unavailable);
			await notify();
			expect(reads).toBe(2);
			expect.soft(contextText()).toContain(unavailable);
			expect.soft(contextText()).not.toContain(empty);
			await React.act(async () =>
				retry.resolve({
					kind: 'answer',
					body:
						source !== 'portal'
							? { kind: 'page', items: [], next: null }
							: { result: 'approvals', approvals: [], next: null },
				}),
			);
			expect(contextText()).toContain(empty);
			expect(contextText()).not.toContain(unavailable);
		});
	},
);

it.each([
	[250, 1],
	[0, 251],
] as const)(
	'keeps the newest pass revocable after %i ended passes with %i active',
	async (endedCount, activeCount) => {
		const rows = orderedLeaseRows(endedCount, activeCount);
		const central = standInCentral({
			views: [],
			leaseReply: createStandInApprovalLeases('2026-11-23T12:00:00Z', rows),
		});
		await renderLiveApprovals({ ports: central.ports });
		await click(pageButton('Timed passes'));
		await vi.waitFor(() =>
			expect(document.querySelector('[data-sb-approval-lease-row]')).not.toBeNull(),
		);
		const section = document.querySelector('[data-slot="drawer-body"] section');
		expect(section?.textContent).toContain('Active passes');
		const newest = section?.querySelector(
			'[data-sb-approval-lease-row="' + rows.at(-1)?.approvalGrantLeaseId + '"]',
		);
		expect(newest?.querySelector('button')?.textContent).toBe('Revoke');
		expect(newest?.querySelector('button')?.disabled).toBe(false);
		expect(section?.querySelectorAll('[data-sb-approval-lease-row]')).toHaveLength(activeCount);
		expect(section?.textContent).toContain(
			'Ended pass history may be incomplete. All active passes are shown above.',
		);
	},
);

async function startTimedPass(): Promise<void> {
	await vi.waitFor(() => expect(pageButton('Start timed pass')?.disabled).toBe(false));
	await click(pageButton('Start timed pass'));
	await vi.waitFor(() => expect(pageButton('Start timed pass')?.disabled).toBe(false));
}

it.each(['revoked', 'expired', 'original receipt', 'observed active'] as const)(
	'recovers from a lost grant reply (%s)',
	async (scenario) => {
		const now = '2026-11-23T12:00:00Z';
		const respond = createStandInApprovalLeases(now);
		const ids: string[] = [];
		let grantedId: string | undefined;
		function revokeElsewhere(): void {
			if (!grantedId) throw new Error('No grant recorded');
			respond(
				'revokeApprovalLease',
				{ approvalGrantLeaseId: grantedId, operationId: approvalId },
				'other-tab',
			);
		}
		const central = standInCentral({
			views: [],
			listWorkspaces: () => ({
				kind: 'answer',
				body: { workspaces: [workspaceEntry(organizationId, 'Research')], next: null },
			}),
			leaseReply: (call, body, person) => {
				const answer = respond(call, body, person);
				if (call !== 'grantApprovalLease' || answer.kind !== 'granted') return answer;
				const { operationId } = z.object({ operationId: z.uuidv7() }).parse(body);
				ids.push(operationId);
				if (ids.length === 1) {
					grantedId = answer.lease.approvalGrantLeaseId;
					if (scenario !== 'observed active') revokeElsewhere();
					return { kind: 'close' };
				}
				if (ids.length === 2 && (scenario === 'revoked' || scenario === 'expired'))
					return {
						kind: 'granted',
						lease: {
							...answer.lease,
							state: scenario,
							endedAt: now,
							endedReason: scenario === 'revoked' ? 'revokedByPerson' : 'hardExpiry',
							armedRunCount: 0,
						},
					};
				return answer;
			},
		});
		await renderLiveApprovals({ ports: central.ports });
		await click(pageButton('Timed passes'));
		await vi.waitFor(() =>
			expect(document.querySelector('[data-sb-grant-lease-form] select')).not.toBeNull(),
		);
		const select = document.querySelector<HTMLSelectElement>('[data-sb-grant-lease-form] select');
		if (!select) throw new Error('Missing workspace selector');
		await React.act(async () => {
			select.value = organizationId;
			select.dispatchEvent(new Event('change', { bubbles: true }));
		});
		await startTimedPass();
		expect(document.body.textContent).toContain('could not be confirmed');
		if (scenario === 'observed active') {
			expect(pageButton('Revoke')).toBeDefined();
			revokeElsewhere();
		} else {
			await startTimedPass();
			expect(ids[1]).toBe(ids[0]);
			expect(document.body.textContent).toContain(
				'A previous pass for this request already ended. Start a new pass if needed.',
			);
			expect(document.body.textContent).not.toContain('Timed pass granted.');
		}
		await startTimedPass();
		expect(ids.at(-1)).not.toBe(ids[0]);
		expect(pageButton('Revoke')).toBeDefined();
		expect(document.body.textContent).toContain('Timed pass granted.');
	},
);
it('seeds pending machine logins with zero mount fetches, updates them live on Refresh and machines notices, and keeps cached cards with incomplete count on background failure', async () => {
	const fixedTime = Date.parse('2026-11-23T12:00:30Z');
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(fixedTime);
	const central = standInCentral({
		views: [],
		sessionApproval: () => ({
			kind: 'answer',
			body: { result: 'page', approvals: [], next: null },
		}),
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	const topics = createLiveTopics({
		queryClient: store.queryClient,
		scope: store.getSnapshot(),
		isActive: store.isActive,
		isVisible: () => true,
	});
	let devices: readonly { readonly userCode: string; readonly machineLabel: string }[] = [
		{ userCode: 'WDJB-MJHT', machineLabel: 'build-mac' },
		{ userCode: 'KLMN-PQRS', machineLabel: 'studio-mac' },
	];
	let failNext = false;
	const readPendingLogins = vi.fn(async () => {
		if (failNext) throw new Error('Pending machine logins unavailable');
		return devices;
	});
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	try {
		await React.act(async () =>
			root.render(
				React.createElement(
					PersonLinkStoreProvider,
					{ value: store },
					React.createElement(LiveApprovalsView, {
						organizationId,
						organizationName: 'Research',
						personLink: central.ports,
						pendingLogins: [{ userCode: 'WDJB-MJHT', machineLabel: 'build-mac' }],
						readPendingLogins,
						now: () => fixedTime,
					}),
				),
			),
		);
		await React.act(async () => {
			await vi.dynamicImportSettled();
		});
		expect(readPendingLogins).not.toHaveBeenCalled();
		expect(card('WDJB-MJHT')).not.toBeNull();
		expect(card('KLMN-PQRS')).toBeNull();
		expect(shownStatus()).toBe('Waiting 1');

		// Explicit Refresh fetches updated pending device cards live.
		await click(pageButton('Refresh'));
		expect(readPendingLogins).toHaveBeenCalledTimes(1);
		expect(card('WDJB-MJHT')).not.toBeNull();
		expect(card('KLMN-PQRS')).not.toBeNull();
		expect(shownStatus()).toBe('Waiting 2');

		// Background refetch failure preserves cached device cards and marks count incomplete (2+).
		failNext = true;
		await React.act(async () => {
			topics.markChanged(['machines']);
			await vi.dynamicImportSettled();
		});
		expect(readPendingLogins).toHaveBeenCalledTimes(2);
		expect(card('WDJB-MJHT')).not.toBeNull();
		expect(card('KLMN-PQRS')).not.toBeNull();
		expect(shownStatus()).toBe('Waiting 2+');

		// Live machines notice after enrollment clears resolved device cards.
		failNext = false;
		devices = [{ userCode: 'KLMN-PQRS', machineLabel: 'studio-mac' }];
		await React.act(async () => {
			topics.markChanged(['machines']);
			await vi.dynamicImportSettled();
		});
		expect(readPendingLogins).toHaveBeenCalledTimes(3);
		expect(card('WDJB-MJHT')).toBeNull();
		expect(card('KLMN-PQRS')).not.toBeNull();
		expect(shownStatus()).toBe('Waiting 1');
	} finally {
		vi.useRealTimers();
		await React.act(async () => root.unmount());
		topics.close();
		store.close();
		container.remove();
	}
});

function ApprovalsLocationCapture(props: {
	readonly onRead: (read: () => PublishedAgentLocation | null) => void;
}): null {
	const read = useCurrentAgentLocation();
	const { onRead } = props;
	React.useImperativeHandle(
		(current: (() => PublishedAgentLocation | null) | null) => {
			if (current) onRead(current);
		},
		() => read,
		[read],
	);
	return null;
}

it('shows unavailable banner, partial assistant state, and hides cached pending logins on explicit Refresh failure (0 and 1 cached rows) while preserving B4 on background notice failure', async () => {
	const fixedTime = Date.parse('2026-11-23T12:00:30Z');
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(fixedTime);
	const unavailableMessage =
		'Pending machine logins are unavailable right now. Refresh to try again.';

	async function runCase(
		initialDevices: readonly { readonly userCode: string; readonly machineLabel: string }[],
	): Promise<void> {
		const central = standInCentral({
			views: [],
			sessionApproval: () => ({
				kind: 'answer',
				body: { result: 'page', approvals: [], next: null },
			}),
		});
		const store = createPersonLinkStore({ organizationId, ports: central.ports });
		const topics = createLiveTopics({
			queryClient: store.queryClient,
			scope: store.getSnapshot(),
			isActive: store.isActive,
			isVisible: () => true,
		});
		let failNext = false;
		const nextDevices =
			initialDevices.length > 0
				? initialDevices
				: [{ userCode: 'NEWD-1234', machineLabel: 'fresh-mac' }];
		const readPendingLogins = vi.fn(async () => {
			if (failNext) throw new Error('Pending machine logins unavailable');
			return nextDevices;
		});
		let readLocation: (() => PublishedAgentLocation | null) | undefined;
		const container = document.body.appendChild(document.createElement('div'));
		const root = createRoot(container);
		try {
			await React.act(async () =>
				root.render(
					React.createElement(
						PersonLinkStoreProvider,
						{ value: store },
						React.createElement(
							AgentLocationProvider,
							null,
							React.createElement(ApprovalsLocationCapture, {
								onRead: (reader) => {
									readLocation = reader;
								},
							}),
							React.createElement(LiveApprovalsView, {
								organizationId,
								organizationName: 'Research',
								personLink: central.ports,
								pendingLogins: initialDevices,
								readPendingLogins,
								now: () => fixedTime,
							}),
						),
					),
				),
			);
			await React.act(async () => {
				await vi.dynamicImportSettled();
			});
			expect(readLocation?.()?.pendingApprovalsState).toBe('loaded');

			if (initialDevices.length > 0) {
				// Negative control (B4): background machines notice failure keeps cached card, no unavailable banner, Waiting 1+.
				failNext = true;
				await React.act(async () => {
					topics.markChanged(['machines']);
					await vi.dynamicImportSettled();
				});
				expect(card('WDJB-MJHT')).not.toBeNull();
				expect(document.body.textContent).not.toContain(unavailableMessage);
				expect(shownStatus()).toBe('Waiting 1+');
			}

			// Explicit Refresh fails -> shows unavailable banner, never shows "Nothing is waiting on you.", hides cached card, assistant state is partial.
			failNext = true;
			await click(pageButton('Refresh'));
			expect(document.body.textContent).toContain(unavailableMessage);
			expect(document.body.textContent).not.toContain('Nothing is waiting on you.');
			for (const device of initialDevices) expect(card(device.userCode)).toBeNull();
			expect(readLocation?.()?.pendingApprovalsState).toBe('partial');

			// Subsequent successful Refresh restores pending device card, clears banner, and returns assistant state to loaded.
			failNext = false;
			await click(pageButton('Refresh'));
			expect(document.body.textContent).not.toContain(unavailableMessage);
			for (const device of nextDevices) expect(card(device.userCode)).not.toBeNull();
			expect(readLocation?.()?.pendingApprovalsState).toBe('loaded');
		} finally {
			await React.act(async () => root.unmount());
			topics.close();
			store.close();
			container.remove();
		}
	}

	try {
		await runCase([]);
		await runCase([{ userCode: 'WDJB-MJHT', machineLabel: 'build-mac' }]);
	} finally {
		vi.useRealTimers();
	}
});
