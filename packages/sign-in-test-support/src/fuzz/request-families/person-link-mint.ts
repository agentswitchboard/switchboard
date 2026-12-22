/** Sign-in's person-link mint routes. */
export const personLinkWebMintPath = '/api/fleet/organizations/{organization_id}/ws/web-token';
export const personLinkCliMintPath = '/api/fleet/organizations/{organization_id}/ws/cli-token';
export const personLinkTuiGatewayMintPath =
	'/api/fleet/organizations/{organization_id}/ws/tui-gateway-token';

/*
 * Every variant is refused before anything is read or minted, so none reaches central: F1's
 * fault-free lane has no central link. B2e covers web and CLI dials to real central separately.
 */
const webVariants = [
	'non-post',
	'upgrade',
	'no-cookie',
	'cli-credential',
	'no-origin',
	'other-origin',
	'cross-site-fetch',
	'form-content-type',
	'unknown-body-field',
] as const;
const cliVariants = [
	'non-post',
	'upgrade',
	'cookie',
	'origin',
	'fetch-site',
	'fetch-mode',
	'bearer-scheme',
	'dpop-without-proof',
	'no-credential',
	'form-content-type',
] as const;
export type WebMintVariant = (typeof webVariants)[number];
export type CliMintVariant = (typeof cliVariants)[number];
const gatewayVariants = [
	...cliVariants,
	'missing-target-machine-id',
	'non-uuid7-target-machine-id',
	'uppercase-target-machine-id',
	'unknown-body-field',
] as const;
type GatewayMintVariant = (typeof gatewayVariants)[number];

/** The issuer's hostname on another port: an origin that is not the issuer's exact origin. */
export function otherOrigin(issuer: string): string {
	const address = new URL(issuer);
	return `${address.protocol}//${address.hostname}:${address.port === '1' ? '2' : '1'}`;
}

export interface GeneratedMintRefusal {
	readonly pathname: string;
	readonly init: {
		readonly method: 'GET' | 'POST';
		readonly headers: Headers;
		readonly body: string;
	};
	readonly status: 400 | 401 | 403 | 405 | 415;
	readonly error: string;
}

// These variants must reach content-type and body validation before authentication.
// A correctly shaped envelope with a synthetic signature cannot authorize a mint.
const envelope = [
	{
		typ: 'dpop+jwt',
		alg: 'ML-DSA-65',
		jwk: { alg: 'ML-DSA-65', kty: 'AKP', pub: 'A'.repeat(2603) },
	},
	{
		jti: '019a3dce-2000-7000-8000-000000000001',
		htm: 'POST',
		htu: 'https://issuer.invalid/mint',
		iat: 1,
		ath: 'fixture',
	},
]
	.map((value) => Buffer.from(JSON.stringify(value)).toString('base64url'))
	.concat('A'.repeat(4412))
	.join('.');
const cookie = 'better-auth.session_token=fixture-only-session';
const dpop = 'DPoP fixture-only-person-fleet-token';

function refusal(props: {
	readonly path: string;
	readonly organizationId: string;
	readonly method?: 'GET' | 'POST';
	readonly headers: Headers;
	readonly body?: string;
	readonly status: GeneratedMintRefusal['status'];
	readonly error: string;
}): GeneratedMintRefusal {
	return {
		pathname: props.path.replace('{organization_id}', props.organizationId),
		init: { method: props.method ?? 'POST', headers: props.headers, body: props.body ?? '{}' },
		status: props.status,
		error: props.error,
	};
}

interface ShapeExtra {
	readonly method?: 'GET' | 'POST';
	readonly body?: string;
}

export const personLinkWebMintFamily = {
	route: { method: 'POST', path: personLinkWebMintPath },
	variants: webVariants,
	generate(organizationId: string, issuer: string, variant: WebMintVariant): GeneratedMintRefusal {
		const headers = new Headers({
			cookie,
			origin: new URL(issuer).origin,
			'sec-fetch-site': 'same-origin',
			'content-type': 'application/json',
		});
		const shaped = (
			status: GeneratedMintRefusal['status'],
			error: string,
			extra: ShapeExtra = {},
		): GeneratedMintRefusal =>
			refusal({ path: personLinkWebMintPath, organizationId, headers, status, error, ...extra });
		switch (variant) {
			case 'non-post':
				return shaped(405, 'method-not-allowed', { method: 'GET', body: '' });
			case 'upgrade':
				headers.set('upgrade', 'websocket');
				return shaped(403, 'upgrade-refused');
			case 'no-cookie':
				headers.delete('cookie');
				return shaped(401, 'credential-missing');
			case 'cli-credential':
				headers.set('authorization', dpop);
				headers.set('dpop', 'fixture-only-proof');
				return shaped(401, 'credential-ambiguous');
			case 'no-origin':
				headers.delete('origin');
				return shaped(403, 'origin-refused');
			case 'other-origin':
				// Same host, another port: not the issuer's exact origin.
				headers.set('origin', otherOrigin(issuer));
				return shaped(403, 'origin-refused');
			case 'cross-site-fetch':
				headers.set('sec-fetch-site', 'cross-site');
				return shaped(403, 'origin-refused');
			case 'form-content-type':
				headers.set('content-type', 'application/x-www-form-urlencoded');
				return shaped(415, 'content-type-refused');
			case 'unknown-body-field':
				return shaped(400, 'invalid-request', { body: '{"retry":true}' });
			default:
				return variant satisfies never;
		}
	},
} as const;

export const personLinkCliMintFamily = {
	route: { method: 'POST', path: personLinkCliMintPath },
	variants: cliVariants,
	generate(organizationId: string, issuer: string, variant: CliMintVariant): GeneratedMintRefusal {
		const headers = new Headers({
			authorization: dpop,
			dpop: envelope,
			'content-type': 'application/json',
		});
		const shaped = (
			status: GeneratedMintRefusal['status'],
			error: string,
			extra: ShapeExtra = {},
		): GeneratedMintRefusal =>
			refusal({ path: personLinkCliMintPath, organizationId, headers, status, error, ...extra });
		switch (variant) {
			case 'non-post':
				return shaped(405, 'method-not-allowed', { method: 'GET', body: '' });
			case 'upgrade':
				headers.set('upgrade', 'websocket');
				return shaped(403, 'upgrade-refused');
			case 'cookie':
				headers.set('cookie', cookie);
				return shaped(401, 'credential-ambiguous');
			case 'origin':
				headers.set('origin', new URL(issuer).origin);
				return shaped(403, 'browser-context-refused');
			case 'fetch-site':
				headers.set('sec-fetch-site', 'same-origin');
				return shaped(403, 'browser-context-refused');
			case 'fetch-mode':
				headers.set('sec-fetch-mode', 'cors');
				return shaped(403, 'browser-context-refused');
			case 'bearer-scheme':
				headers.set('authorization', 'Bearer fixture-only-person-fleet-token');
				return shaped(401, 'proof-refused');
			case 'dpop-without-proof':
				headers.delete('dpop');
				return shaped(401, 'proof-refused');
			case 'no-credential':
				headers.delete('authorization');
				headers.delete('dpop');
				return shaped(401, 'proof-refused');
			case 'form-content-type':
				headers.set('content-type', 'application/x-www-form-urlencoded');
				return shaped(415, 'content-type-refused');
			default:
				return variant satisfies never;
		}
	},
} as const;

export const personLinkTuiGatewayMintFamily = {
	route: { method: 'POST', path: personLinkTuiGatewayMintPath },
	variants: gatewayVariants,
	generate(
		organizationId: string,
		issuer: string,
		variant: GatewayMintVariant,
	): GeneratedMintRefusal {
		const targetMachineId = '019a3dce-2000-7000-8000-0000000000ab';
		const invalid = (body: unknown): GeneratedMintRefusal =>
			refusal({
				path: personLinkTuiGatewayMintPath,
				organizationId,
				headers: new Headers({
					authorization: dpop,
					dpop: envelope,
					'content-type': 'application/json',
				}),
				status: 400,
				error: 'invalid-request',
				body: JSON.stringify(body),
			});
		if (variant === 'missing-target-machine-id') return invalid({});
		if (variant === 'non-uuid7-target-machine-id')
			return invalid({ targetMachineId: '019a3dce-2000-4000-8000-0000000000ab' });
		if (variant === 'uppercase-target-machine-id')
			return invalid({ targetMachineId: targetMachineId.toUpperCase() });
		if (variant === 'unknown-body-field') return invalid({ targetMachineId, retry: true });

		const cli = personLinkCliMintFamily.generate(organizationId, issuer, variant);
		return {
			...cli,
			pathname: personLinkTuiGatewayMintPath.replace('{organization_id}', organizationId),
			init: {
				...cli.init,
				body: cli.init.method === 'GET' ? '' : JSON.stringify({ targetMachineId }),
			},
		};
	},
} as const;
