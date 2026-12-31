export const MACHINE_TOKEN_CLOCK_SKEW_SECONDS = 5;
export const MACHINE_TOKEN_REDEMPTION_WINDOW_SECONDS = 60;
export const MACHINE_ACCESS_TOKEN_TTL_SECONDS = 3600;
export const MACHINE_REFRESH_TOKEN_TTL_SECONDS = 2_592_000;
export const MACHINE_TEMPORARY_UNAVAILABLE_RETRY_AFTER_SECONDS = 5;
/** A person's CLI login lives this long after its latest refresh or replay. */
export const PERSON_CLI_LOGIN_SLIDING_TTL_SECONDS = 2_592_000;
export const REFRESH_TEMPORARY_UNAVAILABLE_RETRY_AFTER_SECONDS = 5;

export function isMachineDecisionCurrent(
	decision: { readonly decidedAt: number; readonly grantExpiresAt: number },
	now: number,
): boolean {
	return (
		decision.decidedAt <= now + MACHINE_TOKEN_CLOCK_SKEW_SECONDS &&
		now <= decision.decidedAt + MACHINE_TOKEN_REDEMPTION_WINDOW_SECONDS &&
		decision.grantExpiresAt > now &&
		decision.grantExpiresAt > decision.decidedAt &&
		decision.grantExpiresAt <= decision.decidedAt + MACHINE_ACCESS_TOKEN_TTL_SECONDS
	);
}

export function isMachineTokenCurrent(
	claims: { readonly iat: number; readonly exp: number },
	now: number,
): boolean {
	return (
		claims.iat <= now + MACHINE_TOKEN_CLOCK_SKEW_SECONDS &&
		claims.exp > now &&
		claims.exp > claims.iat &&
		claims.exp - claims.iat <= MACHINE_ACCESS_TOKEN_TTL_SECONDS
	);
}
