import type { SigningAudiences } from '@agent-collaboration/sign-in-core';
export const issued = 1_800_000_000;
const iss = 'https://auth.example.invalid';
export const audiences = {
	issuer: iss,
	accessTokenSeconds: 300,
	centralIdentityAudience: 'https://central.example.invalid/identity',
	centralWebLinkAudience: 'central-web',
	centralCliLinkAudience: 'central-cli',
	centralAdminAudience: 'central-admin',
	managementAudience: 'management',
	firstPartyWebClients: [{ audience: 'web' }],
	isWorkspaceResourceAudience: (aud: string) => aud === 'workspace',
	machineLogin: { machineAudience: 'machine' },
	vaultAdminOperator: { allowedAudiences: ['https://vault.example.invalid'] },
} satisfies SigningAudiences;
const sub = '019f0000-0000-7000-8000-000000000010';
const organization_id = '019f0000-0000-7000-8000-000000000011';
const sid = '019f0000-0000-7000-8000-000000000012';
const jti = '019f0000-0000-7000-8000-000000000013';
const machine_id = '019f0000-0000-7000-8000-000000000014';
const oauth = { client_id: sub, azp: sub, jti, scope: 'offline_access' };
const fleet = {
	organization_id,
	sid,
	authorization_subject_id: sub,
	person_revision: 1,
	organization_revision: 2,
	permission_policy_digest: 'a'.repeat(128),
	permissions: [],
	session_expires_at_ms: (issued + 600) * 1000,
	authorization_snapshot_at_ms: issued * 1000,
	authorization_snapshot_valid_until_ms: (issued + 300) * 1000,
};
interface Example {
	profile: string;
	aud: string;
	ttl: number;
	extra: Record<string, unknown>;
}
const examples: Example[] = [
	{
		profile: 'organization-statement',
		aud: audiences.centralIdentityAudience,
		ttl: 10368000,
		extra: {
			sub: organization_id,
			organization_id,
			purpose: 'fleet-organization-stamp',
			version: 1,
		},
	},
	...['person-ws-web', 'person-ws-cli', 'person-ws-tui-gateway'].map((profile) => ({
		profile,
		aud: profile === 'person-ws-web' ? 'central-web' : 'central-cli',
		ttl: 60,
		extra: {
			...fleet,
			jti,
			token_profile: profile,
			...(profile === 'person-ws-tui-gateway' ? { target_machine_id: machine_id } : {}),
		},
	})),
	{
		profile: 'person-fleet',
		aud: 'central-admin',
		ttl: 300,
		extra: { ...fleet, ...oauth, token_profile: 'person-fleet', cnf: { jkt: 'proof' } },
	},
	{
		profile: 'management-access',
		aud: 'management',
		ttl: 300,
		extra: { ...oauth, sid, organization_id },
	},
	{ profile: 'web-session', aud: 'web', ttl: 300, extra: { ...oauth, sid } },
	{
		profile: 'agent-access',
		aud: 'workspace',
		ttl: 300,
		extra: { ...oauth, workspace_id: sid, organization_id },
	},
	{
		profile: 'machine-access',
		aud: 'machine',
		ttl: 3600,
		extra: {
			...oauth,
			organization_id,
			principal: { kind: 'machine', machine_id, enrollment_id: sub },
			grant_expires_at: issued + 3600,
		},
	},
	{
		profile: 'mcp-portal-caller',
		aud: 'switchboard-mcp-portal',
		ttl: 300,
		extra: {
			token_profile: 'mcp-portal-caller',
			organization_id,
			jti,
			workspace_id: sid,
			caller: { kind: 'person', person_id: sub },
			sub: 'person:' + sub,
		},
	},
	{
		profile: 'mcp-connect-grant',
		aud: 'switchboard-mcp-connect',
		ttl: 60,
		extra: { token_profile: 'mcp-connect-grant', sid, jti, organization_id },
	},
	{
		profile: 'vault-admin-operator',
		aud: audiences.vaultAdminOperator.allowedAudiences[0] ?? '',
		ttl: 300,
		extra: {
			token_profile: 'vault-admin-operator',
			jti,
			organization_id,
			vault_action: 'rotate',
			second_factor_method: 'passkey',
			second_factor_at: issued - 60,
		},
	},
];
export const profileExamples = examples.map(({ profile, aud, ttl, extra }) => ({
	profile,
	claims: { iss, aud, sub, iat: issued, exp: issued + ttl, ...extra },
}));
export const webInput = {
	profile: 'web-session',
	claims: { ...oauth, iss, aud: 'web', sub, sid, iat: issued, exp: issued + 300 },
};
