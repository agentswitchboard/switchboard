import { Response as WorkerResponse, type V4FetchHandler } from 'miniflare';
import { z } from 'zod';

import { turnstileTestSecret } from '#sign-in-test-support/test-fixtures/turnstile-test-keys';

const verificationRequestSchema = z.strictObject({
	secret: z.literal(turnstileTestSecret),
	response: z.string().min(1),
	remoteip: z.string().optional(),
});
export type TurnstileVerificationRequest = z.infer<typeof verificationRequestSchema>;

interface IssuedTurnstileToken {
	readonly action: string;
	readonly hostname: string;
	readonly verdict: 'accepted' | 'rejected';
}

interface VerificationHold {
	readonly entered: PromiseWithResolvers<void>;
	readonly released: PromiseWithResolvers<void>;
}

interface TurnstileVerificationControl {
	readonly entered: Promise<void>;
	readonly release: () => void;
}

export interface ControlledTurnstileStateSnapshot {
	readonly kind: 'controlled-turnstile-state-snapshot';
}

interface ControlledTurnstilePeerState {
	readonly issuedTokens: readonly (readonly [string, IssuedTurnstileToken])[];
	readonly spentTokens: readonly string[];
	readonly observedRequests: readonly TurnstileVerificationRequest[];
	readonly issuedCount: number;
	readonly responseMode: 'normal' | 'error';
}

const turnstileStateSnapshots = new WeakMap<
	ControlledTurnstileStateSnapshot,
	ControlledTurnstilePeerState
>();

export interface ControlledTurnstileProtocol {
	readonly issueToken: (props: IssuedTurnstileToken) => string;
	readonly holdToken: (token: string) => TurnstileVerificationControl;
	readonly failResponses: () => void;
	readonly requests: () => readonly TurnstileVerificationRequest[];
	/** Capture an opaque immutable snapshot of Turnstile counter, tokens, spent set, history and mode. */
	readonly snapshotState: () => ControlledTurnstileStateSnapshot;
	/** Restore Turnstile counter, tokens, spent set, history and mode from a prior snapshot. */
	readonly restoreState: (snapshot: ControlledTurnstileStateSnapshot) => void;
	readonly fetch: (
		request: Parameters<V4FetchHandler>[0],
		mf?: Parameters<V4FetchHandler>[1],
	) => Promise<WorkerResponse>;
}

/** Models only the external verifier. The real captcha plugin sends and checks
 * every request. Published test keys are accepted; other secrets are not retained. */
export function createControlledTurnstileProtocol(): ControlledTurnstileProtocol {
	const issuedTokens = new Map<string, IssuedTurnstileToken>();
	const spentTokens = new Set<string>();
	const verificationHolds = new Map<string, VerificationHold>();
	const observedRequests: TurnstileVerificationRequest[] = [];
	let issuedCount = 0;
	// Strictly monotonic across restoreState() calls so reissuing after restore can never resurrect a stale token string.
	let tokenGeneration = 0;
	let responseMode: 'normal' | 'error' = 'normal';
	return {
		issueToken(props: IssuedTurnstileToken): string {
			issuedCount += 1;
			tokenGeneration += 1;
			const token = `controlled-turnstile-token-${tokenGeneration}-${issuedCount}`;
			issuedTokens.set(token, props);
			return token;
		},
		holdToken(token: string): TurnstileVerificationControl {
			const hold = {
				entered: Promise.withResolvers<void>(),
				released: Promise.withResolvers<void>(),
			};
			verificationHolds.set(token, hold);
			return { entered: hold.entered.promise, release: (): void => hold.released.resolve() };
		},
		failResponses(): void {
			responseMode = 'error';
		},
		requests(): readonly TurnstileVerificationRequest[] {
			return observedRequests.map(
				(request: TurnstileVerificationRequest): TurnstileVerificationRequest => ({ ...request }),
			);
		},
		snapshotState(): ControlledTurnstileStateSnapshot {
			const token: ControlledTurnstileStateSnapshot = Object.freeze({
				kind: 'controlled-turnstile-state-snapshot',
			});
			turnstileStateSnapshots.set(token, {
				issuedTokens: [...issuedTokens.entries()].map(
					([issuedToken, metadata]) => [issuedToken, { ...metadata }] as const,
				),
				spentTokens: [...spentTokens],
				observedRequests: observedRequests.map((entry) => ({ ...entry })),
				issuedCount,
				responseMode,
			});
			return token;
		},
		restoreState(snapshot: ControlledTurnstileStateSnapshot): void {
			const state = turnstileStateSnapshots.get(snapshot);
			if (state === undefined) throw new Error('Unknown controlled turnstile state snapshot');
			for (const hold of verificationHolds.values()) hold.released.resolve();
			verificationHolds.clear();
			issuedTokens.clear();
			for (const [issuedToken, metadata] of state.issuedTokens)
				issuedTokens.set(issuedToken, { ...metadata });
			spentTokens.clear();
			for (const spentToken of state.spentTokens) spentTokens.add(spentToken);
			observedRequests.splice(
				0,
				observedRequests.length,
				...state.observedRequests.map((entry) => ({ ...entry })),
			);
			issuedCount = state.issuedCount;
			responseMode = state.responseMode;
		},
		async fetch(request: Parameters<V4FetchHandler>[0]): Promise<WorkerResponse> {
			if (request.method !== 'POST')
				return WorkerResponse.json({ error: 'unexpected-siteverify-method' }, { status: 405 });
			let body: unknown;
			try {
				body = await request.json();
			} catch {
				return WorkerResponse.json({ error: 'invalid-siteverify-json' }, { status: 400 });
			}
			const parsed = verificationRequestSchema.safeParse(body);
			if (!parsed.success)
				return WorkerResponse.json({ error: 'invalid-siteverify-request' }, { status: 400 });
			const verification = parsed.data;
			observedRequests.push(verification);
			const hold = verificationHolds.get(verification.response);
			if (hold !== undefined) {
				hold.entered.resolve();
				await hold.released.promise;
				verificationHolds.delete(verification.response);
			}
			if (responseMode === 'error')
				return WorkerResponse.json({ error: 'controlled-siteverify-error' }, { status: 503 });
			if (spentTokens.has(verification.response))
				return WorkerResponse.json({ success: false, 'error-codes': ['timeout-or-duplicate'] });
			const issued = issuedTokens.get(verification.response);
			if (issued === undefined)
				return WorkerResponse.json({ success: false, 'error-codes': ['invalid-input-response'] });
			spentTokens.add(verification.response);
			if (issued.verdict === 'rejected')
				return WorkerResponse.json({ success: false, 'error-codes': ['invalid-input-response'] });
			return WorkerResponse.json({
				success: true,
				'error-codes': [],
				action: issued.action,
				hostname: issued.hostname,
			});
		},
	};
}
