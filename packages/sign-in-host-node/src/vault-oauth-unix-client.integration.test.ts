import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createWebSignInCapabilities } from '@agent-collaboration/sign-in-platform-web';
import { expect, it, onTestFinished } from 'vitest';

import { createNodeVaultOAuthUnixClient } from '#sign-in-host-node/vault-oauth-unix-client';

const callback = {
	code: 'code',
	state: 'state',
	sessionPersonId: createWebSignInCapabilities().ids.nextId(),
	redirectUri: 'https://auth.example.invalid/oauth/connectors/callback',
};

async function socketFixture(answer?: (response: ServerResponse) => void): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), 'callback-'));
	onTestFinished(async () => await rm(directory, { recursive: true, force: true }));
	const socketPath = join(directory, 'test.sock');
	if (answer) {
		const server = createServer((incoming, response) => {
			incoming.resume();
			incoming.once('end', () => answer(response));
		});
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(socketPath, resolve);
		});
		onTestFinished(async () => await new Promise<void>((resolve) => server.close(() => resolve())));
	}
	return socketPath;
}

it('requires an absolute path and refuses an unavailable listener', async () => {
	expect(() => createNodeVaultOAuthUnixClient('relative.sock')).toThrow();
	const client = createNodeVaultOAuthUnixClient(await socketFixture());
	await expect(client.completeCallback(callback)).rejects.toThrow('Vault OAuth unavailable');
});

it.each(['status', 'malformed', 'declared', 'streamed', 'encoding'] as const)(
	'rejects %s response failures',
	async (kind) => {
		const socketPath = await socketFixture((response) => {
			switch (kind) {
				case 'status':
					response.writeHead(201).end('{}');
					break;
				case 'malformed':
					response.end('{');
					break;
				case 'declared':
					response.end(JSON.stringify('a'.repeat(65535)));
					break;
				case 'streamed':
					response.write('"');
					response.end('é'.repeat(32768) + '"');
					break;
				case 'encoding':
					response.end(Buffer.from([34, 255, 34]));
					break;
			}
		});
		await expect(
			createNodeVaultOAuthUnixClient(socketPath).completeCallback(callback),
		).rejects.toThrow('Invalid Vault OAuth response');
	},
);

it('accepts a JSON response exactly at the byte limit', async () => {
	const message = 'a'.repeat(65534);
	const socketPath = await socketFixture((response) => response.end(JSON.stringify(message)));
	expect(await createNodeVaultOAuthUnixClient(socketPath).completeCallback(callback)).toBe(message);
});
