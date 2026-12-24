import {
	OnboardHarnessDrawer,
	type OnboardHarnessDrawerProps,
} from '@agent-collaboration/switchboard-auth-ui/machine-onboarding';
import type {
	OpenOnboardHarnessInput,
	OnboardingCeremonyState,
	OnboardingMethod,
} from '@agent-collaboration/switchboard-auth-ui/machines';
import { useState, useRef, useSyncExternalStore, useCallback, type ReactElement } from 'react';

import type {
	MachineHandoffPublicKeyWire,
	MachineOnboardingRefusal,
	MachineOnboardingStatus,
	OnboardingChallengeWire,
	PersonLinkCallBody,
} from '#sign-in-core/person-link/person-link-calls';

import { noSnapshot } from './island-subscriptions';
import type { ConfirmSecondFactor, OrganizationAdminLink } from './organization-admin-calls';
import { readHarnessAccount } from './person-machines-calls';
import {
	verifySignedDeviceCodeChallengeV2,
	verifySealedHandoffChallenge,
	sealOnboardingSecretForChallengeV2,
	type PqOnboardingMethodTag,
	type SealedMachineHandoffChallengeV2,
} from './pq-handoff-crypto';

const reasons = {
	notPermitted: 'You cannot onboard accounts on this Mac.',
	authorityLapsed: 'Your access changed. Sign in again.',
	secondFactorRequired: 'Confirm your identity to continue.',
	notMachineOwner: 'Only the Mac owner can onboard an account.',
	machineNotFound: 'Mac not found. Refresh the list.',
	machineOffline: 'Reconnect this Mac to onboard an account.',
	machineCapabilityUnsupported: 'This Mac does not support onboarding.',
	ceremonyAlreadyActive: 'An onboarding session is already active on this Mac.',
	ceremonyNotFound: 'This onboarding session no longer exists.',
	ceremonyExpired: 'The onboarding session expired.',
	ceremonyNotReady: 'The Mac is not ready for this step.',
	invalidEnvelope: 'The sealed handoff was rejected.',
	unsupportedAlgorithm: 'This Mac uses an unsupported handoff algorithm.',
	handoffKeyNotRegistered: 'No signing key is registered for this Mac.',
} satisfies Record<MachineOnboardingRefusal['kind'], string>;

const methodTags = {
	deviceCode: 'device_code',
	browserCodePaste: 'browser_code_paste',
	setupToken: 'setup_token',
	nativeApiKey: 'native_api_key',
	cloudVaultLease: 'cloud_vault_lease',
} satisfies Record<OnboardingMethod, PqOnboardingMethodTag>;
type BeginInput = Parameters<OnboardHarnessDrawerProps['onBeginCeremony']>[0];
type SealedChallenge = Extract<OnboardingChallengeWire, { kind: 'sealedMachineHandoff' }>;
function cryptoChallenge(challenge: SealedChallenge): SealedMachineHandoffChallengeV2 {
	return { ...challenge, method: methodTags[challenge.method] };
}
const invalidKey = 'This Mac’s signing key could not be verified for this handoff challenge.';
const unknownOutcome =
	'Could not confirm the onboarding result. Check the Mac before trying again.';
function failure(message: string): OnboardingCeremonyState {
	return { kind: 'failed', message };
}
function expired(): OnboardingCeremonyState {
	return { kind: 'expired', message: reasons.ceremonyExpired };
}

export async function verifyAndPrepareOnboardingChallenge(input: {
	readonly machineId: string;
	readonly enrollmentId: string;
	readonly harness: BeginInput['harness'];
	readonly ceremonyId: string;
	readonly handoffKey: MachineHandoffPublicKeyWire | null;
	readonly challenge: OnboardingChallengeWire;
	readonly expiresAtMs: number;
	readonly nowMs: number;
	readonly method?: OnboardingMethod;
}): Promise<OnboardingCeremonyState> {
	const { machineId, enrollmentId, harness, ceremonyId, handoffKey, challenge, nowMs } = input;
	const expiresInMs =
		Math.min(
			input.expiresAtMs,
			'expiresAtMs' in challenge ? challenge.expiresAtMs : input.expiresAtMs,
		) - nowMs;
	if (expiresInMs <= 0) return expired();
	if (challenge.kind === 'localCliInstruction')
		return {
			kind: 'awaitingLocalCli',
			ceremonyId,
			commandHint: challenge.commandHint,
			expiresInMs,
		};
	if (challenge.kind === 'cloudVaultBind')
		return {
			kind: 'awaitingCloudVaultBind',
			ceremonyId,
			vaultAccountId: challenge.vaultAccountId,
			expiresInMs,
		};
	if (
		!handoffKey ||
		handoffKey.enrollmentId !== enrollmentId ||
		handoffKey.kid !== challenge.kid ||
		challenge.machineId !== machineId ||
		challenge.harness !== harness ||
		challenge.ceremonyId !== ceremonyId
	)
		return failure(invalidKey);
	const expected = {
		expectedCeremonyId: ceremonyId,
		expectedMachineId: machineId,
		expectedHarness: harness,
		nowMs,
		pinnedMachinePublicKeyB64: handoffKey.mlDsa65PublicKeyB64,
	};
	if (challenge.kind === 'signedDeviceCode') {
		const result = await verifySignedDeviceCodeChallengeV2({ ...expected, challenge });
		if (!result.ok || !/^https:\/\//iu.test(challenge.verificationUri))
			return failure('Signed device-code verification failed. Do not enter this code.');
		return {
			kind: 'awaitingDeviceCode',
			ceremonyId,
			kid: result.kid,
			userCode: challenge.userCode,
			verificationUri: challenge.verificationUri,
			expiresInMs,
		};
	}
	if (challenge.method === 'deviceCode' || (input.method && input.method !== challenge.method))
		return failure(invalidKey);
	const result = await verifySealedHandoffChallenge({
		...expected,
		challenge: cryptoChallenge(challenge),
	});
	if (!result.ok) return failure(invalidKey);
	return {
		kind: 'awaitingSecretInput',
		ceremonyId,
		kid: result.kid,
		method: challenge.method,
		algorithm: challenge.algorithm,
		expiresInMs,
	};
}

interface DrawerProps extends OpenOnboardHarnessInput {
	readonly link: OrganizationAdminLink;
	readonly readLink: OrganizationAdminLink;
	readonly nextId: () => string;
	readonly now: () => number;
	readonly handoffKey: MachineHandoffPublicKeyWire | null;
	readonly confirmSecondFactor: ConfirmSecondFactor;
	readonly onClose: () => void;
	readonly onCompleted: () => void;
}
interface Ceremony {
	readonly begin: BeginInput;
	readonly controller: AbortController;
	id?: string;
	sealed?: SealedChallenge;
	deadline?: number;
}
function pause(signal: AbortSignal, ms: number): Promise<void> {
	return new Promise((resolve) => {
		function finish(): void {
			clearTimeout(timer);
			signal.removeEventListener('abort', finish);
			resolve();
		}
		const timer = setTimeout(finish, ms);
		signal.addEventListener('abort', finish, { once: true });
	});
}
type Operation = PersonLinkCallBody<'machineOnboarding'>;
type Reply = MachineOnboardingStatus | { result: 'error'; state: OnboardingCeremonyState };
export default function MachinesOnboardingChunk(props: DrawerProps): ReactElement {
	const [state, setState] = useState<OnboardingCeremonyState>({ kind: 'idle' });
	const active = useRef<Ceremony | null>(null);
	const stop = useCallback((): void => {
		active.current?.controller.abort();
		active.current = null;
	}, []);
	useSyncExternalStore(
		useCallback(() => stop, [stop]),
		noSnapshot,
		noSnapshot,
	);

	async function send(session: Ceremony, body: Operation): Promise<Reply> {
		const shouldContinue = (): boolean => !session.controller.signal.aborted;
		const request = { call: 'machineOnboarding', body } as const;
		try {
			const result =
				body.operation === 'readStatus'
					? await readHarnessAccount({ link: props.readLink, shouldContinue }, request)
					: await props.link.call(request, props.confirmSecondFactor, shouldContinue);
			if (result.kind === 'answered') {
				const answer = result.answer;
				if (answer.result === 'refused')
					return {
						result: 'error',
						state:
							answer.reason.kind === 'ceremonyExpired'
								? expired()
								: failure(reasons[answer.reason.kind]),
					};
				if (!session.id || session.id === answer.ceremonyId) return answer;
				return { result: 'error', state: failure(invalidKey) };
			}
		} catch {
			return { result: 'error', state: failure(unknownOutcome) };
		}
		return { result: 'error', state: failure(unknownOutcome) };
	}
	async function advance(session: Ceremony, operation: Operation): Promise<void> {
		const {
			begin,
			controller: { signal },
		} = session;
		let reply = await send(session, operation);
		let polls = 0;
		let displayed: OnboardingCeremonyState | undefined;
		while (!signal.aborted) {
			if (reply.result === 'error') {
				setState(reply.state);
				return;
			}
			const { ceremonyId, challenge, expiresAtMs } = reply;
			session.id = ceremonyId;
			switch (reply.state) {
				case 'completed':
					setState({ kind: 'completed', profileLabel: begin.label, harness: begin.harness });
					props.onCompleted();
					return;
				case 'cancelled':
					setState({ kind: 'cancelled' });
					return;
				case 'expired':
					setState(expired());
					return;
				case 'macOffline':
					setState(failure(reasons.machineOffline));
					return;
				case 'unknownOutcome':
					setState(failure(unknownOutcome));
					return;
				case 'failed':
					setState(failure('Onboarding failed on this Mac. Check the account and try again.'));
					return;
				case 'pendingChallenge':
				case 'challengeReady':
				case 'envelopeRelayed':
					break;
				default:
					return reply satisfies never;
			}
			if (props.now() >= expiresAtMs) {
				setState(expired());
				return;
			}
			if (
				challenge &&
				!displayed &&
				operation.operation === 'begin' &&
				reply.state !== 'envelopeRelayed'
			) {
				const prepared = await verifyAndPrepareOnboardingChallenge({
					...begin,
					challenge,
					ceremonyId,
					expiresAtMs,
					nowMs: props.now(),
					handoffKey: props.handoffKey,
				});
				if (signal.aborted) return;
				setState(prepared);
				if (prepared.kind === 'failed' || prepared.kind === 'expired') return;
				session.deadline = Math.min(
					expiresAtMs,
					'expiresAtMs' in challenge ? challenge.expiresAtMs : expiresAtMs,
				);
				if (prepared.kind === 'awaitingSecretInput' && challenge.kind === 'sealedMachineHandoff') {
					session.sealed = challenge;
					const deadline = session.deadline;
					while (!signal.aborted && session.sealed) {
						await pause(signal, Math.min(1000, Math.max(0, deadline - props.now())));
						if (signal.aborted || !session.sealed) return;
						const remaining = deadline - props.now();
						if (remaining <= 0) {
							delete session.sealed;
							setState(expired());
							return;
						}
						setState({ ...prepared, expiresInMs: remaining });
					}
					return;
				}
				displayed = prepared;
			}
			if (displayed && 'expiresInMs' in displayed) {
				const remaining = Math.min(expiresAtMs, session.deadline ?? expiresAtMs) - props.now();
				if (remaining <= 0) {
					setState(expired());
					return;
				}
				setState({ ...displayed, expiresInMs: remaining });
			}
			if (++polls > (displayed ? 300 : 10)) {
				setState(failure(unknownOutcome));
				return;
			}
			await pause(signal, displayed ? 1000 : 500);
			if (signal.aborted) return;
			reply = await send(session, { operation: 'readStatus', ceremonyId });
		}
	}
	function startCeremony(input: BeginInput): void {
		stop();
		const session: Ceremony = { begin: input, controller: new AbortController() };
		active.current = session;
		setState({ kind: 'requestingChallenge' });
		void advance(session, {
			operation: 'begin',
			operationId: props.nextId(),
			machineId: props.machineId,
			harness: input.harness,
			method: input.method,
			profileLabel: input.label,
			targetProfileId: null,
			expiresInSeconds: 300,
		});
	}
	async function submit(input: { ceremonyId: string; secret: string }): Promise<void> {
		const session = active.current;
		if (!session?.sealed || session.id !== input.ceremonyId || !props.handoffKey) return;
		const challenge = session.sealed;
		delete session.sealed;
		if (props.now() >= (session.deadline ?? 0)) {
			setState(expired());
			return;
		}
		setState({ kind: 'sealing' });
		const pending = sealOnboardingSecretForChallengeV2({
			challenge: cryptoChallenge(challenge),
			expectedMachineId: props.machineId,
			expectedHarness: session.begin.harness,
			expectedCeremonyId: input.ceremonyId,
			pinnedMachinePublicKeyB64: props.handoffKey.mlDsa65PublicKeyB64,
			secret: input.secret,
			nowMs: props.now(),
		});
		input.secret = '';
		const result = await pending;
		if (session.controller.signal.aborted) return;
		if (!result.ok) {
			setState(failure('Could not seal the secret for this Mac. Start onboarding again.'));
			return;
		}
		if (props.now() >= (session.deadline ?? 0)) {
			setState(expired());
			return;
		}
		setState({ kind: 'submitting' });
		await advance(session, {
			operation: 'submitEnvelope',
			ceremonyId: input.ceremonyId,
			envelope: result.envelope,
			operationId: props.nextId(),
		});
	}
	function cancel(ceremonyId: string): void {
		const prior = active.current;
		if (!prior || prior.id !== ceremonyId) return;
		stop();
		const session = { id: ceremonyId, begin: prior.begin, controller: new AbortController() };
		active.current = session;
		setState({ kind: 'cancelled' });
		void send(session, { operation: 'cancel', ceremonyId, operationId: props.nextId() }).then(
			(reply) => {
				if (!session.controller.signal.aborted && reply.result === 'error') setState(reply.state);
			},
		);
	}
	return (
		<OnboardHarnessDrawer
			{...props}
			open
			ceremony={state}
			onOpenChange={(open: boolean): void => {
				if (!open) {
					stop();
					props.onClose();
				}
			}}
			onBeginCeremony={startCeremony}
			onSubmitSecret={(input) => {
				void submit(input);
			}}
			onCancelCeremony={cancel}
			onCopyCode={(code) => {
				void navigator.clipboard?.writeText(code).catch(() => undefined);
			}}
		/>
	);
}
