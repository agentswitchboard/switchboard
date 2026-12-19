import {
	KeyLifecyclePanel,
	isSigningKeyBusy,
	type SigningKeyViewState,
	type SigningKeyOperationState,
	type SigningKeyAction,
} from '@agent-collaboration/switchboard-auth-ui/key-lifecycle';
import { useSyncExternalStore, useMemo, type ReactElement } from 'react';

import { mintBrowserUuidV7 } from './browser-person-link';
import { createIslandStore, type IslandStore } from './island-subscriptions';
import {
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
const unavailable = 'Signing keys are unavailable. Refresh to try again.';
const returnTo = '/organization-admin?tab=signing-keys';
interface SigningKeySnapshot {
	readonly view: SigningKeyViewState;
	readonly operation: SigningKeyOperationState;
	readonly notice: string | null;
}
interface SigningKeyPorts {
	readonly store: PersonLinkStore;
	readonly organizationName: string;
	readonly splitOrigin: boolean;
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
		notice: null,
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
			publish({
				view,
				operation,
				notice:
					ports.splitOrigin && store.hasFreshStepUpRequest()
						? 'Returning from passkey confirmation — confirm the action below to complete it.'
						: null,
			});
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
			if (result.kind === 'answered' && result.answer.result === 'listed') {
				sample = { list: result.answer, fetchedAtMs: ports.clockNow() };
				updateTime();
				return;
			}
			stop?.();
			stop = undefined;
			sample = undefined;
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
			reading ??= load().finally(() => {
				reading = undefined;
			});
			return reading;
		}
		function fail(message: string): void {
			operation = { kind: 'failed', message };
			emit();
		}
		async function perform(action: SigningKeyAction): Promise<void> {
			if (!live() || isSigningKeyBusy(operation)) return;
			operation =
				action.operation === 'stage'
					? { kind: 'staging' }
					: { kind: progress[action.operation], kid: action.kid };
			emit();
			try {
				const request = { call, body: { ...action, operationId: ports.nextId() } } as const;
				let operationId = request.body.operationId;
				if (ports.splitOrigin) {
					const retained = await store.takeFreshStepUpRequest(request);
					if (!live()) return;
					if (retained === undefined) {
						if (store.link.connectionGeneration() < 1) await read();
						const generation = store.link.connectionGeneration();
						if (!live()) return;
						if (generation < 1) return fail(unavailable);
						let redirected = false;
						await store.requestStepUp({
							onRedirect: (): void => {
								redirected = true;
							},
							generation,
							request,
							returnTo,
							stepUpQuery: { acrValues: 'urn:switchboard:2fa:passkey', fresh: true },
							actionLabel: action.operation,
							confirm: async () => false,
						});
						if (live() && !redirected) fail('Passkey confirmation could not start. Try again.');
						return;
					}
					operationId = retained;
				} else {
					const error = formatPasskeyOutcomeForSigningKeys(await ports.confirm());
					if (!live()) return;
					if (error !== null) return fail(error);
					await store.link.renewLink();
				}
				if (!live()) return;
				const response = await store.link.sendOnce(
					{ call, body: { ...request.body, operationId } },
					live,
				);
				if (!live()) return;
				if (response.kind !== 'answered')
					return fail('The change could not be confirmed. Try the same action again.');
				if (response.answer.result === 'refused')
					return fail(formatSigningKeyRefusal(response.answer.reason));
				if (response.answer.result !== results[action.operation]) return fail(unavailable);
				await reading;
				if (!live()) return;
				await read();
				operation = { kind: 'succeeded', summary: 'Signing key ' + response.answer.result + '.' };
				emit();
			} catch {
				if (live()) fail(unavailable);
			}
		}
		connected = { act: perform, refresh: read };
		emit();
		void read();
		return () => {
			mounted = false;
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
	readonly authOrigin: string | undefined;
	readonly enrolled: boolean;
}): ReactElement {
	const { store, organizationName, authOrigin, enrolled } = props;
	const controller = useMemo(
		() =>
			createSigningKeyController({
				store,
				organizationName,
				splitOrigin: authOrigin !== undefined,
				clockNow: Date.now,
				nextId: mintBrowserUuidV7,
				confirm: () => confirmWithPasskey(browserPasskeyStepUpPorts()),
				subscribeSeconds: (tick) => {
					const timer = window.setInterval(tick, 1000);
					return (): void => window.clearInterval(timer);
				},
			}),
		[store, organizationName, authOrigin],
	);
	const snapshot = useSyncExternalStore(
		controller.subscribe,
		controller.getSnapshot,
		controller.getSnapshot,
	);
	return (
		<KeyLifecyclePanel
			mode="signing"
			{...snapshot}
			authority={
				enrolled
					? { kind: 'can_manage' }
					: {
							kind: 'read_only',
							reason:
								'Enroll a passkey in Security after setting up an authenticator app to manage signing keys.',
						}
			}
			securityHref={(authOrigin ?? '') + '/me'}
			securityLinkLabel="Open Security"
			onRefresh={(): void => {
				void controller.refresh();
			}}
			onAction={(action): void => {
				if (enrolled) void controller.act(action);
			}}
		/>
	);
}
