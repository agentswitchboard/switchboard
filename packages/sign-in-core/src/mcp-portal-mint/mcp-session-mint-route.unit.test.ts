import { expect, it, vi, type Mock } from 'vitest';

import { epochMillisecondsSchema, uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import {
	decideMcpSessionMint,
	type MachineEnrollmentDecision,
	type McpSessionMintPorts,
} from '#sign-in-core/mcp-portal-mint/mcp-session-mint-route';
import type { PersonLinkMintBody } from '#sign-in-core/person-link/person-link-mint-body';

const issuer = 'https://sign-in.example.invalid';
const machineAudience = 'https://central.example.invalid/machine';
const organizationId = '019a3dce-2000-7000-8000-000000000001';
const otherOrganizationId = '019a3dce-2000-7000-8000-00000000000f';
const workspaceId = '019a3dce-2000-7000-8000-000000000002';
const machineId = '019a3dce-2000-7000-8000-000000000003';
const enrollmentId = '019a3dce-2000-7000-8000-000000000004';
const tokenId = '019a3dce-2000-7000-8000-000000000005';
const body = {
	centralSessionId: '019a3dce-2000-7000-8000-0000000000ab',
	routerRunId: '019a3dce-2000-7000-8000-0000000000cd',
};
const now = 1_800_000_000;
const machineHeaders = {
	authorization: 'Bearer machine-token',
	'content-type': 'application/json',
};
const machineClaims = {
	iss: issuer,
	sub: enrollmentId,
	aud: machineAudience,
	iat: now - 10,
	exp: now + 3000,
	client_id: enrollmentId,
	azp: enrollmentId,
	principal: { kind: 'machine', machine_id: machineId, enrollment_id: enrollmentId },
	organization_id: organizationId,
	grant_expires_at: now + 3000,
};
const granted: MachineEnrollmentDecision = {
	kind: 'granted',
	machineId,
	decidedAt: now,
	grantExpiresAt: now + 3600,
};

/** One mint with every external answer controlled, and a record of what it asked for. */
function mintScenario(
	overrides: {
		readonly method?: string;
		readonly headers?: Readonly<Record<string, string>>;
		readonly organizationSegment?: string;
		readonly workspaceSegment?: string;
		readonly body?: unknown;
		/** What the bounded read answers when it has no JSON to give. */
		readonly unreadable?: Exclude<PersonLinkMintBody, { kind: 'json' }>;
		readonly payload?: unknown;
		readonly accessTokenSeconds?: number;
		/** Seconds Central's decision takes. */
		readonly decisionTakes?: number;
	} & Partial<Pick<McpSessionMintPorts, 'verifyMachineToken' | 'chargeRequestLimit'>> & {
			readonly enrollment?: MachineEnrollmentDecision;
		} = {},
): {
	readonly readBody: Mock<() => Promise<PersonLinkMintBody>>;
	readonly verifyMachineToken: Mock<McpSessionMintPorts['verifyMachineToken']>;
	readonly chargeRequestLimit: Mock<McpSessionMintPorts['chargeRequestLimit']>;
	readonly decideEnrollment: Mock<McpSessionMintPorts['decideEnrollment']>;
	readonly mint: () => ReturnType<typeof decideMcpSessionMint>;
} {
	let seconds = now;
	const readBody = vi.fn<() => Promise<PersonLinkMintBody>>(
		async () =>
			overrides.unreadable ?? {
				kind: 'json',
				value: Object.hasOwn(overrides, 'body') ? overrides.body : body,
			},
	);
	const verifyMachineToken = vi.fn<McpSessionMintPorts['verifyMachineToken']>(
		overrides.verifyMachineToken ??
			(async () => ({ kind: 'verified', payload: overrides.payload ?? machineClaims })),
	);
	const chargeRequestLimit = vi.fn<McpSessionMintPorts['chargeRequestLimit']>(
		overrides.chargeRequestLimit ?? (async () => ({ kind: 'allowed' })),
	);
	const decideEnrollment = vi.fn<McpSessionMintPorts['decideEnrollment']>(async () => {
		seconds += overrides.decisionTakes ?? 0;
		return overrides.enrollment ?? granted;
	});
	return {
		readBody,
		verifyMachineToken,
		chargeRequestLimit,
		decideEnrollment,
		mint: async (): ReturnType<typeof decideMcpSessionMint> =>
			decideMcpSessionMint({
				method: overrides.method ?? 'POST',
				headers: new Headers(overrides.headers ?? machineHeaders),
				route: {
					kind: 'machine-session',
					organizationSegment: overrides.organizationSegment ?? organizationId,
					workspaceSegment: overrides.workspaceSegment ?? workspaceId,
				},
				readBody,
				configuration: { issuer, accessTokenSeconds: overrides.accessTokenSeconds ?? 300 },
				machineAudience,
				ports: {
					verifyMachineToken,
					chargeRequestLimit,
					decideEnrollment,
					clock: { now: () => epochMillisecondsSchema.parse(seconds * 1000) },
					ids: { nextId: () => uuid7Schema.parse(tokenId) },
				},
			}),
	};
}

it('gives an enrolled machine a session token naming exactly what it asked for', async () => {
	const scenario = mintScenario();
	expect(await scenario.mint()).toEqual({
		kind: 'authorized',
		claims: {
			iss: issuer,
			aud: 'switchboard-mcp-portal',
			token_profile: 'mcp-portal-caller',
			iat: now,
			exp: now + 300,
			jti: tokenId,
			organization_id: organizationId,
			workspace_id: workspaceId,
			caller: {
				kind: 'machine_session',
				central_session_id: body.centralSessionId,
				machine_id: machineId,
				router_run_id: body.routerRunId,
			},
			sub: `machine_session:${body.centralSessionId}`,
		},
	});
	expect(scenario.chargeRequestLimit.mock.calls).toEqual([[{ kind: 'enrollment', enrollmentId }]]);
	expect(scenario.decideEnrollment.mock.calls).toEqual([[{ organizationId, enrollmentId }]]);
});

it.each([
	['GET', {}, 'method-not-allowed'],
	['POST', { upgrade: 'websocket' }, 'upgrade-refused'],
	['POST', { cookie: 'better-auth.session_token=x' }, 'credential-ambiguous'],
	['POST', { dpop: 'proof' }, 'credential-ambiguous'],
	['POST', { origin: issuer }, 'browser-context-refused'],
	['POST', { 'sec-fetch-site': 'same-origin' }, 'browser-context-refused'],
	['POST', { 'sec-fetch-mode': 'cors' }, 'browser-context-refused'],
	['POST', { 'content-type': 'application/x-www-form-urlencoded' }, 'content-type-refused'],
	['POST', { 'content-type': 'application/json, text/plain' }, 'content-type-refused'],
])('refuses a %s with %o beside a valid machine token', async (method, extra, reason) => {
	const scenario = mintScenario({ method, headers: { ...machineHeaders, ...extra } });
	expect(await scenario.mint()).toEqual({ kind: 'refuse', reason });
	expect(scenario.readBody).not.toHaveBeenCalled();
	expect(scenario.verifyMachineToken).not.toHaveBeenCalled();
	expect(scenario.chargeRequestLimit).not.toHaveBeenCalled();
	expect(scenario.decideEnrollment).not.toHaveBeenCalled();
});

it.each([
	['no', undefined],
	['an empty Bearer', 'Bearer '],
	['a DPoP', 'DPoP machine-token'],
	['a Basic', 'Basic bWFjaGluZTp0b2tlbg=='],
	['a repeated', 'Bearer machine-token, Bearer machine-token'],
	['a two-part', 'Bearer machine-token extra'],
])('counts %s credential against the address and reads nothing', async (_name, authorization) => {
	const scenario = mintScenario({
		headers: {
			'content-type': 'application/json',
			...(authorization === undefined ? {} : { authorization }),
		},
	});
	expect(await scenario.mint()).toEqual({ kind: 'refuse', reason: 'machine-token-invalid' });
	expect(scenario.chargeRequestLimit.mock.calls).toEqual([[{ kind: 'client-address' }]]);
	expect(scenario.readBody).not.toHaveBeenCalled();
	expect(scenario.verifyMachineToken).not.toHaveBeenCalled();
});

it.each([
	['a machine of its own choosing', { body: { ...body, machineId } }],
	['no router run', { body: { centralSessionId: body.centralSessionId } }],
	[
		'an uppercase session',
		{ body: { ...body, centralSessionId: body.centralSessionId.toUpperCase() } },
	],
	['an uppercase workspace', { workspaceSegment: '019A3DCE-2000-7000-8000-0000000000AB' }],
	['a workspace that is no UUIDv7', { workspaceSegment: 'workspace' }],
])('refuses a request naming %s before it verifies the token', async (_name, overrides) => {
	const scenario = mintScenario(overrides);
	expect(await scenario.mint()).toEqual({ kind: 'refuse', reason: 'invalid-request' });
	expect(scenario.verifyMachineToken).not.toHaveBeenCalled();
});

it.each([
	['too-large', 'request-too-large'],
	['not-json', 'invalid-request'],
] as const)(
	'refuses a body that is %s as %s before it verifies the token',
	async (kind, reason) => {
		const scenario = mintScenario({ unreadable: { kind } });
		expect(await scenario.mint()).toEqual({ kind: 'refuse', reason });
		expect(scenario.readBody).toHaveBeenCalledOnce();
		expect(scenario.verifyMachineToken).not.toHaveBeenCalled();
		expect(scenario.chargeRequestLimit).not.toHaveBeenCalled();
		expect(scenario.decideEnrollment).not.toHaveBeenCalled();
	},
);

const { principal, ...claimsWithoutPrincipal } = machineClaims;
it.each([
	['no machine principal', claimsWithoutPrincipal],
	['a person principal', { ...machineClaims, principal: { ...principal, kind: 'person' } }],
	['another issuer', { ...machineClaims, iss: 'https://other.example.invalid' }],
	['another audience', { ...machineClaims, aud: 'https://central.example.invalid/admin' }],
	['another client', { ...machineClaims, client_id: machineId }],
	['another authorized party', { ...machineClaims, azp: machineId }],
	['a session', { ...machineClaims, sid: tokenId }],
	['a workspace', { ...machineClaims, workspace_id: workspaceId }],
	['an ended lifetime', { ...machineClaims, exp: now }],
	['an issue time six seconds ahead', { ...machineClaims, iat: now + 6 }],
	['more than an hour', { ...machineClaims, iat: now - 10, exp: now + 3591 }],
])('refuses a signed token with %s, counting the address', async (_name, payload) => {
	const scenario = mintScenario({ payload });
	expect(await scenario.mint()).toEqual({ kind: 'refuse', reason: 'machine-token-invalid' });
	expect(scenario.chargeRequestLimit.mock.calls).toEqual([[{ kind: 'client-address' }]]);
	expect(scenario.decideEnrollment).not.toHaveBeenCalled();
});

it('accepts a machine token issued five seconds ahead', async () => {
	const scenario = mintScenario({ payload: { ...machineClaims, iat: now + 5 } });
	expect((await scenario.mint()).kind).toBe('authorized');
});

it('counts a token that did not verify against the address', async () => {
	const scenario = mintScenario({ verifyMachineToken: async () => ({ kind: 'refused' }) });
	expect(await scenario.mint()).toEqual({ kind: 'refuse', reason: 'machine-token-invalid' });
	expect(scenario.chargeRequestLimit.mock.calls).toEqual([[{ kind: 'client-address' }]]);
});

it('blames sign-in, and counts nothing, when the keys cannot be read', async () => {
	const scenario = mintScenario({ verifyMachineToken: async () => ({ kind: 'unavailable' }) });
	expect(await scenario.mint()).toEqual({ kind: 'refuse', reason: 'authorization-unavailable' });
	expect(scenario.chargeRequestLimit).not.toHaveBeenCalled();
});

it.each([
	['a proven machine', machineClaims],
	['an unproven one', {}],
])('stops %s at its limit before central', async (_name, payload) => {
	const limited = mintScenario({
		payload,
		chargeRequestLimit: async () => ({ kind: 'limited', retryAfterSeconds: 17 }),
	});
	expect(await limited.mint()).toEqual({
		kind: 'refuse',
		reason: 'rate-limited',
		retryAfterSeconds: 17,
	});
	expect(limited.decideEnrollment).not.toHaveBeenCalled();
	const unavailable = mintScenario({
		payload,
		chargeRequestLimit: async () => ({ kind: 'unavailable' }),
	});
	expect(await unavailable.mint()).toEqual({ kind: 'refuse', reason: 'sign-in-unavailable' });
	expect(unavailable.decideEnrollment).not.toHaveBeenCalled();
});

it.each([otherOrganizationId, organizationId.toUpperCase(), 'organization'])(
	'refuses organization segment %s for the token of another, without asking central',
	async (organizationSegment) => {
		const scenario = mintScenario({ organizationSegment });
		expect(await scenario.mint()).toEqual({ kind: 'refuse', reason: 'organization-refused' });
		expect(scenario.decideEnrollment).not.toHaveBeenCalled();
	},
);

it.each([
	['refused', { kind: 'refused' }, 'enrollment-refused'],
	['unavailable', { kind: 'unavailable' }, 'authorization-unavailable'],
	[
		'granted to another machine',
		{ ...granted, machineId: otherOrganizationId },
		'enrollment-refused',
	],
	['stale', { ...granted, decidedAt: now - 61 }, 'authorization-unavailable'],
	['over', { ...granted, grantExpiresAt: now }, 'authorization-unavailable'],
] satisfies readonly (readonly [string, MachineEnrollmentDecision, string])[])(
	'signs nothing when the enrollment decision is %s',
	async (_name, enrollment, reason) => {
		expect(await mintScenario({ enrollment }).mint()).toEqual({ kind: 'refuse', reason });
	},
);

it('starts the lifetime after central decided and never outlives the machine token', async () => {
	const slow = mintScenario({ decisionTakes: 20, payload: { ...machineClaims, exp: now + 100 } });
	expect(await slow.mint()).toMatchObject({ claims: { iat: now + 20, exp: now + 100 } });
	const expired = mintScenario({ decisionTakes: 20, payload: { ...machineClaims, exp: now + 20 } });
	expect(await expired.mint()).toEqual({ kind: 'refuse', reason: 'machine-token-invalid' });
	const stale = mintScenario({ decisionTakes: 61 });
	expect(await stale.mint()).toEqual({ kind: 'refuse', reason: 'authorization-unavailable' });
	const grantOver = mintScenario({
		decisionTakes: 30,
		enrollment: { ...granted, grantExpiresAt: now + 30 },
	});
	expect(await grantOver.mint()).toEqual({ kind: 'refuse', reason: 'authorization-unavailable' });
});
