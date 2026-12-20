import {
	KeyLifecyclePanel,
	isSigningKeyBusy,
	type SigningKeyViewState,
	type SigningKeyOperationState,
	type SigningKeyAction,
} from '@agent-collaboration/switchboard-auth-ui/key-lifecycle';
import { TopbarRefreshButton } from '@agent-collaboration/switchboard-ui/shell';
import { useSyncExternalStore, useMemo, type ReactElement } from 'react';
import { createPortal } from 'react-dom';

import { mintBrowserUuidV7 } from './browser-person-link';
import { createIslandStore, type IslandStore } from './island-subscriptions';
import {
	addPasskeyMessage,
	signingKeySummary,
	formatSigningKeyRefusal,
	formatPasskeyOutcomeForSigningKeys,
	type ListedSigningKeys,
} from './organization-admin-signing-keys-adapter';
import {
	confirmWithPasskey,
	browserPasskeyStepUpPorts,
	type PasskeyStepUpOutcome,
} from './passkey-step-up';
import type { PersonLinkStore } from './person-link-store';

const call = 'organizationTicketSigningKeys';
const unavailable =
	'Signing keys are temporarily unavailable. Check your connection and try again.';
interface SigningKeySnapshot {
	readonly view: SigningKeyViewState;
	readonly operation: SigningKeyOperationState;
	readonly refreshing: boolean;
}
interface SigningKeyPorts {
	readonly store: PersonLinkStore;
	readonly organizationName: string;
	readonly clockNow: () => number;
	readonly nextId: () => string;
	readonly confirm: () => Promise<PasskeyStepUpOutcome>;
	readonly subscribeSeconds: (tick: () => void) => () => void;
}
type Controller = Pick<IslandStore<SigningKeySnapshot>, 'subscribe' | 'getSnapshot'> & {
	readonly refresh: () => Promise<void>;
	readonly act: (action: SigningKeyAction) => Promise<void>;
};

const progress = { activate: 'activating', retire: 'retiring', revoke: 'revoking' } as const;
const results = {
	stage: 'staged',
	activate: 'activated',
	retire: 'retired',
	revoke: 'revoked',
} as const;

export function createSigningKeyController(ports: SigningKeyPorts): Controller {
	const { store } = ports;
	const scope = { identifier: store.getSnapshot().organizationId, label: ports.organizationName };
	const initial: SigningKeySnapshot = {
		view: { kind: 'loading' },
		operation: { kind: 'idle' },
		refreshing: true,
	};
	let connected: Pick<Controller, 'refresh' | 'act'> | undefined;
	const state = createIslandStore<SigningKeySnapshot>(initial, (publish) => {
		let mounted = true;
		const live = (): boolean => mounted && store.isActive();
		let operation: SigningKeyOperationState = { kind: 'idle' };
		let view: SigningKeyViewState = initial.view;
		let sample: { readonly list: ListedSigningKeys; readonly fetchedAtMs: number } | undefined;
		let stop: (() => void) | undefined;
		const crossed = new Set<string>();
		let reading: Promise<void> | undefined;
		function emit(): void {
			publish({ view, operation, refreshing: reading !== undefined });
		}
		function clearList(): void {
			stop?.();
			stop = undefined;
			sample = undefined;
		}
		function denyAccess(): void {
			clearList();
			operation = { kind: 'idle' };
			view = { kind: 'forbidden', message: formatSigningKeyRefusal({ kind: 'notPermitted' }) };
			emit();
		}
		function updateTime(): void {
			if (!sample || !live()) return;
			const { list, fetchedAtMs } = sample;
			const now = list.nowMs + Math.max(0, ports.clockNow() - fetchedAtMs);
			const summary = signingKeySummary(list, scope, now);
			view = { kind: list.keys.length ? 'ready' : 'uninitialized', summary };
			const ticking = summary.keys.some(
				(key) => key.stageRemainingLabel !== null || key.graceRemainingLabel !== null,
			);
			if (ticking) stop ??= ports.subscribeSeconds(updateTime);
			else {
				stop?.();
				stop = undefined;
			}
			emit();
			let due = false;
			for (const key of list.keys) {
				const boundary =
					key.lifecycle === 'staged'
						? key.earliestActivateAtMs
						: key.lifecycle === 'grace'
							? key.earliestRetireAtMs
							: null;
				if (boundary === null || boundary <= list.nowMs || boundary > now) continue;
				const id = JSON.stringify([key.kid, boundary]);
				if (!crossed.has(id)) {
					crossed.add(id);
					due = true;
				}
			}
			if (due) void read();
		}
		async function load(): Promise<void> {
			const result = await store.link.sendOnce({ call, body: { operation: 'list' } });
			if (!live()) return;
			if (view.kind === 'forbidden') return;
			if (result.kind === 'answered' && result.answer.result === 'listed') {
				sample = { list: result.answer, fetchedAtMs: ports.clockNow() };
				updateTime();
				return;
			}
			clearList();
			if (
				result.kind === 'answered' &&
				result.answer.result === 'refused' &&
				result.answer.reason.kind === 'notPermitted'
			)
				return denyAccess();
			view = {
				kind: 'unavailable',
				message:
					result.kind === 'answered' && result.answer.result === 'refused'
						? formatSigningKeyRefusal(result.answer.reason)
						: unavailable,
			};
			emit();
		}
		function read(): Promise<void> {
			if (reading) return reading;
			if (view.kind === 'forbidden' || !live()) return Promise.resolve();
			reading = load().finally(() => {
				reading = undefined;
				if (live()) emit();
			});
			emit();
			return reading;
		}
		function fail(message: string, needsPasskey = false): void {
			operation = needsPasskey
				? { kind: 'failed', message, remedy: 'add-passkey' }
				: { kind: 'failed', message };
			emit();
		}
		async function perform(action: SigningKeyAction): Promise<void> {
			if (!live() || view.kind === 'forbidden' || isSigningKeyBusy(operation)) return;
			operation =
				action.operation === 'stage'
					? { kind: 'staging' }
					: { kind: progress[action.operation], kid: action.kid };
			emit();
			try {
				const request = { call, body: { ...action, operationId: ports.nextId() } } as const;
				const outcome = await ports.confirm();
				if (!live() || state.getSnapshot().view.kind === 'forbidden') return;
				const error = formatPasskeyOutcomeForSigningKeys(outcome);
				if (error !== null) return fail(error, outcome.kind === 'no-passkey');
				await store.link.renewLink();
				if (!live() || state.getSnapshot().view.kind === 'forbidden') return;
				const response = await store.link.sendOnce(request, live);
				if (!live()) return;
				if (response.kind !== 'answered')
					return fail('The change could not be confirmed. Try the same action again.');
				if (response.answer.result === 'refused' && response.answer.reason.kind === 'notPermitted')
					return denyAccess();
				if (response.answer.result === 'refused')
					return fail(formatSigningKeyRefusal(response.answer.reason));
				if (response.answer.result !== results[action.operation]) return fail(unavailable);
				await reading;
				if (!live()) return;
				await read();
				if (!live() || state.getSnapshot().view.kind === 'forbidden') return;
				operation = {
					kind: 'succeeded',
					summary:
						action.operation === 'retire' &&
						response.answer.result === 'retired' &&
						response.answer.key.activatedAtMs === null
							? 'Staged key cancelled.'
							: 'Signing key ' + response.answer.result + '.',
				};
				emit();
			} catch {
				if (live()) fail(unavailable);
			}
		}
		const unsubscribe = store.subscribe(() => {
			if (
				store.getSnapshot().status !== 'reconnecting' ||
				isSigningKeyBusy(operation) ||
				reading ||
				view.kind === 'forbidden'
			)
				return;
			clearList();
			view = { kind: 'unavailable', message: unavailable };
			emit();
		});
		connected = { act: perform, refresh: read };
		void read();
		return () => {
			mounted = false;
			unsubscribe();
			connected = undefined;
			stop?.();
		};
	});
	return {
		subscribe: state.subscribe,
		getSnapshot: state.getSnapshot,
		refresh: () => connected?.refresh() ?? Promise.resolve(),
		act: (action) => connected?.act(action) ?? Promise.resolve(),
	};
}

export default function OrganizationAdminSigningKeys(props: {
	readonly store: PersonLinkStore;
	readonly organizationName: string;
	readonly onOpenPasskeySetup: () => void;
	readonly refreshSlot: HTMLElement | null;
	readonly phoneRefreshSlot: HTMLElement | null;
	readonly enrolled: boolean;
}): ReactElement {
	const { store, organizationName, enrolled } = props;
	const controller = useMemo(
		() =>
			createSigningKeyController({
				store,
				organizationName,
				clockNow: Date.now,
				nextId: mintBrowserUuidV7,
				confirm: () => confirmWithPasskey(browserPasskeyStepUpPorts()),
				subscribeSeconds: (tick) => {
					const timer = window.setInterval(tick, 1000);
					return (): void => window.clearInterval(timer);
				},
			}),
		[store, organizationName],
	);
	const snapshot = useSyncExternalStore(
		controller.subscribe,
		controller.getSnapshot,
		controller.getSnapshot,
	);
	const handleRefresh = (): void => {
		void controller.refresh();
	};
	const refreshProps = {
		refreshing: snapshot.refreshing,
		disabled: snapshot.refreshing || isSigningKeyBusy(snapshot.operation),
		onRefresh: handleRefresh,
	};
	const forbidden = snapshot.view.kind === 'forbidden';
	const needsPasskey =
		!enrolled ||
		(snapshot.operation.kind === 'failed' && snapshot.operation.remedy === 'add-passkey');

	return (
		<>
			{!forbidden && props.refreshSlot
				? createPortal(<TopbarRefreshButton {...refreshProps} />, props.refreshSlot)
				: null}
			{!forbidden && props.phoneRefreshSlot
				? createPortal(<TopbarRefreshButton {...refreshProps} iconOnly />, props.phoneRefreshSlot)
				: null}
			<KeyLifecyclePanel
				mode="signing"
				syncExplanation="Connected machines and services fetch this public key before switchover so workspace access does not fail."
				onCopyId={async (id) => navigator.clipboard.writeText(id)}
				view={snapshot.view}
				operation={snapshot.operation}
				authority={
					enrolled && !forbidden
						? { kind: 'can_manage' }
						: {
								kind: 'read_only',
								reason:
									snapshot.view.kind === 'forbidden' ? snapshot.view.message : addPasskeyMessage,
							}
				}
				{...(!forbidden && needsPasskey ? { onOpenPasskeySetup: props.onOpenPasskeySetup } : {})}
				onRefresh={handleRefresh}
				onAction={(action): void => {
					if (enrolled && !forbidden) void controller.act(action);
				}}
			/>
		</>
	);
}
