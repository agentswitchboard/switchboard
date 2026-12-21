import { expect, it } from 'vitest';

import { parsePortalConfig } from '#node-host/mcp-portal-server/node-portal-config';

const settings = {
	port: 0,
	vaultDirectory: '/private/vault',
	rootKeyRingFile: '/private/ring',
	vaultEnvironment: 'development',
	centralSocketPath: '/private/signin.sock',
};

it('accepts commented portal settings with ephemeral port and loopback default', () => {
	expect(parsePortalConfig('// local\n' + JSON.stringify(settings))).toEqual({
		...settings,
		hostname: '127.0.0.1',
	});
});
it.each([
	{ centralSocketPath: 'http://localhost:8080' },
	{ centralSocketPath: 'relative' },
	{ vaultDirectory: 'relative' },
	{ rootKeyRingFile: 'keys' },
	{ vaultOAuthSocketPath: 'oauth' },
	{ rootKeyRingJson: 'secret' },
	{ port: 65536 },
	{
		callerAuth: {
			issuer: 'https://issuer.invalid',
			jwksUrl: 'https://issuer.invalid/keys',
			secret: 'inline',
		},
	},
])('refuses non-contract portal config %#', (patch) => {
	expect(() => parsePortalConfig(JSON.stringify({ ...settings, ...patch }))).toThrow();
});
it.each(['"__proto__":{},', '"callerAuth":{"__proto__":{}},', '"port":1,'])(
	'refuses prototype keys and ambiguous settings %#',
	(prefix) => {
		expect(() => parsePortalConfig('{' + prefix + JSON.stringify(settings).slice(1))).toThrow();
	},
);
