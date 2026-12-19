import {
	normalizeToolPortalOrigin,
	mcpPortalTokenAudience,
	mcpConnectGrantAudience,
} from '@agent-collaboration/tool-access/contracts';
import { z } from 'zod';

import { organizationStatementLifetimeSeconds } from '#sign-in-core/contracts/organization-statement';
import { isDialableWebSocketAddress } from '#sign-in-core/contracts/person-link-mint';
import { machineLoginConfigurationSchema } from '#sign-in-core/machine-login/machine-login-contracts';

const loopbackHostnames = new Set(['localhost', '127.0.0.1', '[::1]']);
function isLoopbackHostname(hostname: string): boolean {
	const normalizedHostname = hostname.replace(/\.$/u, '');
	return (
		loopbackHostnames.has(normalizedHostname) ||
		normalizedHostname.endsWith('.localhost') ||
		/^127(?:\.\d+){3}$/u.test(normalizedHostname)
	);
}

export const applicationOriginSchema = z.string().refine((value: string): boolean => {
	const origin = URL.parse(value);
	return (
		origin !== null &&
		origin.origin === value &&
		origin.username === '' &&
		origin.password === '' &&
		cspSafeHostPattern.test(origin.hostname) &&
		(origin.protocol === 'https:' ||
			(origin.protocol === 'http:' && isLoopbackHostname(origin.hostname)))
	);
}, 'A canonical HTTPS origin, or HTTP loopback origin for local tests');

export const webStepUpAcrSchema = z.enum([
	'urn:switchboard:2fa:any',
	'urn:switchboard:2fa:passkey',
]);
export type WebStepUpAcr = z.infer<typeof webStepUpAcrSchema>;

export const firstPartyWebClientConfigSchema = z
	.strictObject({
		clientId: z.string().min(1),
		origin: applicationOriginSchema,
		callbackPath: z.literal('/auth/callback'),
		postLogoutRedirectPath: z
			.string()
			.refine(
				(value: string): boolean =>
					value.startsWith('/') && !value.startsWith('//') && !/[\\#\p{Cc}]/u.test(value),
			),
		audience: applicationOriginSchema,
		tokenEndpointAuthMethod: z.literal('client_secret_basic'),
		allowedAcrValues: z.array(webStepUpAcrSchema).min(1),
	})
	.refine((client): boolean => client.origin === client.audience, {
		path: ['audience'],
		message: 'A web-session audience must equal its application origin',
	});
export type FirstPartyWebClientConfig = z.infer<typeof firstPartyWebClientConfigSchema>;

export type OriginTopology =
	| { readonly kind: 'single-origin'; readonly origin: string }
	| { readonly kind: 'split-origin'; readonly authOrigin: string; readonly appOrigin: string };

export function deriveOriginTopology(configuration: {
	readonly issuer: string;
	readonly appOrigin?: string | undefined;
}): OriginTopology {
	return configuration.appOrigin === undefined || configuration.appOrigin === configuration.issuer
		? { kind: 'single-origin', origin: configuration.issuer }
		: {
				kind: 'split-origin',
				authOrigin: configuration.issuer,
				appOrigin: configuration.appOrigin,
			};
}
/**
 * A host the pages' CSP can name as one exact source: DNS labels of letters, digits and hyphens
 * (the URL parser has already lowercased and punycoded them), or a bracketed IPv6 address. The URL
 * standard lets `;`, `,`, `'` and `"` through in a host, and each would end or split a CSP
 * directive; `*` would be a wildcard (C3 names one exact origin).
 */
const cspSafeHostPattern = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])$/u;

/**
 * Central's person-link origin as a WebSocket origin, serialized exactly as the URL standard does:
 * `wss://host[:port]`, or `ws://` only for a loopback host. No path, query, slash or credentials,
 * and no whitespace, control or CSP-significant character anywhere. Non-loopback issuers
 * require `wss://`: see the deployment schema's own check.
 */
const centralWebSocketOriginSchema = z.string().refine((value: string): boolean => {
	// The URL parser drops tabs and newlines and trims spaces, so check the raw value first.
	if (/[\s\p{Cc}]/u.test(value)) return false;
	let address: URL;
	try {
		address = new URL(value);
	} catch {
		return false;
	}
	return (
		isDialableWebSocketAddress(address) &&
		cspSafeHostPattern.test(address.hostname) &&
		address.username === '' &&
		address.password === '' &&
		address.origin === value
	);
}, 'A wss:// origin, or ws:// on a loopback host: no path, query, slash, wildcard or CSP-significant character');

/** The exact loopback hosts a staging verification issuer may name: no `.localhost` or trailing dot. */
const stagingVerificationLoopbackHostnames = new Set(['localhost', '127.0.0.1', '[::1]']);
/**
 * A Cloudflare `*.workers.dev` hostname with one or two DNS labels before the suffix (a Worker,
 * or a Worker on an account subdomain, as `staging-auth.agentswitchboard-staging.workers.dev`).
 */
const workersDevHostnamePattern =
	/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)?\.workers\.dev$/u;

const tailnetMachineHostnamePattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2}ts\.net$/u;
const productionSignInDomains = ['getagentswitchboard.com', 'getagentswitchboard.dev'];

export function isProductionSignInIssuer(issuer: URL): boolean {
	const hostname = issuer.hostname.replace(/\.$/u, '');
	return productionSignInDomains.some(
		(domain) => hostname === domain || hostname.endsWith(`.${domain}`),
	);
}

function hasPunycodeLabel(hostname: string): boolean {
	return hostname.split('.').some((label) => label.startsWith('xn--'));
}

/** The entry's HTTPS Tailscale host class, with the same label and port policy as Turnstile. */
export function isStagingVerificationTailnetIssuer(issuer: URL): boolean {
	return (
		issuer.protocol === 'https:' &&
		tailnetMachineHostnamePattern.test(issuer.hostname) &&
		!hasPunycodeLabel(issuer.hostname)
	);
}

/**
 * The staging entry accepts a canonical origin on exact loopback, an HTTPS Worker on its
 * default port, or an HTTPS tailnet machine. Pass configured text here before URL normalization
 * can hide another spelling. A URL object can establish only its already-normalized form.
 */
export function isStagingVerificationIssuer(input: string | URL): boolean {
	if (typeof input === 'string' && !URL.canParse(input)) return false;
	const issuer = typeof input === 'string' ? new URL(input) : input;
	if (
		(typeof input === 'string' && issuer.origin !== input) ||
		(issuer.protocol !== 'https:' && issuer.protocol !== 'http:') ||
		issuer.href !== `${issuer.origin}/` ||
		isProductionSignInIssuer(issuer)
	)
		return false;
	if (isStagingVerificationLoopbackIssuer(issuer)) return true;
	return (
		isStagingVerificationTailnetIssuer(issuer) ||
		(issuer.protocol === 'https:' &&
			issuer.port === '' &&
			workersDevHostnamePattern.test(issuer.hostname) &&
			!hasPunycodeLabel(issuer.hostname))
	);
}

/** A loopback staging issuer: its host must also listen on loopback only. */
export function isStagingVerificationLoopbackIssuer(issuer: URL): boolean {
	return stagingVerificationLoopbackHostnames.has(issuer.hostname);
}

export function isStagingHostIssuer(issuer: URL): boolean {
	if (issuer.username !== '' || issuer.password !== '' || issuer.hostname.endsWith('.'))
		return false;
	if (isStagingVerificationLoopbackIssuer(issuer))
		return issuer.protocol === 'http:' || issuer.protocol === 'https:';
	return (
		issuer.protocol === 'https:' &&
		((issuer.port === '' && workersDevHostnamePattern.test(issuer.hostname)) ||
			tailnetMachineHostnamePattern.test(issuer.hostname))
	);
}

/** Whether a bound listener host is loopback, the only bind a loopback staging issuer allows. */
export function isLoopbackListenHost(hostname: string): boolean {
	return ['127.0.0.1', '::1', 'localhost'].includes(hostname);
}

const turnstileSiteSchema = z.strictObject({ siteKey: z.string().min(1) });
const localSiteVerifyUrlSchema = z.url().refine((value: string): boolean => {
	const endpoint = new URL(value);
	return (
		isLoopbackHostname(endpoint.hostname) &&
		['http:', 'https:'].includes(endpoint.protocol) &&
		endpoint.username === '' &&
		endpoint.password === '' &&
		endpoint.hash === ''
	);
}, 'Local siteverify must use a loopback HTTP endpoint');

const turnstileConfigurationSchema = z.discriminatedUnion('kind', [
	turnstileSiteSchema.extend({
		kind: z.literal('local'),
		siteVerifyURLOverride: localSiteVerifyUrlSchema.optional(),
	}),
	turnstileSiteSchema.extend({ kind: z.literal('deployed') }),
	z.strictObject({ kind: z.literal('disabled-for-staging') }),
]);

export const vaultAdminOperatorConfigurationSchema = z
	.strictObject({
		allowedPersonIds: z.array(z.uuidv7().lowercase()).min(1),
		allowedAudiences: z.array(z.url({ protocol: /^https$/ })).min(1),
	})
	.superRefine((config, context): void => {
		for (const field of ['allowedPersonIds', 'allowedAudiences'] as const) {
			if (new Set(config[field]).size !== config[field].length)
				context.addIssue({
					code: 'custom',
					path: [field],
					message: 'Operator allowlist entries must be distinct',
				});
		}
	});
export type VaultAdminOperatorConfiguration = z.infer<typeof vaultAdminOperatorConfigurationSchema>;

export const signInConfigurationSchema = z
	.strictObject({
		// z.url() trims its output. Keep the original spelling until the entry's check.
		issuer: z.string().refine((value) => URL.canParse(value.trim()), 'Invalid URL'),
		appOrigin: applicationOriginSchema.optional(),
		firstPartyWebClients: z.array(firstPartyWebClientConfigSchema).optional(),
		mode: z.literal('private'),
		ownerEmail: z.email().transform((email) => email.toLowerCase()),
		toolPortalOrigin: z.string().transform(normalizeToolPortalOrigin),
		managementAudience: z.url(),
		centralIdentityAudience: z.url(),
		/** Central's admin audience for person-fleet tokens (Lead, 8 Nov): never the stamp audience. */
		centralAdminAudience: z.url(),
		/** Central's audience for the person-link token a browser presents on `/ws/web` (CENTRAL_WEB_LINK_AUDIENCE). */
		centralWebLinkAudience: z.string().min(1),
		/** Central's audience for the person-link token the owner CLI presents on `/ws/cli` (CENTRAL_CLI_LINK_AUDIENCE). */
		centralCliLinkAudience: z.string().min(1),
		/**
		 * The origin clients dial central's person links on, exactly: `wss://<central host>`, or
		 * `ws://` for a loopback host in tests. Sign-in proxies no WebSocket: each mint answers this
		 * origin's `/v1/organizations/{organization}/ws/{web|cli}`, and the pages' CSP names only it.
		 */
		centralWebSocketOrigin: centralWebSocketOriginSchema,
		/** Central's own CENTRAL_PUBLIC_ORIGIN: every admin proof's `htu` is this plus the route. */
		centralPublicOrigin: z
			.url()
			.refine(
				(value) => new URL(value).origin === value,
				'An origin only: no path, query or slash',
			),
		/** The system client the owner page mints per-request person-fleet tokens with. */
		adminPageClientId: z.string().min(1),
		/** The owner fleet CLI's system client: loopback PKCE, key-bound refresh (t15e). */
		ownerFleetCliClientId: z.string().min(1),
		organizationStatementLifetimeSeconds: z.literal(organizationStatementLifetimeSeconds),
		/** D7 (Lead, 12 Nov): one deadline bounds each renewal attempt inside a request. */
		organizationStampRenewalDeadlineMilliseconds: z
			.number()
			.int()
			.positive()
			.max(60_000)
			.default(5_000),
		organizationIds: z.array(z.uuidv7()).min(1),
		ownerCliClientId: z.string().min(1),
		ownerCliRedirectUri: z.url().refine((value) => {
			const redirect = new URL(value);
			return (
				redirect.protocol === 'http:' &&
				['127.0.0.1', 'localhost', '[::1]'].includes(redirect.hostname) &&
				redirect.username === '' &&
				redirect.password === '' &&
				redirect.hash === ''
			);
		}, 'Owner CLI redirects must use an HTTP loopback address'),
		accessTokenSeconds: z.number().int().positive().max(300).default(300),
		machineLogin: machineLoginConfigurationSchema.optional(),
		vaultAdminOperator: vaultAdminOperatorConfigurationSchema.optional(),
		turnstile: turnstileConfigurationSchema,
		managementHumanCheck: z
			.enum(['remembered-login', 'fresh-verified-uv', 'exact-operation-binding'])
			.default('remembered-login'),
		/**
		 * Tier-1 staging only (owner, 29 Nov): offers `POST /api/staging-verification/owner-session`,
		 * which issues the owner a real session to a holder of the host's separate
		 * `STAGING_VERIFICATION_SECRET`. Allowed only on a canonical staging verification origin.
		 */
		stagingVerificationEntry: z.strictObject({ kind: z.literal('enabled') }).optional(),
	})
	.superRefine((configuration, context): void => {
		const machineLogin = configuration.machineLogin;
		// The issuer's own check has already reported a value that is not a URL; nothing below may throw.
		const issuerText = configuration.issuer.trim();
		if (!URL.canParse(issuerText)) return;
		const issuer = new URL(issuerText);
		if (configuration.vaultAdminOperator !== undefined && issuer.protocol !== 'https:')
			context.addIssue({
				code: 'custom',
				path: ['vaultAdminOperator'],
				message: 'Operator tokens require an HTTPS issuer',
			});
		if (
			configuration.stagingVerificationEntry !== undefined &&
			!isStagingVerificationIssuer(configuration.issuer)
		)
			context.addIssue({
				code: 'custom',
				path: ['stagingVerificationEntry'],
				message:
					'The staging verification entry requires a canonical loopback, HTTPS workers.dev or HTTPS tailnet origin',
			});
		const localIssuer = isLoopbackHostname(issuer.hostname);
		const turnstileKind = configuration.turnstile.kind;
		if (turnstileKind === 'disabled-for-staging' && !isStagingHostIssuer(issuer))
			context.addIssue({
				code: 'custom',
				path: ['turnstile', 'kind'],
				message:
					'Turnstile can be disabled only on a loopback, *.workers.dev or *.ts.net staging issuer',
			});
		if (turnstileKind !== 'disabled-for-staging' && (turnstileKind === 'local') !== localIssuer)
			context.addIssue({
				code: 'custom',
				path: ['turnstile', 'kind'],
				message: 'Local Turnstile requires a loopback issuer; deployed Turnstile forbids it',
			});
		// Cleartext ws:// is for loopback tests; a deployment's people always dial central over TLS.
		// A string check: this runs even when the origin itself already failed to parse.
		if (
			(turnstileKind === 'deployed' ||
				(turnstileKind === 'disabled-for-staging' &&
					!isStagingVerificationLoopbackIssuer(issuer))) &&
			!configuration.centralWebSocketOrigin.startsWith('wss://')
		)
			context.addIssue({
				code: 'custom',
				path: ['centralWebSocketOrigin'],
				message: 'A deployed deployment needs a wss:// person-link origin',
			});
		// A token for one audience must never be accepted by another: every configured audience differs.
		const audiences = [
			...(configuration.vaultAdminOperator?.allowedAudiences ?? []),
			mcpPortalTokenAudience,
			mcpConnectGrantAudience,
			configuration.managementAudience,
			configuration.centralIdentityAudience,
			configuration.centralAdminAudience,
			configuration.centralWebLinkAudience,
			configuration.centralCliLinkAudience,
			...(machineLogin === undefined ? [] : [machineLogin.machineAudience]),
			...(configuration.firstPartyWebClients ?? []).map((client) => client.audience),
		];
		if (new Set(audiences).size !== audiences.length)
			context.addIssue({
				code: 'custom',
				path: ['centralAdminAudience'],
				message:
					'The management, stamp, admin, web link, CLI link and configured machine audiences must be distinct',
			});
		// Each system client has its own profile; one ID cannot hold two.
		if (
			new Set([
				configuration.ownerCliClientId,
				configuration.adminPageClientId,
				configuration.ownerFleetCliClientId,
				...(machineLogin === undefined ? [] : [machineLogin.routerClientId]),
				...(configuration.firstPartyWebClients ?? []).map((client) => client.clientId),
			]).size !==
			(machineLogin === undefined ? 3 : 4) + (configuration.firstPartyWebClients?.length ?? 0)
		)
			context.addIssue({
				code: 'custom',
				path: ['adminPageClientId'],
				message:
					'The management CLI, admin page, fleet CLI and configured device client need distinct IDs',
			});
	})
	.overwrite((configuration) => ({ ...configuration, issuer: configuration.issuer.trim() }));
export type SignInConfiguration = z.infer<typeof signInConfigurationSchema>;
