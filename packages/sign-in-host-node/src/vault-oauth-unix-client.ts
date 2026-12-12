import { request as httpRequest } from 'node:http';
import { isAbsolute } from 'node:path';

import type { VaultOAuthCallbackClient } from '@agent-collaboration/sign-in-core';

const maxResponseBytes = 64 * 1024;

export function createNodeVaultOAuthUnixClient(socketPath: string): VaultOAuthCallbackClient {
	if (!isAbsolute(socketPath)) throw new Error('Vault OAuth requires an absolute Unix socket path');
	return {
		completeCallback({ code, state, sessionPersonId, redirectUri }) {
			const body = JSON.stringify({ code, state, sessionPersonId, redirectUri });
			return new Promise<unknown>((resolve, reject) => {
				const outgoing = httpRequest(
					{
						socketPath,
						agent: false,
						method: 'POST',
						path: '/internal/vault-oauth/callback',
						signal: AbortSignal.timeout(30_000),
						headers: {
							'content-type': 'application/json',
							'content-length': Buffer.byteLength(body),
						},
					},
					(response) => {
						function refuse(): void {
							reject(new Error('Invalid Vault OAuth response'));
							response.destroy();
						}
						response.once('error', refuse);
						if (
							response.statusCode !== 200 ||
							Number(response.headers['content-length']) > maxResponseBytes
						)
							return refuse();
						const chunks: Buffer[] = [];
						let size = 0;
						response.on('data', (chunk: Buffer) => {
							size += chunk.length;
							if (size > maxResponseBytes) return refuse();
							chunks.push(chunk);
						});
						response.once('end', () => {
							try {
								const result: unknown = JSON.parse(
									new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
								);
								resolve(result);
							} catch {
								refuse();
							}
						});
					},
				);
				outgoing.once('error', () => reject(new Error('Vault OAuth unavailable')));
				outgoing.end(body);
			});
		},
	};
}
