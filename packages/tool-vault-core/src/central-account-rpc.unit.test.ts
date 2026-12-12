import { describe, expect, it } from 'vitest';

import {
	centralAccountRequestSchema,
	CentralPortalRpcError,
	createCentralPortalRpcClient,
	wireCredentialStateOfVaultProjection,
	type CentralPortalRpcClient,
} from '#tool-vault-core/central-portal-rpc-contracts';

const organizationId = '01900000-0000-7000-8000-000000000001';
const accountId = '01900000-0000-7000-8000-000000000002';
const ceremonyId = '01900000-0000-7000-8000-000000000003';
const metadata = {
	accountId,
	ceremonyId,
	expectedPriorGeneration: 1,
	targetGeneration: 2,
	providerSubject: 'user',
	grantedScopes: ['read', 'write'],
	pinnedHosts: ['api.example'],
};
const cases = [
	{
		operation: 'activateAccount',
		request: { ...metadata, operation: 'activateAccount' },
		reply: { result: 'accountActivated', accountId, accountGeneration: 2, alreadyActivated: true },
		send: (rpc: CentralPortalRpcClient) => rpc.activateAccount({ organizationId, ...metadata }),
	},
	{
		operation: 'completeDisconnect',
		request: { operation: 'completeDisconnect', accountId, disconnectGeneration: 3 },
		reply: { result: 'disconnectCompleted', accountId },
		send: (rpc: CentralPortalRpcClient) =>
			rpc.completeDisconnect({ organizationId, accountId, disconnectGeneration: 3 }),
	},
	{
		operation: 'projectCredentialHealth',
		request: {
			operation: 'projectCredentialHealth',
			accountId,
			accountGeneration: 2,
			credentialState: 'reauthRequired',
		},
		reply: { result: 'credentialHealthProjected', accountId },
		send: (rpc: CentralPortalRpcClient) =>
			rpc.projectCredentialHealth({
				organizationId,
				accountId,
				accountGeneration: 2,
				credentialState: wireCredentialStateOfVaultProjection('reauth_required'),
			}),
	},
];

describe.each(cases)('Rust McpPortalOp $operation', ({ request, reply, send }) => {
	it('sends exactly the private camelCase wire envelope and parses success', async () => {
		const calls: unknown[] = [];
		const rpc = createCentralPortalRpcClient(async (input) => {
			calls.push({
				route: new URL(input.url).pathname,
				method: input.method,
				entry: input.headers.get('x-central-entry'),
				body: await input.json(),
			});
			return Response.json(reply);
		});
		expect(await send(rpc)).toEqual(reply);
		expect(calls).toEqual([
			{
				route: '/internal/mcp-portal',
				method: 'POST',
				entry: 'private-mcp-portal',
				body: { organizationId, call: request },
			},
		]);
	});
	it('preserves a closed refusal and rejects mismatched accounts, tags and unknown fields', async () => {
		const refusal = { result: 'refused', reason: { kind: 'accountNotFound' } };
		expect(await send(createCentralPortalRpcClient(async () => Response.json(refusal)))).toEqual(
			refusal,
		);
		await Promise.all(
			[
				{ ...reply, accountId: ceremonyId },
				{ ...reply, result: 'settled' },
				{ ...reply, extra: true },
				{ ...refusal, reason: { kind: 'bad' } },
				{ ...refusal, reason: { kind: 'accountNotFound', extra: 1 } },
			].map(async (body) => {
				await expect(
					send(createCentralPortalRpcClient(async () => Response.json(body))),
				).rejects.toBeInstanceOf(CentralPortalRpcError);
			}),
		);
		for (const value of [
			{ organizationId, call: request, extra: true },
			{ organizationId, call: { ...request, extra: true } },
			{ organizationId, call: { ...request, accountId: 1 } },
		])
			expect(centralAccountRequestSchema.safeParse(value).success).toBe(false);
	});
});
it('rejects malformed scopes before sending', async () => {
	let calls = 0;
	const rpc = createCentralPortalRpcClient(async () => {
		calls++;
		return Response.json({});
	});
	await expect(
		rpc.activateAccount({ ...metadata, organizationId, grantedScopes: ['bad scope'] }),
	).rejects.toThrow();
	expect(calls).toBe(0);
});
it.each([
	['active', 'active'],
	['degraded', 'degraded'],
	['reauth_required', 'reauthRequired'],
] as const)('projects %s as %s', (state, wire) => {
	expect(wireCredentialStateOfVaultProjection(state)).toBe(wire);
});
