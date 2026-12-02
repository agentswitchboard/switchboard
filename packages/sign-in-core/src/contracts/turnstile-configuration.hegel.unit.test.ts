import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, test } from 'vitest';

import { signInConfigurationSchema } from '#sign-in-core/contracts/deployment-configuration';

const configuration = {
	mode: 'private',
	ownerEmail: 'owner@example.invalid',
	toolPortalOrigin: 'https://portal.example.invalid',
	managementAudience: 'https://portal.example.invalid/management',
	centralIdentityAudience: 'https://central.example.invalid/identity',
	centralAdminAudience: 'https://central.example.invalid/admin',
	centralWebLinkAudience: 'https://central.example.invalid/ws-web',
	centralCliLinkAudience: 'https://central.example.invalid/ws-cli',
	centralWebSocketOrigin: 'wss://central.example.invalid',
	centralPublicOrigin: 'https://central.example.invalid',
	adminPageClientId: 'admin-page-local',
	ownerFleetCliClientId: 'owner-fleet-cli-local',
	organizationStatementLifetimeSeconds: 10_368_000,
	organizationIds: ['11111111-1111-7111-8111-111111111111'],
	ownerCliClientId: 'owner-cli-local',
	ownerCliRedirectUri: 'http://127.0.0.1/callback',
	turnstile: { kind: 'disabled-for-staging' },
};

const labelAlphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
const labelEdge = generators.text({ alphabet: labelAlphabet, minSize: 1, maxSize: 1 });
const multiCharacterLabel = generators
	.tuples(labelEdge, generators.text({ alphabet: labelAlphabet + '-', maxSize: 61 }), labelEdge)
	.map((parts) => parts.join(''));
const dnsLabel = generators.oneOf(labelEdge, multiCharacterLabel);
const settings = { testCases: 200, derandomize: true, database: hegel.Database.disabled };

test('Hegel: configurations generated inside each staging host class parse', () => {
	hegel.test((trial) => {
		const host = trial.draw(generators.sampledFrom(['localhost', '127.0.0.1', '[::1]']));
		const scheme = trial.draw(generators.sampledFrom(['http', 'https']));
		const port = trial.draw(generators.integers({ minValue: 1, maxValue: 65_535 }));
		const worker = trial.draw(dnsLabel);
		const account = trial.draw(dnsLabel);
		const tailnet = trial.draw(dnsLabel);
		const machine = trial.draw(dnsLabel);
		for (const issuer of [
			`${scheme}://${host}:${port}`,
			`https://${worker}.workers.dev`,
			`https://${worker}.${account}.workers.dev:443`,
			`https://${machine}.${tailnet}.ts.net:${port}`,
		]) {
			expect(
				signInConfigurationSchema.safeParse({ ...configuration, issuer }).success,
				issuer,
			).toBe(true);
		}
	}, settings);
});

test('Hegel: configurations generated outside the staging host classes are refused', () => {
	hegel.test((trial) => {
		const prefix = trial.draw(
			generators.text({ alphabet: 'abcdefghijklmnopqrstuvwxyz', minSize: 1, maxSize: 20 }),
		);
		const suffix = trial.draw(
			generators.text({ alphabet: 'abcdefghijklmnopqrstuvwxyz', minSize: 1, maxSize: 20 }),
		);
		const lowPort = trial.draw(generators.integers({ minValue: 1, maxValue: 442 }));
		const highPort = trial.draw(generators.integers({ minValue: 444, maxValue: 65_535 }));
		for (const issuer of [
			`https://${prefix}.example.invalid`,
			`https://localhost.${prefix}.invalid`,
			`https://${prefix}.workers.dev.${suffix}.invalid`,
			`https://${prefix}.${suffix}.ts.net.example.invalid`,
			`https://${prefix}.ts.net`,
			`https://${prefix}.${suffix}.other.ts.net`,
			`https://${prefix}.${suffix}.other.workers.dev`,
			`https://${prefix}.${suffix}.ts.net.`,
			`https://${prefix}.workers.dev.`,
			`https://${prefix}.${suffix}.ts.nët`,
			`https://${prefix}.wörkers.dev`,
			`https://${prefix}.${suffix}.ts.net.münchen`,
			`https://${prefix}.workers.dev:${lowPort}`,
			`https://${prefix}.workers.dev:${highPort}`,
		]) {
			const parsed = signInConfigurationSchema.safeParse({ ...configuration, issuer });
			expect(parsed.error?.issues, issuer).toEqual([
				expect.objectContaining({ path: ['turnstile', 'kind'] }),
			]);
		}
	}, settings);
});
