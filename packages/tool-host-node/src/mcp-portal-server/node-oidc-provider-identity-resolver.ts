import { decideOutboundUrl, isBlockedIpAddress } from '@agent-collaboration/tool-vault-core';
import { z } from 'zod';

import type {
	CreateNodeVaultOAuthCallbackProps,
	NodeVaultIdentityRequest,
	NodeVaultOAuthOutboundPorts,
} from '#node-host/mcp-portal-server/node-vault-oauth-callback';

type IdentityResolver = NonNullable<CreateNodeVaultOAuthCallbackProps['resolveIdentity']>;
interface ResolverOptions {
	readonly outbound: NodeVaultOAuthOutboundPorts;
	readonly sessionPersonId: string;
	readonly nowMs: () => number;
	readonly timeoutMs?: number;
}

const unverified = { ok: false, reason: 'identity_unverified' } as const;
const transient = { ok: false, reason: 'transient_upstream_error' } as const;
type DocumentResult = typeof unverified | typeof transient | { ok: true; document: unknown };
const maxDocumentBytes = 64 * 1024;
const metadataSchema = z.object({ issuer: z.string(), jwks_uri: z.string() });
const keySetSchema = z.object({ keys: z.array(z.looseObject({ kty: z.string() })) });
const nonblank = z.string().refine((value) => value.trim().length > 0);
const headerSchema = z.object({
	alg: z.enum(['EdDSA', 'RS256', 'ES256']),
	kid: nonblank,
	crit: z.never().optional(),
	b64: z.never().optional(),
});
const claimsSchema = z.object({
	iss: z.string(),
	aud: z.union([z.string(), z.array(z.string())]),
	sub: nonblank,
	exp: z.number().finite(),
	azp: z.string().optional(),
	nbf: z.number().optional(),
	iat: z.number().optional(),
});
const keySchema = z.object({
	alg: z.string().optional(),
	use: z.literal('sig').optional(),
	key_ops: z
		.array(z.string())
		.refine((ops) => ops.includes('verify'))
		.optional(),
	['d']: z.never().optional(),
	kty: z.string(),
	crv: z.string().optional(),
	['x']: z.string().optional(),
	['y']: z.string().optional(),
	['n']: z.string().optional(),
	['e']: z.string().optional(),
});

function parseJson(bytes: Uint8Array): unknown {
	return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

async function readDocument(response: Response, signal: AbortSignal): Promise<DocumentResult> {
	if (
		!response.ok ||
		response.redirected ||
		Number(response.headers.get('content-length')) > maxDocumentBytes
	) {
		void response.body?.cancel().catch(() => undefined);
		return response.status === 429 || response.status >= 500 ? transient : unverified;
	}
	if (!response.body) return unverified;
	const reader = response.body.getReader();
	const cancel = (): void => {
		void reader.cancel().catch(() => undefined);
	};
	const chunks: Uint8Array[] = [];
	async function readNext(size: number): Promise<DocumentResult> {
		signal.throwIfAborted();
		const chunk = await reader.read();
		if (chunk.done) {
			try {
				return { ok: true, document: parseJson(Buffer.concat(chunks)) };
			} catch {
				return unverified;
			}
		}
		if (!(chunk.value instanceof Uint8Array) || size + chunk.value.byteLength > maxDocumentBytes) {
			cancel();
			return unverified;
		}
		chunks.push(chunk.value);
		return await readNext(size + chunk.value.byteLength);
	}
	signal.addEventListener('abort', cancel, { once: true });
	try {
		return await readNext(0);
	} finally {
		signal.removeEventListener('abort', cancel);
		reader.releaseLock();
	}
}

async function fetchDocument(
	url: string,
	outbound: NodeVaultOAuthOutboundPorts,
	signal: AbortSignal,
): Promise<DocumentResult> {
	const parsed = URL.parse(url);
	if (!parsed) return unverified;
	const destination = decideOutboundUrl(url, [parsed.host]);
	if (!destination.ok) return unverified;
	signal.throwIfAborted();
	const resolvedAddresses = await outbound.resolveHostAddresses(destination.url.hostname, signal);
	if (!resolvedAddresses.length) return transient;
	if (resolvedAddresses.some(isBlockedIpAddress)) return unverified;
	signal.throwIfAborted();
	const response = await outbound.fetch(destination.url.href, {
		method: 'GET',
		headers: { accept: 'application/json' },
		redirect: 'manual',
		signal,
		resolvedAddresses,
	});
	return await readDocument(response, signal);
}

function decodeSegment(encoded: string): Buffer<ArrayBuffer> {
	const bytes = Buffer.from(encoded, 'base64url');
	if (!bytes.length || bytes.toString('base64url') !== encoded)
		throw new Error('Invalid compact JWS');
	return bytes;
}

async function verifySignature(
	header: z.infer<typeof headerSchema>,
	keys: unknown,
	signature: Buffer<ArrayBuffer>,
	signed: Buffer<ArrayBuffer>,
): Promise<boolean> {
	const candidates = keySetSchema.parse(keys).keys.filter((key) => key.kid === header.kid);
	if (candidates.length !== 1) return false;
	const key = keySchema.parse(candidates[0]);
	if (key.alg !== undefined && key.alg !== header.alg) return false;
	switch (header.alg) {
		case 'EdDSA': {
			if (key.kty !== 'OKP' || key.crv !== 'Ed25519' || !key.x) return false;
			const publicKey = await crypto.subtle.importKey(
				'jwk',
				{ kty: key.kty, crv: key.crv, ['x']: key.x },
				'Ed25519',
				false,
				['verify'],
			);
			return await crypto.subtle.verify('Ed25519', publicKey, signature, signed);
		}
		case 'RS256': {
			if (key.kty !== 'RSA' || !key.n || !key.e) return false;
			const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
			const publicKey = await crypto.subtle.importKey(
				'jwk',
				{ kty: key.kty, ['n']: key.n, ['e']: key.e },
				algorithm,
				false,
				['verify'],
			);
			const params = z.object({ modulusLength: z.number() }).parse(publicKey.algorithm);
			return (
				params.modulusLength >= 2048 &&
				(await crypto.subtle.verify(algorithm, publicKey, signature, signed))
			);
		}
		case 'ES256': {
			if (key.kty !== 'EC' || key.crv !== 'P-256' || !key.x || !key.y) return false;
			const publicKey = await crypto.subtle.importKey(
				'jwk',
				{ kty: key.kty, crv: key.crv, ['x']: key.x, ['y']: key.y },
				{ name: 'ECDSA', namedCurve: key.crv },
				false,
				['verify'],
			);
			return await crypto.subtle.verify(
				{ name: 'ECDSA', hash: 'SHA-256' },
				publicKey,
				signature,
				signed,
			);
		}
		default:
			return false;
	}
}

async function verifyIdentity(
	{ client, tokenResponse }: NodeVaultIdentityRequest,
	options: ResolverOptions,
	signal: AbortSignal,
): ReturnType<IdentityResolver> {
	if (!tokenResponse.idToken) return unverified;
	const parts = tokenResponse.idToken.split('.');
	const [encodedHeader, payload, signature] = parts;
	if (parts.length !== 3 || !encodedHeader || !payload || !signature) return unverified;
	const header = headerSchema.parse(parseJson(decodeSegment(encodedHeader)));
	const discoveryUrl = client.issuerUrl.replace(/\/+$/u, '') + '/.well-known/openid-configuration';
	let keys: DocumentResult;
	try {
		const discovery = await fetchDocument(discoveryUrl, options.outbound, signal);
		if (!discovery.ok) return discovery;
		const metadata = metadataSchema.safeParse(discovery.document);
		if (!metadata.success || metadata.data.issuer !== client.issuerUrl) return unverified;
		keys = await fetchDocument(metadata.data.jwks_uri, options.outbound, signal);
	} catch {
		return transient;
	}
	if (!keys.ok) return keys;
	signal.throwIfAborted();
	if (
		!(await verifySignature(
			header,
			keys.document,
			decodeSegment(signature),
			Buffer.from(encodedHeader + '.' + payload),
		))
	)
		return unverified;
	const claims = claimsSchema.parse(parseJson(decodeSegment(payload)));
	const audiences = typeof claims.aud === 'string' ? [claims.aud] : claims.aud;
	const now = Math.floor(options.nowMs() / 1000);
	if (
		claims.iss !== client.issuerUrl ||
		!audiences.includes(client.clientId) ||
		(claims.azp !== undefined && claims.azp !== client.clientId) ||
		claims.exp <= now ||
		(claims.nbf !== undefined && claims.nbf > now)
	)
		return unverified;
	return {
		ok: true,
		providerSubject: claims.sub,
		grantedScopes: tokenResponse.grantedScopes ?? [],
		allowedHosts: client.allowedHosts,
		ownerPersonId: options.sessionPersonId,
	};
}

export function createNodeOidcProviderIdentityResolver(options: ResolverOptions): IdentityResolver {
	return async (request) => {
		const timeout = options.timeoutMs ?? 15000;
		if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2147483647) return transient;
		const signal = AbortSignal.any([request.signal, AbortSignal.timeout(timeout)]);
		if (signal.aborted) return transient;
		// The system DNS lookup can outlive the deadline, even when the HTTP request is cancellable.
		const deadline = Promise.withResolvers<typeof transient>();
		const abort = (): void => deadline.resolve(transient);
		signal.addEventListener('abort', abort, { once: true });
		try {
			return await Promise.race([verifyIdentity(request, options, signal), deadline.promise]);
		} catch {
			return signal.aborted ? transient : unverified;
		} finally {
			signal.removeEventListener('abort', abort);
		}
	};
}
