import { z } from 'zod';

import { OrgVaultDO, VaultDispatch } from '#vault-worker/index';

/**
 * Test-only Worker entry: the production `OrgVaultDO` and `VaultDispatch` classes, plus one
 * JSON control route so a Node test can drive the real Durable Object's lifecycle methods.
 * Never deployed; the production entry (`src/index.ts`) answers every fetch with 404.
 */
export { OrgVaultDO, VaultDispatch };

interface ProofBindings {
	readonly ORG_VAULT: DurableObjectNamespace<OrgVaultDO>;
}

const propsSchema = z.record(z.string(), z.unknown());
const commandSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('bootStatus') }),
	z.object({ kind: z.literal('createOAuthCeremony'), props: propsSchema }),
	z.object({ kind: z.literal('consumeOAuthCeremony'), props: propsSchema }),
	z.object({ kind: z.literal('stageOAuthCeremonyResult'), props: propsSchema }),
	z.object({ kind: z.literal('promoteOAuthCeremonyResult'), props: propsSchema }),
	z.object({ kind: z.literal('purgeCredential'), props: propsSchema }),
	z.object({ kind: z.literal('acquireRefreshLease'), props: propsSchema }),
	z.object({ kind: z.literal('writeRefreshedCredential'), props: propsSchema }),
	z.object({ kind: z.literal('sweepKekRotation'), props: propsSchema }),
	z.object({ kind: z.literal('unlockForArmedDispatch'), props: propsSchema }),
]);
const controlSchema = z.object({ orgId: z.string(), command: commandSchema });

const ceremonyPropsSchema = z.object({
	ceremonyId: z.string(),
	personId: z.string(),
	connectorId: z.string(),
	accountId: z.string(),
	expectedPriorGeneration: z.number(),
	targetGeneration: z.number(),
	pkceVerifier: z.string(),
	expiresAtMs: z.number(),
	nowMs: z.number(),
});
const materialSchema = z.object({
	ownerPersonId: z.string().nullable(),
	providerSubject: z.string(),
	allowedHosts: z.array(z.string()),
	tokenType: z.string(),
	accessToken: z.string(),
	refreshToken: z.string().nullable(),
	accessExpiresAtMs: z.number().nullable(),
});

async function runCommand(
	stub: DurableObjectStub<OrgVaultDO>,
	orgId: string,
	command: z.infer<typeof commandSchema>,
): Promise<unknown> {
	switch (command.kind) {
		case 'bootStatus':
			return await stub.bootStatus(orgId);
		case 'createOAuthCeremony':
			return await stub.createOAuthCeremony(orgId, ceremonyPropsSchema.parse(command.props));
		case 'consumeOAuthCeremony':
			return await stub.consumeOAuthCeremony(
				orgId,
				z
					.object({ sealedState: z.string(), sessionPersonId: z.string(), nowMs: z.number() })
					.parse(command.props),
			);
		case 'stageOAuthCeremonyResult':
			return await stub.stageOAuthCeremonyResult(
				orgId,
				z.object({ ceremonyId: z.string(), material: materialSchema }).parse(command.props),
			);
		case 'promoteOAuthCeremonyResult':
			return await stub.promoteOAuthCeremonyResult(
				orgId,
				z.object({ ceremonyId: z.string(), nowMs: z.number() }).parse(command.props),
			);
		case 'purgeCredential':
			return await stub.purgeCredential(
				orgId,
				z
					.object({ accountId: z.string(), disconnectGeneration: z.number(), nowMs: z.number() })
					.parse(command.props),
			);
		case 'acquireRefreshLease':
			return await stub.acquireRefreshLease(
				orgId,
				z
					.object({
						accountId: z.string(),
						accountGeneration: z.number(),
						refreshLeaseId: z.string(),
						leaseDurationMs: z.number(),
						nowMs: z.number(),
					})
					.parse(command.props),
			);
		case 'writeRefreshedCredential':
			return await stub.writeRefreshedCredential(
				orgId,
				z
					.object({
						accountId: z.string(),
						accountGeneration: z.number(),
						refreshLeaseId: z.string(),
						refreshed: z.object({
							accessToken: z.string(),
							refreshToken: z.string().nullable(),
							accessExpiresAtMs: z.number().nullable(),
						}),
						nowMs: z.number(),
					})
					.parse(command.props),
			);
		case 'sweepKekRotation':
			return await stub.sweepKekRotation(
				orgId,
				z.object({ batchSize: z.number(), nowMs: z.number() }).parse(command.props),
			);
		case 'unlockForArmedDispatch':
			return await stub.unlockForArmedDispatch(
				orgId,
				z
					.object({
						accountId: z.string(),
						accountGeneration: z.number(),
						allowedHosts: z.array(z.string()),
						targetHost: z.string(),
					})
					.parse(command.props),
			);
		default: {
			const unhandled: never = command;
			throw new Error(`unhandled proof command ${JSON.stringify(unhandled)}`);
		}
	}
}

export default {
	async fetch(request: Request, bindings: ProofBindings): Promise<Response> {
		if (new URL(request.url).pathname !== '/__org-vault' || request.method !== 'POST') {
			return Response.json({ error: 'not-found' }, { status: 404 });
		}
		const control = controlSchema.parse(await request.json());
		const stub = bindings.ORG_VAULT.get(bindings.ORG_VAULT.idFromName(control.orgId));
		try {
			return Response.json({ result: await runCommand(stub, control.orgId, control.command) });
		} catch (error) {
			return Response.json(
				{ thrown: error instanceof Error ? error.message : 'unknown' },
				{ status: 500 },
			);
		}
	},
};
