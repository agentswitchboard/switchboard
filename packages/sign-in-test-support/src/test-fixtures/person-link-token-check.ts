import { decodeProtectedHeader, jwtVerify, type createLocalJWKSet } from 'jose';
import { z } from 'zod';

/** A minted token's claims as central would admit them, or the first rule it breaks. */
export type PersonLinkTokenCheck =
	| { readonly kind: 'accepted'; readonly claims: Readonly<Record<string, unknown>> }
	| { readonly kind: 'refused'; readonly reason: string };

const profiles = {
	web: 'person-ws-web',
	cli: 'person-ws-cli',
	'tui-gateway': 'person-ws-tui-gateway',
} as const;

/**
 * What central's `verify_person_link` requires of a bearer (codex-router eea376f60
 * `fleet-signin/src/person_proof/link_token.rs`), checked here independently of sign-in's own
 * schema: `typ` at+jwt and `alg` ML-DSA-65 signed with sign-in's published keys, the issuer, one
 * string audience for the surface, the surface's `token_profile`, the organization of the route,
 * a UUIDv7 `sid` and `jti`, a lifetime of 1 to 60 seconds, and no `cnf`. The gateway contract
 * additionally requires a canonical target machine, checked here before joined Central proof.
 */
export async function checkPersonLinkToken(props: {
	readonly token: string;
	readonly client: keyof typeof profiles;
	readonly expectedTargetMachineId?: string;
	readonly organizationId: string;
	readonly issuer: string;
	readonly audience: string;
	readonly keys: ReturnType<typeof createLocalJWKSet>;
	readonly now: number;
}): Promise<PersonLinkTokenCheck> {
	const refused = (reason: string): PersonLinkTokenCheck => ({ kind: 'refused', reason });
	const header = decodeProtectedHeader(props.token);
	if (header.typ !== 'at+jwt') return refused('typ');
	if (header.alg !== 'ML-DSA-65') return refused('alg');
	let claims: Readonly<Record<string, unknown>>;
	try {
		claims = (
			await jwtVerify(props.token, props.keys, {
				issuer: props.issuer,
				audience: props.audience,
				algorithms: ['ML-DSA-65'],
				currentDate: new Date(props.now),
			})
		).payload;
	} catch {
		return refused('signature-issuer-or-audience');
	}
	if (typeof claims.aud !== 'string') return refused('audience-not-one-string');
	if (claims.token_profile !== profiles[props.client]) return refused('profile');
	if ('cnf' in claims) return refused('cnf');
	if (props.client === 'tui-gateway') {
		const target = z.uuidv7().safeParse(claims.target_machine_id);
		if (
			!target.success ||
			target.data !== target.data.toLowerCase() ||
			(props.expectedTargetMachineId !== undefined && target.data !== props.expectedTargetMachineId)
		)
			return refused('target-machine');
	} else if ('target_machine_id' in claims) return refused('unexpected-target-machine');
	if (claims.organization_id !== props.organizationId) return refused('organization');
	const lifetime = z
		.object({ iat: z.number().int(), exp: z.number().int(), jti: z.uuidv7(), sid: z.uuidv7() })
		.safeParse(claims);
	if (!lifetime.success) return refused('jti-or-sid');
	const seconds = lifetime.data.exp - lifetime.data.iat;
	if (seconds < 1 || seconds > 60) return refused('lifetime');
	return { kind: 'accepted', claims };
}
