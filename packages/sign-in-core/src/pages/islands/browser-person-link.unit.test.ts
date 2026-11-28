import { afterEach, expect, it, vi } from 'vitest';

import {
	mintBrowserUuidV7,
	openBrowserPersonLink,
	personLinkAddress,
} from '#sign-in-core/pages/islands/browser-person-link';
import { personLinkReconnectCloseCode } from '#sign-in-core/person-link/person-link-calls';

/** A browser WebSocket the test drives: it opens, receives and closes when told to. */
class ScriptedWebSocket extends EventTarget {
	static readonly OPEN = 1;
	static readonly opened: ScriptedWebSocket[] = [];
	readyState = 0;
	readonly sent: string[] = [];
	readonly closedWith: number[] = [];
	constructor(readonly url: string) {
		super();
		ScriptedWebSocket.opened.push(this);
	}
	send(text: string): void {
		this.sent.push(text);
	}
	close(code: number): void {
		this.closedWith.push(code);
	}
	open(): void {
		this.readyState = ScriptedWebSocket.OPEN;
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

afterEach(() => {
	ScriptedWebSocket.opened.length = 0;
	vi.unstubAllGlobals();
});

function lastSocket(): ScriptedWebSocket {
	const socket = ScriptedWebSocket.opened.at(-1);
	if (socket === undefined) throw new Error('No socket was constructed');
	return socket;
}

it.each([
	{ pageOrigin: 'https://sign-in.example.invalid', scheme: 'wss:' },
	{ pageOrigin: 'http://127.0.0.1:8787', scheme: 'ws:' },
])('addresses the person link on the page origin over $scheme', ({ pageOrigin, scheme }) => {
	// Arrange
	const organizationId = '019a3dce-2000-7000-8000-0000000000a1';

	// Act
	const address = new URL(personLinkAddress({ pageOrigin, organizationId }));

	// Assert
	expect(address.protocol).toBe(scheme);
	expect(address.host).toBe(new URL(pageOrigin).host);
	expect(address.pathname).toBe(`/api/fleet/person-link/${organizationId}`);
});

it('queues text frames in order, then delivers the close code to every later read', async () => {
	// Arrange
	vi.stubGlobal('WebSocket', ScriptedWebSocket);
	const opening = openBrowserPersonLink('wss://sign-in.example.invalid/api/fleet/person-link/x');
	lastSocket().open();
	const connection = await opening;
	if (connection.kind !== 'open') throw new Error('The link did not open');
	const socket = lastSocket();

	// Act
	connection.socket.send('call');
	socket.receive('first');
	socket.receive(new ArrayBuffer(1));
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

it('reports a refused or unreachable upgrade as not opened', async () => {
	// Arrange
	vi.stubGlobal('WebSocket', ScriptedWebSocket);
	const opening = openBrowserPersonLink('wss://sign-in.example.invalid/api/fleet/person-link/x');

	// Act
	lastSocket().closeFromCentral(1006);

	// Assert
	expect(await opening).toEqual({ kind: 'not-opened' });
});

it('closes its own end normally', async () => {
	// Arrange
	vi.stubGlobal('WebSocket', ScriptedWebSocket);
	const opening = openBrowserPersonLink('wss://sign-in.example.invalid/api/fleet/person-link/x');
	lastSocket().open();
	const connection = await opening;
	if (connection.kind !== 'open') throw new Error('The link did not open');

	// Act
	connection.close();

	// Assert
	expect(lastSocket().closedWith).toEqual([1000]);
});

it('mints version 7, variant 1 identifiers', () => {
	// Act
	const minted = mintBrowserUuidV7();

	// Assert
	expect(minted).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
});
