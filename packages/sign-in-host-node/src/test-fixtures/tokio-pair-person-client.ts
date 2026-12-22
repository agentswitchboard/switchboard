import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';

import {
	bindPersonProofCrypto,
	createPersonProofKey,
	decodePersonLinkReply,
	encodePersonLinkCall,
	personLinkSubprotocols,
	personLinkTokenAnswerSchema,
	personLinkTokenPath,
	signPersonLinkTokenProof,
	signTokenEndpointProof,
	stagingVerificationOwnerSessionPath,
	type PersonLinkCallAnswer,
	type PersonLinkCallBody,
	type PersonLinkCallName,
	type PersonLinkTokenAnswer,
} from '@agent-collaboration/sign-in-core';
import { stagingVerificationOwnerSessionSchema } from '@agent-collaboration/sign-in-core/better-auth';
import { createWebSignInCapabilities } from '@agent-collaboration/sign-in-platform-web';
import { expect } from 'vitest';
import { z } from 'zod';

import {
	fixtureStagingSecret,
	type signInRunnerSettings,
} from '#sign-in-host-node/test-fixtures/sign-in-runner-settings';

const capabilities = createWebSignInCapabilities();
export const nextPairId = (): string => capabilities.ids.nextId();

interface HttpAnswer {
	readonly status: number;
	readonly headers: Headers;
	readonly body: string;
}

/** Node's HTTP client keeps browser fetch headers out unless the case supplies them. */
export function pairHttp(
	url: URL,
	options: {
		readonly method?: 'GET' | 'POST';
		readonly headers?: Readonly<Record<string, string>>;
		readonly body?: string;
	} = {},
): Promise<HttpAnswer> {
	return new Promise((resolve, reject): void => {
		const outgoing = request(url, {
			method: options.method ?? 'GET',
			agent: false,
			signal: AbortSignal.timeout(8_000),
			headers: {
				...options.headers,
				...(options.body === undefined
					? {}
					: { 'content-length': Buffer.byteLength(options.body) }),
			},
		});
		outgoing.on('response', (response): void => {
			response.setEncoding('utf8');
			let body = '';
			response.on('data', (chunk: string): void => {
				body += chunk;
			});
			response.once('error', reject);
			response.once('end', (): void => {
				const headers = new Headers();
				for (const [name, values] of Object.entries(response.headersDistinct))
					for (const value of values ?? []) headers.append(name, value);
				resolve({ status: response.statusCode ?? 0, headers, body });
			});
		});
		outgoing.once('error', reject);
		outgoing.end(options.body);
	});
}

export async function issuePairOwner(
	issuer: string,
): Promise<{ readonly cookie: string; readonly organizationId: string | null }> {
	const answer = await pairHttp(new URL(stagingVerificationOwnerSessionPath, issuer), {
		method: 'POST',
		headers: {
			authorization: `Bearer ${fixtureStagingSecret}`,
			'content-type': 'application/json',
		},
		body: '{}',
	});
	expect(answer.status, 'loopback staging entry').toBe(200);
	const { organizationId } = stagingVerificationOwnerSessionSchema.parse(JSON.parse(answer.body));
	const [sessionCookie] = answer.headers.getSetCookie();
	const cookie = sessionCookie?.split(';')[0];
	if (cookie === undefined) throw new Error('The staging entry did not issue a session cookie');
	return { cookie, organizationId };
}

export function pairOwnerJson(
	issuer: string,
	cookie: string,
	path: string,
	body: unknown,
): Promise<HttpAnswer> {
	return pairHttp(new URL(path, issuer), {
		method: 'POST',
		headers: { cookie, origin: issuer, 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
}

export function mintWebPersonLink(
	issuer: string,
	organizationId: string,
	cookie: string,
): Promise<HttpAnswer> {
	return pairHttp(new URL(personLinkTokenPath({ organizationId, client: 'web' }), issuer), {
		method: 'POST',
		headers: {
			cookie,
			origin: issuer,
			'sec-fetch-site': 'same-origin',
			'sec-fetch-mode': 'cors',
			'content-type': 'application/json',
		},
		body: '{}',
	});
}

export function readMintedPersonLink(answer: HttpAnswer): PersonLinkTokenAnswer {
	expect(answer.status, 'person-link mint').toBe(200);
	return personLinkTokenAnswerSchema.parse(JSON.parse(answer.body));
}

export async function mintCliPersonLink(
	configuration: ReturnType<typeof signInRunnerSettings>['configuration'],
	organizationId: string,
	cookie: string,
): Promise<PersonLinkTokenAnswer> {
	const { issuer, ownerCliRedirectUri, ownerFleetCliClientId, centralAdminAudience } =
		configuration;
	const bootstrap = await pairOwnerJson(issuer, cookie, '/api/auth/owner/bootstrap', {});
	expect(bootstrap.status, 'owner system-client bootstrap').toBe(200);
	const verifier = randomBytes(32).toString('base64url');
	const state = randomBytes(32).toString('base64url');
	const authorize = new URL('/api/auth/oauth2/authorize', issuer);
	authorize.search = new URLSearchParams({
		client_id: ownerFleetCliClientId,
		response_type: 'code',
		redirect_uri: ownerCliRedirectUri,
		scope: 'fleet:admin offline_access',
		resource: centralAdminAudience,
		state,
		code_challenge: createHash('sha256').update(verifier).digest('base64url'),
		code_challenge_method: 'S256',
	}).toString();
	const authorization = await pairHttp(authorize, {
		headers: { cookie, 'sec-fetch-mode': 'navigate', accept: 'text/html' },
	});
	const redirect = new URL(z.string().parse(authorization.headers.get('location')), issuer);
	const callback = new URL(ownerCliRedirectUri);
	expect(redirect.origin + redirect.pathname, 'CLI authorization redirect').toBe(
		callback.origin + callback.pathname,
	);
	expect(redirect.searchParams.get('iss')).toBe(issuer);
	expect(redirect.searchParams.get('state')).toBe(state);
	const code = z.string().min(1).parse(redirect.searchParams.get('code'));
	const proofCrypto = bindPersonProofCrypto(capabilities.crypto);
	const key = await createPersonProofKey(proofCrypto);
	const tokenUrl = new URL('/api/auth/oauth2/token', issuer);
	const tokens = await pairHttp(tokenUrl, {
		method: 'POST',
		headers: {
			'content-type': 'application/x-www-form-urlencoded',
			dpop: await signTokenEndpointProof(proofCrypto, {
				key,
				htu: tokenUrl.href,
				requestId: nextPairId(),
				issuedAtSeconds: Math.floor(Date.now() / 1000),
			}),
		},
		body: new URLSearchParams({
			grant_type: 'authorization_code',
			code,
			code_verifier: verifier,
			redirect_uri: ownerCliRedirectUri,
			client_id: ownerFleetCliClientId,
			resource: centralAdminAudience,
		}).toString(),
	});
	expect(tokens.status, 'person-fleet token exchange').toBe(200);
	const { access_token: accessToken } = z
		.object({ access_token: z.string().min(1), token_type: z.literal('DPoP') })
		.parse(JSON.parse(tokens.body));
	const mintUrl = new URL(personLinkTokenPath({ organizationId, client: 'cli' }), issuer);
	return readMintedPersonLink(
		await pairHttp(mintUrl, {
			method: 'POST',
			body: '{}',
			headers: {
				authorization: `DPoP ${accessToken}`,
				'content-type': 'application/json',
				dpop: await signPersonLinkTokenProof(proofCrypto, {
					key,
					htu: mintUrl.href,
					jti: nextPairId(),
					issuedAtSeconds: Math.floor(Date.now() / 1000),
					accessToken,
				}),
			},
		}),
	);
}

export async function callPairOrganization<Name extends PersonLinkCallName>(props: {
	readonly link: PersonLinkTokenAnswer;
	readonly origin?: string;
	readonly organizationId: string;
	readonly call: Name;
	readonly body: PersonLinkCallBody<Name>;
}): Promise<PersonLinkCallAnswer<Name>> {
	// Node's native WebSocket supports headers. The DOM constructor type omits that option.
	const socket: unknown = Reflect.construct(WebSocket, [
		props.link.url,
		{
			protocols: [...personLinkSubprotocols(props.link.token)],
			...(props.origin === undefined ? {} : { headers: { origin: props.origin } }),
		},
	]);
	if (!(socket instanceof WebSocket)) throw new Error('Expected a Node WebSocket');
	const correlationId = nextPairId();
	const deadline = AbortSignal.timeout(8_000);
	try {
		const answer = await new Promise<PersonLinkCallAnswer<Name>>((resolve, reject): void => {
			// WebSocket upgrade failures are inspected on the HTTP path below, without printing tokens.
			socket.addEventListener(
				'error',
				() => reject(new Error('Central did not open the person link')),
				{ once: true },
			);
			socket.addEventListener(
				'close',
				(event) => reject(new Error(`Person link closed (${event.code}) before its reply`)),
				{ once: true },
			);
			deadline.addEventListener(
				'abort',
				() => reject(new Error('Timed out waiting for Central person call')),
				{ once: true },
			);
			socket.addEventListener(
				'message',
				(event: MessageEvent): void => {
					const data: unknown = event.data;
					if (typeof data !== 'string')
						return reject(new Error('Expected a text frame from Central'));
					const reply = decodePersonLinkReply({ ...props, correlationId, text: data });
					if (reply.kind !== 'answered')
						return reject(new Error(`Central person call returned ${reply.kind}`));
					resolve(reply.answer);
				},
				{ once: true },
			);
			socket.addEventListener(
				'open',
				(): void => {
					socket.send(encodePersonLinkCall({ ...props, correlationId }));
				},
				{ once: true },
			);
		});
		return answer;
	} finally {
		socket.close();
	}
}

export function refusedUpgrade(
	link: PersonLinkTokenAnswer,
	origin: string,
): Promise<{ readonly status: number; readonly body: string }> {
	const url = new URL(link.url);
	url.protocol = 'http:';
	return new Promise((resolve, reject): void => {
		const outgoing = request(url, {
			agent: false,
			signal: AbortSignal.timeout(8_000),
			headers: {
				origin,
				connection: 'Upgrade',
				upgrade: 'websocket',
				'sec-websocket-version': '13',
				'sec-websocket-key': randomBytes(16).toString('base64'),
				'sec-websocket-protocol': personLinkSubprotocols(link.token).join(', '),
			},
		});
		outgoing.once('upgrade', (_answer, socket): void => {
			socket.destroy();
			reject(new Error('Central admitted an upgrade that should be refused'));
		});
		outgoing.once('response', (answer): void => {
			answer.setEncoding('utf8');
			let body = '';
			answer.on('data', (chunk: string): void => {
				body += chunk;
			});
			answer.once('error', reject);
			answer.once('end', (): void => resolve({ status: answer.statusCode ?? 0, body }));
		});
		outgoing.once('error', reject);
		outgoing.end();
	});
}
