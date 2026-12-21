import { describe, expect, it } from 'vitest';

import {
	standaloneToolPortalConfigSchema,
	validateStandaloneToolPortalConfig,
	type StandaloneToolPortalConfig,
} from '#tool-access/contracts/standalone-tool-portal-config';

const validatedConfig = standaloneToolPortalConfigSchema.superRefine(
	validateStandaloneToolPortalConfig,
);
const agentAuthentication = {
	approvalHmacKey: { source: 'environment', name: 'TEST_APPROVAL_KEY' },
	bearerKey: { source: 'environment', name: 'TEST_BEARER_KEY' },
	credentialVersion: 1,
} as const;
const httpEntrypoint = {
	address: { host: '127.0.0.1', port: 18792 },
	allowedHosts: ['localhost'],
	allowedOrigins: [],
	authentication: { kind: 'bearer' },
	enabled: true,
	route: '/portal',
} satisfies NonNullable<StandaloneToolPortalConfig['entrypoints']['http']>;
const validConfig = {
	agents: { reader: { profile: 'docs' } },
	authentication: { agents: { reader: agentAuthentication } },
	drain: { timeoutMs: 5000 },
	entrypoints: { http: httpEntrypoint },
	mode: 'standalone',
	profiles: { docs: { namespaces: {} } },
	schemaVersion: 1,
} satisfies StandaloneToolPortalConfig;

describe('standalone Tool Portal configuration', () => {
	it('parses an authenticated agent and defaults its profile to no namespaces', () => {
		const parsed = validatedConfig.parse({ ...validConfig, profiles: { docs: {} } });

		expect(parsed).toEqual(validConfig);
	});

	it.each([
		{
			change: { profiles: {} },
			path: ['profiles'],
			message: 'tool-portal.config.jsonc must define at least one profile.',
		},
		{
			change: { agents: { reader: { profile: 'missing' } } },
			path: ['agents', 'reader', 'profile'],
			message: 'Tool Portal agent "reader" references missing profile "missing".',
		},
		{
			change: { agents: {}, authentication: { agents: {} } },
			path: ['agents'],
			message: 'Standalone Tool Portal must define at least one agent.',
		},
		{
			change: { authentication: { agents: {} } },
			path: ['authentication', 'agents', 'reader'],
			message: 'Standalone Tool Portal agent "reader" is missing authentication material.',
		},
		{
			change: {
				authentication: { agents: { reader: agentAuthentication, extra: agentAuthentication } },
			},
			path: ['authentication', 'agents', 'extra'],
			message: 'Standalone Tool Portal authentication references unknown agent "extra".',
		},
		{
			change: { entrypoints: {} },
			path: ['entrypoints'],
			message: 'Standalone Tool Portal must explicitly enable at least one entrypoint.',
		},
		{
			change: {
				entrypoints: {
					stdio: {
						authentication: { agentId: 'missing', kind: 'scoped-principal' },
						enabled: true,
					},
				},
			},
			path: ['entrypoints', 'stdio', 'authentication', 'agentId'],
			message: 'Standalone Tool Portal stdio principal references unknown agent "missing".',
		},
		{
			change: { entrypoints: { http: { ...httpEntrypoint, route: 'portal' } } },
			path: ['entrypoints', 'http', 'route'],
			message: 'Tool Portal entrypoint routes must start with "/".',
		},
	])('reports $message', ({ change, path, message }) => {
		const result = validatedConfig.safeParse({ ...validConfig, ...change });

		expect(result.error?.issues).toContainEqual({ code: 'custom', path, message });
	});
});
