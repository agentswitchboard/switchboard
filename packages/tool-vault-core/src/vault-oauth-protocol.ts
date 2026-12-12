import { z } from 'zod';

import {
	concatenateBytes,
	decodeUtf8,
	encodeBase64Url,
	encodeUtf8,
	randomBytes,
} from '#tool-vault-core/vault-byte-encoding';
import type { VaultOAuthClientConfig } from '#tool-vault-core/vault-oauth-client-store';
import { mcpScopeSchema } from '#tool-vault-core/vault-oauth-values';
import type { VaultOutboundGuardOptions } from '#tool-vault-core/vault-outbound-guard';
import { decideOutboundUrl, isBlockedIpAddress } from '#tool-vault-core/vault-outbound-host-policy';

const pkceVerifierSchema = z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/u);
export function generatePkceVerifier(): string {
	return encodeBase64Url(randomBytes(32));
}

export async function derivePkceCodeChallengeS256(verifier: string): Promise<string> {
	if (!pkceVerifierSchema.safeParse(verifier).success) throw new Error('Invalid PKCE verifier');
	const digest = await crypto.subtle.digest('SHA-256', encodeUtf8(verifier));
	return encodeBase64Url(new Uint8Array(digest));
}

const tokenResponseSchema = z.object({
	access_token: z.string().min(1),
	token_type: z.string().trim().min(1).default('Bearer'),
	refresh_token: z.string().min(1).optional(),
	expires_in: z.int().positive().optional(),
	scope: z
		.string()
		.transform((value) => value.split(' '))
		.pipe(z.array(mcpScopeSchema))
		.optional(),
	id_token: z.string().min(1).optional(),
});
const invalidGrantSchema = z.object({ error: z.literal('invalid_grant') });

export interface VerifiedOAuthTokenResponse {
	readonly accessToken: string;
	readonly tokenType: string;
	readonly refreshToken: string | null;
	readonly accessExpiresAtMs: number | null;
	readonly grantedScopes: readonly string[] | null;
	/** Opaque input to provider identity verification. */
	readonly idToken: string | null;
}
export type OAuthTokenResult =
	| { readonly ok: true; readonly tokenResponse: VerifiedOAuthTokenResponse }
	| {
			readonly ok: false;
			readonly reason:
				| 'refused'
				| 'blocked_redirect'
				| 'invalid_grant'
				| 'transient_upstream_error'
				| 'oauth_error';
	  };

export interface OAuthTokenEndpointOptions extends VaultOutboundGuardOptions {
	readonly nowMs: () => number;
}
export interface AuthorizationCodeExchange {
	readonly client: VaultOAuthClientConfig;
	readonly code: string;
	readonly redirectUri: string;
	readonly pkceVerifier: string;
}
export interface OAuthRefreshRequest {
	readonly client: VaultOAuthClientConfig;
	readonly refreshToken: string;
}

export const oauthRedirectUriSchema = z.string().refine((value) => {
	const url = URL.parse(value);
	return url !== null && url.protocol === 'https:' && !url.username && !url.password && !url.hash;
});

export async function exchangeAuthorizationCode(
	options: OAuthTokenEndpointOptions,
	request: AuthorizationCodeExchange,
): Promise<OAuthTokenResult> {
	if (
		!request.code.trim() ||
		!oauthRedirectUriSchema.safeParse(request.redirectUri).success ||
		!pkceVerifierSchema.safeParse(request.pkceVerifier).success
	)
		return { ok: false, reason: 'refused' };
	return await requestTokens(
		options,
		request.client,
		new URLSearchParams({
			grant_type: 'authorization_code',
			code: request.code,
			redirect_uri: request.redirectUri,
			code_verifier: request.pkceVerifier,
		}),
	);
}

export async function refreshOAuthAccessToken(
	options: OAuthTokenEndpointOptions,
	request: OAuthRefreshRequest,
): Promise<OAuthTokenResult> {
	if (!request.refreshToken.trim()) return { ok: false, reason: 'refused' };
	return await requestTokens(
		options,
		request.client,
		new URLSearchParams({
			grant_type: 'refresh_token',
			refresh_token: request.refreshToken,
		}),
	);
}

const transient = { ok: false, reason: 'transient_upstream_error' } as const;
const refused = { ok: false, reason: 'refused' } as const;
function discardBody(response: Response): void {
	void response.body?.cancel().catch(() => undefined);
}

async function readTokenBody(
	response: Response,
	maxBytes: number,
	signal: AbortSignal,
): Promise<string | null> {
	if (Number(response.headers.get('content-length')) > maxBytes) {
		discardBody(response);
		return null;
	}
	if (!response.body) return '';
	const reader = response.body.getReader();
	const cancel = (): void => {
		void reader.cancel().catch(() => undefined);
	};
	signal.addEventListener('abort', cancel, { once: true });
	const chunks: Uint8Array[] = [];
	async function readNext(size: number): Promise<string | null> {
		signal.throwIfAborted();
		const chunk = await reader.read();
		if (chunk.done) return decodeUtf8(concatenateBytes(chunks));
		const bytes: unknown = chunk.value;
		if (!(bytes instanceof Uint8Array)) {
			cancel();
			return null;
		}
		const nextSize = size + bytes.byteLength;
		if (nextSize > maxBytes) {
			cancel();
			return null;
		}
		chunks.push(bytes);
		return await readNext(nextSize);
	}
	try {
		return await readNext(0);
	} finally {
		signal.removeEventListener('abort', cancel);
		reader.releaseLock();
	}
}

async function parseTokenReply(
	response: Response,
	options: OAuthTokenEndpointOptions,
	signal: AbortSignal,
): Promise<OAuthTokenResult> {
	if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
		discardBody(response);
		return { ok: false, reason: 'blocked_redirect' };
	}
	if (response.status === 429 || response.status >= 500) {
		discardBody(response);
		return transient;
	}
	const body = await readTokenBody(response, options.maxResponseBytes ?? 64 * 1024, signal);
	if (body === null) return refused;
	let json: unknown;
	try {
		json = JSON.parse(body);
	} catch {
		return transient;
	}
	if (!response.ok) {
		return response.status === 400 && invalidGrantSchema.safeParse(json).success
			? { ok: false, reason: 'invalid_grant' }
			: { ok: false, reason: 'oauth_error' };
	}
	const parsed = tokenResponseSchema.safeParse(json);
	if (!parsed.success) return { ok: false, reason: 'oauth_error' };
	const token = parsed.data;
	const expiresAt =
		token.expires_in === undefined ? null : options.nowMs() + token.expires_in * 1000;
	if (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt > 8_640_000_000_000_000))
		return { ok: false, reason: 'oauth_error' };
	return {
		ok: true,
		tokenResponse: {
			accessToken: token.access_token,
			tokenType: token.token_type,
			refreshToken: token.refresh_token ?? null,
			accessExpiresAtMs: expiresAt,
			grantedScopes: token.scope ?? null,
			idToken: token.id_token ?? null,
		},
	};
}

async function requestTokens(
	options: OAuthTokenEndpointOptions,
	client: VaultOAuthClientConfig,
	form: URLSearchParams,
): Promise<OAuthTokenResult> {
	const endpoint = URL.parse(client.tokenEndpointUrl);
	if (!endpoint || endpoint.hash || !client.clientId) return refused;
	const destination = decideOutboundUrl(client.tokenEndpointUrl, [endpoint.host]);
	if (!destination.ok) return refused;
	const timeout = options.timeoutMs ?? 15_000;
	const limit = options.maxResponseBytes ?? 64 * 1024;
	if (
		!Number.isSafeInteger(timeout) ||
		timeout <= 0 ||
		timeout > 2_147_483_647 ||
		!Number.isSafeInteger(limit) ||
		limit <= 0
	)
		return refused;
	const signal = options.createDeadlineSignal?.(timeout) ?? AbortSignal.timeout(timeout);
	if (signal.aborted) return transient;
	const run = async (): Promise<OAuthTokenResult> => {
		const addresses = [
			...(await options.resolveHostAddresses(
				destination.url.hostname.replace(/^\[(.*)\]$/u, '$1'),
				signal,
			)),
		];
		if (signal.aborted) return transient;
		if (addresses.length === 0 || addresses.some(isBlockedIpAddress)) return refused;
		form.set('client_id', client.clientId);
		if (client.clientSecret !== null) form.set('client_secret', client.clientSecret);
		const response = await options.fetch(destination.url.href, {
			method: 'POST',
			headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
			body: form.toString(),
			redirect: 'manual',
			signal,
			resolvedAddresses: addresses,
		});
		if (signal.aborted) {
			discardBody(response);
			return transient;
		}
		return await parseTokenReply(response, options, signal);
	};
	// Bound even an injected resolver or transport that ignores cancellation.
	const deadline = Promise.withResolvers<OAuthTokenResult>();
	const abort = (): void => deadline.resolve(transient);
	signal.addEventListener('abort', abort, { once: true });
	try {
		return await Promise.race([run(), deadline.promise]);
	} catch {
		return transient;
	} finally {
		signal.removeEventListener('abort', abort);
	}
}
