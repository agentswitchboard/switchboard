/**
 * The sign-in surface for Bombadil: the real local auth harness (workerd + D1 or Node + SQLite,
 * controlled Turnstile siteverify, controlled providers) behind a recording loopback proxy.
 *
 * Bombadil drives Chromium without request interception, and the served `/sign-in` page loads
 * Cloudflare's Turnstile script from its vendor origin. The proxy replaces that one script tag with
 * the same local stand-in the page-performance host test fulfils (a widget that renders and never
 * answers), carrying the page's own CSP nonce, so the browser has nothing to fetch off loopback.
 * Requests are forwarded to the harness as same-origin requests, and every request the browser
 * makes is recorded as the run's reach log. Nothing else in a response is changed.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import type { LoopbackRequestRecord } from '#sign-in-test-support/bombadil/exploration-evidence';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';

export const turnstileStandInPath = '/__bombadil/turnstile-stand-in.js';
const turnstileStandInScript =
	'window.turnstile={render:()=>"fixture-widget",reset:()=>{},execute:()=>{}};window.onSignInTurnstileReady();';
/** The vendor tag by its id, whatever order the page writes its attributes in (the nonce comes first). */
const turnstileVendorScriptPattern =
	/<script\b(?=[^>]*\bid="sign-in-turnstile-script")(?=[^>]*\bsrc="https:\/\/challenges\.cloudflare\.com\/)[^>]*><\/script>/u;
/** Elements a browser fetches on its own when the page loads, with an absolute http(s) address. */
const autoLoadedAbsoluteReferencePattern =
	/<(?:script|iframe|img|link)\b[^>]*\b(?:src|href)="(https?:\/\/[^"]+)"/gu;

/** Hop-by-hop and length headers the proxy recomputes instead of forwarding. */
const unforwardedHeaders = new Set([
	'connection',
	'keep-alive',
	'transfer-encoding',
	'content-length',
	'content-encoding',
	'accept-encoding',
	'host',
]);

/** A page the proxy may serve, or the off-loopback addresses it would have made the browser fetch. */
export type LoopbackPageRewrite =
	| { readonly kind: 'served'; readonly html: string }
	| { readonly kind: 'refused'; readonly offLoopbackReferences: readonly string[] };

/**
 * Swaps the Turnstile vendor script tag for the local stand-in, nonced with the page's own script
 * nonce, then refuses the page if anything it loads by itself still points off `loopbackOrigin`.
 * The proxy's request log only sees what reaches the proxy; this keeps the browser from reaching
 * anything else through the page.
 */
export function rewritePageForLoopback(props: {
	readonly html: string;
	readonly contentSecurityPolicy: string;
	readonly loopbackOrigin: string;
}): LoopbackPageRewrite {
	const nonce = /'nonce-([^']+)'/u.exec(props.contentSecurityPolicy)?.[1];
	const html =
		nonce === undefined
			? props.html
			: props.html.replace(
					turnstileVendorScriptPattern,
					`<script id="sign-in-turnstile-script" nonce="${nonce}" src="${turnstileStandInPath}" defer></script>`,
				);
	const offLoopbackReferences = [...html.matchAll(autoLoadedAbsoluteReferencePattern)]
		.map((match) => match[1] ?? '')
		.filter((reference) => new URL(reference).origin !== props.loopbackOrigin);
	return offLoopbackReferences.length === 0
		? { kind: 'served', html }
		: { kind: 'refused', offLoopbackReferences };
}

function readBody(request: IncomingMessage): Promise<Buffer> {
	return new Promise((resolveBody, rejectBody) => {
		const chunks: Buffer[] = [];
		request.on('data', (chunk: Buffer) => {
			chunks.push(chunk);
		});
		request.on('end', () => {
			resolveBody(Buffer.concat(chunks));
		});
		request.on('error', rejectBody);
	});
}

export interface SignInSurfaceProxy {
	readonly origin: string;
	readonly requests: () => readonly LoopbackRequestRecord[];
	readonly close: () => Promise<void>;
}

export async function startSignInSurfaceProxy(props: {
	readonly host: 'cloudflare' | 'node';
}): Promise<SignInSurfaceProxy> {
	const harness = await startLocalAuthHarness({
		host: props.host,
		turnstileSecret: 'published-test',
	});
	const issuer = new URL(harness.issuer);
	const requests: LoopbackRequestRecord[] = [];
	let proxyOrigin = '';

	const rewriteLocation = (location: string): string =>
		location.startsWith(issuer.origin)
			? `${proxyOrigin}${location.slice(issuer.origin.length)}`
			: location;

	const forward = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
		const pathAndQuery = request.url ?? '/';
		if (request.method === 'GET' && pathAndQuery === turnstileStandInPath) {
			response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
			response.end(turnstileStandInScript);
			return;
		}
		const headers = new Headers();
		for (const [name, value] of Object.entries(request.headers)) {
			if (value === undefined || unforwardedHeaders.has(name)) continue;
			const joined = Array.isArray(value) ? value.join(', ') : value;
			// The page is served from the proxy; the harness sees the same-origin request it serves.
			headers.set(
				name,
				name === 'origin' || name === 'referer'
					? joined.replace(proxyOrigin, issuer.origin)
					: joined,
			);
		}
		const method = request.method ?? 'GET';
		const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(request);
		const upstream = await fetch(new URL(pathAndQuery, issuer), {
			method,
			headers,
			redirect: 'manual',
			...(body === undefined ? {} : { body: new Uint8Array(body) }),
		});
		const responseHeaders: [string, string][] = [];
		upstream.headers.forEach((value, name) => {
			if (unforwardedHeaders.has(name) || name === 'set-cookie') return;
			responseHeaders.push([name, name === 'location' ? rewriteLocation(value) : value]);
		});
		for (const cookie of upstream.headers.getSetCookie())
			responseHeaders.push(['set-cookie', cookie]);
		const contentType = upstream.headers.get('content-type') ?? '';
		let payload = Buffer.from(await upstream.arrayBuffer());
		if (contentType.startsWith('text/html')) {
			const rewrite = rewritePageForLoopback({
				html: payload.toString('utf8'),
				contentSecurityPolicy: upstream.headers.get('content-security-policy') ?? '',
				loopbackOrigin: proxyOrigin,
			});
			if (rewrite.kind === 'refused') {
				// Fail closed: the run sees no sign-in card instead of a page that leaves loopback.
				response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
				response.end(
					`Bombadil sign-in proxy refused a page that loads ${rewrite.offLoopbackReferences.join(', ')}`,
				);
				return;
			}
			payload = Buffer.from(rewrite.html);
		}
		response.writeHead(upstream.status, responseHeaders);
		response.end(payload);
	};

	const server: Server = createServer((request, response) => {
		response.on('finish', () => {
			requests.push({
				method: request.method ?? 'GET',
				path: request.url ?? '/',
				host: request.headers.host ?? null,
				status: response.statusCode,
			});
		});
		void forward(request, response).catch(() => {
			if (!response.headersSent) {
				response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
				response.end('Sign-in harness unreachable');
			} else response.destroy();
		});
	});
	try {
		await new Promise<void>((resolveListen, rejectListen) => {
			server.once('error', rejectListen);
			server.listen(0, '127.0.0.1', resolveListen);
		});
	} catch (error) {
		await harness.close();
		throw error;
	}
	const address = server.address();
	if (address === null || typeof address === 'string') {
		server.close();
		await harness.close();
		throw new Error('Sign-in surface proxy did not bind to an IPv4 port');
	}
	proxyOrigin = `http://127.0.0.1:${String(address.port)}`;
	return {
		origin: proxyOrigin,
		requests: (): readonly LoopbackRequestRecord[] => [...requests],
		close: async (): Promise<void> => {
			server.closeAllConnections();
			await new Promise<void>((resolveClose) => {
				server.close(() => {
					resolveClose();
				});
			});
			await harness.close();
		},
	};
}
