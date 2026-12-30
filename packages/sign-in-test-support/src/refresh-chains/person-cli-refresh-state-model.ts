/**
 * What the specification says about one person's command-line logins, written from its rules R1 to
 * R5. It shares no code with sign-in's own transition function, so the two can disagree.
 */

/** R4: a login lives this long from its latest refresh, rotated or replayed. */
export const cliLoginLifetimeMs = 30 * 24 * 60 * 60 * 1000;
/** R5: the longest a person's access token may be used. */
export const cliAccessTokenLifetimeMs = 300_000;

export interface CliLoginModel {
	/** Every refresh token this login was ever given, oldest first; the last is the current one. */
	readonly tokens: readonly string[];
	readonly expiresAtMs: number;
	readonly ended: boolean;
}

/** R5: what must hold, live, for any login of this person in this organization. */
export interface CliAuthorityModel {
	readonly personVerified: boolean;
	readonly memberOfOrganization: boolean;
	readonly organizationActive: boolean;
	/** The person has not been cut off from this organization. */
	readonly personActiveInOrganization: boolean;
	/** The organization was recorded under the permission policy this service runs. */
	readonly policyCurrent: boolean;
}
export const fullAuthority: CliAuthorityModel = {
	personVerified: true,
	memberOfOrganization: true,
	organizationActive: true,
	personActiveInOrganization: true,
	policyCurrent: true,
};

/** R3: what this service cannot do while a refresh runs. */
export type CliRefreshFault = 'none' | 'login-not-writable' | 'cannot-sign';

export interface CliRefreshAttempt {
	readonly token: string;
	readonly holdsLoginKey: boolean;
	readonly fault: CliRefreshFault;
}

export type CliRefreshExpectation =
	| { readonly kind: 'issue-new' }
	| { readonly kind: 'issue-same'; readonly successor: string }
	/** R3: answered as retryable, and nothing changes. Another policy running here is one such fault. */
	| { readonly kind: 'retry' }
	/** Refused, and nothing changes. */
	| { readonly kind: 'refused'; readonly error: 'invalid_grant' | 'invalid_dpop_proof' }
	/** R2: refused, and this login alone is over. */
	| { readonly kind: 'ends-login' };

export function startCliLogin(refreshToken: string, nowMs: number): CliLoginModel {
	return { tokens: [refreshToken], expiresAtMs: nowMs + cliLoginLifetimeMs, ended: false };
}

export function cliLoginIsLive(login: CliLoginModel, nowMs: number): boolean {
	return !login.ended && nowMs < login.expiresAtMs;
}

/** Whether the person may still act here, whatever policy this service happens to run. */
function personHoldsAuthority({ policyCurrent: _, ...held }: CliAuthorityModel): boolean {
	return Object.values(held).every(Boolean);
}

/**
 * R5: a ticket for either surface, or the refusal the caller reads. The person or the login being
 * over is 401; a missing place in the organization is 403.
 */
export function expectCliTicket(
	login: CliLoginModel,
	accessTokenIssuedAtMs: number,
	authority: CliAuthorityModel,
	nowMs: number,
): string {
	if (nowMs >= accessTokenIssuedAtMs + cliAccessTokenLifetimeMs) return '401 proof-refused';
	if (!cliLoginIsLive(login, nowMs) || !authority.personVerified) return '401 session-required';
	if (
		!authority.memberOfOrganization ||
		!authority.organizationActive ||
		!authority.personActiveInOrganization
	)
		return '403 organization-refused';
	// The person did nothing wrong: this service runs another policy than the organization's record.
	return authority.policyCurrent ? 'minted' : '503 authorization-unavailable';
}

export function currentCliToken(login: CliLoginModel): string {
	const token = login.tokens.at(-1);
	if (token === undefined) throw new Error('A login always has a current token');
	return token;
}

/** The token whose answer may have been lost, if this login has rotated at all. */
export function previousCliToken(login: CliLoginModel): string | undefined {
	return login.tokens.at(-2);
}

export function expectCliRefresh(
	login: CliLoginModel,
	attempt: CliRefreshAttempt,
	authority: CliAuthorityModel,
	nowMs: number,
): CliRefreshExpectation {
	if (login.ended || !login.tokens.includes(attempt.token))
		return { kind: 'refused', error: 'invalid_grant' };
	const live = cliLoginIsLive(login, nowMs);
	const serviceCanIssue = attempt.fault === 'none' && authority.policyCurrent;
	if (attempt.token === currentCliToken(login)) {
		if (!live) return { kind: 'refused', error: 'invalid_grant' };
		// Someone without the key learns nothing and costs the real holder nothing.
		if (!attempt.holdsLoginKey) return { kind: 'refused', error: 'invalid_dpop_proof' };
		if (!personHoldsAuthority(authority)) return { kind: 'refused', error: 'invalid_grant' };
		return serviceCanIssue ? { kind: 'issue-new' } : { kind: 'retry' };
	}
	const answerMayBeLost =
		attempt.token === previousCliToken(login) && live && attempt.holdsLoginKey;
	// Ending a login signs nothing, so only a store fault can put it off.
	if (!answerMayBeLost)
		return attempt.fault === 'login-not-writable' ? { kind: 'retry' } : { kind: 'ends-login' };
	if (!personHoldsAuthority(authority)) return { kind: 'refused', error: 'invalid_grant' };
	return serviceCanIssue
		? { kind: 'issue-same', successor: currentCliToken(login) }
		: { kind: 'retry' };
}

/** After an answered refresh: a new current token, or the same one, for another thirty days. */
export function recordCliRefresh(
	login: CliLoginModel,
	currentToken: string,
	nowMs: number,
): CliLoginModel {
	return {
		...login,
		tokens:
			currentToken === currentCliToken(login) ? login.tokens : [...login.tokens, currentToken],
		expiresAtMs: nowMs + cliLoginLifetimeMs,
	};
}

export function recordCliLoginEnded(login: CliLoginModel): CliLoginModel {
	return { ...login, ended: true };
}
