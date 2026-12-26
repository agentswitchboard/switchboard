import {
	matchMcpPortalMintPath,
	mcpConnectGrantPath,
	mcpPortalTokenPath,
	mcpSessionTokenPath,
	type McpMintRoute,
} from '#sign-in-core/contracts/mcp-portal-mint';
import { matchPersonLinkTokenPath } from '#sign-in-core/contracts/person-link-mint';
import { connectorOAuthCallbackPath } from '#sign-in-core/mcp-portal-callback/connector-callback-path';

export type SignInSpanAttributeValue = string | number | boolean;
export type SignInSpanAttributes = Readonly<Record<string, SignInSpanAttributeValue>>;

export interface SignInTracer {
	withSpan<TResult>(
		name: string,
		attributes: SignInSpanAttributes,
		run: () => Promise<TResult>,
	): Promise<TResult>;
}

export const noopSignInTracer: SignInTracer = {
	withSpan<TResult>(
		_name: string,
		_attributes: SignInSpanAttributes,
		run: () => Promise<TResult>,
	): Promise<TResult> {
		return run();
	},
};

/** Run the operation once and use its own settlement even when instrumentation fails. */
export async function runSignInTracedOperation<TResult>(
	run: () => Promise<TResult>,
	trace: (runOnce: () => Promise<TResult>) => Promise<TResult>,
): Promise<TResult> {
	let operation: Promise<TResult> | undefined;
	const runOnce = (): Promise<TResult> => (operation ??= (async (): Promise<TResult> => run())());
	try {
		await trace(runOnce);
	} catch {
		// Instrumentation can fail on either side of starting the operation.
	}
	return runOnce();
}

const staticSpanRoutes: ReadonlySet<string> = new Set([
	'/',
	'/.well-known/openid-configuration',
	'/.well-known/oauth-authorization-server',
	'/api/auth/callback/github',
	'/api/auth/callback/google',
	'/api/auth/get-session',
	'/api/auth/jwks',
	'/api/auth/oauth2/authorize',
	'/api/auth/oauth2/introspect',
	'/api/auth/oauth2/token',
	'/api/auth/organization/accept-invitation',
	'/api/auth/organization/cancel-invitation',
	'/api/auth/organization/create',
	'/api/auth/organization/invite-member',
	'/api/auth/organization/people',
	'/api/auth/organization/people-list',
	'/api/auth/organization/person-membership',
	'/api/auth/organization/remove-member',
	'/api/auth/organization/retry-provisioning',
	'/api/auth/organization/self-context',
	'/api/auth/organization/set-active',
	'/api/auth/passkey/verify-authentication',
	'/api/auth/sign-in/social',
	'/api/fleet/signed-in-route-context',
	'/api/ui/compose',
	'/people',
	'/auth-bff/verifySession',
	'/auth-bff/readSignedInRouteContext',
	'/auth-bff/mintPersonLinkWebToken',
	'/auth-bff/executeOrganizationAction',
	'/auth-bff/revokeSession',
	'/approvals',
	'/auth/login',
	'/auth/callback',
	'/auth/step-up',
	'/auth/sign-out',
	'/boards',
	'/settings',
	'/consent',
	'/device',
	'/machines',
	'/me',
	connectorOAuthCallbackPath,
	'/organization-admin',
	'/owner-ready',
	'/sign-in',
	'/ws/web-token',
]);

/** Only fixed route labels cross the telemetry boundary, including on malformed requests. */
export function scrubSignInSpanRoute(pathname: string): string {
	const [path = ''] = pathname.split(/[?#]/u, 1);
	if (staticSpanRoutes.has(path)) return path;
	const mint = matchPersonLinkTokenPath(path);
	if (mint?.kind === 'mint') return `/api/fleet/organizations/:id/ws/${mint.client}-token`;
	const mcpMint = matchMcpPortalMintPath(path);
	if (mcpMint !== null) return mcpMintSpanRoute(mcpMint.route.kind);
	if (/^\/approvals\/[^/]+$/u.test(path)) return '/approvals/:id';
	if (/^\/api\/auth\/organization\/[^/]+\/.+$/u.test(path)) return '/api/auth/organization/:id/*';
	if (/^\/api\/auth\/organization\/[^/]+$/u.test(path)) return '/api/auth/organization/:id';
	return '/unknown';
}

function mcpMintSpanRoute(kind: McpMintRoute['kind']): string {
	const labels = { organizationId: ':id', workspaceId: ':workspaceId' };
	switch (kind) {
		case 'portal':
			return mcpPortalTokenPath(labels);
		case 'machine-session':
			return mcpSessionTokenPath(labels);
		case 'connect':
			return mcpConnectGrantPath(labels.organizationId);
		default:
			return kind satisfies never;
	}
}

export interface ServerTimingEntry {
	readonly name: string;
	readonly durMs?: number;
	readonly desc?: string;
}

export function formatServerTimingHeader(entries: readonly ServerTimingEntry[]): string {
	const values: string[] = [];
	for (const { name, durMs, desc } of entries) {
		if (!/^[a-z0-9_-]+$/u.test(name)) continue;
		let value = name;
		if (durMs !== undefined && Number.isFinite(durMs) && durMs >= 0)
			value += ';dur=' + durMs.toFixed(1);
		if (desc !== undefined && /^[a-zA-Z0-9._-]{1,32}$/u.test(desc)) value += ';desc="' + desc + '"';
		values.push(value);
	}
	return values.join(', ');
}

export function appendServerTimingHeader(
	response: Response,
	entries: readonly ServerTimingEntry[],
): Response {
	const value = formatServerTimingHeader(entries);
	if (!value) return response;
	const headers = new Headers(response.headers);
	headers.append('server-timing', value);
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}
