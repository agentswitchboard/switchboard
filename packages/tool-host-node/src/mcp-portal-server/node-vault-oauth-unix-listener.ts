import { randomBytes } from 'node:crypto';
import { chmod, link, lstat, unlink } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect } from 'node:net';
import { dirname, isAbsolute, join } from 'node:path';

import { z } from 'zod';

import type { NodeVaultOAuthCallbackClient } from '#node-host/mcp-portal-server/node-vault-oauth-callback';

const callbackSchema = z.strictObject({
	code: z.string().min(1),
	state: z.string().min(1),
	sessionPersonId: z.string().min(1),
	redirectUri: z.string().min(1),
});
const requestLimit = 16 * 1024;
type CallbackPort = Pick<NodeVaultOAuthCallbackClient, 'completeCallback'>;

async function handleCallback(
	request: IncomingMessage,
	response: ServerResponse,
	client: CallbackPort,
): Promise<void> {
	response.setHeader('cache-control', 'no-store');
	response.setHeader('connection', 'close');
	function refuse(status: number): void {
		response.writeHead(status).end();
	}
	if (request.url !== '/internal/vault-oauth/callback') return refuse(404);
	if (request.method !== 'POST') {
		response.setHeader('allow', 'POST');
		return refuse(405);
	}
	// Drain the incoming message before closing so the writer can receive the 413.
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request.iterator({ destroyOnReturn: false })) {
		if (!Buffer.isBuffer(chunk)) return refuse(400);
		size += chunk.length;
		if (size <= requestLimit) chunks.push(chunk);
	}
	if (size > requestLimit) return refuse(413);
	let body: unknown;
	try {
		body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
	} catch {
		return refuse(400);
	}
	const parsed = callbackSchema.safeParse(body);
	if (!parsed.success) return refuse(400);
	const result = JSON.stringify(await client.completeCallback(parsed.data));
	response.writeHead(200, { 'content-type': 'application/json' }).end(result);
}

async function socketAt(path: string): Promise<bigint | undefined> {
	try {
		const entry = await lstat(path, { bigint: true });
		if (entry.isSocket()) return entry.ino;
		throw new Error('Vault OAuth path is not a socket');
	} catch (error) {
		if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
		throw error;
	}
}

async function removeStaleSocket(path: string): Promise<void> {
	const previous = await socketAt(path);
	if (previous === undefined) return;
	await new Promise<void>((resolve, reject) => {
		const probe = connect({ path, signal: AbortSignal.timeout(1000) });
		probe.once('connect', () => {
			probe.destroy();
			reject(new Error('Vault OAuth socket already in use'));
		});
		probe.once('error', (error) => {
			if ('code' in error && error.code === 'ECONNREFUSED') resolve();
			else reject(error);
		});
	});
	if ((await socketAt(path)) === previous) await unlink(path);
}

export async function startNodeVaultOAuthUnixListener({
	socketPath,
	callbackClient,
}: {
	readonly socketPath: string;
	readonly callbackClient: CallbackPort;
}): Promise<{ close(): Promise<void> }> {
	if (!isAbsolute(socketPath)) throw new Error('Vault OAuth requires an absolute Unix socket path');
	const parent = dirname(socketPath);
	const directory = await lstat(parent);
	if (
		!directory.isDirectory() ||
		directory.uid !== process.getuid?.() ||
		(directory.mode & 0o077) !== 0
	)
		throw new Error('Vault OAuth requires a private socket directory');
	await removeStaleSocket(socketPath);
	const server = createServer({ requestTimeout: 30000 }, (request, response) => {
		void handleCallback(request, response, callbackClient).catch(() => {
			if (!response.headersSent) response.writeHead(503).end();
			else response.destroy();
		});
	});
	// Node unlinks the bind name on close. Publish a separate link so a replacement at
	// the configured path survives shutdown, and the socket is private before publication.
	const bindPath = join(parent, '.v-' + randomBytes(6).toString('hex'));
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(bindPath, resolve);
	});
	try {
		await chmod(bindPath, 0o600);
		const bound = await lstat(bindPath, { bigint: true });
		await link(bindPath, socketPath);
		await unlink(bindPath);
		let closing: Promise<void> | undefined;
		async function closeListener(): Promise<void> {
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			});
			const current = await lstat(socketPath, { bigint: true }).catch((error: unknown) => {
				if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
				return undefined;
			});
			if (current?.isSocket() && current.dev === bound.dev && current.ino === bound.ino)
				await unlink(socketPath);
		}
		return { close: () => (closing ??= closeListener()) };
	} catch (error) {
		server.close();
		throw error;
	}
}
