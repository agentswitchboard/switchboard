import type { QueryState } from '@tanstack/react-query';

import type { LoadedPersonApprovals } from '../approval-list-queries';
import { PersonLinkQueryFailure } from '../person-link-query-factories';

export type WaitingFailureKind = 'not-permitted' | 'unavailable';

export function classifyWaitingQueryError(error: unknown): WaitingFailureKind {
	return error instanceof PersonLinkQueryFailure &&
		error.detail.kind === 'link-refused' &&
		error.detail.reason.kind === 'notPermitted'
		? 'not-permitted'
		: 'unavailable';
}

export type QueryErrorSnapshot = Readonly<
	Pick<QueryState<unknown, unknown>, 'status' | 'data' | 'fetchStatus' | 'error' | 'errorUpdatedAt'>
>;

export type MountWaitingRecovery =
	| { readonly kind: 'none' }
	| { readonly kind: 'recover-stale-error'; readonly staleErrorUpdatedAt: number };

export function evaluateMountWaitingRecovery(
	state: QueryErrorSnapshot | undefined,
): MountWaitingRecovery {
	if (
		state?.status === 'error' &&
		state.data === undefined &&
		state.fetchStatus === 'idle' &&
		classifyWaitingQueryError(state.error) === 'unavailable'
	) {
		return { kind: 'recover-stale-error', staleErrorUpdatedAt: state.errorUpdatedAt };
	}
	return { kind: 'none' };
}

export function shouldRecoverOnFallbackMount(
	mountRecovery: MountWaitingRecovery,
	currentErrorUpdatedAt: number,
): boolean {
	return (
		mountRecovery.kind === 'recover-stale-error' &&
		mountRecovery.staleErrorUpdatedAt === currentErrorUpdatedAt
	);
}

export type WaitingRefreshOverlayState =
	| { readonly kind: 'idle' }
	| { readonly kind: 'explicit-refresh-in-flight' }
	| { readonly kind: 'explicit-refresh-failed' };

export type WaitingRefreshOverlayEvent =
	| { readonly type: 'explicit-refresh-started' }
	| { readonly type: 'explicit-refresh-failed' }
	| { readonly type: 'query-succeeded' }
	| { readonly type: 'scope-reset' };

export const initialWaitingRefreshOverlayState: WaitingRefreshOverlayState = { kind: 'idle' };

export function transitionWaitingRefreshOverlay(
	state: WaitingRefreshOverlayState,
	event: WaitingRefreshOverlayEvent,
): WaitingRefreshOverlayState {
	switch (event.type) {
		case 'explicit-refresh-started':
			return { kind: 'explicit-refresh-in-flight' };
		case 'explicit-refresh-failed':
			return { kind: 'explicit-refresh-failed' };
		case 'query-succeeded':
		case 'scope-reset':
			return state.kind === 'idle' ? state : initialWaitingRefreshOverlayState;
		default:
			return event satisfies never;
	}
}

export type WaitingFeedState =
	| { readonly kind: 'pending' }
	| { readonly kind: 'ready'; readonly data: LoadedPersonApprovals }
	| { readonly kind: 'failed'; readonly reason: WaitingFailureKind };

export interface WaitingFeedDerivationInput {
	readonly source: 'suspense-ready' | 'suspense-pending' | 'recovery-fallback';
	readonly data: LoadedPersonApprovals | undefined;
	readonly isError: boolean;
	readonly isFetching: boolean;
	readonly error: unknown;
	readonly overlay: WaitingRefreshOverlayState;
}

export function deriveWaitingFeedState(input: WaitingFeedDerivationInput): WaitingFeedState {
	const { data, error, isError, isFetching, source, overlay } = input;
	// A failed background read leaves the last good queue visible. A failed explicit refresh does not.
	if (overlay.kind === 'explicit-refresh-failed' && isError)
		return { kind: 'failed', reason: classifyWaitingQueryError(error) };
	if (data !== undefined) return { kind: 'ready', data };
	if (isFetching) return { kind: 'pending' };
	switch (source) {
		case 'suspense-pending':
			return { kind: 'pending' };
		case 'suspense-ready':
			return isError
				? { kind: 'failed', reason: classifyWaitingQueryError(error) }
				: { kind: 'pending' };
		case 'recovery-fallback':
			return { kind: 'failed', reason: classifyWaitingQueryError(error) };
		default:
			return source satisfies never;
	}
}
