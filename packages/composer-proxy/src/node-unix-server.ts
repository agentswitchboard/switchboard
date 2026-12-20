import { randomBytes } from 'node:crypto';
import { chmod, link, lstat, unlink } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect } from 'node:net';
import { dirname, isAbsolute, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { ComposerProxyEnv } from './upstream-client.js';
import { COMPOSER_PROXY_INTERNAL_HOSTNAME, handleComposerProxyRequest } from './worker.js';

export async function privateComposerSocketDirectory(path: string): Promise<boolean> {
	if (!isAbsolute(path)) return false;
	const dir = await lstat(dirname(path)).catch(() => undefined);
	return (
		dir !== undefined &&
		dir.isDirectory() &&
		dir.uid === process.geteuid?.() &&
		(dir.mode & 0o777) === 0o700
	);
}

async function socketIdentity(path: string): Promise<string | undefined> {
	try {
		const stat = await lstat(path, { bigint: true });
		if (!stat.isSocket()) throw new Error('Expected Unix socket');
		return String(stat.dev) + ':' + String(stat.ino);
	} catch (error) {
		if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
		throw error;
	}
}

async function removeStaleSocket(path: string): Promise<void> {
	const previous = await socketIdentity(path);
	if (previous === undefined) return;
	await new Promise<void>((resolve, reject) => {
		const probe = connect({ path, signal: AbortSignal.timeout(1000) });
		probe.once('connect', () => {
			probe.destroy();
			reject(new Error('Socket already in use'));
		});
		probe.once('error', (error) => {
			if ('code' in error && error.code === 'ECONNREFUSED') resolve();
			else reject(error);
		});
	});
	if ((await socketIdentity(path)) === previous) await unlink(path);
}

function webBody(source: Readable): ReadableStream<Uint8Array> {
	const stream: unknown = Readable.toWeb(source);
	if (!(stream instanceof ReadableStream)) throw new TypeError('Expected a Web stream');
	return stream;
}

async function serveCompose(
	incoming: IncomingMessage,
	outgoing: ServerResponse,
	env: ComposerProxyEnv,
): Promise<void> {
	const controller = new AbortController();
	outgoing.once('close', () => {
		if (!outgoing.writableFinished) controller.abort();
	});
	const method = incoming.method ?? 'GET';
	const headers = new Headers();
	for (const name of ['content-type', 'content-length', 'accept']) {
		const value = incoming.headers[name];
		if (typeof value === 'string') headers.set(name, value);
	}
	const init: RequestInit & { duplex: 'half' } = {
		method,
		headers,
		signal: controller.signal,
		duplex: 'half',
		...(method === 'POST' ? { body: webBody(incoming) } : {}),
	};
	const target = incoming.url ?? '/';
	if (!target.startsWith('/')) {
		outgoing.writeHead(400).end();
		return;
	}
	const request = new Request('http://' + COMPOSER_PROXY_INTERNAL_HOSTNAME + target, init);
	const response = await handleComposerProxyRequest(request, env);
	outgoing.writeHead(response.status, Object.fromEntries(response.headers));
	if (response.body === null) {
		outgoing.end();
		return;
	}
	await pipeline(response.body, outgoing, { signal: controller.signal });
}

export async function startComposerUnixServer(
	socketPath: string,
	env: ComposerProxyEnv,
): Promise<{ close(): Promise<void> }> {
	if (!(await privateComposerSocketDirectory(socketPath)))
		throw new Error('Private directory required');
	await removeStaleSocket(socketPath);
	const server = createServer({ requestTimeout: 30000 }, (request, response) => {
		void serveCompose(request, response, env).catch(() => {
			if (response.headersSent) response.destroy();
			else response.writeHead(503).end();
		});
	});
	// Node unlinks the bind name on close. Publish only the private hard link.
	const bindPath = join(dirname(socketPath), '.c-' + randomBytes(6).toString('hex'));
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(bindPath, () => {
			server.off('error', reject);
			resolve();
		});
	});
	let published: string | undefined;
	async function shutdown(): Promise<void> {
		await new Promise<void>((resolve) => {
			server.close(() => resolve());
			server.closeAllConnections();
		});
		if (published !== undefined && (await socketIdentity(socketPath)) === published)
			await unlink(socketPath);
	}
	try {
		await chmod(bindPath, 0o600);
		const identity = await socketIdentity(bindPath);
		if (identity === undefined) throw new Error('Socket disappeared');
		await link(bindPath, socketPath);
		published = identity;
		await unlink(bindPath);
		let closing: Promise<void> | undefined;
		return { close: () => (closing ??= shutdown()) };
	} catch (error) {
		await shutdown();
		throw error;
	}
}
