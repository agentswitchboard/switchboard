import type { BatchItem } from 'drizzle-orm/batch';
import { z } from 'zod';

import type { CentralLinkClient } from '#sign-in-core/central-link/central-link-client';
import type { SignInObservation } from '#sign-in-core/contracts/sign-in-observation';
import type { SignInRequestLimiter } from '#sign-in-core/request-limits/request-limit-policy';

export const uuid7Schema = z.uuidv7().brand<'Uuid7'>();
export type Uuid7 = z.infer<typeof uuid7Schema>;
export const epochMillisecondsSchema = z.number().int().nonnegative().brand<'EpochMilliseconds'>();
export type EpochMilliseconds = z.infer<typeof epochMillisecondsSchema>;

export interface SignInClock {
	readonly now: () => EpochMilliseconds;
}

export interface SignInIdSource {
	readonly nextId: () => Uuid7;
}

export type AtomicStatement = BatchItem<'sqlite'> & { readonly all: () => unknown };
export type AtomicStatementGroup = readonly [AtomicStatement, ...AtomicStatement[]];
export type AtomicRunOutcome =
	| { readonly kind: 'committed'; readonly rows: readonly (readonly unknown[])[] }
	| { readonly kind: 'failed'; readonly reason: 'database-error' };
export type AtomicRunner = (group: AtomicStatementGroup) => Promise<AtomicRunOutcome>;

/** A deadline on the platform's own timer; its signal aborts with a `TimeoutError` reason. */
export interface SignInDeadline {
	readonly signal: AbortSignal;
	readonly cancel: () => void;
}
/** Injected like the clock, so tests fire deadlines themselves instead of waiting on time. */
export interface SignInDeadlines {
	readonly start: (milliseconds: number) => SignInDeadline;
}

/** SHA-256 for PKCE and DPoP, SHA-512 for Switchboard wire digests. */
export interface SignInSubtleCrypto {
	readonly digest: (
		algorithm: 'SHA-256' | 'SHA-512',
		data: Uint8Array<ArrayBuffer>,
	) => Promise<ArrayBuffer>;
}

/** The host's randomness and crypto (R30): the core never reads the runtime's `crypto`. */
export interface SignInCrypto {
	readonly getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>;
	readonly subtle: SignInSubtleCrypto;
}

export interface SignInPlatform {
	readonly requestLimiter: SignInRequestLimiter;
	readonly centralClient: CentralLinkClient;
	readonly clock: SignInClock;
	readonly crypto: SignInCrypto;
	readonly deadlines: SignInDeadlines;
	readonly ids: SignInIdSource;
	readonly runAtomically: AtomicRunner;
	readonly log: (observation: SignInObservation) => void;
}
