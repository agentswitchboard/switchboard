import {
	personTokenClaimsSchema,
	type PersonProof,
} from '@agent-collaboration/tool-access/contracts';
import type { z } from 'zod';

import type {
	workspaceAgentChangeSchema,
	agentClientChangeSchema,
	RegisterAndLinkResult,
	LinkResult,
	UnlinkResult,
	DisableResult,
	AgentManagementResult,
} from '#sign-in-core/agent-clients/agent-registration';
import { manageAgentClient } from '#sign-in-core/better-auth/agent-client-management';
import { createProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import { type SignInHttpConfiguration } from '#sign-in-core/better-auth/sign-in-http-handler';
import {
	agentRegistrationPorts,
	personSessionPorts,
} from '#sign-in-core/better-auth/store-result-adapters';

/** Internal named-entrypoint implementation. Public HTTP never dispatches these methods. */
export function createSignInManagementBinding(configuration: SignInHttpConfiguration): {
	readonly humanCheckStatus: () => Promise<
		| { readonly kind: 'ready'; readonly level: 'remembered-login' }
		| {
				readonly kind: 'not-implemented';
				readonly level: 'fresh-verified-uv' | 'exact-operation-binding';
		  }
	>;
	readonly isLiveOwner: (props: {
		readonly token: string;
		readonly organizationId: string;
	}) => Promise<boolean>;
	readonly ownsAgentClient: (props: {
		readonly token: string;
		readonly organizationId: string;
		readonly clientId: string;
	}) => Promise<boolean>;
	readonly registerAndLink: (
		props: { readonly token: string } & z.infer<typeof workspaceAgentChangeSchema>,
	) => Promise<RegisterAndLinkResult>;
	readonly link: (
		props: { readonly token: string; readonly clientId: string } & z.infer<
			typeof workspaceAgentChangeSchema
		>,
	) => Promise<LinkResult>;
	readonly unlink: (
		props: { readonly token: string; readonly clientId: string } & z.infer<
			typeof workspaceAgentChangeSchema
		>,
	) => Promise<UnlinkResult>;
	readonly disable: (
		props: { readonly token: string; readonly clientId: string } & z.infer<
			typeof agentClientChangeSchema
		>,
	) => Promise<DisableResult>;
} {
	const persons = personSessionPorts(configuration.store.persons);
	async function ownerProof(token: string): Promise<PersonProof | null> {
		if (configuration.configuration.managementHumanCheck !== 'remembered-login') return null;
		const verified = await configuration.tokenSigner.verifyToken({
			profile: 'management-access',
			token,
		});
		if (!verified.ok) return null;
		const result = personTokenClaimsSchema.safeParse(verified.claims);
		if (!result.success) return null;
		const { iss, sub, sid, aud, exp, client_id } = result.data;
		if (!sid || typeof aud !== 'string' || (await persons.readOwnerSession(sub, sid)) === null)
			return null;
		return {
			issuer: iss,
			subject: sub,
			sessionRef: sid,
			audience: aud,
			expiresAt: exp,
			clientId: client_id,
		};
	}
	async function runOperation(token: string, operation: unknown): Promise<AgentManagementResult> {
		if (configuration.configuration.managementHumanCheck !== 'remembered-login')
			return { kind: 'refused', reason: 'human-check-not-implemented' };
		const proof = await ownerProof(token);
		if (proof === null) return { kind: 'refused', reason: 'not-owner' };
		return manageAgentClient({
			provider: { ...configuration, requestState: createProviderRequestState() },
			proof,
			operation,
		});
	}
	return {
		async humanCheckStatus() {
			const level = configuration.configuration.managementHumanCheck;
			return level === 'remembered-login'
				? { kind: 'ready', level }
				: { kind: 'not-implemented', level };
		},
		async isLiveOwner({ token, organizationId }): Promise<boolean> {
			return (
				configuration.configuration.organizationIds.includes(organizationId) &&
				(await ownerProof(token)) !== null
			);
		},
		async ownsAgentClient({ token, organizationId, clientId }): Promise<boolean> {
			if (
				!configuration.configuration.organizationIds.includes(organizationId) ||
				(await ownerProof(token)) === null
			)
				return false;
			return (
				(await agentRegistrationPorts(configuration.store).read(clientId))?.metadata
					.organizationId === organizationId
			);
		},
		async registerAndLink({ token, ...operation }): Promise<RegisterAndLinkResult> {
			const result = await runOperation(token, { ...operation, kind: 'registerAndLink' });
			return result.kind === 'registered' ||
				result.kind === 'incomplete' ||
				result.kind === 'refused'
				? result
				: { kind: 'incomplete', clientId: result.clientId };
		},
		async link({ token, ...operation }): Promise<LinkResult> {
			const result = await runOperation(token, { ...operation, kind: 'link' });
			return result.kind === 'linked' || result.kind === 'incomplete' || result.kind === 'refused'
				? result
				: { kind: 'incomplete', clientId: result.clientId };
		},
		async unlink({ token, ...operation }): Promise<UnlinkResult> {
			const result = await runOperation(token, { ...operation, kind: 'unlink' });
			return result.kind === 'unlinked' || result.kind === 'incomplete' || result.kind === 'refused'
				? result
				: { kind: 'incomplete', clientId: result.clientId };
		},
		async disable({ token, ...operation }): Promise<DisableResult> {
			const result = await runOperation(token, { ...operation, kind: 'disable' });
			return result.kind === 'disabled' || result.kind === 'incomplete' || result.kind === 'refused'
				? result
				: { kind: 'incomplete', clientId: result.clientId };
		},
	};
}
