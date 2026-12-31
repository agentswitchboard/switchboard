/**
 * What a presented refresh token is, once its row and any replay record were read.
 *
 * A rotated token stays answerable until its successor is used, so a client that never received
 * the successor can ask again. Its own original expiry no longer matters then; only the
 * successor's does.
 */
export type RefreshChainTokenState =
	| { readonly kind: 'missing' }
	| {
			readonly kind: 'active';
			readonly expiresAtMs: number;
			readonly keyMatches: boolean;
			/** Null for a row no login has adopted yet. */
			readonly chainId: string | null;
	  }
	| {
			readonly kind: 'rotated-pending-successor';
			readonly keyMatches: boolean;
			readonly chainId: string;
			readonly successorExpiresAtMs: number;
	  }
	/** Its successor was already used, expired or is gone: two holders of one credential. */
	| { readonly kind: 'rotated-late-reuse'; readonly chainId: string | null }
	/** Ended without a successor, so the chain it named is over already. */
	| { readonly kind: 'revoked'; readonly chainId: string | null };

/** The one event the chain decides on: a refresh token presented at an instant. */
export interface RefreshChainEvent {
	readonly state: RefreshChainTokenState;
	readonly nowMs: number;
}

export type RefreshChainDecision =
	| { readonly kind: 'rotate-active'; readonly chainId: string | null }
	| { readonly kind: 'replay-successor-and-slide'; readonly chainId: string }
	/** The token is not consumed: its real holder can still refresh. */
	| { readonly kind: 'refuse-dpop-proof' }
	| { readonly kind: 'revoke-single-chain-and-refuse'; readonly chainId: string | null }
	| { readonly kind: 'refuse-invalid-grant' };

/** Pure: every rule for one presented refresh token, person or machine. Equality is expired. */
export function decideRefreshChainTransition({
	state,
	nowMs,
}: RefreshChainEvent): RefreshChainDecision {
	switch (state.kind) {
		case 'missing':
		case 'revoked':
			return { kind: 'refuse-invalid-grant' };
		case 'active':
			if (state.expiresAtMs <= nowMs) return { kind: 'refuse-invalid-grant' };
			return state.keyMatches
				? { kind: 'rotate-active', chainId: state.chainId }
				: { kind: 'refuse-dpop-proof' };
		case 'rotated-pending-successor':
			return state.keyMatches && state.successorExpiresAtMs > nowMs
				? { kind: 'replay-successor-and-slide', chainId: state.chainId }
				: { kind: 'revoke-single-chain-and-refuse', chainId: state.chainId };
		case 'rotated-late-reuse':
			return { kind: 'revoke-single-chain-and-refuse', chainId: state.chainId };
		default:
			return state satisfies never;
	}
}
