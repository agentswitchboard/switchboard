import { expect, it } from 'vitest';

import type { LoadedPersonApprovals } from '../approval-list-queries';
import { PersonLinkQueryFailure } from '../person-link-query-factories';
import {
	classifyWaitingQueryError,
	deriveApprovalsStatusBanner,
	derivePendingApprovalsState,
	deriveWaitingFeedState,
	evaluateMountWaitingRecovery,
	initialWaitingRefreshOverlayState,
	shouldRecoverOnFallbackMount,
	transitionWaitingRefreshOverlay,
	type ApprovalsStatusBanner,
	type ApprovalsStatusBannerInput,
	type QueryErrorSnapshot,
	type WaitingFeedDerivationInput,
	type WaitingRefreshOverlayEvent,
	type WaitingRefreshOverlayState,
} from './approvals-waiting-state-machine';

const noBanner = { kind: 'none' } satisfies ApprovalsStatusBanner;
const refusal = { kind: 'not-permitted', message: 'Denied' } satisfies ApprovalsStatusBanner;
const centralOutage = { kind: 'unavailable', message: 'Central' } satisfies ApprovalsStatusBanner;
const sessionOutage = { kind: 'unavailable', message: 'Sessions' } satisfies ApprovalsStatusBanner;
const portalOutage = { kind: 'unavailable', message: 'Portal' } satisfies ApprovalsStatusBanner;

const bannerMessages = {
	notPermittedMessage: 'Denied',
	centralUnavailableMessage: 'Central',
	sessionsUnavailableMessage: 'Sessions',
	portalUnavailableMessage: 'Portal',
};

// Columns are the sibling outages in order: neither, Portal, sessions, both.
const expectedBanners = {
	loading: [noBanner, portalOutage, sessionOutage, sessionOutage],
	loaded: [noBanner, portalOutage, sessionOutage, sessionOutage],
	'not-permitted': [refusal, refusal, refusal, refusal],
	unavailable: [centralOutage, centralOutage, centralOutage, centralOutage],
} satisfies Record<ApprovalsStatusBannerInput['centralKind'], readonly ApprovalsStatusBanner[]>;

it.each([
	'loading',
	'loaded',
	'not-permitted',
	'unavailable',
] satisfies ApprovalsStatusBannerInput['centralKind'][])(
	'selects the banner and its retry eligibility with Central %s',
	(centralKind: ApprovalsStatusBannerInput['centralKind']): void => {
		const outages = [
			{ sessionsUnavailable: false, portalUnavailable: false },
			{ sessionsUnavailable: false, portalUnavailable: true },
			{ sessionsUnavailable: true, portalUnavailable: false },
			{ sessionsUnavailable: true, portalUnavailable: true },
		];
		for (const [column, outage] of outages.entries()) {
			const input = { ...bannerMessages, ...outage, centralKind };
			expect(
				deriveApprovalsStatusBanner({
					...input,
					sessionNotice: null,
					portalNotice: null,
					decisionNotice: null,
				}),
			).toEqual(expectedBanners[centralKind][column]);

			for (const [sessionNotice, portalNotice, decisionNotice, message] of [
				['S', 'P', 'D', 'S'],
				['S', 'P', null, 'S'],
				['S', null, 'D', 'S'],
				['S', null, null, 'S'],
				[null, 'P', 'D', 'P'],
				[null, 'P', null, 'P'],
				[null, null, 'D', 'D'],
			] satisfies [string | null, string | null, string | null, string][]) {
				expect(
					deriveApprovalsStatusBanner({
						...input,
						sessionNotice,
						portalNotice,
						decisionNotice,
					}),
				).toEqual({ kind: 'notice', message });
			}
		}
	},
);

const denied = new PersonLinkQueryFailure({
	kind: 'link-refused',
	reason: { kind: 'notPermitted' },
});
const unavailable = new PersonLinkQueryFailure({ kind: 'unavailable' });
const loaded: LoadedPersonApprovals = { kind: 'loaded', views: [], hasMore: false };

it('only treats a typed notPermitted link refusal as permission loss', (): void => {
	expect(classifyWaitingQueryError(denied)).toBe('not-permitted');
	for (const error of [
		unavailable,
		new PersonLinkQueryFailure({ kind: 'link-refused', reason: { kind: 'centralFault' } }),
		new PersonLinkQueryFailure({ kind: 'call-refused', reason: { kind: 'notPermitted' } }),
		{ detail: denied.detail },
		null,
	])
		expect(classifyWaitingQueryError(error)).toBe('unavailable');
});

const stale: QueryErrorSnapshot = {
	status: 'error',
	fetchStatus: 'idle',
	data: undefined,
	error: unavailable,
	errorUpdatedAt: 42,
};

it('recovers only the same idle transient error observed before mounting', (): void => {
	const recovery = evaluateMountWaitingRecovery(stale);
	expect(recovery).toEqual({ kind: 'recover-stale-error', staleErrorUpdatedAt: 42 });
	expect(shouldRecoverOnFallbackMount(recovery, 42)).toBe(true);
	expect(shouldRecoverOnFallbackMount(recovery, 43)).toBe(false);
});

it.each([
	undefined,
	{ ...stale, status: 'pending' },
	{ ...stale, status: 'success' },
	{ ...stale, data: loaded },
	{ ...stale, fetchStatus: 'fetching' },
	{ ...stale, fetchStatus: 'paused' },
	{ ...stale, error: denied },
] satisfies (QueryErrorSnapshot | undefined)[])(
	'skips mount recovery for snapshot %#',
	(snapshot) => {
		const recovery = evaluateMountWaitingRecovery(snapshot);
		expect(recovery).toEqual({ kind: 'none' });
		expect(shouldRecoverOnFallbackMount(recovery, 42)).toBe(false);
	},
);

const transitions = {
	'explicit-refresh-started': 'explicit-refresh-in-flight',
	'explicit-refresh-failed': 'explicit-refresh-failed',
	'query-succeeded': 'idle',
	'scope-reset': 'idle',
} satisfies Record<WaitingRefreshOverlayEvent['type'], WaitingRefreshOverlayState['kind']>;

it.each([
	{ kind: 'idle' },
	{ kind: 'explicit-refresh-in-flight' },
	{ kind: 'explicit-refresh-failed' },
] satisfies WaitingRefreshOverlayState[])('applies every refresh event from $kind', (state) => {
	expect(initialWaitingRefreshOverlayState).toEqual({ kind: 'idle' });
	for (const event of [
		{ type: 'explicit-refresh-started' },
		{ type: 'explicit-refresh-failed' },
		{ type: 'query-succeeded' },
		{ type: 'scope-reset' },
	] satisfies WaitingRefreshOverlayEvent[]) {
		expect(transitionWaitingRefreshOverlay(state, event)).toEqual({
			kind: transitions[event.type],
		});
	}
});

const fallback: WaitingFeedDerivationInput = {
	source: 'recovery-fallback',
	data: undefined,
	isError: true,
	isFetching: false,
	error: unavailable,
	overlay: initialWaitingRefreshOverlayState,
};

it('keeps no-data reads pending while fetching and distinguishes a settled fallback from Suspense', (): void => {
	expect(deriveWaitingFeedState({ ...fallback, isFetching: true })).toEqual({ kind: 'pending' });
	expect(deriveWaitingFeedState({ ...fallback, source: 'suspense-pending' })).toEqual({
		kind: 'pending',
	});
	expect(deriveWaitingFeedState({ ...fallback, isError: false })).toEqual({
		kind: 'failed',
		reason: 'unavailable',
	});
	expect(deriveWaitingFeedState({ ...fallback, error: denied })).toEqual({
		kind: 'failed',
		reason: 'not-permitted',
	});
	expect(deriveWaitingFeedState({ ...fallback, source: 'suspense-ready' })).toEqual({
		kind: 'failed',
		reason: 'unavailable',
	});
	expect(deriveWaitingFeedState({ ...fallback, source: 'suspense-ready', isError: false })).toEqual(
		{ kind: 'pending' },
	);
});

it('retains data through background errors, hides it on explicit failure and restores it on success', (): void => {
	const cached = { ...fallback, data: loaded };
	const ready = { kind: 'ready', data: loaded };
	expect(deriveWaitingFeedState(cached)).toEqual(ready);
	const started = transitionWaitingRefreshOverlay(cached.overlay, {
		type: 'explicit-refresh-started',
	});
	expect(deriveWaitingFeedState({ ...cached, overlay: started, isFetching: true })).toEqual(ready);
	const failed = transitionWaitingRefreshOverlay(started, { type: 'explicit-refresh-failed' });
	expect(deriveWaitingFeedState({ ...cached, overlay: failed })).toEqual({
		kind: 'failed',
		reason: 'unavailable',
	});
	expect(deriveWaitingFeedState({ ...cached, overlay: failed, isError: false })).toEqual(ready);
	const restored = transitionWaitingRefreshOverlay(failed, { type: 'query-succeeded' });
	expect(deriveWaitingFeedState({ ...cached, overlay: restored })).toEqual(ready);
});

it('reports partial assistant state and an unavailable banner when pending machine logins fail an explicit Refresh', (): void => {
	const central = {
		kind: 'loaded',
		views: [],
		hasMoreWaiting: false,
		hasMoreHistory: false,
		historyFailed: false,
	} as const;
	expect(
		derivePendingApprovalsState({
			central,
			waitingSourceLoading: false,
			hasLoadedDurableList: true,
			durableCountsIncomplete: false,
			sessionsUnavailable: false,
			pendingLoginsUnavailable: false,
		}),
	).toBe('loaded');
	expect(
		derivePendingApprovalsState({
			central,
			waitingSourceLoading: false,
			hasLoadedDurableList: true,
			durableCountsIncomplete: false,
			sessionsUnavailable: false,
			pendingLoginsUnavailable: true,
		}),
	).toBe('partial');

	const bannerInput: ApprovalsStatusBannerInput = {
		sessionNotice: null,
		portalNotice: null,
		decisionNotice: null,
		centralKind: 'loaded',
		sessionsUnavailable: false,
		portalUnavailable: false,
		...bannerMessages,
		pendingLoginsUnavailableMessage: 'Pending logins unavailable',
	};
	expect(deriveApprovalsStatusBanner({ ...bannerInput, pendingLoginsUnavailable: false })).toEqual(
		noBanner,
	);
	expect(deriveApprovalsStatusBanner({ ...bannerInput, pendingLoginsUnavailable: true })).toEqual({
		kind: 'unavailable',
		message: 'Pending logins unavailable',
	});
});
