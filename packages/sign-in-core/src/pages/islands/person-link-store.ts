import type { Query, QueryClient, QueryFilters } from '@tanstack/react-query';
import { hashKey } from '@tanstack/react-query';
import { createContext, useContext, useSyncExternalStore } from 'react';

import { liveTopicsRequested } from '#sign-in-core/person-link/browser-person-link-codecs';
import type { PersonLinkCallName } from '#sign-in-core/person-link/person-link-calls';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

import { createLiveTopics, isLiveTopicCall } from './live-topics';
import type { OrganizationAdminCall } from './organization-admin-calls';
import {
	createOrganizationAdminLink,
	type OrganizationAdminLink,
	type LinkState,
	type PersonLinkCallPorts,
	type StepUpRequest,
} from './organization-admin-calls';
import {
	consumePendingStepUp,
	pendingStepUpKey,
	pendingStepUpSchema,
	type StepUpHandoffPorts,
	type PendingStepUp,
} from './pending-step-up-handoff';
import {
	retainedWriteKey,
	semanticParams,
	createQueryLink,
	evictProtectedReads,
	createSignedInQueryClient,
	pendingMachineLoginsEndpoint,
} from './person-link-query-factories';

export type PersonLinkStatus = LinkState | 'step-up-pending';
export interface PersonLinkSnapshot {
	readonly organizationId: OrganizationId;
	readonly sessionGeneration: number;
	readonly connectionGeneration: number;
	readonly stepUpLapsedGeneration: number;
	readonly status: PersonLinkStatus;
}
export interface PersonLinkStore {
	readonly hasFreshStepUpRequest: () => boolean;
	readonly takeFreshStepUpRequest: (
		request: OrganizationAdminCall<'organizationTicketSigningKeys'>,
	) => Promise<string | undefined>;
	readonly preconnect: () => void;
	readonly link: OrganizationAdminLink;
	/** Checked transport for Query functions that already own their cache entry. */
	readonly checked: OrganizationAdminLink;
	readonly call: OrganizationAdminLink['call'];
	readonly sendOnce: OrganizationAdminLink['sendOnce'];
	readonly queryClient: QueryClient;
	readonly getSnapshot: () => PersonLinkSnapshot;
	readonly subscribe: (listener: () => void) => () => void;
	readonly requestStepUp: (input: StepUpRequest) => Promise<boolean>;
	readonly retainOperationId: (
		writeKey: string,
		payloadDigest: string,
		initialId?: string,
	) => string;
	readonly clearRetainedOperationId: (writeKey: string, expectedId?: string) => void;
	readonly close: () => void;
	readonly isActive: () => boolean;
	readonly clearPendingStepUp: () => void;
}

function payloadIdentity(request: OrganizationAdminCall<PersonLinkCallName>): string {
	return hashKey([request.call, semanticParams(request.body)]);
}
let nextSessionGeneration = 0;
export function createPersonLinkStore(props: {
	readonly onCodecLoadError?: (call: PersonLinkCallName, error: unknown) => void;
	readonly organizationId: OrganizationId;
	readonly ports: PersonLinkCallPorts;
	readonly onSignedOut?: () => void;
	readonly queryClient?: QueryClient;
	readonly stepUpHandoff?: StepUpHandoffPorts;
}): PersonLinkStore {
	const handoff = props.stepUpHandoff;
	const metadata =
		handoff === undefined ? null : consumePendingStepUp(props.organizationId, handoff);
	let restored: { readonly kind: 'pending' | 'retrying'; readonly metadata: PendingStepUp } | null =
		metadata === null ? null : { kind: 'pending', metadata };
	let lastStepUpRequest: OrganizationAdminCall<PersonLinkCallName> | undefined;
	let handoffInProgress: Promise<boolean> | undefined;
	function clearPendingStepUp(): void {
		restored = null;
		try {
			handoff?.storage?.removeItem(pendingStepUpKey(props.organizationId));
		} catch {
			/* Storage refusal cannot keep a session alive. */
		}
	}
	function hasFreshStepUpRequest(): boolean {
		return (
			isActive() &&
			restored?.metadata.freshStepUpRequested === true &&
			restored.metadata.call === 'organizationTicketSigningKeys' &&
			!!handoff?.personId &&
			restored.metadata.personId === handoff.personId &&
			restored.metadata.expiresAt > handoff.now()
		);
	}
	async function takeFreshStepUpRequest(
		request: OrganizationAdminCall<'organizationTicketSigningKeys'>,
	): Promise<string | undefined> {
		const candidate = restored;
		if (!candidate?.metadata.freshStepUpRequested || !handoff) return undefined;
		const digest = await handoff.digest(payloadIdentity(request));
		if (candidate !== restored) return undefined;
		const matches = hasFreshStepUpRequest() && candidate.metadata.payloadDigest === digest;
		restored = null;
		return matches ? candidate.metadata.operationId : undefined;
	}
	const queryClient = props.queryClient ?? createSignedInQueryClient();
	const listeners = new Set<() => void>();
	const writes = new Map<
		string,
		{ readonly payloadDigest: string; readonly operationId: string }
	>();
	const pending = new Map<
		number,
		{ readonly result: Promise<boolean>; readonly cancel: () => void }
	>();
	let renewedThrough = 0;
	let stepUpLapsedGeneration = 0;
	let state: LinkState = 'idle';
	let snapshot: PersonLinkSnapshot = Object.freeze({
		status: 'idle',
		organizationId: props.organizationId,
		sessionGeneration: ++nextSessionGeneration,
		connectionGeneration: 0,
		stepUpLapsedGeneration,
	});
	function isActive(): boolean {
		return state !== 'closed' && state !== 'signed-out';
	}
	function publish(): void {
		const connectionGeneration = transport.connectionGeneration();
		const status = isActive() && pending.has(connectionGeneration) ? 'step-up-pending' : state;
		if (
			snapshot.status === status &&
			snapshot.connectionGeneration === connectionGeneration &&
			snapshot.stepUpLapsedGeneration === stepUpLapsedGeneration
		)
			return;
		snapshot = Object.freeze({
			...snapshot,
			status,
			connectionGeneration,
			stepUpLapsedGeneration,
			...(isActive() ? {} : { sessionGeneration: ++nextSessionGeneration }),
		});
		for (const listener of listeners) listener();
	}

	const { lifecycle } = props.ports;
	const isVisible = lifecycle?.isVisible ?? (() => true);
	const topics = createLiveTopics({
		queryClient,
		scope: snapshot,
		isActive,
		isVisible,
		isOpen: () => state === 'open',
	});
	const firstRetryCeilingMs = 2_000;
	let retryCeilingMs = firstRetryCeilingMs;
	let cancelTimer: (() => void) | undefined;
	let stopListening: (() => void) | undefined;
	let pendingVisibilityCatchUp = false;
	let needsRecoveryCatchUp = false;
	let visibleAgain: PromiseWithResolvers<void> | undefined;
	function waitForVisibility(): Promise<void> {
		startKeeper();
		visibleAgain ??= Promise.withResolvers<void>();
		return visibleAgain.promise;
	}
	function schedulePing(): void {
		if (!lifecycle || state !== 'open' || !isVisible()) return;
		cancelTimer = lifecycle.after(45_000, () => {
			if (state !== 'open' || !isVisible()) return;
			// Catch-up can immediately drop a newly subscribed socket. Wait for a full keepalive interval.
			retryCeilingMs = firstRetryCeilingMs;
			transport.ping();
			schedulePing();
		});
	}
	function releaseVisibleReads(): void {
		visibleAgain?.resolve();
		visibleAgain = undefined;
	}
	function onPong(): void {
		if (!pendingVisibilityCatchUp || state !== 'open' || !isVisible()) return;
		pendingVisibilityCatchUp = false;
		releaseVisibleReads();
		topics.onVisible();
		// A failed refresh may still have recent data. Join reads started by a notice during the ping.
		void queryClient.refetchQueries(
			{
				type: 'active',
				predicate: (query) => {
					const [root, generation, scope] = query.queryKey;
					return (
						generation === snapshot.sessionGeneration &&
						((root === 'central' &&
							scope === snapshot.organizationId &&
							(query.isStale() || query.state.status === 'error')) ||
							(root === 'sign-in' && scope === pendingMachineLoginsEndpoint))
					);
				},
			},
			{ cancelRefetch: false },
		);
	}
	function wake(): void {
		cancelTimer?.();
		pendingVisibilityCatchUp = false;
		if (!isActive()) return;
		if (!isVisible()) {
			transport.pause();
			return;
		}
		retryCeilingMs = firstRetryCeilingMs;
		if (state === 'open') {
			pendingVisibilityCatchUp = true;
			transport.ping();
			schedulePing();
		} else {
			releaseVisibleReads();
			transport.preconnect();
		}
	}
	function onStateChange(next: LinkState): void {
		if (!isActive()) return;
		startKeeper();
		state = next;
		pendingVisibilityCatchUp = false;
		cancelTimer?.();
		if (next === 'idle' || next === 'reconnecting') {
			needsRecoveryCatchUp = true;
			if (isVisible()) releaseVisibleReads();
		}
		if (next === 'open') {
			if (isVisible()) releaseVisibleReads();
			schedulePing();
			const activeReads: QueryFilters = {
				queryKey: ['central', snapshot.sessionGeneration, snapshot.organizationId],
				type: 'active',
			};
			const anyActiveFailedRead = (query: Query): boolean => query.state.status === 'error';
			const recover =
				needsRecoveryCatchUp ||
				transport.connectionGeneration() > 1 ||
				queryClient.getQueryCache().findAll({ ...activeReads, predicate: anyActiveFailedRead })
					.length > 0;
			needsRecoveryCatchUp = false;
			if (recover) {
				topics.markChanged(liveTopicsRequested);
				if (isVisible())
					void queryClient.refetchQueries(
						{
							...activeReads,
							predicate: (query) =>
								anyActiveFailedRead(query) && !isLiveTopicCall(query.queryKey[3]),
						},
						{ cancelRefetch: false },
					);
			}
		} else if (lifecycle && isVisible() && (next === 'idle' || next === 'reconnecting')) {
			const minimumMs = retryCeilingMs === firstRetryCeilingMs ? 0 : retryCeilingMs / 2;
			const waitMs = Math.floor(minimumMs + lifecycle.random() * (retryCeilingMs - minimumMs));
			cancelTimer = lifecycle.after(waitMs, transport.preconnect);
			retryCeilingMs = Math.min(30_000, retryCeilingMs * 2);
		}
		if (!isActive()) {
			stopListening?.();
			visibleAgain?.resolve();
			topics.close();
			for (const prompt of pending.values()) prompt.cancel();
			pending.clear();
			writes.clear();
			queryClient.clear();
		}
		publish();
		if (next === 'signed-out') props.onSignedOut?.();
	}
	// The transport releases its reader before asking for confirmation. Renewal alone
	// queues behind the last read on the old socket.
	function requestStepUp(input: StepUpRequest): Promise<boolean> {
		const { generation } = input;
		if (!isActive() || generation < 1) return Promise.resolve(false);
		if (input.request)
			evictProtectedReads(queryClient, snapshot, input.request, 'secondFactorRequired');
		const existing = pending.get(generation);
		if (existing) return existing.result;
		if (generation <= renewedThrough) return Promise.resolve(true);
		if (generation !== transport.connectionGeneration()) return Promise.resolve(false);
		// call() consumes this refusal before the query adapter sees its final outcome,
		// including when a prior call already started the shared handoff.
		if (input.request?.call === 'personSessionApproval') {
			stepUpLapsedGeneration += 1;
			publish();
		}
		if (handoff !== undefined) {
			handoffInProgress ??= (async (): Promise<boolean> => {
				const request = input.request ?? lastStepUpRequest;
				const returnTo = input.returnTo ?? handoff.returnTo();
				const fresh = input.stepUpQuery?.fresh === true;
				if (
					fresh &&
					(!handoff.personId ||
						request?.call !== 'organizationTicketSigningKeys' ||
						!('operationId' in request.body))
				)
					return false;
				if (request !== undefined && 'operationId' in request.body) {
					if (handoff.storage === null) return false;
					const key = fresh ? retainedWriteKey(request) : undefined;
					const record = pendingStepUpSchema.parse({
						...(fresh ? { personId: handoff.personId, freshStepUpRequested: true } : {}),
						call: request.call,
						operationId:
							key === undefined
								? request.body.operationId
								: retainOperationId(
										key,
										hashKey([semanticParams(request.body)]),
										request.body.operationId,
									),
						payloadDigest: await handoff.digest(payloadIdentity(request)),
						actionLabel: input.actionLabel,
						returnTo,
						expiresAt: handoff.now() + 300_000,
					});
					if (!isActive()) return false;
					try {
						handoff.storage?.setItem(
							pendingStepUpKey(props.organizationId),
							JSON.stringify(record),
						);
					} catch {
						return false;
					}
				}
				const query = new URLSearchParams({ returnTo });
				if (input.stepUpQuery) {
					query.set('acr_values', input.stepUpQuery.acrValues);
					query.set('fresh', '1');
				}
				handoff.navigate('/auth/step-up?' + query.toString());
				input.onRedirect?.();
				return false;
			})().catch(() => false);
			if (!input.stepUpQuery) return handoffInProgress;
			return handoffInProgress.finally(() => {
				handoffInProgress = undefined;
			});
		}
		const cancelled = Promise.withResolvers<boolean>();
		const result = Promise.race([
			cancelled.promise,
			Promise.resolve()
				.then(() => isActive() && input.confirm(input.actionLabel))
				.catch(() => false),
		])
			.then(async (confirmed): Promise<boolean> => {
				if (!confirmed || !isActive()) return false;
				await transport.renewLinkAfterConfirmation();
				renewedThrough = Math.max(renewedThrough, generation);
				return isActive();
			})
			.finally(() => {
				pending.delete(generation);
				publish();
			});
		pending.set(generation, { result, cancel: () => cancelled.resolve(false) });
		publish();
		return result;
	}
	function retainOperationId(writeKey: string, payloadDigest: string, initialId?: string): string {
		if (!isActive()) throw new Error('Person link closed');
		const existing = writes.get(writeKey);
		if (existing?.payloadDigest === payloadDigest) return existing.operationId;
		const operationId =
			existing === undefined && initialId !== undefined ? initialId : props.ports.nextId();
		writes.set(writeKey, { payloadDigest, operationId });
		return operationId;
	}
	function clearRetainedOperationId(writeKey: string, expectedId?: string): void {
		if (expectedId === undefined || writes.get(writeKey)?.operationId === expectedId)
			writes.delete(writeKey);
	}
	const transport = createOrganizationAdminLink({
		...props,
		onStateChange,
		requestStepUp,
		onCentralChanged: topics.markChanged,
		onPong,
		waitForVisibility,
	});
	// Arm the keeper only for a document that actually uses its Central link.
	function startKeeper(): void {
		if (isActive()) stopListening ??= lifecycle?.listen(wake);
	}
	const link = createQueryLink({
		transport,
		queryClient,
		scope: snapshot,
		isActive,
		retainOperationId,
		clearRetainedOperationId,
		onStepUpRequired: (request: OrganizationAdminCall<PersonLinkCallName>): void => {
			if (handoff !== undefined) lastStepUpRequest = request;
			if (request.call === 'personSessionApproval') {
				stepUpLapsedGeneration += 1;
				publish();
			}
		},
		...(handoff === undefined
			? {}
			: {
					onOperationSettled: (request: OrganizationAdminCall<PersonLinkCallName>): void => {
						if (
							'operationId' in request.body &&
							restored?.metadata.operationId === request.body.operationId
						)
							restored = null;
					},
					restoreOperationId: async (
						request: OrganizationAdminCall<PersonLinkCallName>,
					): Promise<string | undefined> => {
						const retry = restored;
						if (
							retry === null ||
							retry.metadata.freshStepUpRequested ||
							retry.metadata.call !== request.call
						)
							return undefined;
						const digest = await handoff.digest(payloadIdentity(request));
						if (
							(retry.kind === 'pending' && retry.metadata.expiresAt <= handoff.now()) ||
							digest !== retry.metadata.payloadDigest
						) {
							restored = null;
							return undefined;
						}
						restored = { kind: 'retrying', metadata: retry.metadata };
						return retry.metadata.operationId;
					},
				}),
	});
	return {
		hasFreshStepUpRequest,
		takeFreshStepUpRequest,
		preconnect: () => {
			startKeeper();
			transport.preconnect();
		},
		link,
		checked: link.checked,
		call: link.call,
		sendOnce: link.sendOnce,
		queryClient,
		isActive,
		clearPendingStepUp,
		getSnapshot: () => snapshot,
		subscribe: (listener) => {
			listeners.add(listener);
			return (): void => {
				listeners.delete(listener);
			};
		},
		requestStepUp,
		retainOperationId,
		clearRetainedOperationId,
		close: transport.close,
	};
}

const StoreContext = createContext<PersonLinkStore | null>(null);
export const PersonLinkStoreProvider = StoreContext.Provider;
export function usePersonLinkStore(): PersonLinkStore | null {
	return useContext(StoreContext);
}
export function usePersonLinkSnapshot(store: PersonLinkStore): PersonLinkSnapshot {
	return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
