import {
	OnboardHarnessDrawer,
	type OnboardHarnessDrawerProps,
} from '@agent-collaboration/switchboard-auth-ui/machine-onboarding';
import {
	describeHarnessErrorCode,
	type OpenOnboardHarnessInput,
	type OnboardingCeremonyState,
	type OnboardingMethod,
} from '@agent-collaboration/switchboard-auth-ui/machines';
import { useState, useRef, useSyncExternalStore, useCallback, type ReactElement } from 'react';

import { isValidHandoffAuthorizationUri } from '#sign-in-core/person-link/harness-accounts-wire';
import type {
	MachineHandoffPublicKeyWire,
	MachineOnboardingRefusal,
	MachineOnboardingStatus,
	OnboardingChallengeWire,
	PersonLinkCallBody,
} from '#sign-in-core/person-link/person-link-calls';

import { noSnapshot } from './island-subscriptions';
import type { ConfirmSecondFactor, OrganizationAdminLink } from './organization-admin-calls';
import { matchesCall, PersonLinkQueryFailure } from './person-link-query-factories';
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
	ceremonyAlreadyActive:
		'A sign-in for this harness is already open on this Mac. Finish it there, or wait a few minutes for it to close by itself.',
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
	if (challenge.kind === 'localCliInstruction') return failure(invalidKey);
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
	const { method, authorizationUri } = challenge;
	if (method === 'deviceCode' || (input.method && input.method !== method))
		return failure(invalidKey);
	const invalidAddress =
		'The sign-in address from this Mac could not be verified. Start onboarding again.';
	if (!isValidHandoffAuthorizationUri(method, authorizationUri)) return failure(invalidAddress);
	const result = await verifySealedHandoffChallenge({
		...expected,
		challenge: cryptoChallenge(challenge),
	});
	if (!result.ok) return failure(invalidKey);
	const prompt = {
		kind: 'awaitingSecretInput',
		ceremonyId,
		kid: result.kid,
		algorithm: challenge.algorithm,
		expiresInMs,
	} as const;
	if (method !== 'browserCodePaste') return { ...prompt, method };
	if (authorizationUri === null) return failure(invalidAddress);
	return { ...prompt, method, authorizationUri };
}

interface DrawerProps extends OpenOnboardHarnessInput {
	readonly link: OrganizationAdminLink;
	readonly readLink: OrganizationAdminLink;
	readonly nextId: () => string;
	readonly now: () => number;
	readonly handoffKey: MachineHandoffPublicKeyWire | null;
	readonly pollIntervalMs?: (pollIndex: number) => number;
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
	relayed?: boolean;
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
function checkedReply(
	answer: MachineOnboardingStatus | { result: 'refused'; reason: MachineOnboardingRefusal },
	expectedId?: string,
): Reply {
	if (answer.result === 'refused')
		return {
			result: 'error',
			state:
				answer.reason.kind === 'ceremonyExpired' ? expired() : failure(reasons[answer.reason.kind]),
		};
	if (expectedId !== undefined && expectedId !== answer.ceremonyId)
		return { result: 'error', state: failure(invalidKey) };
	return answer;
}

function defaultInterval(index: number): number {
	return index < 10 ? 500 : 1000;
}

export async function* onboardingStatusUpdates(
	input: Pick<DrawerProps, 'readLink' | 'now' | 'pollIntervalMs'> & {
		readonly initial: Reply;
		readonly signal: AbortSignal;
	},
): AsyncGenerator<Reply> {
	const { initial, signal, now, readLink, pollIntervalMs = defaultInterval } = input;
	if (signal.aborted) return;
	yield initial;
	if (initial.result === 'error') return;
	const { ceremonyId } = initial;
	let deadline = initial.expiresAtMs;
	let failures = 0;
	let pollIndex = 0;
	const current = (): boolean => !signal.aborted && now() < deadline;
	while (current()) {
		await pause(signal, Math.min(pollIntervalMs(pollIndex++), Math.max(0, deadline - now())));
		if (!current()) break;
		let reply: Reply | undefined;
		try {
			const result = await readLink.sendOnce(
				{ call: 'machineOnboarding', body: { operation: 'readStatus', ceremonyId } },
				current,
			);
			if (result.kind === 'answered') reply = checkedReply(result.answer, ceremonyId);
			else if (result.kind !== 'unavailable')
				reply = { result: 'error', state: failure(unknownOutcome) };
		} catch (error) {
			if (matchesCall(error, 'machineOnboarding'))
				reply = checkedReply(error.outcome.answer, ceremonyId);
			else if (error instanceof PersonLinkQueryFailure && error.detail.kind !== 'unavailable')
				reply = { result: 'error', state: failure(unknownOutcome) };
		}
		if (!current()) break;
		if (!reply) {
			if (++failures <= 3) continue;
			yield { result: 'error', state: failure(unknownOutcome) };
			return;
		}
		failures = 0;
		if (reply.result === 'error') {
			yield reply;
			return;
		}
		deadline = Math.min(
			deadline,
			reply.expiresAtMs,
			reply.challenge && 'expiresAtMs' in reply.challenge ? reply.challenge.expiresAtMs : deadline,
		);
		yield { ...reply, expiresAtMs: deadline };
	}
	if (!signal.aborted) yield { result: 'error', state: expired() };
}

export default function MachinesOnboardingChunk(props: DrawerProps): ReactElement {
	const { handoffKey } = props;
	if (handoffKey && handoffKey.enrollmentId === props.enrollmentId) {
		return <EnrolledOnboarding {...props} handoffKey={handoffKey} />;
	}
	const ceremony = failure(
		'No signing key is registered for this Mac yet. Reconnect the Mac and refresh before onboarding.',
	);
	return (
		<OnboardHarnessDrawer
			{...props}
			open
			ceremony={ceremony}
			beginDisabled
			onOpenChange={(open) => {
				if (!open) props.onClose();
			}}
			onBeginCeremony={() => {}}
			onSubmitSecret={() => {}}
			onCancelCeremony={() => {}}
		/>
	);
}

function EnrolledOnboarding(
	props: DrawerProps & { readonly handoffKey: MachineHandoffPublicKeyWire },
): ReactElement {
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

	function releaseCeremony(session: Ceremony): void {
		if (!session.id) return;
		void props.link
			.sendOnce({
				call: 'machineOnboarding',
				body: { operation: 'cancel', ceremonyId: session.id, operationId: props.nextId() },
			})
			.catch(() => undefined);
	}

	async function send(session: Ceremony, body: Operation): Promise<Reply> {
		try {
			const result = await props.link.call(
				{ call: 'machineOnboarding', body },
				props.confirmSecondFactor,
				() => !session.controller.signal.aborted,
			);
			if (result.kind === 'answered') return checkedReply(result.answer, session.id);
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
		const initial = await send(session, operation);
		let displayed: OnboardingCeremonyState | undefined;
		for await (const reply of onboardingStatusUpdates({ ...props, signal, initial })) {
			if (signal.aborted) return;
			if (reply.result === 'error') {
				if (reply.state.kind === 'failed') releaseCeremony(session);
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
				case 'failed': {
					const message = 'Onboarding failed on this Mac. Check the account and try again.';
					const code = reply.lastErrorCode;
					setState(
						failure(
							code ? (describeHarnessErrorCode(code) ?? `${message} Code: ${code}`) : message,
						),
					);
					return;
				}
				case 'envelopeRelayed':
					session.relayed = true;
					setState({ kind: 'submitting' });
					displayed = undefined;
					break;
				case 'pendingChallenge':
				case 'challengeReady':
					break;
				default:
					return reply satisfies never;
			}
			if (props.now() >= expiresAtMs) {
				setState(expired());
				return;
			}
			if (challenge && !displayed && operation.operation === 'begin' && !session.relayed) {
				const prepared = await verifyAndPrepareOnboardingChallenge({
					...begin,
					challenge,
					ceremonyId,
					expiresAtMs,
					nowMs: props.now(),
					handoffKey: props.handoffKey,
				});
				if (signal.aborted) return;
				if (prepared.kind === 'failed') releaseCeremony(session);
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
		if (!session?.sealed || session.id !== input.ceremonyId) return;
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
			releaseCeremony(session);
			setState(failure('Could not seal the secret for this Mac. Start onboarding again.'));
			return;
		}
		if (props.now() >= (session.deadline ?? 0)) {
			setState(expired());
			return;
		}
		session.relayed = true;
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
					const session = active.current;
					if (
						session &&
						!session.relayed &&
						(state.kind === 'requestingChallenge' ||
							state.kind === 'awaitingDeviceCode' ||
							state.kind === 'awaitingSecretInput' ||
							state.kind === 'sealing')
					) {
						releaseCeremony(session);
					}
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
