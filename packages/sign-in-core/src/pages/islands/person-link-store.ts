import type { QueryClient } from '@tanstack/react-query';
import { createContext, useContext, useSyncExternalStore } from 'react';

import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

import {
	createOrganizationAdminLink,
	type OrganizationAdminLink,
	type LinkState,
	type PersonLinkCallPorts,
	type StepUpRequest,
} from './organization-admin-calls';
import { createQueryLink, createSignedInQueryClient } from './person-link-query-factories';

export type PersonLinkStatus = LinkState | 'step-up-pending';
export interface PersonLinkSnapshot {
	readonly organizationId: OrganizationId;
	readonly sessionGeneration: number;
	readonly connectionGeneration: number;
	readonly status: PersonLinkStatus;
}
export interface PersonLinkStore {
	readonly link: OrganizationAdminLink;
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
}

let nextSessionGeneration = 0;
export function createPersonLinkStore(props: {
	readonly organizationId: OrganizationId;
	readonly ports: PersonLinkCallPorts;
	readonly onSignedOut?: () => void;
	readonly queryClient?: QueryClient;
}): PersonLinkStore {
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
	let state: LinkState = 'idle';
	let snapshot: PersonLinkSnapshot = Object.freeze({
		status: 'idle',
		organizationId: props.organizationId,
		sessionGeneration: ++nextSessionGeneration,
		connectionGeneration: 0,
	});
	function isActive(): boolean {
		return state !== 'closed' && state !== 'signed-out';
	}
	function publish(): void {
		const connectionGeneration = transport.connectionGeneration();
		const status = isActive() && pending.has(connectionGeneration) ? 'step-up-pending' : state;
		if (snapshot.status === status && snapshot.connectionGeneration === connectionGeneration)
			return;
		snapshot = Object.freeze({
			...snapshot,
			status,
			connectionGeneration,
			...(isActive() ? {} : { sessionGeneration: ++nextSessionGeneration }),
		});
		for (const listener of listeners) listener();
	}
	function onStateChange(next: LinkState): void {
		if (!isActive()) return;
		state = next;
		if (!isActive()) {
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
		const existing = pending.get(generation);
		if (existing) return existing.result;
		if (generation <= renewedThrough) return Promise.resolve(true);
		if (generation !== transport.connectionGeneration()) return Promise.resolve(false);
		const cancelled = Promise.withResolvers<boolean>();
		const result = Promise.race([
			cancelled.promise,
			Promise.resolve()
				.then(() => isActive() && input.confirm(input.actionLabel))
				.catch(() => false),
		])
			.then(async (confirmed): Promise<boolean> => {
				if (!confirmed || !isActive()) return false;
				await transport.renewLinkForGeneration(generation);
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
	const transport = createOrganizationAdminLink({ ...props, onStateChange, requestStepUp });
	const link = createQueryLink({
		transport,
		queryClient,
		scope: snapshot,
		isActive,
		retainOperationId,
		clearRetainedOperationId,
	});
	return {
		link,
		call: link.call,
		sendOnce: link.sendOnce,
		queryClient,
		isActive,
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
