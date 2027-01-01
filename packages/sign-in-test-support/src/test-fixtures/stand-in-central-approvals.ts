import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

import {
	personLinkCalls,
	type ApprovalDecideReply,
	type PersonLinkCallAnswer,
	type WireApprovalAnswer,
	type WireApprovalRequestView,
} from '@agent-collaboration/sign-in-core';
import { z } from 'zod';

import {
	createStandInPortalApprovals,
	type PortalApproval,
	type StandInPortalApproval,
} from './stand-in-central-portal-approvals';

/**
 * A stand-in for central's public `/ws/web` route and its person approval calls, for
 * browser proofs of `/approvals`. It replaces real central's link admission and approval store: it
 * accepts any upgrade at `/v1/organizations/<id>/ws/web` that offers `switchboard.v1` and a bearer
 * entry, decodes the bearer's claims without checking them, and answers list, read and decide from
 * the views it was given; a list naming a `sessionId` keeps only that agent session's requests. The
 * session approval list and reads use supplied records, and Portal approvals follow
 * `stand-in-central-portal-approvals.ts`. It proves only what the browser
 * sent and what it did with each answer;
 * central's own admission, visibility and decision rules are proven against real central (B2e).
 */

/** RFC 6455 section 1.3: the GUID appended to the client's key for `Sec-WebSocket-Accept`. */
const webSocketAcceptGuid = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const textOpcode = 0x1;
const continuationOpcode = 0x0;
const closeOpcode = 0x8;
const pingOpcode = 0x9;
const pongOpcode = 0xa;

/** One upgrade a browser sent: the bearer is never kept, only its decoded claims. */
export interface StandInLinkPassage {
	readonly path: string;
	readonly origins: readonly string[];
	/** The offered subprotocol entries, the bearer shown as `bearer.<token>`. */
	readonly subprotocols: readonly string[];
	readonly bearerClaims: Readonly<Record<string, unknown>>;
}

/** One `callCentral` frame exactly as the browser sent it, parsed from its JSON text. */
export interface StandInCentralCall {
	readonly correlationId: string;
	readonly call: string;
	readonly target: string;
	readonly body: unknown;
}

const subscribeSchema = z.strictObject({
	kind: z.literal('subscribeChanges'),
	topics: z.array(z.enum(['approvals', 'machines', 'boards', 'inbox', 'workspaces'])),
});
type LiveTopic = z.infer<typeof subscribeSchema>['topics'][number];
export interface StandInCentralApprovals {
	readonly notify: (topic: LiveTopic) => void;
	readonly raise: (view: WireApprovalRequestView) => void;
	readonly expireDue: (now: string) => void;
	/** `ws://127.0.0.1:<port>`: the origin sign-in's mint answers and `/approvals` CSP names. */
	readonly webSocketOrigin: string;
	readonly passages: readonly StandInLinkPassage[];
	readonly calls: readonly StandInCentralCall[];
	/** Frames this stand-in could not read as a person-link call; any entry fails a proof. */
	readonly violations: readonly string[];
	/** The current view of one request, after any decision the stand-in saved. */
	readonly view: (requestId: string) => WireApprovalRequestView | undefined;
	/** The current Portal approval, after any decision the stand-in saved. */
	readonly portalApproval: (approvalId: string) => PortalApproval | undefined;
	readonly withdrawPortalApproval: (approvalId: string) => void;
	readonly close: () => Promise<void>;
}

const callFrameSchema = z.strictObject({
	kind: z.literal('callCentral'),
	correlationId: z.uuidv7(),
	request: z.strictObject({
		call: z.string(),
		envelope: z.strictObject({ target: z.string(), body: z.unknown() }),
	}),
});

const bearerClaimsSchema = z.looseObject({ sub: z.string().min(1) });

function acceptKey(key: string): string {
	return createHash('sha1').update(`${key}${webSocketAcceptGuid}`).digest('base64');
}

/** One unmasked, unfragmented server frame. */
function encodeFrame(opcode: number, payload: Buffer): Buffer {
	const first = 0x80 | opcode;
	if (payload.length < 126) return Buffer.concat([Buffer.from([first, payload.length]), payload]);
	if (payload.length < 0x10000) {
		const header = Buffer.alloc(4);
		header[0] = first;
		header[1] = 126;
		header.writeUInt16BE(payload.length, 2);
		return Buffer.concat([header, payload]);
	}
	const header = Buffer.alloc(10);
	header[0] = first;
	header[1] = 127;
	header.writeBigUInt64BE(BigInt(payload.length), 2);
	return Buffer.concat([header, payload]);
}

interface ClientFrame {
	readonly fin: boolean;
	readonly opcode: number;
	readonly payload: Buffer;
}

/** Every complete client frame at the front of `buffer`, unmasked, and the bytes left over. */
function readClientFrames(buffer: Buffer): {
	readonly frames: readonly ClientFrame[];
	readonly rest: Buffer;
} {
	const frames: ClientFrame[] = [];
	let offset = 0;
	for (;;) {
		if (buffer.length - offset < 2) break;
		const first = buffer[offset] ?? 0;
		const second = buffer[offset + 1] ?? 0;
		let cursor = offset + 2;
		let length = second & 0x7f;
		if (length === 126) {
			if (buffer.length < cursor + 2) break;
			length = buffer.readUInt16BE(cursor);
			cursor += 2;
		} else if (length === 127) {
			if (buffer.length < cursor + 8) break;
			length = Number(buffer.readBigUInt64BE(cursor));
			cursor += 8;
		}
		const maskLength = (second & 0x80) === 0 ? 0 : 4;
		if (buffer.length < cursor + maskLength + length) break;
		const mask = buffer.subarray(cursor, cursor + maskLength);
		cursor += maskLength;
		const payload = Buffer.from(buffer.subarray(cursor, cursor + length));
		if (maskLength === 4)
			for (let index = 0; index < payload.length; index += 1)
				payload[index] = (payload[index] ?? 0) ^ (mask[index % 4] ?? 0);
		frames.push({ fin: (first & 0x80) !== 0, opcode: first & 0x0f, payload });
		offset = cursor + length;
	}
	return { frames, rest: buffer.subarray(offset) };
}

function subprotocolEntries(incoming: IncomingMessage): readonly string[] {
	const raw = incoming.headersDistinct['sec-websocket-protocol'] ?? [];
	return raw.flatMap((value) => value.split(',')).map((entry) => entry.trim());
}

function decodeClaims(bearer: string): z.infer<typeof bearerClaimsSchema> | null {
	try {
		const decoded: unknown = JSON.parse(
			Buffer.from(bearer.split('.')[1] ?? '', 'base64url').toString('utf8'),
		);
		const claims = bearerClaimsSchema.safeParse(decoded);
		return claims.success ? claims.data : null;
	} catch {
		return null;
	}
}

/** The view a giver's saved decision leaves, or null when the answer is for another kind. */
function decidedView(props: {
	readonly view: WireApprovalRequestView;
	readonly answer: WireApprovalAnswer;
	readonly personId: string;
	readonly endedAt: string;
}): WireApprovalRequestView | null {
	const { view, answer, personId, endedAt } = props;
	const by = { kind: 'person', personId } as const;
	const delivery = { kind: 'owed' } as const;
	switch (view.kind) {
		case 'providerApproval':
		case 'providerToolRequest':
			return answer.kind === 'approval'
				? {
						...view,
						state: {
							kind: 'ended',
							ending: { kind: 'giver', decision: { by, answer: answer.optionId } },
							endedAt,
							delivery,
						},
					}
				: null;
		case 'providerQuestion':
			return answer.kind === 'question'
				? {
						...view,
						state: {
							kind: 'ended',
							ending: { kind: 'giver', decision: { by, answer: answer.answer } },
							endedAt,
							delivery,
						},
					}
				: null;
		case 'unknown':
			return null;
		default:
			return view satisfies never;
	}
}

export type StandInCallResult =
	| { readonly kind: 'handled'; readonly body: unknown }
	| { readonly kind: 'dropped' }
	| { readonly kind: 'fallthrough' };

type SessionActionApprovalRecord = Extract<
	PersonLinkCallAnswer<'personSessionApproval'>,
	{ result: 'approval' }
>['approval'];

export async function startStandInCentralApprovals(props: {
	readonly sessionApprovals?: readonly SessionActionApprovalRecord[];
	readonly views: readonly WireApprovalRequestView[];
	/** Named from the signed-in person's ID, since a personal approval shows to its owner alone. */
	readonly portalApprovals?: (personId: string) => readonly StandInPortalApproval[];
	/** Requests exactly as a later Central might send them, listed after the views. */
	readonly futureRequests?: readonly Readonly<Record<string, unknown>>[];
	/** The `endedAt` each saved decision carries. */
	readonly endedAt: string;
	readonly onCall?: (request: {
		readonly call: string;
		readonly target: string;
		readonly body: unknown;
		readonly personId: string;
		readonly dropConnection: () => void;
	}) => StandInCallResult | Promise<StandInCallResult>;
	readonly onLinkClosed?: () => void;
}): Promise<StandInCentralApprovals> {
	const passages: StandInLinkPassage[] = [];
	const calls: StandInCentralCall[] = [];
	const violations: string[] = [];
	const views = new Map(props.views.map((view) => [view.requestId, view]));
	const open = new Set<Duplex>();
	const subscriptions = new Map<Duplex, readonly LiveTopic[]>();
	function notify(topic: LiveTopic): void {
		const frame = encodeFrame(
			textOpcode,
			Buffer.from(JSON.stringify({ kind: 'centralChanged', topics: [topic] })),
		);
		for (const [socket, topics] of subscriptions)
			if (topics.includes(topic) && !socket.destroyed && !socket.writableEnded) socket.write(frame);
	}
	let portal: ReturnType<typeof createStandInPortalApprovals> | undefined;
	function portalFor(personId: string): ReturnType<typeof createStandInPortalApprovals> {
		portal ??= createStandInPortalApprovals({
			approvals: props.portalApprovals?.(personId) ?? [],
			now: props.endedAt,
		});
		return portal;
	}

	function decide(body: unknown, personId: string): ApprovalDecideReply {
		const decision = personLinkCalls.decidePersonApproval.body.parse(body);
		const chosen = decision.answer;
		const view = views.get(decision.requestId);
		if (view === undefined) return { kind: 'notVisible' };
		if (view.state.kind === 'ended')
			return { kind: 'alreadyDecided', by: { kind: 'person', personId }, at: props.endedAt };
		if (
			(view.kind === 'providerApproval' || view.kind === 'providerToolRequest') &&
			chosen.kind === 'approval'
		) {
			const optionId = chosen.optionId;
			if (!view.offer.options.some((option) => option.id === optionId))
				return {
					kind: 'invalid',
					reason: { kind: 'invalidAnswer', reason: { kind: 'unofferedOption', optionId } },
				};
		}
		const decided = decidedView({ view, answer: chosen, personId, endedAt: props.endedAt });
		if (decided === null)
			return { kind: 'invalid', reason: { kind: 'invalidAnswer', reason: { kind: 'wrongKind' } } };
		views.set(decision.requestId, decided);
		notify('approvals');
		return {
			kind: 'savedDecision',
			decision: { by: { kind: 'person', personId }, answer: decision.answer },
		};
	}

	/** Central's answer body to one approval call, or null for a call this stand-in does not serve. */
	function answer(call: string, body: unknown, personId: string): unknown {
		switch (call) {
			case 'personSessionApproval': {
				const request = personLinkCalls.personSessionApproval.body.parse(body);
				const approvals = props.sessionApprovals ?? [];
				if (request.operation === 'listMyMachineSessionApprovals')
					return { result: 'page', approvals: [...approvals], next: null };
				if (request.operation !== 'readSessionApproval') return null;
				const approval = approvals.find((row) => row.approvalId === request.approvalId);
				return approval === undefined
					? { result: 'refused', reason: { kind: 'approvalNotFound' } }
					: { result: 'approval', approval };
			}
			case 'mcpPerson':
				return portalFor(personId).answer(personLinkCalls.mcpPerson.body.parse(body), personId);
			case 'listPersonApprovals': {
				const listed = personLinkCalls.listPersonApprovals.body.parse(body);
				const matching = [...views.values()]
					.filter((view) => listed.filter === 'all' || view.state.kind === 'waiting')
					.filter(
						(view) =>
							listed.sessionId === undefined ||
							listed.sessionId === null ||
							view.sessionId === listed.sessionId,
					);
				const start = matching.findIndex((view) => view.requestId === listed.cursor) + 1;
				const items = matching.slice(start, start + (listed.limit ?? 50));
				const next = start + items.length < matching.length ? items.at(-1)?.requestId : null;
				return {
					kind: 'page',
					items: next === null ? [...items, ...(props.futureRequests ?? [])] : items,
					next,
				};
			}
			case 'readPersonApproval': {
				const read = personLinkCalls.readPersonApproval.body.parse(body);
				const view = views.get(read.requestId);
				return view === undefined ? { kind: 'notVisible' } : { kind: 'request', view };
			}
			case 'decidePersonApproval':
				return decide(body, personId);
			default:
				return null;
		}
	}

	function serveLink(
		socket: Duplex,
		head: Buffer,
		claims: z.infer<typeof bearerClaimsSchema>,
	): void {
		const personId = claims.sub;
		let buffered = head;
		let fragments: Buffer[] = [];
		const send = (opcode: number, payload: Buffer): void => {
			socket.write(encodeFrame(opcode, payload));
		};
		let ordered = Promise.resolve();
		const onText = async (text: string): Promise<void> => {
			let frame: z.infer<typeof callFrameSchema>;
			try {
				if (text === 'ping') {
					send(textOpcode, Buffer.from('pong'));
					return;
				}
				const decoded: unknown = JSON.parse(text);
				const subscribe = subscribeSchema.safeParse(decoded);
				if (subscribe.success) {
					const permissions = z.array(z.string()).parse(claims['permissions']);
					const topics = subscribe.data.topics.filter((topic) => {
						switch (topic) {
							case 'approvals':
								return true;
							case 'machines':
							case 'boards':
							case 'inbox':
								return permissions.includes('organization:view');
							case 'workspaces':
								return (
									permissions.includes('organization:view') ||
									permissions.includes('workspace:discover')
								);
							default:
								return topic satisfies never;
						}
					});
					subscriptions.set(socket, topics);
					send(textOpcode, Buffer.from(JSON.stringify({ kind: 'changesSubscribed', topics })));
					return;
				}
				frame = callFrameSchema.parse(decoded);
			} catch {
				violations.push(`unreadable frame: ${text.slice(0, 200)}`);
				send(closeOpcode, Buffer.from([0x03, 0xea]));
				socket.end();
				return;
			}
			const { call, envelope } = frame.request;
			calls.push({
				correlationId: frame.correlationId,
				call,
				target: envelope.target,
				body: envelope.body,
			});
			let result: unknown;
			try {
				const override = await props.onCall?.({
					call,
					...envelope,
					personId,
					dropConnection: () => {
						socket.destroy();
					},
				});
				if (override?.kind === 'dropped' || socket.destroyed || socket.writableEnded) return;
				const body =
					override?.kind === 'handled' ? override.body : answer(call, envelope.body, personId);
				result =
					body === null && override?.kind !== 'handled'
						? { kind: 'refused', reason: { kind: 'unknownCall' } }
						: { kind: 'answered', reply: { call, envelope: { target: envelope.target, body } } };
			} catch (error) {
				violations.push(`${call} body refused: ${String(error)}`);
				result = { kind: 'refused', reason: { kind: 'centralFault' } };
			}
			send(
				textOpcode,
				Buffer.from(
					JSON.stringify({ kind: 'centralCallReply', correlationId: frame.correlationId, result }),
				),
			);
		};
		socket.on('data', (chunk: Buffer): void => {
			const read = readClientFrames(Buffer.concat([buffered, chunk]));
			buffered = read.rest;
			for (const frame of read.frames) {
				switch (frame.opcode) {
					case textOpcode:
					case continuationOpcode:
						fragments.push(frame.payload);
						if (frame.fin) {
							const text = Buffer.concat(fragments).toString('utf8');
							fragments = [];
							ordered = ordered
								.then(() => onText(text))
								.catch(() => {
									violations.push('Could not send the scripted reply');
									socket.destroy();
								});
						}
						break;
					case pingOpcode:
						send(pongOpcode, frame.payload);
						break;
					case closeOpcode:
						send(closeOpcode, frame.payload);
						socket.end((): void => {
							socket.destroy();
						});
						break;
					default:
						break;
				}
			}
		});
	}

	const server = createServer((_incoming: IncomingMessage, outgoing: ServerResponse): void => {
		outgoing.writeHead(404, { 'content-length': '0' });
		outgoing.end();
	});
	server.on('upgrade', (incoming: IncomingMessage, socket: Duplex, head: Buffer): void => {
		open.add(socket);
		socket.on('error', (): void => {
			socket.destroy();
		});
		socket.on('close', (): void => {
			open.delete(socket);
			subscriptions.delete(socket);
		});
		const path = incoming.url ?? '/';
		const pathname = new URL(path, 'http://central.invalid').pathname;
		const entries = subprotocolEntries(incoming);
		const bearer = entries.find((entry) => entry.startsWith('bearer.'))?.slice('bearer.'.length);
		const claims = bearer === undefined ? null : decodeClaims(bearer);
		const key = incoming.headers['sec-websocket-key'];
		if (
			claims === null ||
			typeof key !== 'string' ||
			!entries.includes('switchboard.v1') ||
			!/^\/v1\/organizations\/[^/]+\/ws\/web$/u.test(pathname)
		) {
			socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
			return;
		}
		passages.push({
			path,
			origins: incoming.headersDistinct.origin ?? [],
			subprotocols: entries.map((entry) =>
				entry.startsWith('bearer.') ? 'bearer.<token>' : entry,
			),
			bearerClaims: claims,
		});
		socket.write(
			[
				'HTTP/1.1 101 Switching Protocols',
				'Upgrade: websocket',
				'Connection: Upgrade',
				`Sec-WebSocket-Accept: ${acceptKey(key)}`,
				'Sec-WebSocket-Protocol: switchboard.v1',
				'',
				'',
			].join('\r\n'),
		);
		socket.once('close', () => props.onLinkClosed?.());
		serveLink(socket, head, claims);
	});
	await new Promise<void>((resolveListen, rejectListen): void => {
		server.once('error', rejectListen);
		server.listen(0, '127.0.0.1', resolveListen);
	});
	const address = server.address();
	if (address === null || typeof address === 'string')
		throw new Error('Stand-in central has no TCP address');
	return {
		webSocketOrigin: `ws://127.0.0.1:${String(address.port)}`,
		passages,
		calls,
		violations,
		notify,
		raise: (view): void => {
			views.set(view.requestId, view);
			notify('approvals');
		},
		expireDue: (now): void => {
			let changed = false;
			for (const [id, view] of views) {
				if (
					view.kind !== 'providerApproval' ||
					view.state.kind !== 'waiting' ||
					!view.window ||
					Date.parse(view.window.deadline) > Date.parse(now)
				)
					continue;
				views.set(id, {
					...view,
					state: {
						kind: 'ended',
						ending: { kind: 'standing', ending: { kind: 'timedOut' } },
						endedAt: now,
						delivery: { kind: 'owed' },
					},
				});
				changed = true;
			}
			if (changed) notify('approvals');
		},
		view: (requestId) => views.get(requestId),
		portalApproval: (approvalId) => portal?.approval(approvalId),
		withdrawPortalApproval: (approvalId) => portal?.withdraw(approvalId),
		async close(): Promise<void> {
			for (const socket of open) socket.destroy();
			open.clear();
			server.closeAllConnections();
			await new Promise<void>((resolveClose): void => {
				server.close((): void => resolveClose());
			});
		},
	};
}
