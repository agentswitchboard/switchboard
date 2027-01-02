import type { QueryClient } from '@tanstack/react-query';
import { createContext } from 'react';
import { z } from 'zod';

import {
	approvalContinuationSearch,
	parseApprovalsDeeplinkPath,
	signOutFailureMessage,
	switchboardSignOutPath,
	type SignedInNavigationState,
} from '#sign-in-core/contracts/sign-in-navigation';

import type { DeferredTaskMemory } from './agent-surface/deferred-agent-surface';
import type { PendingMachineLoginReader } from './approval-list-queries';
import type { StaleBundleRecovery } from './bundle-recovery/stale-bundle-recovery';
import { browserLocalStorage } from './live-compose-nudge';
import type { PersonLinkCallPorts } from './organization-admin-calls';
import { digestStepUpPayload } from './pending-step-up-handoff';
import { createPersonLinkStore, type PersonLinkStore } from './person-link-store';

export interface SignedInSession {
	readonly bundleRecovery?: StaleBundleRecovery;
	readonly store: PersonLinkStore;
	readonly readPendingLogins?: PendingMachineLoginReader;
	readonly signOut: () => Promise<void>;
	readonly switchOrganization: () => void;
	readonly rememberTasks: (tasks: DeferredTaskMemory) => void;
	readonly leave: (href: string) => void;
}
export const SessionContext = createContext<SignedInSession | null>(null);

type Cleanup = typeof import('./agent-surface/agent-surface-sign-out');
export async function postSignOut(
	request: (path: string, init: RequestInit) => Promise<Response>,
): Promise<void> {
	const response = await request(switchboardSignOutPath, { method: 'POST', redirect: 'manual' });
	if (response.type !== 'opaqueredirect') throw new Error(signOutFailureMessage);
}

export function createSignedInSession(props: {
	readonly bundleRecovery?: StaleBundleRecovery;
	readonly navigation: SignedInNavigationState;
	readonly ports: PersonLinkCallPorts;
	readonly queryClient: QueryClient;
	readonly readPendingLogins?: PendingMachineLoginReader;
	readonly assignDocument?: (href: string) => void;
	readonly replaceDocument: (href: string) => void;
	readonly pathname: () => string;
	readonly authOrigin?: string;
	readonly returnTo?: () => string;
}): SignedInSession {
	let taskMemory: DeferredTaskMemory | null = null;
	let signingOut: Promise<void> | undefined;
	let leaving = false;
	const { navigation, replaceDocument, assignDocument = replaceDocument } = props;
	const store = createPersonLinkStore({
		organizationId: navigation.activeOrganization.organizationId,
		ports: props.ports,
		onCodecLoadError: () => {
			void props.bundleRecovery?.reportChunkLoadFailure();
		},
		queryClient: props.queryClient,
		...(props.authOrigin === undefined
			? {}
			: {
					stepUpHandoff: {
						personId: navigation.personId,
						storage: (() => {
							try {
								return window.sessionStorage;
							} catch {
								return null;
							}
						})(),
						digest: (payload: string): Promise<string> =>
							digestStepUpPayload(payload, crypto.subtle),
						now: Date.now,
						returnTo: props.returnTo ?? props.pathname,
						navigate: assignDocument,
					},
				}),
		onSignedOut: () => {
			const target = parseApprovalsDeeplinkPath(props.pathname());
			leave(
				props.authOrigin === undefined
					? '/sign-in' +
							(target.kind === 'deeplink' ? approvalContinuationSearch(target.requestId) : '')
					: '/auth/login?returnTo=' + encodeURIComponent(props.returnTo?.() ?? props.pathname()),
			);
		},
	});
	function clear(cleanup: Cleanup, clearComposeDrafts: boolean): void {
		cleanup.clearAgentSurfaceForPerson({
			taskMemory,
			clearComposeDrafts,
			storage: browserLocalStorage(),
			personId: navigation.personId ?? 'anon',
			knownOrganizationIds: navigation.choices.map((choice) => choice.organizationId),
		});
	}
	function leave(
		href: string,
		options: {
			readonly navigate?: (href: string) => void;
			readonly clearComposeDrafts?: boolean;
			readonly cleanup?: Cleanup | null;
		} = {},
	): void {
		if (leaving) return;
		const { navigate = replaceDocument, clearComposeDrafts = true, cleanup } = options;
		leaving = true;
		store.clearPendingStepUp();
		store.close();
		if (cleanup) {
			try {
				clear(cleanup, clearComposeDrafts);
			} finally {
				navigate(href);
			}
		} else if (cleanup === null) navigate(href);
		else {
			void import('./agent-surface/agent-surface-sign-out')
				.then((module) => clear(module, clearComposeDrafts))
				.catch(() => {})
				.finally(() => navigate(href));
		}
	}
	function signOut(): Promise<void> {
		signingOut ??= import('./agent-surface/agent-surface-sign-out')
			.catch(() => null)
			.then(async (cleanup) => {
				if (props.authOrigin === undefined) {
					await postSignOut(fetch);
					leave('/sign-in', { cleanup });
				} else {
					const response = await fetch('/auth/sign-out', {
						method: 'POST',
						headers: { accept: 'application/json' },
						redirect: 'manual',
					});
					if (!response.ok) throw new Error(signOutFailureMessage);
					const result = z.strictObject({ endSessionUrl: z.string() }).parse(await response.json());
					const target = result.endSessionUrl;
					if (/[\\#\p{Cc}\s]/u.test(target)) throw new Error(signOutFailureMessage);
					if (target.startsWith('/') && !target.startsWith('//')) {
						leave(target, { cleanup });
						return;
					}
					const endSession = URL.parse(target);
					if (
						endSession === null ||
						endSession.origin !== props.authOrigin ||
						endSession.pathname !== '/api/auth/switchboard/end-session' ||
						endSession.username !== '' ||
						endSession.password !== '' ||
						endSession.hash !== ''
					)
						throw new Error(signOutFailureMessage);
					leave(endSession.href, { cleanup });
				}
			})
			.catch((error: unknown) => {
				signingOut = undefined;
				throw error;
			});
		return signingOut;
	}
	return {
		store,
		...(props.bundleRecovery ? { bundleRecovery: props.bundleRecovery } : {}),
		...(props.readPendingLogins ? { readPendingLogins: props.readPendingLogins } : {}),
		signOut,
		leave,
		switchOrganization: () =>
			leave('/approvals', { navigate: assignDocument, clearComposeDrafts: false }),
		rememberTasks: (tasks) => {
			taskMemory = tasks;
		},
	};
}
