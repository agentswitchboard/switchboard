import { runInNewContext } from 'node:vm';

import { afterEach, expect, it, vi } from 'vitest';

import {
	mintBrowserUuidV7,
	openBrowserPersonLink,
	type BrowserPersonLinkPorts,
} from '#sign-in-core/pages/islands/browser-person-link';
import { createOrganizationAdminLink } from '#sign-in-core/pages/islands/organization-admin-calls';
import { personLinkReconnectCloseCode } from '#sign-in-core/person-link/person-link-calls';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import { personLinkPrebootScript } from '../page-document';
import type { PrebootPersonLink } from './browser-person-link';

const organizationId = '019a3dce-2000-7000-8000-0000000000a1';
const centralUrl = `ws://127.0.0.1:9/v1/organizations/${organizationId}/ws/web`;

/** A browser WebSocket the test drives: it opens, receives and closes when told to. */
class ScriptedWebSocket extends EventTarget {
	static readonly constructed: ScriptedWebSocket[] = [];
	readyState = 0;
	readonly sent: string[] = [];
	readonly firstSend = Promise.withResolvers<void>();
	readonly closedWith: number[] = [];
	constructor(
		readonly url: string,
		readonly protocols: string[],
	) {
		super();
		ScriptedWebSocket.constructed.push(this);
	}
	send(text: string): void {
		this.sent.push(text);
		this.firstSend.resolve();
	}
	close(code: number): void {
		this.closedWith.push(code);
	}
	open(): void {
		this.readyState = 1;
		this.dispatchEvent(new Event('open'));
	}
	receive(data: unknown): void {
		this.dispatchEvent(new MessageEvent('message', { data }));
	}
	closeFromCentral(code: number): void {
		this.readyState = 3;
		this.dispatchEvent(new CloseEvent('close', { code }));
	}
}

interface RecordedMint {
	readonly input: string;
	readonly init: RequestInit;
}

/** Sign-in's mint, scripted: each call takes the next answer, and every request is recorded. */
function scriptedPorts(answers: readonly Response[]): {
	readonly ports: BrowserPersonLinkPorts;
	readonly mints: RecordedMint[];
} {
	const mints: RecordedMint[] = [];
	const queue = [...answers];
	return {
		mints,
		ports: {
			fetch: async (input, init): Promise<Response> => {
				mints.push({ input, init });
				const answer = queue.shift();
				if (answer === undefined) throw new Error('An unscripted mint was sent');
				return answer;
			},
			WebSocket: ScriptedWebSocket,
		},
	};
}

function minted(token: string): Response {
	return Response.json({ token, url: centralUrl });
}

/** Lets the link's awaited mint settle and its socket be constructed. */
async function socketNumber(index: number): Promise<ScriptedWebSocket> {
	for (let turn = 0; turn < 50; turn += 1) {
		const socket = ScriptedWebSocket.constructed[index];
		if (socket !== undefined) return socket;
		await new Promise<void>((resolve): void => {
			setImmediate(resolve);
		});
	}
	throw new Error(`Socket ${String(index)} was never constructed`);
}

afterEach(() => {
	vi.useRealTimers();
	ScriptedWebSocket.constructed.length = 0;
});

it('closes silent dials and gives up after one recovery mint', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	const { ports, mints } = scriptedPorts([minted('first'), minted('retry')]);
	const opening = openBrowserPersonLink({ organizationId, ports: { ...ports, openTimeoutMs: 25 } });
	const first = await socketNumber(0);
	vi.advanceTimersByTime(24);
	expect(first.closedWith).toEqual([]);
	vi.advanceTimersByTime(1);
	expect(first.closedWith).toEqual([1000]);
	const retry = await socketNumber(1);
	vi.advanceTimersByTime(25);
	expect(retry.closedWith).toEqual([1000]);
	expect(await opening).toEqual({ kind: 'not-opened' });
	expect(mints.map((mint) => mint.init.body)).toEqual(['{}', '{"previousAttempt":"not-opened"}']);
	expect(vi.getTimerCount()).toBe(0);
});

it('keeps the single reader idle beyond a call deadline', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	const { ports } = scriptedPorts([minted('first')]);
	const opening = openBrowserPersonLink({ organizationId, ports });
	const socket = await socketNumber(0);
	socket.open();
	const connection = await opening;
	if (connection.kind !== 'open') throw new Error('Missing socket');
	const waiting = connection.socket.next();
	vi.advanceTimersByTime(45_000);
	expect(socket.closedWith).toEqual([]);
	socket.receive('ping');
	expect(await waiting).toEqual({ kind: 'text', text: 'ping' });
	connection.close();
});

const subscription = JSON.stringify({
	kind: 'subscribeChanges',
	topics: ['approvals', 'machines', 'boards', 'inbox', 'workspaces'],
});
const acknowledged = JSON.stringify({
	kind: 'changesSubscribed',
	topics: ['approvals', 'machines', 'boards', 'inbox', 'workspaces'],
});
const waitingRequest = { call: 'listPersonApprovals', body: { filter: 'waiting' } } as const;
function answerFrame(correlationId: string, next: string | null = null): string {
	return JSON.stringify({
		kind: 'centralCallReply',
		correlationId,
		result: {
			kind: 'answered',
			reply: {
				call: waitingRequest.call,
				envelope: { target: organizationId, body: { kind: 'page', items: [], next } },
			},
		},
	});
}
async function sentCalls(socket: ScriptedWebSocket, count: number): Promise<void> {
	await vi.dynamicImportSettled();
	expect(socket.sent).toHaveLength(count + 1);
}
const ids = [
	'019a3dce-2000-7000-8000-0000000000a2',
	'019a3dce-2000-7000-8000-0000000000a3',
	'019a3dce-2000-7000-8000-0000000000a4',
] as const;
async function parallelLink(onPong?: () => void): Promise<{
	link: ReturnType<typeof createOrganizationAdminLink>;
	socket: ScriptedWebSocket;
	first: ReturnType<ReturnType<typeof createOrganizationAdminLink>['sendOnce']>;
}> {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	const { ports } = scriptedPorts([minted('first')]);
	let index = 0;
	const link = createOrganizationAdminLink({
		...(onPong ? { onPong } : {}),
		organizationId: organizationIdSchema.parse(organizationId),
		ports: {
			nextId: () => ids[index++] ?? ids[0],
			openPersonLink: () => openBrowserPersonLink({ organizationId, ports }),
		},
	});
	const first = link.sendOnce(waitingRequest);
	const socket = await socketNumber(0);
	socket.open();
	await socket.firstSend.promise;
	expect(socket.sent).toEqual([subscription]);
	socket.receive(acknowledged);
	await sentCalls(socket, 1);
	return { link, socket, first };
}

it('accepts a server ping and a correlated reply as separate signs of life', async () => {
	const alive = vi.fn<() => void>();
	const { link, socket, first } = await parallelLink(alive);
	link.ping();
	socket.receive('ping');
	await vi.advanceTimersByTimeAsync(5001);
	expect(socket.sent.slice(-2)).toEqual(['ping', 'pong']);
	expect(alive).toHaveBeenCalledTimes(1);
	link.ping();
	socket.receive(answerFrame(ids[0]));
	expect(await first).toMatchObject({ kind: 'answered' });
	await vi.advanceTimersByTimeAsync(5001);
	expect(alive).toHaveBeenCalledTimes(2);
	expect(socket.closedWith).toEqual([]);
	link.close();
});

it('matches three different list cursors to their callers when all replies arrive in reverse', async () => {
	const { link, socket, first } = await parallelLink();
	const second = link.sendOnce(waitingRequest);
	const third = link.sendOnce(waitingRequest);
	await sentCalls(socket, 3);
	const cursors = [ids[1], ids[2], ids[0]] as const;
	socket.receive(answerFrame(ids[2], cursors[2]));
	socket.receive(answerFrame(ids[1], cursors[1]));
	socket.receive(answerFrame(ids[0], cursors[0]));
	expect(await Promise.all([first, second, third])).toEqual(
		cursors.map((next) => ({ kind: 'answered', answer: { kind: 'page', items: [], next } })),
	);
	link.close();
});

it('keeps the independent history read when waiting permission is refused', async () => {
	const { link, socket, first } = await parallelLink();
	const history = link.sendOnce({ call: 'listPersonApprovals', body: { filter: 'all' } });
	await sentCalls(socket, 2);
	const newer = link.sendOnce(waitingRequest);
	await sentCalls(socket, 3);
	socket.receive(
		JSON.stringify({
			kind: 'centralCallReply',
			correlationId: ids[2],
			result: { kind: 'refused', reason: { kind: 'notPermitted' } },
		}),
	);
	expect(await newer).toEqual({ kind: 'link-refused', reason: { kind: 'notPermitted' } });
	socket.receive(answerFrame(ids[0]));
	socket.receive(answerFrame(ids[1], ids[2]));
	expect(await first).toEqual({ kind: 'unavailable' });
	expect(await history).toEqual({
		kind: 'answered',
		answer: { kind: 'page', items: [], next: ids[2] },
	});
	link.close();
});
it('discards an older waiting list answer after a newer notPermitted refusal', async () => {
	const { link, socket, first } = await parallelLink();
	const newer = link.sendOnce(waitingRequest);
	await sentCalls(socket, 2);
	socket.receive(
		JSON.stringify({
			kind: 'centralCallReply',
			correlationId: ids[1],
			result: { kind: 'refused', reason: { kind: 'notPermitted' } },
		}),
	);
	expect(await newer).toEqual({ kind: 'link-refused', reason: { kind: 'notPermitted' } });
	socket.receive(answerFrame(ids[0], ids[2]));
	expect(await first).toEqual({ kind: 'unavailable' });
	const retry = link.sendOnce(waitingRequest);
	await sentCalls(socket, 3);
	socket.receive(answerFrame(ids[2]));
	expect(await retry).toEqual({
		kind: 'answered',
		answer: { kind: 'page', items: [], next: null },
	});
	link.close();
});

it('correlates simultaneous reads in reverse order and fails both remaining reads on drop', async () => {
	const { link, socket, first } = await parallelLink();
	const second = link.sendOnce(waitingRequest);
	await sentCalls(socket, 2);
	socket.receive(answerFrame(ids[1]));
	expect(await second).toMatchObject({ kind: 'answered', answer: { items: [] } });
	const third = link.sendOnce(waitingRequest);
	await sentCalls(socket, 3);
	socket.closeFromCentral(4104);
	expect(await Promise.all([first, third])).toEqual([
		{ kind: 'unavailable' },
		{ kind: 'unavailable' },
	]);
	expect(vi.getTimerCount()).toBe(0);
	link.close();
});
it('times out only one call and ignores its late answer while its sibling survives pong', async () => {
	const { link, socket, first } = await parallelLink();
	vi.advanceTimersByTime(6000);
	const second = link.sendOnce(waitingRequest);
	await sentCalls(socket, 2);
	vi.advanceTimersByTime(9000);
	expect(await first).toEqual({ kind: 'unavailable' });
	expect(socket.sent.at(-1)).toBe('ping');
	socket.receive('pong');
	socket.receive(answerFrame(ids[0]));
	await vi.advanceTimersByTimeAsync(5000);
	socket.receive(answerFrame(ids[1]));
	expect(await second).toMatchObject({ kind: 'answered' });
	expect(socket.closedWith).toEqual([]);
	link.close();
});

it('retires a timed-out connection even if close throws, then sends the next call on a fresh link', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	const { ports, mints } = scriptedPorts([minted('first'), minted('replacement')]);
	const correlationId = '019a3dce-2000-7000-8000-0000000000a2';
	const link = createOrganizationAdminLink({
		organizationId: organizationIdSchema.parse(organizationId),
		ports: {
			nextId: () => correlationId,
			openPersonLink: () => openBrowserPersonLink({ organizationId, ports }),
		},
	});
	const request = { call: 'listPersonApprovals', body: { filter: 'waiting' } } as const;
	const first = link.sendOnce(request);
	const stalled = await socketNumber(0);
	stalled.open();
	await stalled.firstSend.promise;
	stalled.receive(acknowledged);
	await sentCalls(stalled, 1);
	const close = vi.spyOn(stalled, 'close').mockImplementation(() => {
		throw new Error('Socket already closed');
	});
	vi.advanceTimersByTime(15_000);
	expect(stalled.sent.at(-1)).toBe('ping');
	vi.advanceTimersByTime(5000);
	expect(close).toHaveBeenCalledExactlyOnceWith(1000);
	expect(await first).toEqual({ kind: 'unavailable' });
	expect(mints).toHaveLength(1);
	const second = link.sendOnce(request);
	const fresh = await socketNumber(1);
	fresh.open();
	await fresh.firstSend.promise;
	fresh.receive(acknowledged);
	await sentCalls(fresh, 1);
	const answer = { kind: 'page', items: [], next: null };
	fresh.receive(
		JSON.stringify({
			kind: 'centralCallReply',
			correlationId,
			result: {
				kind: 'answered',
				reply: { call: 'listPersonApprovals', envelope: { target: organizationId, body: answer } },
			},
		}),
	);
	expect(await second).toEqual({ kind: 'answered', answer });
	expect(vi.getTimerCount()).toBe(0);
	link.close();
});

it('mints at the same-origin web route, then dials central with exactly the two subprotocols', async () => {
	// Arrange
	const { ports, mints } = scriptedPorts([minted('header.claims.signature')]);

	// Act
	const opening = openBrowserPersonLink({ organizationId, ports });
	const socket = await socketNumber(0);
	socket.open();
	const connection = await opening;

	// Assert
	expect(connection.kind).toBe('open');
	expect(mints).toEqual([
		{
			input: `/api/fleet/organizations/${organizationId}/ws/web-token`,
			init: {
				method: 'POST',
				credentials: 'same-origin',
				headers: { 'content-type': 'application/json' },
				body: '{}',
			},
		},
	]);
	expect(socket.url).toBe(centralUrl);
	expect(new URL(socket.url).search).toBe('');
	expect(socket.protocols).toEqual(['switchboard.v1', 'bearer.header.claims.signature']);
});

it('queues text frames in order, then delivers the close code to every later read', async () => {
	// Arrange
	const { ports } = scriptedPorts([minted('t')]);
	const opening = openBrowserPersonLink({ organizationId, ports });
	const socket = await socketNumber(0);
	socket.open();
	const connection = await opening;
	if (connection.kind !== 'open') throw new Error('The link did not open');

	// Act
	connection.socket.send('call');
	socket.receive('first');

	socket.receive('second');
	const waiting = connection.socket.next();
	const reads = [await waiting, await connection.socket.next()];
	const pending = connection.socket.next();
	socket.closeFromCentral(personLinkReconnectCloseCode);
	reads.push(await pending, await connection.socket.next());

	// Assert
	expect(socket.sent).toEqual(['call']);
	expect(reads).toEqual([
		{ kind: 'text', text: 'first' },
		{ kind: 'text', text: 'second' },
		{ kind: 'closed', code: personLinkReconnectCloseCode },
		{ kind: 'closed', code: personLinkReconnectCloseCode },
	]);
	expect(connection.isOpen()).toBe(false);
});

it('dials with the pre-boot response without posting another mint', async () => {
	// Arrange
	const { ports, mints } = scriptedPorts([]);
	const { attempt } = startPreboot(minted('preboot'));
	const consumePreboot = vi.fn(() => attempt);

	// Act
	const opening = openBrowserPersonLink({
		organizationId,
		ports: { ...ports, consumePreboot },
	});
	const socket = await socketNumber(0);
	socket.open();

	// Assert
	expect((await opening).kind).toBe('open');
	expect(consumePreboot.mock.calls).toEqual([[organizationId]]);
	expect(mints).toEqual([]);
	expect(socket.protocols).toEqual(['switchboard.v1', 'bearer.preboot']);
});

it('posts a recovery mint after the pre-boot token fails to open a socket', async () => {
	// Arrange
	const { ports, mints } = scriptedPorts([minted('retry')]);
	const { attempt } = startPreboot(minted('preboot'));
	const consumePreboot = vi.fn(() => attempt);

	// Act
	const opening = openBrowserPersonLink({
		organizationId,
		ports: { ...ports, consumePreboot },
	});
	(await socketNumber(0)).closeFromCentral(1006);
	const retried = await socketNumber(1);
	retried.open();

	// Assert
	expect((await opening).kind).toBe('open');
	expect(consumePreboot.mock.calls).toEqual([[organizationId]]);
	expect(mints.map((mint) => mint.init.body)).toEqual(['{"previousAttempt":"not-opened"}']);
	expect(retried.protocols).toEqual(['switchboard.v1', 'bearer.retry']);
});

it.each([
	{ name: 'an extra expiresAt', body: { token: 't', url: centralUrl, expiresAt: 1 } },
	{ name: 'an extra protocol', body: { token: 't', url: centralUrl, protocol: 'switchboard.v1' } },
	{ name: 'no url', body: { token: 't' } },
	{ name: 'an empty token', body: { token: '', url: centralUrl } },
])('refuses a mint answer with $name and dials nothing', async ({ body }) => {
	// Arrange
	const { ports, mints } = scriptedPorts([Response.json(body)]);

	// Act
	const connection = await openBrowserPersonLink({ organizationId, ports });

	// Assert
	expect(connection).toEqual({ kind: 'not-opened' });
	expect(mints).toHaveLength(1);
	expect(ScriptedWebSocket.constructed).toHaveLength(0);
});

it.each([401, 303])('ends admission at mint %i without a recovery or dial', async (status) => {
	const { ports, mints } = scriptedPorts([new Response(null, { status })]);
	expect(await openBrowserPersonLink({ organizationId, ports })).toEqual({ kind: 'signed-out' });
	expect(mints).toHaveLength(1);
	expect(ScriptedWebSocket.constructed).toHaveLength(0);
});
it.each([403, 429, 503])(
	'a mint refused %i is not opened, with no dial and no second mint',
	async (status) => {
		// Arrange
		const { ports, mints } = scriptedPorts([Response.json({ error: 'refused' }, { status })]);

		// Act
		const connection = await openBrowserPersonLink({ organizationId, ports });

		// Assert
		expect(connection).toEqual({ kind: 'not-opened' });
		expect(mints).toHaveLength(1);
		expect(ScriptedWebSocket.constructed).toHaveLength(0);
	},
);

it('after a link that does not open, mints once more saying so and dials that token', async () => {
	// Arrange
	const { ports, mints } = scriptedPorts([minted('first-token'), minted('second-token')]);

	// Act
	const opening = openBrowserPersonLink({ organizationId, ports });
	(await socketNumber(0)).closeFromCentral(1006);
	const retried = await socketNumber(1);
	retried.open();
	const connection = await opening;

	// Assert
	expect(connection.kind).toBe('open');
	expect(mints.map((mint) => mint.init.body)).toEqual(['{}', '{"previousAttempt":"not-opened"}']);
	expect(retried.protocols).toEqual(['switchboard.v1', 'bearer.second-token']);
});

it('retries only once: a second link that does not open is not opened', async () => {
	// Arrange
	const { ports, mints } = scriptedPorts([minted('first-token'), minted('second-token')]);

	// Act
	const opening = openBrowserPersonLink({ organizationId, ports });
	(await socketNumber(0)).closeFromCentral(1006);
	(await socketNumber(1)).closeFromCentral(1006);
	const connection = await opening;

	// Assert
	expect(connection).toEqual({ kind: 'not-opened' });
	expect(mints).toHaveLength(2);
	expect(ScriptedWebSocket.constructed).toHaveLength(2);
});

it('closes its own end normally', async () => {
	// Arrange
	const { ports } = scriptedPorts([minted('t')]);
	const opening = openBrowserPersonLink({ organizationId, ports });
	const socket = await socketNumber(0);
	socket.open();
	const connection = await opening;
	if (connection.kind !== 'open') throw new Error('The link did not open');

	// Act
	connection.close();

	// Assert
	expect(socket.closedWith).toEqual([1000]);
});

it('mints version 7, variant 1 identifiers', () => {
	// Act
	const identifier = mintBrowserUuidV7();

	// Assert
	expect(identifier).toMatch(
		/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
	);
});

const centralWebPath = `/v1/organizations/${organizationId}/ws/web`;
it.each([
	{ name: 'cleartext ws on a public host', url: `ws://central.example.invalid${centralWebPath}` },
	{ name: 'an https URL', url: `https://central.example.invalid${centralWebPath}` },
	{
		name: "another organization's path",
		url: 'wss://central.example.invalid/v1/organizations/019a3dce-2000-7000-8000-0000000000ff/ws/web',
	},
	{
		name: 'the CLI surface',
		url: `wss://central.example.invalid${centralWebPath.slice(0, -3)}cli`,
	},
	{ name: 'an extra path segment', url: `wss://central.example.invalid${centralWebPath}/more` },
	{ name: 'an extra query', url: `wss://central.example.invalid${centralWebPath}?token=leak` },
	{ name: 'an empty query', url: `wss://central.example.invalid${centralWebPath}?` },
	{ name: 'a fragment', url: `wss://central.example.invalid${centralWebPath}#x` },
	{ name: 'credentials', url: `wss://user:pass@central.example.invalid${centralWebPath}` },
])('a mint answering $name is not dialled, and no recovery mint is sent', async ({ url }) => {
	// Arrange
	const { ports, mints } = scriptedPorts([Response.json({ token: 't', url })]);

	// Act
	const connection = await openBrowserPersonLink({ organizationId, ports });

	// Assert
	expect(connection).toEqual({ kind: 'not-opened' });
	expect(mints).toHaveLength(1);
	expect(ScriptedWebSocket.constructed).toHaveLength(0);
});

it('dials a wss central at exactly its web route', async () => {
	// Arrange
	const url = `wss://central.example.invalid${centralWebPath}`;
	const { ports } = scriptedPorts([Response.json({ token: 't', url })]);

	// Act
	const opening = openBrowserPersonLink({ organizationId, ports });
	const socket = await socketNumber(0);
	socket.open();
	const connection = await opening;

	// Assert
	expect(connection.kind).toBe('open');
	expect(socket.url).toBe(url);
});

it('a socket central closes 4104 in the same turn it opens still delivers the close to every read', async () => {
	// Arrange
	const { ports } = scriptedPorts([minted('t')]);
	const opening = openBrowserPersonLink({ organizationId, ports });
	const socket = await socketNumber(0);

	// Act: open and close dispatch back to back, before the link's awaited open resumes.
	socket.open();
	socket.closeFromCentral(personLinkReconnectCloseCode);
	const connection = await opening;
	if (connection.kind !== 'open') throw new Error('The link did not open');
	const reads = [await connection.socket.next(), await connection.socket.next()];

	// Assert
	expect(reads).toEqual([
		{ kind: 'closed', code: personLinkReconnectCloseCode },
		{ kind: 'closed', code: personLinkReconnectCloseCode },
	]);
	expect(connection.isOpen()).toBe(false);
});

function startPreboot(response: Response | Promise<Response>): {
	readonly page: EventTarget & { __switchboardPrebootPersonLink?: PrebootPersonLink };
	readonly mark: ReturnType<typeof vi.fn>;
	readonly attempt: PrebootPersonLink;
	readonly expire: () => void;
	readonly adopt: () => ReturnType<typeof openBrowserPersonLink>;
	readonly mints: RecordedMint[];
} {
	const page: EventTarget & { __switchboardPrebootPersonLink?: PrebootPersonLink } =
		new EventTarget();
	const mark = vi.fn();
	let expire: (() => void) | undefined;
	const script = personLinkPrebootScript(organizationId, new URL(centralUrl).origin);
	runInNewContext(script.slice('<script>'.length, -'</script>'.length), {
		window: page,
		fetch: async () => response,
		performance: { mark },
		WebSocket: ScriptedWebSocket,
		URL,
		setTimeout: (callback: () => void, delay: number): number => {
			expect(delay).toBe(15_000);
			expire = callback;
			return 1;
		},
		clearTimeout: (): void => {
			expire = undefined;
		},
	});
	const attempt = page['__switchboardPrebootPersonLink'];
	if (!attempt) throw new Error('No preboot handoff');
	const { ports, mints } = scriptedPorts([minted('recovered')]);
	const consumePreboot = (): PrebootPersonLink | undefined => {
		const handoff = page['__switchboardPrebootPersonLink'];
		delete page['__switchboardPrebootPersonLink'];
		return handoff;
	};
	const adopt = (): ReturnType<typeof openBrowserPersonLink> =>
		openBrowserPersonLink({ organizationId, ports: { ...ports, consumePreboot } });
	return { page, mark, attempt, adopt, mints, expire: () => expire?.() };
}

it.each([true, false])('adopts a preboot socket exactly once (early open %s)', async (early) => {
	const { adopt, mints, mark } = startPreboot(minted('boot'));
	const socket = await socketNumber(0);
	if (early) {
		socket.open();
		socket.receive('buffered');
	}
	const result = adopt();
	if (!early) socket.open();
	const connection = await result;
	if (connection.kind !== 'open') throw new Error('Missing connection');
	if (early) expect(await connection.socket.next()).toEqual({ kind: 'text', text: 'buffered' });
	socket.closeFromCentral(4104);
	expect(await connection.socket.next()).toEqual({ kind: 'closed', code: 4104 });
	expect(socket.protocols).toEqual(['switchboard.v1', 'bearer.boot']);
	expect(mark.mock.calls.flat()).toEqual([
		'sb:preboot-token-start',
		'sb:preboot-token-end',
		'sb:ws-dial-start',
		'sb:ws-open',
	]);
	expect(ScriptedWebSocket.constructed).toHaveLength(1);
	expect(mints).toEqual([]);
});
it('recovers once when the preboot deadline expires after adoption but before mint resolves', async () => {
	const token = Promise.withResolvers<Response>();
	const { adopt, expire, mints, attempt, page } = startPreboot(token.promise);
	const opening = adopt();
	expect(page['__switchboardPrebootPersonLink']).toBeUndefined();
	expire();
	token.resolve(minted('expired'));

	expect(await attempt.socketAttemptPromise).toBeNull();
	const replacement = await socketNumber(0);
	expect(replacement.protocols).toEqual(['switchboard.v1', 'bearer.recovered']);
	replacement.open();
	const connection = await opening;
	expect(connection.kind).toBe('open');
	expect(mints.map((mint) => mint.init.body)).toEqual(['{"previousAttempt":"not-opened"}']);
	expect(ScriptedWebSocket.constructed).toHaveLength(1);
	if (connection.kind === 'open') connection.close();
});

it('recovers a closed early dial with one replacement mint', async () => {
	const { adopt, mints } = startPreboot(minted('boot'));
	const first = await socketNumber(0);
	first.open();
	first.closeFromCentral(4104);
	const result = adopt();
	(await socketNumber(1)).open();
	expect((await result).kind).toBe('open');
	expect(mints.map((item) => item.init.body)).toEqual(['{"previousAttempt":"not-opened"}']);
});
it.each([401, 303])('ends admission for preboot %i', async (status) => {
	const { adopt, mints } = startPreboot(new Response(null, { status }));
	expect(await adopt()).toEqual({ kind: 'signed-out' });
	expect(mints).toEqual([]);
	expect(ScriptedWebSocket.constructed).toEqual([]);
});
it.each([
	centralUrl + '?',
	centralUrl + '#',
	centralUrl.replace('127.0.0.1', 'localhost'),
	centralUrl.replace('/web', '/cli'),
])('refuses preboot URL %s before dialing', async (url) => {
	const { adopt, mints } = startPreboot(Response.json({ token: 'boot', url }));
	expect(await adopt()).toEqual({ kind: 'not-opened' });
	expect(mints).toEqual([]);
	expect(ScriptedWebSocket.constructed).toEqual([]);
});
it.each(['pagehide', 'timeout'])('retires an unclaimed socket on %s', async (reason) => {
	const { page, expire } = startPreboot(minted('boot'));
	const socket = await socketNumber(0);
	if (reason === 'pagehide') page.dispatchEvent(new Event('pagehide'));
	else expire();
	expect(socket.closedWith).toEqual([1000]);
	expect(page['__switchboardPrebootPersonLink']).toBeUndefined();
});

it('aborts a mismatched organization before making a fresh request', async () => {
	const { attempt } = startPreboot(minted('boot'));
	const early = await socketNumber(0);
	const { ports, mints } = scriptedPorts([minted('fresh')]);
	const result = openBrowserPersonLink({
		organizationId,
		ports: { ...ports, consumePreboot: () => ({ ...attempt, organizationId: 'other' }) },
	});
	(await socketNumber(1)).open();
	expect((await result).kind).toBe('open');
	expect(early.closedWith).toEqual([1000]);
	expect(mints).toHaveLength(1);
});

it.each([
	new ArrayBuffer(1),
	'bad JSON',
	JSON.stringify({ kind: 'centralChanged', topics: ['machines'], machineId: 'invalid' }),
	acknowledged,
	answerFrame(ids[0], 'invalid-cursor'),
	answerFrame(ids[2]),
])('drops a malformed or uncorrelated frame', async (frame) => {
	const alive = vi.fn<() => void>();
	const { link, socket, first } = await parallelLink(alive);
	link.ping();
	socket.receive(frame);
	expect(await first).toEqual({ kind: 'unavailable' });
	expect(alive).not.toHaveBeenCalled();
	expect(socket.closedWith).toEqual([1000]);
	link.close();
});

it('routes preboot notices in arrival order before releasing the first read', async () => {
	const { adopt } = startPreboot(minted('early'));
	const socket = await socketNumber(0);
	socket.open();
	socket.receive(JSON.stringify({ kind: 'centralChanged', topics: ['machines'] }));
	socket.receive(JSON.stringify({ kind: 'centralChanged', topics: ['approvals'] }));
	const seen: string[] = [];
	const link = createOrganizationAdminLink({
		organizationId: organizationIdSchema.parse(organizationId),
		ports: { nextId: () => ids[0], openPersonLink: adopt },
		onCentralChanged: (topics) => seen.push(...topics),
	});
	const call = link.sendOnce(waitingRequest);
	await socket.firstSend.promise;
	await sentCalls(socket, 0);
	expect(seen).toEqual(['machines', 'approvals']);
	socket.receive(acknowledged);
	await sentCalls(socket, 1);
	socket.receive(answerFrame(ids[0]));
	expect(await call).toMatchObject({ kind: 'answered' });
	link.close();
});
it('drains both old reads once, then moves a queued read to the renewed link', async () => {
	const { ports } = scriptedPorts([minted('old'), minted('renewed')]);
	let index = 0;
	const link = createOrganizationAdminLink({
		organizationId: organizationIdSchema.parse(organizationId),
		ports: {
			nextId: () => ids[index++] ?? ids[0],
			openPersonLink: () => openBrowserPersonLink({ organizationId, ports }),
		},
	});
	const first = link.sendOnce(waitingRequest),
		second = link.sendOnce(waitingRequest);
	const old = await socketNumber(0);
	old.open();
	await old.firstSend.promise;
	old.receive(acknowledged);
	await sentCalls(old, 2);
	const renewal = link.renewLinkForGeneration(1);
	const repeated = link.renewLinkForGeneration(1);
	const third = link.sendOnce(waitingRequest);
	old.receive(answerFrame(ids[1]));
	expect(await second).toMatchObject({ kind: 'answered' });
	expect(old.closedWith).toEqual([]);
	old.receive(answerFrame(ids[0]));
	expect(await first).toMatchObject({ kind: 'answered' });
	await Promise.all([renewal, repeated]);
	expect(old.closedWith).toEqual([1000]);
	const fresh = await socketNumber(1);
	fresh.open();
	await fresh.firstSend.promise;
	fresh.receive(acknowledged);
	await sentCalls(fresh, 1);
	fresh.receive(answerFrame(ids[2]));
	expect(await third).toMatchObject({ kind: 'answered' });
	expect(link.connectionGeneration()).toBe(2);
	link.close();
});

it('discards an older session list reply after a newer read was refused for step-up', async () => {
	const { ports } = scriptedPorts([minted('test')]);
	let index = 0;
	const link = createOrganizationAdminLink({
		organizationId: organizationIdSchema.parse(organizationId),
		ports: {
			nextId: () => ids[index++] ?? ids[0],
			openPersonLink: () => openBrowserPersonLink({ organizationId, ports }),
		},
	});
	const request = {
		call: 'personSessionApproval',
		body: {
			operation: 'listMyMachineSessionApprovals',
			workspaceId: null,
			kind: null,
			after: null,
			limit: 50,
		},
	} as const;
	const first = link.sendOnce(request);
	const socket = await socketNumber(0);
	socket.open();
	await socket.firstSend.promise;
	socket.receive(acknowledged);
	await sentCalls(socket, 1);
	const second = link.sendOnce(request);
	await sentCalls(socket, 2);
	function reply(correlationId: string, body: unknown): void {
		socket.receive(
			JSON.stringify({
				kind: 'centralCallReply',
				correlationId,
				result: {
					kind: 'answered',
					reply: { call: request.call, envelope: { target: organizationId, body } },
				},
			}),
		);
	}
	const refused = {
		result: 'refused',
		reason: { kind: 'secondFactorRequired', withinSeconds: 300 },
	};
	reply(ids[1], refused);
	expect(await second).toEqual({ kind: 'answered', answer: refused });
	reply(ids[0], { result: 'page', approvals: [], next: null });
	expect(await first).toEqual({ kind: 'unavailable' });
	link.close();
});
