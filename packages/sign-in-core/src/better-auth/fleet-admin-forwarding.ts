import { decodeJwt } from 'jose';
import { z } from 'zod';

import { adminPageRedirectUri } from '#sign-in-core/better-auth/organization-admin-page';
import type { FleetAdminAnswer } from '#sign-in-core/central-link/fleet-admin-client';
import {
	createFleetAdminProofKey,
	fleetAdminProofKeyThumbprint,
	signFleetAdminProof,
	type FleetAdminProofKey,
} from '#sign-in-core/central-link/fleet-admin-proof';
import {
	collectWorkspacePages,
	type ListWorkspacesResult,
} from '#sign-in-core/central-link/list-workspaces';
import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import { listWorkspacesPageLimit } from '#sign-in-core/contracts/fleet-admin-wire';
import { personFleetTokenClaimsSchema } from '#sign-in-core/contracts/person-fleet-token';
import { trustedSignInClientAddressHeader } from '#sign-in-core/contracts/sign-in-client-address';
import type { SignInPlatform } from '#sign-in-core/contracts/sign-in-platform';
import {
	base64UrlSha256,
	fleetAdminIntentDigest,
	fleetAdminRequestSchema,
	fleetAdminRoutePaths,
	type FleetAdminRequest,
} from '#sign-in-core/organizations/fleet-admin-operation';
import type { RunOrganizationFleetCall } from '#sign-in-core/organizations/organization-fleet-call';

type SelfCall = (request: Request) => Promise<Response>;
type PersonFleetCredential =
	| { readonly kind: 'issued'; readonly accessToken: string }
	| { readonly kind: 'refused'; readonly status: number };

interface PersonFleetCaller {
	readonly request: Request;
	readonly configuration: SignInConfiguration;
	readonly platform: Pick<SignInPlatform, 'centralClient' | 'clock' | 'crypto' | 'ids'>;
	readonly signIn: SelfCall;
	readonly runFleetCall: RunOrganizationFleetCall;
}

type PersonFleetAnswer =
	| FleetAdminAnswer
	| { readonly kind: 'organization-mismatch' }
	| { readonly kind: 'credential-refused'; readonly status: number };

/**
 * The device-approval page's workspace list. For each page the server makes a key that lives
 * only in this call, obtains a person-fleet token bound to it through the full sign-in handler
 * (so every release fence runs), signs central's proof and sends it over the private link. The
 * key and token are dropped when this returns; nothing is stored or returned.
 */
export async function listWorkspacesForPerson(
	props: PersonFleetCaller & { readonly organizationId: string },
): Promise<ListWorkspacesResult> {
	return collectWorkspacePages(async (after) => {
		const parsed = fleetAdminRequestSchema.safeParse({
			operation: 'ListWorkspaces',
			organizationId: props.organizationId,
			limit: listWorkspacesPageLimit,
			...(after === undefined ? {} : { after }),
		});
		if (!parsed.success || props.request.headers.has('authorization'))
			return { result: 'refused', reason: 'notPermitted' };
		const answer = await sendSignedFleetAdminRequest({ ...props, operation: parsed.data });
		switch (answer.kind) {
			case 'answered':
				if (answer.result.result === 'workspaces' || answer.result.result === 'refused')
					return answer.result;
				return { result: 'unavailable' };
			case 'credential-refused':
			case 'organization-mismatch':
				return { result: 'refused', reason: 'notPermitted' };
			case 'request-refused':
			case 'unauthenticated':
			case 'answered-unavailable':
			case 'unknown':
				return { result: 'unavailable' };
			default:
				return answer satisfies never;
		}
	});
}

async function sendSignedFleetAdminRequest(
	props: PersonFleetCaller & { readonly operation: FleetAdminRequest },
): Promise<PersonFleetAnswer> {
	const key = await createFleetAdminProofKey(props.platform.crypto);
	const credential = await obtainPersonFleetCredential({ ...props, key });
	if (credential.kind === 'refused')
		return { kind: 'credential-refused', status: credential.status };
	const { operation } = props;
	// The token names the session's organization and binds this request's key; a body naming
	// another organization, or a token bound elsewhere, is refused before anything is sent.
	const claims = personFleetTokenClaimsSchema.safeParse(decodeJwt(credential.accessToken));
	if (
		!claims.success ||
		claims.data.organization_id !== operation.organizationId ||
		claims.data.cnf.jkt !== (await fleetAdminProofKeyThumbprint(props.platform.crypto, key))
	)
		return { kind: 'organization-mismatch' };
	const proof = await signFleetAdminProof(props.platform.crypto, {
		key,
		htu: `${props.configuration.centralPublicOrigin}${fleetAdminRoutePaths[operation.operation]}`,
		requestId: props.platform.ids.nextId(),
		issuedAtSeconds: Math.floor(props.platform.clock.now() / 1000),
		bound: {
			accessToken: credential.accessToken,
			intent: await fleetAdminIntentDigest(props.platform.crypto, operation),
		},
	});
	// Central refuses an unstamped store before it verifies the proof, so a retry may reuse it.
	const run = await props.runFleetCall<FleetAdminAnswer>({
		organizationId: operation.organizationId,
		// R-retrysignal: only the retry carries the run's deadline to the link.
		send: async (retry) =>
			props.platform.centralClient.sendFleetAdminRequest({
				operation,
				accessToken: credential.accessToken,
				proof,
				...(retry === null ? {} : { signal: retry.signal }),
			}),
		answeredUnavailable: (sent) => sent.kind === 'answered-unavailable',
		atDeadline: { kind: 'unknown', reason: 'timeout' },
	});
	return run.kind === 'held' ? { kind: 'answered-unavailable' } : run.answer;
}

/** Native authorization with the caller's own cookie, then a DPoP-bound token exchange. */
async function obtainPersonFleetCredential(props: {
	readonly request: Request;
	readonly configuration: SignInConfiguration;
	readonly platform: Pick<SignInPlatform, 'clock' | 'crypto' | 'ids'>;
	readonly signIn: SelfCall;
	readonly key: FleetAdminProofKey;
}): Promise<PersonFleetCredential> {
	const issuer = props.configuration.issuer;
	const redirectUri = adminPageRedirectUri(props.configuration);
	const verifierBytes = new Uint8Array(32);
	props.platform.crypto.getRandomValues(verifierBytes);
	const verifier = base64Url(verifierBytes);
	// Authorization is the person's browser step and carries their cookie; the exchange is the
	// PKCE client's own call and carries none. Both keep the host's trusted client address.
	const clientAddress = props.request.headers.get(trustedSignInClientAddressHeader);
	const addressed: Record<string, string> =
		clientAddress === null ? {} : { [trustedSignInClientAddressHeader]: clientAddress };
	const cookie = props.request.headers.get('cookie');
	const authorize = new URL('/api/auth/oauth2/authorize', issuer);
	authorize.search = new URLSearchParams({
		response_type: 'code',
		client_id: props.configuration.adminPageClientId,
		redirect_uri: redirectUri,
		scope: 'fleet:admin',
		state: props.platform.ids.nextId(),
		code_challenge: await base64UrlSha256(props.platform.crypto, verifier),
		code_challenge_method: 'S256',
		resource: props.configuration.centralAdminAudience,
	}).toString();
	const authorized = await props.signIn(
		new Request(authorize, {
			headers: {
				...addressed,
				...(cookie === null ? {} : { cookie }),
				'sec-fetch-mode': 'navigate',
				accept: 'text/html',
			},
			redirect: 'manual',
		}),
	);
	const location = authorized.headers.get('location');
	const returned = location === null ? null : new URL(location, issuer);
	const code =
		returned !== null && returned.origin + returned.pathname === redirectUri
			? returned.searchParams.get('code')
			: null;
	if (code === null) return { kind: 'refused', status: authorized.status };
	const tokenEndpoint = new URL('/api/auth/oauth2/token', issuer).toString();
	const exchanged = await props.signIn(
		new Request(tokenEndpoint, {
			method: 'POST',
			headers: {
				...addressed,
				'content-type': 'application/x-www-form-urlencoded',
				dpop: await signFleetAdminProof(props.platform.crypto, {
					key: props.key,
					htu: tokenEndpoint,
					requestId: props.platform.ids.nextId(),
					issuedAtSeconds: Math.floor(props.platform.clock.now() / 1000),
				}),
			},
			body: new URLSearchParams({
				grant_type: 'authorization_code',
				code,
				redirect_uri: redirectUri,
				client_id: props.configuration.adminPageClientId,
				code_verifier: verifier,
				resource: props.configuration.centralAdminAudience,
			}).toString(),
		}),
	);
	const body: unknown = await exchanged.json().catch(() => null);
	const token = z.object({ access_token: z.string().min(1) }).safeParse(body);
	return exchanged.ok && token.success
		? { kind: 'issued', accessToken: token.data.access_token }
		: { kind: 'refused', status: exchanged.status };
}

function base64Url(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}
