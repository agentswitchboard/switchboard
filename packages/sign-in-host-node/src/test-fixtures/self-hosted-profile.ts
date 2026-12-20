import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createWebSignInCapabilities } from '@agent-collaboration/sign-in-platform-web';

import { createSoftwareTotpAuthenticator } from '../../../sign-in-test-support/src/test-fixtures/software-totp-authenticator.js';
import { signInRunnerSettings } from './sign-in-runner-settings.js';

export async function enrollLoopbackOwner(
	issuer: string,
	cookie: string,
	email: string,
): Promise<void> {
	const authenticator = createSoftwareTotpAuthenticator(createWebSignInCapabilities().clock);
	await authenticator.ensureConfirmed(email, async (path, init) => {
		const headers = new Headers(init?.headers);
		headers.set('cookie', cookie);
		headers.set('origin', issuer);
		return fetch(issuer + path, {
			...init,
			headers,
			signal: AbortSignal.timeout(5000),
			redirect: 'manual',
		});
	});
}

export const binaries = {
	composer: fileURLToPath(
		new URL('../../../composer-proxy/dist/bin/composer-proxy-node.js', import.meta.url),
	),
	signIn: fileURLToPath(new URL('../../dist/cli/sign-in-host-node.js', import.meta.url)),
	portal: fileURLToPath(
		new URL('../../../tool-host-node/dist/bin/tool-host-node.js', import.meta.url),
	),
};

export async function loopbackPorts(): Promise<{ port: number; centralPort: number }> {
	const first = createServer();
	const second = createServer();
	async function listen(server: typeof first): Promise<number> {
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', resolve);
		});
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('Missing loopback port');
		return address.port;
	}
	try {
		return { port: await listen(first), centralPort: await listen(second) };
	} finally {
		first.close();
		second.close();
	}
}

export function loopbackSettings(props: {
	root: string;
	port: number;
	centralPort: number;
	portalOrigin: string;
}): ReturnType<typeof signInRunnerSettings> & { secretsFile: string } {
	const { root, port, centralPort, portalOrigin } = props;
	const issuer = 'http://127.0.0.1:' + port;
	const centralOrigin = 'http://127.0.0.1:' + centralPort;
	const settings = signInRunnerSettings({ root, issuer, port, centralOrigin });
	return {
		...settings,
		secretsFile: join(root, 'secrets.json'),
		vaultOAuthSocketPath: join(root, 'vault-oauth.sock'),
		configuration: {
			...settings.configuration,
			toolPortalOrigin: portalOrigin,
			stagingVerificationEntry: { kind: 'enabled' },
			machineLogin: {
				routerClientId: '22222222-2222-7222-8222-222222222222',
				machineAudience: 'https://central.example.invalid/machine',
				// Discovery requires an HTTPS template even though the local HTTP probe uses the same port.
				linkUrlTemplate:
					'https://127.0.0.1:' + centralPort + '/v1/organizations/{organization_id}/link',
			},
		},
	};
}
