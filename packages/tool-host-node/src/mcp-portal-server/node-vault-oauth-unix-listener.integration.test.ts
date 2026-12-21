import {
	chmod,
	link,
	lstat,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	unlink,
	writeFile,
} from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { startNodeVaultOAuthUnixListener } from '#node-host/mcp-portal-server/index';

let root: string;
let socketPath: string;
let listener: Awaited<ReturnType<typeof startNodeVaultOAuthUnixListener>> | undefined;
const path = '/internal/vault-oauth/callback';
const callback = {
	code: 'code',
	state: 'state',
	sessionPersonId: 'person',
	redirectUri: 'https://auth.example.invalid/callback',
};
const calls: unknown[] = [];
const callbackClient = {
	completeCallback: async (input: unknown) => {
		calls.push(input);
		return { ok: true, outcome: 'promoted' };
	},
};
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'vault-'));
	await chmod(root, 0o700);
	socketPath = join(root, 'vault.sock');
	calls.length = 0;
});
afterEach(async () => {
	await listener?.close();
	listener = undefined;
	await rm(root, { recursive: true, force: true });
});

function send(
	method: string,
	url: string,
	body: string,
	chunked = false,
): Promise<{
	status: number;
	allow?: string | undefined;
	cache?: string | undefined;
	body: string;
}> {
	return new Promise((resolve, reject) => {
		const outgoing = request(
			{ socketPath, method, path: url, agent: false, signal: AbortSignal.timeout(5000) },
			(response) => {
				const chunks: Buffer[] = [];
				response.on('data', (chunk: Buffer) => chunks.push(chunk));
				response.once('error', reject);
				response.once('end', () =>
					resolve({
						status: response.statusCode ?? 0,
						allow: response.headers.allow,
						cache: response.headers['cache-control'],
						body: Buffer.concat(chunks).toString(),
					}),
				);
			},
		);
		outgoing.once('error', reject);
		if (chunked) outgoing.write(body);
		outgoing.end(chunked ? undefined : body);
	});
}

it('publishes a private socket, replaces a stale socket and cleans up on close', async () => {
	const stale = createServer();
	const previous = join(root, 'previous');
	await new Promise<void>((resolve, reject) => {
		stale.once('error', reject);
		stale.listen(previous, resolve);
	});
	await link(previous, socketPath);
	await new Promise<void>((resolve) => stale.close(() => resolve()));
	listener = await startNodeVaultOAuthUnixListener({ socketPath, callbackClient });
	expect((await lstat(socketPath)).mode & 0o777).toBe(0o600);
	await expect(startNodeVaultOAuthUnixListener({ socketPath, callbackClient })).rejects.toThrow();
	expect(await send('POST', path, JSON.stringify(callback))).toMatchObject({
		status: 200,
		cache: 'no-store',
		body: JSON.stringify({ ok: true, outcome: 'promoted' }),
	});
	expect(calls).toEqual([callback]);
	await listener.close();
	await expect(lstat(socketPath)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('preserves a replacement at the published name on close', async () => {
	listener = await startNodeVaultOAuthUnixListener({ socketPath, callbackClient });
	await unlink(socketPath);
	await writeFile(socketPath, 'replacement');
	await listener.close();
	expect(await readFile(socketPath, 'utf8')).toBe('replacement');
});

it('requires an absolute name in an owner-private directory', async () => {
	await expect(
		startNodeVaultOAuthUnixListener({ socketPath: 'relative.sock', callbackClient }),
	).rejects.toThrow();
	await chmod(root, 0o755);
	await expect(startNodeVaultOAuthUnixListener({ socketPath, callbackClient })).rejects.toThrow();
	await chmod(root, 0o700);
	await symlink(root, join(root, 'alias'));
	await expect(
		startNodeVaultOAuthUnixListener({
			socketPath: join(root, 'alias', 'vault.sock'),
			callbackClient,
		}),
	).rejects.toThrow();
});

it.each(['file', 'link', 'directory'])('preserves an existing %s on refusal', async (kind) => {
	if (kind === 'file') await writeFile(socketPath, 'existing');
	else if (kind === 'link') await symlink(root, socketPath);
	else await mkdir(socketPath);
	const before = await lstat(socketPath);
	await expect(startNodeVaultOAuthUnixListener({ socketPath, callbackClient })).rejects.toThrow();
	expect((await lstat(socketPath)).ino).toEqual(before.ino);
});

it('rejects wrong method, path and schema before dispatch', async () => {
	listener = await startNodeVaultOAuthUnixListener({ socketPath, callbackClient });
	expect(await send('GET', path, '')).toMatchObject({ status: 405, allow: 'POST' });
	expect((await send('POST', path + '?extra', JSON.stringify(callback))).status).toBe(404);
	const malformed = [
		JSON.stringify({ ...callback, extra: true }),
		JSON.stringify({ ...callback, state: '' }),
		'{}',
		'{',
	];
	const responses = await Promise.all(malformed.map((body) => send('POST', path, body)));
	expect(responses.map((response) => response.status)).toEqual([400, 400, 400, 400]);
	expect(calls).toEqual([]);
});

it.each([true, false])('bounds callback bytes with chunked=%s', async (chunked) => {
	listener = await startNodeVaultOAuthUnixListener({ socketPath, callbackClient });
	const body = JSON.stringify({ ...callback, state: 'é'.repeat(8192) });
	expect((await send('POST', path, body, chunked)).status).toBe(413);
	expect(calls).toEqual([]);
});

it('keeps callback errors private', async () => {
	listener = await startNodeVaultOAuthUnixListener({
		socketPath,
		callbackClient: {
			completeCallback: async () => {
				throw new Error('private');
			},
		},
	});
	expect(await send('POST', path, JSON.stringify(callback))).toMatchObject({
		status: 503,
		body: '',
	});
});
