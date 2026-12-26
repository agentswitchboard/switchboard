import {
	mcpPortalCallerTokenClaimsSchema,
	mcpPortalSubject,
	mcpPortalTokenAudience,
	mcpPortalTokenMaxLifetimeSeconds,
	mcpPortalTokenProfile,
	type McpPortalCallerTokenClaims,
} from '@agent-collaboration/tool-access/contracts';

import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import {
	canonicalUuid7Schema,
	mcpSessionTokenRequestSchema,
	type McpSessionMintRoute,
} from '#sign-in-core/contracts/mcp-portal-mint';
import type { SignInClock, SignInIdSource, Uuid7 } from '#sign-in-core/contracts/sign-in-platform';
import {
	machineTokenClaimsSchema,
	type MachineTokenClaims,
} from '#sign-in-core/machine-login/machine-login-contracts';
import {
	isMachineDecisionCurrent,
	isMachineTokenCurrent,
} from '#sign-in-core/machine-login/machine-token-policy';
import type { McpSessionMintRefusal } from '#sign-in-core/mcp-portal-mint/mcp-session-mint-refusal';
import type { PersonLinkMintBody } from '#sign-in-core/person-link/person-link-mint-body';
import {
	hasFetchMetadata,
	isJsonContentType,
} from '#sign-in-core/person-link/person-link-mint-route';
import type { RequestLimitResult } from '#sign-in-core/request-limits/request-limit-policy';

export type McpSessionMintDecision =
	| { readonly kind: 'authorized'; readonly claims: McpPortalCallerTokenClaims }
	| McpSessionMintRefusal;

export type MachineTokenVerification =
	/** This deployment signed it, for the machine audience; its payload exactly as signed. */
	| { readonly kind: 'verified'; readonly payload: unknown }
	| { readonly kind: 'refused' }
	| { readonly kind: 'unavailable' };

export type MachineEnrollmentDecision =
	| {
			readonly kind: 'granted';
			readonly machineId: string;
			readonly decidedAt: number;
			readonly grantExpiresAt: number;
	  }
	| { readonly kind: 'refused' }
	| { readonly kind: 'unavailable' };

/** Whom one mint counts against: its enrollment, or its address when it proved none. */
export type McpSessionMintLimitSubject =
	| { readonly kind: 'enrollment'; readonly enrollmentId: Uuid7 }
	| { readonly kind: 'client-address' };

/** Everything the decision reads from outside, injected: core holds no runtime. */
export interface McpSessionMintPorts {
	readonly verifyMachineToken: (accessToken: string) => Promise<MachineTokenVerification>;
	readonly chargeRequestLimit: (subject: McpSessionMintLimitSubject) => Promise<RequestLimitResult>;
	/** Central's live decision for the enrollment, as a machine token refresh asks for it. */
	readonly decideEnrollment: (enrollment: {
		readonly organizationId: Uuid7;
		readonly enrollmentId: Uuid7;
	}) => Promise<MachineEnrollmentDecision>;
	readonly clock: SignInClock;
	readonly ids: SignInIdSource;
}

/**
 * Whether an enrolled machine may have a connector token for one of its sessions. Sign-in vouches
 * for the machine only: Central checks at every call that the session is active, in this workspace
 * and on this machine, so a token naming a wrong session is minted here and refused there.
 */
export async function decideMcpSessionMint(props: {
	readonly method: string;
	readonly headers: Headers;
	readonly route: McpSessionMintRoute;
	/** Called at most once, only after every method and header check has passed. */
	readonly readBody: () => Promise<PersonLinkMintBody>;
	readonly configuration: Pick<SignInConfiguration, 'issuer' | 'accessTokenSeconds'>;
	readonly machineAudience: string;
	readonly ports: McpSessionMintPorts;
}): Promise<McpSessionMintDecision> {
	const { route, configuration, ports } = props;
	const credential = readMachineCredential(props.method, props.headers);
	if (credential.kind === 'refuse') return credential;
	if (credential.kind === 'missing') return refuseUnprovenMachine(ports);
	if (!isJsonContentType(props.headers.get('content-type'))) return refuse('content-type-refused');
	const read = await props.readBody();
	if (read.kind === 'too-large') return refuse('request-too-large');
	if (read.kind === 'not-json') return refuse('invalid-request');
	const body = mcpSessionTokenRequestSchema.safeParse(read.value);
	const workspace = canonicalUuid7Schema.safeParse(route.workspaceSegment);
	if (!body.success || !workspace.success) return refuse('invalid-request');

	const verification = await ports.verifyMachineToken(credential.accessToken);
	if (verification.kind === 'unavailable') return refuse('authorization-unavailable');
	const machine =
		verification.kind === 'verified'
			? readCurrentMachineClaims({
					payload: verification.payload,
					issuer: configuration.issuer,
					machineAudience: props.machineAudience,
					nowSeconds: Math.floor(ports.clock.now() / 1000),
				})
			: null;
	if (machine === null) return refuseUnprovenMachine(ports);

	const enrollmentId = machine.principal.enrollment_id;
	const limited = refusalForLimit(
		await ports.chargeRequestLimit({ kind: 'enrollment', enrollmentId }),
	);
	if (limited !== null) return limited;
	const organizationId = machine.organization_id;
	if (
		!canonicalUuid7Schema.safeParse(route.organizationSegment).success ||
		route.organizationSegment !== organizationId
	)
		return refuse('organization-refused');
	const enrollment = await ports.decideEnrollment({ organizationId, enrollmentId });
	if (enrollment.kind === 'refused') return refuse('enrollment-refused');
	if (enrollment.kind === 'unavailable') return refuse('authorization-unavailable');
	if (enrollment.machineId !== machine.principal.machine_id) return refuse('enrollment-refused');

	// Central's decision took time: both the decision and the machine token must still hold now.
	const iat = Math.floor(ports.clock.now() / 1000);
	if (!isMachineDecisionCurrent(enrollment, iat)) return refuse('authorization-unavailable');
	if (machine.exp <= iat) return refuse('machine-token-invalid');
	const caller = {
		kind: 'machine_session',
		central_session_id: body.data.centralSessionId,
		machine_id: enrollment.machineId,
		router_run_id: body.data.routerRunId,
	} as const;
	const claims = mcpPortalCallerTokenClaimsSchema.safeParse({
		iss: configuration.issuer,
		aud: mcpPortalTokenAudience,
		token_profile: mcpPortalTokenProfile,
		iat,
		exp: Math.min(
			iat + Math.min(configuration.accessTokenSeconds, mcpPortalTokenMaxLifetimeSeconds),
			machine.exp,
			enrollment.grantExpiresAt,
		),
		jti: ports.ids.nextId(),
		organization_id: organizationId,
		workspace_id: workspace.data,
		caller,
		sub: mcpPortalSubject(caller),
	});
	return claims.success
		? { kind: 'authorized', claims: claims.data }
		: refuse('authorization-unavailable');
}

type MachineCredential =
	| { readonly kind: 'bearer'; readonly accessToken: string }
	| { readonly kind: 'missing' }
	| McpSessionMintRefusal;

/** One Bearer token and nothing a browser or the person CLI sends. */
function readMachineCredential(method: string, headers: Headers): MachineCredential {
	if (method !== 'POST') return refuse('method-not-allowed');
	if (headers.has('upgrade')) return refuse('upgrade-refused');
	if (headers.has('cookie') || headers.has('dpop')) return refuse('credential-ambiguous');
	if (headers.has('origin') || hasFetchMetadata(headers)) return refuse('browser-context-refused');
	// Repeated Authorization headers read back comma-joined, so a comma is never one token.
	const accessToken = /^Bearer ([^\s,]+)$/u.exec(headers.get('authorization') ?? '')?.[1];
	return accessToken === undefined ? { kind: 'missing' } : { kind: 'bearer', accessToken };
}

/** The claims of a machine access token that holds now, or null for every other token of ours. */
function readCurrentMachineClaims(props: {
	readonly payload: unknown;
	readonly issuer: string;
	readonly machineAudience: string;
	readonly nowSeconds: number;
}): MachineTokenClaims | null {
	const parsed = machineTokenClaimsSchema.safeParse(props.payload);
	if (!parsed.success) return null;
	const claims = parsed.data;
	const enrollmentId = claims.principal.enrollment_id;
	return claims.iss === props.issuer &&
		claims.aud === props.machineAudience &&
		claims.client_id === enrollmentId &&
		claims.azp === enrollmentId &&
		isMachineTokenCurrent(claims, props.nowSeconds) &&
		!(Object.hasOwn(claims, 'sid') && claims['sid'] !== null) &&
		!Object.hasOwn(claims, 'workspace_id')
		? claims
		: null;
}

/** A request that proved no machine counts against its address, so guessing is bounded there. */
async function refuseUnprovenMachine(ports: McpSessionMintPorts): Promise<McpSessionMintRefusal> {
	const limited = refusalForLimit(await ports.chargeRequestLimit({ kind: 'client-address' }));
	return limited ?? refuse('machine-token-invalid');
}

function refusalForLimit(result: RequestLimitResult): McpSessionMintRefusal | null {
	switch (result.kind) {
		case 'allowed':
			return null;
		case 'limited':
			return {
				kind: 'refuse',
				reason: 'rate-limited',
				retryAfterSeconds: result.retryAfterSeconds,
			};
		case 'unavailable':
			return refuse('sign-in-unavailable');
		default:
			return result satisfies never;
	}
}

function refuse(
	reason: Exclude<McpSessionMintRefusal['reason'], 'rate-limited'>,
): McpSessionMintRefusal {
	return { kind: 'refuse', reason };
}
