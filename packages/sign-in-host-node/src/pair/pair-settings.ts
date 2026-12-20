import { isAbsolute, join, resolve } from 'node:path';

import { signInConfigurationSchema } from '@agent-collaboration/sign-in-core';
import { createWebSignInCapabilities } from '@agent-collaboration/sign-in-platform-web';
import { parse, type ParseError } from 'jsonc-parser';
import { z } from 'zod';

export class PairRefusal extends Error {}

const absolutePathSchema = z
	.string()
	.refine(isAbsolute)
	.refine(
		(value) => !/[\p{Cc}]/u.test(value),
		'Expected an absolute path without control characters',
	);
const portSchema = z.number().int().min(1).max(65535);
export const pairPortSchema = z
	.string()
	.regex(/^\d{1,5}$/u)
	.transform(Number)
	.pipe(portSchema);
const dnsLabel = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
export const machineNameSchema = z
	.string()
	.transform((value) => value.toLowerCase().replace(/\.$/u, ''))
	.pipe(
		z
			.string()
			.max(253)
			.regex(new RegExp(`^(?:${dnsLabel}\\.)+${dnsLabel}$`, 'u')),
	);

const pairInputSchema = z.strictObject({
	name: z.string().regex(/^[a-z0-9-]{1,32}$/u),
	root: absolutePathSchema.optional(),
	machineName: machineNameSchema.optional(),
	ports: z
		.strictObject({
			signIn: portSchema.default(9200),
			central: portSchema.default(9300),
			httpsSignIn: portSchema.default(443),
			httpsCentral: portSchema.default(8443),
		})
		.prefault({}),
	centralBinary: absolutePathSchema,
	nodeBinary: absolutePathSchema.optional(),
	ownerEmail: z.email().transform((value) => value.toLowerCase()),
	google: z.strictObject({ clientId: z.string().trim().min(1) }),
	github: z.strictObject({ clientId: z.string().trim().min(1) }),
	turnstileSiteKey: z.string().trim().min(1),
});
type PairInput = z.infer<typeof pairInputSchema>;

export const tailnetStatusSchema = z.looseObject({
	Self: z.looseObject({ DNSName: machineNameSchema }),
	CertDomains: z.array(z.string()).min(1),
});

export const pairIdsSchema = z.strictObject({
	dbIdentity: z.uuidv7(),
	genesisOpId: z.uuidv7(),
	serviceId: z.uuidv7(),
	organizationId: z.uuidv7(),
	routerClientId: z.uuidv7(),
	adminPageClientId: z.string().min(1),
	ownerFleetCliClientId: z.string().min(1),
	ownerCliClientId: z.string().min(1),
});
export type PairIds = z.infer<typeof pairIdsSchema>;
export type PairSettings = Omit<PairInput, 'root' | 'nodeBinary' | 'machineName'> & {
	readonly root: string;
	readonly nodeBinary: string;
	readonly machineName: string;
};

export function parsePairJson(content: string): unknown {
	const errors: ParseError[] = [];
	const parsed: unknown = parse(content, errors, { allowTrailingComma: true });
	if (errors.length > 0 || parsed === undefined) throw new PairRefusal('Invalid JSONC.');
	return parsed;
}

export function parsePairInput(content: string): PairInput {
	const parsed = pairInputSchema.safeParse(parsePairJson(content));
	if (!parsed.success) {
		const paths = parsed.error.issues.flatMap((issue) =>
			issue.code === 'unrecognized_keys'
				? issue.keys.map((key) => [...issue.path, key].join('.'))
				: [issue.path.join('.') || 'pair.jsonc'],
		);
		throw new PairRefusal(`Invalid pair settings: ${paths.join(', ')}.`);
	}
	const { signIn, central, httpsSignIn, httpsCentral } = parsed.data.ports;
	if (signIn === central || httpsSignIn === httpsCentral)
		throw new PairRefusal('Sign-in and Central must use distinct ports on each side of Serve.');
	return parsed.data;
}

export function resolvePairSettings(props: {
	readonly input: PairInput;
	readonly home: string;
	readonly nodeBinary: string;
	readonly machineName: string;
}): PairSettings {
	const { input, home, machineName } = props;
	return {
		...input,
		root: resolvePairRoot(input, home),
		nodeBinary: input.nodeBinary ?? props.nodeBinary,
		machineName,
	};
}

export function resolvePairRoot(input: Pick<PairInput, 'root' | 'name'>, home: string): string {
	return resolve(input.root ?? join(home, '.switchboard-pair', input.name));
}

export function mintPairIds(name: string): PairIds {
	const { ids } = createWebSignInCapabilities();
	return {
		dbIdentity: ids.nextId(),
		genesisOpId: ids.nextId(),
		serviceId: ids.nextId(),
		organizationId: ids.nextId(),
		routerClientId: ids.nextId(),
		adminPageClientId: `switchboard-admin-page-${name}`,
		ownerFleetCliClientId: `switchboard-fleet-cli-${name}`,
		ownerCliClientId: `switchboard-owner-cli-${name}`,
	};
}

export interface PairPaths {
	readonly configDirectory: string;
	readonly ids: string;
	readonly centralConfig: string;
	readonly signInConfig: string;
	readonly secrets: string;
	readonly centralDirectory: string;
	readonly signInDirectory: string;
	readonly socket: string;
	readonly rpId: string;
}

export function pairPaths(root: string): PairPaths {
	const configDirectory = join(root, 'config');
	const centralDirectory = join(root, 'central');
	const signInDirectory = join(root, 'sign-in');
	const socket = join(centralDirectory, 'signin.sock');
	if (Buffer.byteLength(socket) >= 103)
		throw new PairRefusal(
			'Central socket path must be shorter than 103 bytes. Set a shorter root.',
		);
	return {
		configDirectory,
		ids: join(configDirectory, 'pair-ids.json'),
		centralConfig: join(configDirectory, 'central-serve.jsonc'),
		signInConfig: join(configDirectory, 'sign-in-host-node.jsonc'),
		secrets: join(configDirectory, 'sign-in.secrets.json'),
		centralDirectory,
		signInDirectory,
		socket,
		rpId: join(signInDirectory, 'passkey-relying-party-id'),
	};
}

export interface PairOrigins {
	readonly issuer: string;
	readonly centralOrigin: string;
	readonly webSocketOrigin: string;
	readonly linkUrlTemplate: string;
}

export function pairOrigins(
	machineName: string,
	httpsSignIn: number,
	httpsCentral: number,
): PairOrigins {
	const issuer = new URL(`https://${machineName}:${httpsSignIn}`).origin;
	const centralOrigin = new URL(`https://${machineName}:${httpsCentral}`).origin;
	return {
		issuer,
		centralOrigin,
		webSocketOrigin: centralOrigin.replace(/^https:/u, 'wss:'),
		linkUrlTemplate: `${centralOrigin}/v1/organizations/{organization_id}/link`,
	};
}

export function derivePairConfigs(
	settings: PairSettings,
	ids: PairIds,
): {
	readonly central: object;
	readonly signIn: object;
} {
	const paths = pairPaths(settings.root);
	const { signIn, central, httpsSignIn, httpsCentral } = settings.ports;
	const { issuer, centralOrigin, webSocketOrigin, linkUrlTemplate } = pairOrigins(
		settings.machineName,
		httpsSignIn,
		httpsCentral,
	);
	const audience = `${centralOrigin}/aud/identity`;
	const adminAudience = `${centralOrigin}/aud/admin`;
	const webLinkAudience = `${centralOrigin}/aud/web-link`;
	const cliLinkAudience = `${centralOrigin}/aud/cli-link`;
	const machineAudience = `${centralOrigin}/aud/machine`;
	const configuration = {
		issuer,
		mode: 'private',
		ownerEmail: settings.ownerEmail,
		toolPortalOrigin: issuer,
		managementAudience: `${issuer}/aud/management`,
		centralIdentityAudience: audience,
		centralAdminAudience: adminAudience,
		centralWebLinkAudience: webLinkAudience,
		centralCliLinkAudience: cliLinkAudience,
		centralPublicOrigin: centralOrigin,
		centralWebSocketOrigin: webSocketOrigin,
		adminPageClientId: ids.adminPageClientId,
		ownerFleetCliClientId: ids.ownerFleetCliClientId,
		ownerCliClientId: ids.ownerCliClientId,
		ownerCliRedirectUri: 'http://127.0.0.1/callback',
		organizationStatementLifetimeSeconds: 10368000,
		organizationIds: [ids.organizationId],
		turnstile: { kind: 'deployed', siteKey: settings.turnstileSiteKey },
		machineLogin: { routerClientId: ids.routerClientId, machineAudience, linkUrlTemplate },
	} satisfies z.input<typeof signInConfigurationSchema>;
	if (!signInConfigurationSchema.safeParse(configuration).success)
		throw new PairRefusal('Derived Sign-in configuration was refused.');
	return {
		central: {
			listen: `127.0.0.1:${central}`,
			root: paths.centralDirectory,
			signIn: {
				issuer,
				allowedWebOrigin: issuer,
				publicOrigin: centralOrigin,
				audience,
				adminAudience,
				webLinkAudience,
				cliLinkAudience,
				machineAudience,
				jwksUrl: `${issuer}/api/auth/jwks`,
				serviceId: ids.serviceId,
			},
		},
		signIn: {
			dbIdentity: ids.dbIdentity,
			stateDirectory: paths.signInDirectory,
			centralSocketPath: paths.socket,
			secretsFile: paths.secrets,
			hostname: '127.0.0.1',
			port: signIn,
			configuration,
			google: settings.google,
			github: settings.github,
			clientAddress: {
				kind: 'trusted-proxy',
				peers: ['127.0.0.1', '::1'],
				header: 'x-forwarded-for',
			},
		},
	};
}
