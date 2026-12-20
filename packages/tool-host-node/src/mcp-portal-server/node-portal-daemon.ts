import {
	createNodeVaultDispatch,
	startMcpPortalNodeServer,
} from '#node-host/mcp-portal-server/mcp-portal-node-server';
import { loadPortalConfig } from '#node-host/mcp-portal-server/node-portal-config';
import { createNodeVaultOAuthCallbackClient } from '#node-host/mcp-portal-server/node-vault-oauth-callback';
import { startNodeVaultOAuthUnixListener } from '#node-host/mcp-portal-server/node-vault-oauth-unix-listener';

export async function startPortalDaemon(path: string): Promise<{
	readonly ready: {
		event: 'ready';
		kind: 'mcp-portal';
		origin: string;
		vaultOAuthSocketPath: string | null;
	};
	retire(): Promise<void>;
}> {
	const { settings, rootKeyRingJson } = await loadPortalConfig(path);
	const {
		hostname,
		port,
		vaultDirectory,
		vaultEnvironment,
		centralSocketPath,
		vaultOAuthSocketPath,
		callerAuth,
	} = settings;
	const shared = {
		vaultDirectory,
		vaultEnvironment,
		rootKeyRingJson,
		central: { kind: 'unix_socket' as const, socketPath: centralSocketPath },
	};
	const vault = createNodeVaultDispatch({ ...shared, ...(callerAuth ? { callerAuth } : {}) });
	const resources = new AsyncDisposableStack();
	resources.defer(() => vault.close());
	try {
		const server = await startMcpPortalNodeServer({
			hostname,
			port,
			vaultDispatch: vault.dispatch,
		});
		resources.defer(() => server.close());
		if (vaultOAuthSocketPath !== undefined) {
			const callbackClient = createNodeVaultOAuthCallbackClient(shared);
			resources.defer(() => callbackClient.close());
			const listener = await startNodeVaultOAuthUnixListener({
				socketPath: vaultOAuthSocketPath,
				callbackClient,
			});
			resources.defer(() => listener.close());
		}
		return {
			ready: {
				event: 'ready',
				kind: 'mcp-portal',
				origin: server.origin,
				vaultOAuthSocketPath: vaultOAuthSocketPath ?? null,
			},
			retire: () => resources.disposeAsync(),
		};
	} catch (error) {
		await resources.disposeAsync();
		throw error;
	}
}
