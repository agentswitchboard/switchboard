import { STATUS_CODES } from 'node:http';
import type { Duplex } from 'node:stream';

import type { PersonLinkForwarder } from '@agent-collaboration/sign-in-core/better-auth';

import {
	openCentralPersonLinkHop,
	type CentralPersonLinkHop,
} from '#sign-in-host-node/central-person-link-hop';

/**
 * How the listener finishes one person-link upgrade once the shared handler has answered: central
 * took the link and the hop owns the client socket, or the answer goes to the raw socket.
 */
export type PersonLinkUpgradeResolution =
	| { readonly kind: 'piped' }
	| { readonly kind: 'answer'; readonly response: Response };

/** One upgrade's hop to central: the handler's forwarder, and how the listener then finishes. */
export interface NodePersonLinkUpgrade {
	readonly forward: PersonLinkForwarder;
	readonly resolve: (response: Response) => PersonLinkUpgradeResolution;
}

type PersonLinkUpgradeHopState =
	| { readonly kind: 'not-forwarded' }
	| { readonly kind: 'forwarding' }
	| CentralPersonLinkHop;

/**
 * The Node forwarder for one upgrade: it owns the client socket and its early bytes. A node
 * `Response` cannot carry 101, so after a pipe the forwarder's answer only fills the shared
 * contract; the listener reads this upgrade's state through `resolve`, not that answer.
 */
export function createNodePersonLinkUpgrade(props: {
	readonly centralSocketPath: string;
	readonly client: Duplex;
	readonly head: Buffer;
}): NodePersonLinkUpgrade {
	let state: PersonLinkUpgradeHopState = { kind: 'not-forwarded' };
	return {
		async forward(upstream: Request): Promise<Response> {
			// A refused hop never touched the client socket, so the fleet-call retry after central's
			// own 503 may forward this upgrade once more; a piped or pending one never forwards again.
			if (state.kind !== 'not-forwarded' && state.kind !== 'refused')
				throw new Error('A piped or pending upgrade forwards no more');
			state = { kind: 'forwarding' };
			const hop = await openCentralPersonLinkHop({
				socketPath: props.centralSocketPath,
				upstream,
				client: props.client,
				clientHead: props.head,
			});
			state = hop;
			if (hop.kind === 'piped') return new Response(null, { status: 204 });
			return Response.json(
				{ error: 'central-link-refused' },
				{
					status: hop.status >= 200 && hop.status <= 599 ? hop.status : 502,
					headers: { 'cache-control': 'no-store' },
				},
			);
		},
		resolve(response: Response): PersonLinkUpgradeResolution {
			return state.kind === 'piped' ? { kind: 'piped' } : { kind: 'answer', response };
		},
	};
}

/** Writes an answer to a socket that never became a link, as HTTP/1.1, then ends the socket. */
export async function writeRawHttpResponse(response: Response, socket: Duplex): Promise<void> {
	const body = Buffer.from(await response.arrayBuffer());
	const lines = [`HTTP/1.1 ${response.status} ${STATUS_CODES[response.status] ?? ''}`];
	for (const [name, value] of response.headers)
		if (!['set-cookie', 'content-length', 'transfer-encoding', 'connection'].includes(name))
			lines.push(`${name}: ${value}`);
	for (const cookie of response.headers.getSetCookie()) lines.push(`set-cookie: ${cookie}`);
	lines.push(`content-length: ${body.length}`, 'connection: close');
	const head = Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1');
	if (socket.destroyed) return;
	await new Promise<void>((resolveWritten): void => {
		socket.end(Buffer.concat([head, body]), (): void => resolveWritten());
	});
}
