import type {
	OrganizationPolicyDigestAdvancement,
	OrganizationPolicyDigestCompleteness,
	OrganizationRosterBackfill,
	OrganizationRosterCompleteness,
} from '@agent-collaboration/sign-in-core';
import type { AgentClientManagementPort } from '@agent-collaboration/tool-host-core';
import { expectTypeOf, it } from 'vitest';

type ManagementEntrypoint = InstanceType<
	Cloudflare.GlobalProps['mainModule']['AgentClientManagement']
>;

it('keeps the generated sign-in entrypoint and its RPC results typed', () => {
	expectTypeOf<ManagementEntrypoint>().not.toBeAny();
	expectTypeOf<ManagementEntrypoint>().toMatchTypeOf<AgentClientManagementPort>();
	expectTypeOf<ManagementEntrypoint['advanceOrganizationPolicyDigest']>().toEqualTypeOf<
		() => Promise<OrganizationPolicyDigestAdvancement>
	>();
	expectTypeOf<ManagementEntrypoint['verifyOrganizationPolicyDigestCompleteness']>().toEqualTypeOf<
		() => Promise<OrganizationPolicyDigestCompleteness>
	>();
	expectTypeOf<ManagementEntrypoint['backfillOrganizationRoster']>().returns.toEqualTypeOf<
		Promise<OrganizationRosterBackfill>
	>();
	expectTypeOf<
		ManagementEntrypoint['verifyOrganizationRosterCompleteness']
	>().returns.toEqualTypeOf<Promise<OrganizationRosterCompleteness>>();
	expectTypeOf<ManagementEntrypoint['isLiveOwner']>().parameters.toEqualTypeOf<
		[{ readonly token: string; readonly organizationId: string }]
	>();
	expectTypeOf<ManagementEntrypoint['isLiveOwner']>().returns.toMatchTypeOf<Promise<boolean>>();
	expectTypeOf<Awaited<ReturnType<ManagementEntrypoint['isLiveOwner']>>>().not.toBeAny();
	expectTypeOf<ManagementEntrypoint['ownsAgentClient']>().parameters.toEqualTypeOf<
		[{ readonly token: string; readonly organizationId: string; readonly clientId: string }]
	>();
	expectTypeOf<ManagementEntrypoint['ownsAgentClient']>().returns.toMatchTypeOf<Promise<boolean>>();
	expectTypeOf<Awaited<ReturnType<ManagementEntrypoint['ownsAgentClient']>>>().not.toBeAny();
	expectTypeOf<Awaited<ReturnType<ManagementEntrypoint['humanCheckStatus']>>>().not.toBeAny();
	expectTypeOf<Awaited<ReturnType<ManagementEntrypoint['registerAndLink']>>>().not.toBeAny();
	expectTypeOf<Awaited<ReturnType<ManagementEntrypoint['link']>>>().not.toBeAny();
	expectTypeOf<Awaited<ReturnType<ManagementEntrypoint['unlink']>>>().not.toBeAny();
	expectTypeOf<Awaited<ReturnType<ManagementEntrypoint['disable']>>>().not.toBeAny();
});
