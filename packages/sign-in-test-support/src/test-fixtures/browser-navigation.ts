import { request as httpRequest } from 'node:http';

/** Test-only browser navigation: preserve navigation metadata and observe each redirect hop explicitly. */
export async function navigateLocalBrowser(
	url: string | URL,
	headers: HeadersInit = {},
	connectionOrigin?: URL,
): Promise<Response> {
	return new Promise<Response>((resolveResponse, rejectResponse) => {
		const request = httpRequest(
			url,
			{
				method: 'GET',
				...(connectionOrigin === undefined
					? {}
					: { hostname: connectionOrigin.hostname, port: connectionOrigin.port }),
				headers: Object.fromEntries(
					new Headers({
						...Object.fromEntries(new Headers(headers)),
						host: new URL(url).host,
						'sec-fetch-mode': 'navigate',
						accept: 'text/html',
					}),
				),
			},
			(incoming) => {
				void (async (): Promise<Response> => {
					const chunks: Uint8Array[] = [];
					for await (const chunk of incoming) {
						if (!Buffer.isBuffer(chunk)) throw new Error('Unexpected browser navigation body');
						chunks.push(chunk);
					}
					const responseHeaders = new Headers();
					for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
						const name = incoming.rawHeaders[index];
						const value = incoming.rawHeaders[index + 1];
						if (name !== undefined && value !== undefined) responseHeaders.append(name, value);
					}
					if (incoming.statusCode === undefined)
						throw new Error('Navigation response lacks status');
					const body = Uint8Array.from(Buffer.concat(chunks));
					return new Response(body.length === 0 ? null : body, {
						status: incoming.statusCode,
						headers: responseHeaders,
					});
				})().then(resolveResponse, rejectResponse);
			},
		);
		request.once('error', rejectResponse);
		request.end();
	});
}

/**
 * Test-only edge relay of one ordinary request with exactly its own header lines. `fetch` always
 * adds `Sec-Fetch-Mode` (undici's `appendFetchMetadata`), which would turn a CLI request into a
 * browser context on its way through the edge; Node's HTTP client adds only `content-length`.
 */
export async function relayLocalRequestExactly(props: {
	readonly url: URL;
	readonly method: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly body: Uint8Array | null;
	readonly connectionOrigin: URL;
}): Promise<Response> {
	return new Promise<Response>((resolveResponse, rejectResponse) => {
		const request = httpRequest(
			props.url,
			{
				method: props.method,
				hostname: props.connectionOrigin.hostname,
				port: props.connectionOrigin.port,
				// A fresh connection per relayed request: a pooled keep-alive socket the far side
				// closed after an early refusal (with the body unread) would reset the next request.
				agent: false,
				headers: {
					...withoutConnectionHopHeaders(props.headers),
					...(props.body === null ? {} : { 'content-length': String(props.body.byteLength) }),
				},
			},
			(incoming) => {
				void (async (): Promise<Response> => {
					const chunks: Uint8Array[] = [];
					for await (const chunk of incoming) {
						if (!Buffer.isBuffer(chunk)) throw new Error('Unexpected relayed body');
						chunks.push(chunk);
					}
					const responseHeaders = new Headers();
					for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
						const name = incoming.rawHeaders[index];
						const value = incoming.rawHeaders[index + 1];
						if (name !== undefined && value !== undefined) responseHeaders.append(name, value);
					}
					if (incoming.statusCode === undefined) throw new Error('Relayed response lacks status');
					const body = Uint8Array.from(Buffer.concat(chunks));
					return new Response(body.length === 0 ? null : body, {
						status: incoming.statusCode,
						headers: responseHeaders,
					});
				})().then(resolveResponse, rejectResponse);
			},
		);
		request.once('error', rejectResponse);
		request.end(props.body ?? undefined);
	});
}

/**
 * The relayed header lines without the hop-by-hop `keep-alive`, and without `connection` unless
 * it asks for an upgrade, so the unpooled relay closes its own connection. Every other line,
 * `upgrade` included, passes unchanged.
 */
function withoutConnectionHopHeaders(
	headers: Readonly<Record<string, string>>,
): Record<string, string> {
	const kept: Record<string, string> = {};
	for (const [name, value] of Object.entries(headers)) {
		const lower = name.toLowerCase();
		if (lower === 'keep-alive') continue;
		if (lower === 'connection' && !value.toLowerCase().includes('upgrade')) continue;
		kept[name] = value;
	}
	return kept;
}
