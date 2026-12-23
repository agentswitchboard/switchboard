import {
	serializeCanonicalJson,
	computeCanonicalIntentDigest,
	type CanonicalIntent,
} from '#tool-vault-core/canonical-intent-digest';
import { constantTimeTextEqual, concatenateBytes } from '#tool-vault-core/vault-byte-encoding';
import { areCanonicalUuidV7s } from '#tool-vault-core/vault-entity-identifiers';
import {
	decideOutboundUrl,
	isBlockedIpAddress,
	type OutboundUrlRefusal,
} from '#tool-vault-core/vault-outbound-host-policy';
import type { VaultOutboundOutcomeV2 } from '#tool-vault-core/vault-sqlite-v2-schema';

/**
 * The last check before a credential leaves Vault (program design §5): the armed invocation
 * must hash to Central's `intent_digest`, the connector URL must pass the host policy, the
 * request never follows a redirect (`redirect: 'manual'`), the response body is capped at
 * 256 KB, and the whole exchange is aborted at 45s so it ends before Central's +60s armed
 * deadline. `fetch` and the deadline signal are injected so tests drive real HTTP with no sleeps.
 *
 * A pinned hostname is resolved through the injected `resolveHostAddresses` port before `fetch`
 * and refused unless every address is public, so a pinned name that points at a private,
 * loopback or metadata address never receives the credential.
 */
export const vaultOutboundDefaultTimeoutMs = 45_000;
export const vaultOutboundMaxResponseBytes = 256 * 1024;
export const mcpStatelessProtocolVersion = '2026-07-28';

export interface OutboundRequestInit {
	readonly method: 'POST';
	readonly headers: Readonly<Record<string, string>>;
	readonly body: string;
	readonly redirect: 'manual';
	readonly signal: AbortSignal;
	/**
	 * The addresses the guard resolved and checked for this host. Batch 2 host adapters must
	 * connect only to one of these (DNS-to-connect pinning); a stock `fetch` that re-resolves
	 * leaves a rebinding window between this check and the connection.
	 */
	readonly resolvedAddresses: readonly string[];
}

export type OutboundFetch = (url: string, init: OutboundRequestInit) => Promise<Response>;

/**
 * Resolves a hostname to the addresses the connection could reach. A Web-Standards port: the
 * Node and Cloudflare hosts each supply one, so this core never imports `node:dns`.
 */
export type ResolveHostAddresses = (
	hostname: string,
	signal: AbortSignal,
) => Promise<readonly string[]>;

export interface VaultOutboundGuardOptions {
	readonly fetch: OutboundFetch;
	readonly resolveHostAddresses: ResolveHostAddresses;
	readonly timeoutMs?: number;
	readonly maxResponseBytes?: number;
	/** Returns a signal that aborts after `timeoutMs`; defaults to `AbortSignal.timeout`. */
	readonly createDeadlineSignal?: (timeoutMs: number) => AbortSignal;
}

export interface GuardedMcpDispatch {
	readonly intent: CanonicalIntent;
	/** Central's server-computed digest from the armed payload. */
	readonly expectedIntentDigest: string;
	/** The account's pinned hosts from the armed payload; empty for no-auth connectors means none. */
	readonly allowedHosts: readonly string[];
	/** `Authorization` header value, or `null` for no-auth connectors. */
	readonly authorization: string | null;
	/** JSON-RPC id for the outbound `tools/call`. */
	readonly requestId: string;
}

export type VaultOutboundDispatchResult =
	| {
			readonly outcome: 'dispatched';
			readonly targetHost: string;
			readonly status: number;
			readonly contentType: string | null;
			readonly body: Uint8Array<ArrayBuffer>;
	  }
	| {
			readonly outcome: 'refused';
			readonly reason:
				| OutboundUrlRefusal
				| OutboundResolutionRefusal
				| 'invalid_identifier'
				| 'intent_digest_mismatch'
				| 'unsupported_backend';
	  }
	| { readonly outcome: 'blocked_redirect'; readonly targetHost: string; readonly status: number }
	| { readonly outcome: 'response_too_large'; readonly targetHost: string; readonly status: number }
	| { readonly outcome: 'timeout'; readonly targetHost: string }
	| { readonly outcome: 'network_error'; readonly targetHost: string };

/** The audit outcome recorded in `vault_outbound_audit` for a dispatch result. */
export function outboundAuditOutcome(result: VaultOutboundDispatchResult): VaultOutboundOutcomeV2 {
	switch (result.outcome) {
		case 'dispatched':
			return 'dispatched';
		case 'blocked_redirect':
			return 'blocked_redirect';
		case 'refused':
			return result.reason === 'intent_digest_mismatch' ||
				result.reason === 'unsupported_backend' ||
				result.reason === 'invalid_identifier' ||
				result.reason === 'dns_resolution_failed'
				? 'error'
				: 'blocked_host';
		case 'response_too_large':
		case 'timeout':
		case 'network_error':
			return 'error';
		default: {
			const unhandled: never = result;
			throw new Error(`unhandled outbound result ${JSON.stringify(unhandled)}`);
		}
	}
}

export type OutboundResolutionRefusal = 'dns_resolution_failed' | 'private_resolved_address';

type CheckedDestination =
	| { readonly ok: true; readonly resolvedAddresses: readonly string[] }
	| { readonly ok: false; readonly reason: OutboundResolutionRefusal };

/** Resolves the pinned host and refuses, fail-closed, unless every address is public. */
async function resolveCheckedDestination(
	resolveHostAddresses: ResolveHostAddresses,
	url: URL,
	signal: AbortSignal,
): Promise<CheckedDestination> {
	const hostname = url.hostname.replace(/^\[(.*)\]$/u, '$1');
	let resolvedAddresses: readonly string[];
	try {
		resolvedAddresses = await resolveHostAddresses(hostname, signal);
	} catch {
		return { ok: false, reason: 'dns_resolution_failed' };
	}
	if (resolvedAddresses.length === 0) {
		return { ok: false, reason: 'dns_resolution_failed' };
	}
	return resolvedAddresses.some((address) => isBlockedIpAddress(address))
		? { ok: false, reason: 'private_resolved_address' }
		: { ok: true, resolvedAddresses };
}

function isRedirect(response: Response): boolean {
	return response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400);
}

async function readBoundedBody(
	response: Response,
	maxBytes: number,
	signal: AbortSignal,
): Promise<{ readonly ok: true; readonly body: Uint8Array<ArrayBuffer> } | { readonly ok: false }> {
	if (response.body === null) {
		signal.throwIfAborted();
		return { ok: true, body: new Uint8Array(0) };
	}
	const reader = response.body.getReader();
	const deadline = Promise.withResolvers<never>();
	const cancel = (): void => {
		void reader.cancel().catch(() => undefined);
	};
	const abort = (): void => {
		deadline.reject(signal.reason ?? new Error('Aborted'));
		cancel();
	};
	const chunks: Uint8Array[] = [];
	// Chunks arrive in order from one stream, so each read waits for the previous one.
	const readNext = async (
		received: number,
	): Promise<{ ok: true; body: Uint8Array<ArrayBuffer> } | { ok: false }> => {
		const chunk = await reader.read();
		signal.throwIfAborted();
		if (chunk.done) {
			return { ok: true, body: concatenateBytes(chunks) };
		}
		const bytes: unknown = chunk.value;
		if (!(bytes instanceof Uint8Array)) {
			cancel();
			return { ok: false };
		}
		const total = received + bytes.byteLength;
		if (total > maxBytes) {
			cancel();
			return { ok: false };
		}
		chunks.push(bytes);
		return await readNext(total);
	};
	signal.addEventListener('abort', abort, { once: true });
	try {
		if (signal.aborted) {
			cancel();
			throw signal.reason ?? new Error('Aborted');
		}
		const declaredLength = Number(response.headers.get('content-length') ?? Number.NaN);
		if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
			cancel();
			return { ok: false };
		}
		return await Promise.race([readNext(0), deadline.promise]);
	} finally {
		signal.removeEventListener('abort', abort);
		reader.releaseLock();
	}
}

export interface VaultOutboundGuard {
	dispatchMcpToolCall(dispatch: GuardedMcpDispatch): Promise<VaultOutboundDispatchResult>;
}

export function createVaultOutboundGuard(options: VaultOutboundGuardOptions): VaultOutboundGuard {
	const timeoutMs = options.timeoutMs ?? vaultOutboundDefaultTimeoutMs;
	const maxResponseBytes = options.maxResponseBytes ?? vaultOutboundMaxResponseBytes;
	const createDeadlineSignal =
		options.createDeadlineSignal ?? ((ms: number): AbortSignal => AbortSignal.timeout(ms));
	return {
		async dispatchMcpToolCall(dispatch: GuardedMcpDispatch): Promise<VaultOutboundDispatchResult> {
			const { intent } = dispatch;
			if (!areCanonicalUuidV7s([intent.workspaceId, intent.attachmentId, intent.accountId])) {
				return { outcome: 'refused', reason: 'invalid_identifier' };
			}
			const digest = await computeCanonicalIntentDigest(dispatch.intent);
			if (!constantTimeTextEqual(digest, dispatch.expectedIntentDigest.toLowerCase())) {
				return { outcome: 'refused', reason: 'intent_digest_mismatch' };
			}
			if (dispatch.intent.backendKind !== 'remote_mcp') {
				return { outcome: 'refused', reason: 'unsupported_backend' };
			}
			const decision = decideOutboundUrl(dispatch.intent.connectorUrl, dispatch.allowedHosts);
			if (!decision.ok) {
				return { outcome: 'refused', reason: decision.reason };
			}
			const headers: Record<string, string> = {
				accept: 'application/json, text/event-stream',
				'content-type': 'application/json',
				'mcp-protocol-version': mcpStatelessProtocolVersion,
			};
			if (dispatch.authorization !== null) {
				headers.authorization = dispatch.authorization;
			}
			const signal = createDeadlineSignal(timeoutMs);
			const targetHost = decision.targetHost;
			const destination = await resolveCheckedDestination(
				options.resolveHostAddresses,
				decision.url,
				signal,
			);
			if (!destination.ok) {
				return signal.aborted
					? { outcome: 'timeout', targetHost }
					: { outcome: 'refused', reason: destination.reason };
			}
			try {
				const response = await options.fetch(decision.url.href, {
					method: 'POST',
					headers,
					body: serializeCanonicalJson({
						jsonrpc: '2.0',
						id: dispatch.requestId,
						method: 'tools/call',
						params: {
							name: dispatch.intent.toolName,
							arguments: dispatch.intent.canonicalArguments,
						},
					}),
					redirect: 'manual',
					signal,
					resolvedAddresses: destination.resolvedAddresses,
				});
				if (isRedirect(response)) {
					void response.body?.cancel().catch(() => undefined);
					return { outcome: 'blocked_redirect', targetHost, status: response.status };
				}
				const body = await readBoundedBody(response, maxResponseBytes, signal);
				if (!body.ok) {
					return { outcome: 'response_too_large', targetHost, status: response.status };
				}
				return {
					outcome: 'dispatched',
					targetHost,
					status: response.status,
					contentType: response.headers.get('content-type'),
					body: body.body,
				};
			} catch {
				return signal.aborted
					? { outcome: 'timeout', targetHost }
					: { outcome: 'network_error', targetHost };
			}
		},
	};
}
