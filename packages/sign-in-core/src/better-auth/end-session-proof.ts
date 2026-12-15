import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';

import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import { personIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const endSessionProofClaimsSchema = z
	.strictObject({
		iss: z.string(),
		aud: z.string(),
		sid: uuid7Schema,
		sub: personIdSchema,
		jti: uuid7Schema,
		iat: z.number().int().nonnegative(),
		exp: z.number().int().nonnegative(),
	})
	.refine((claims): boolean => claims.exp > claims.iat && claims.exp <= claims.iat + 60);
export type EndSessionProofClaims = z.infer<typeof endSessionProofClaimsSchema>;

interface EndSessionProofAuthority {
	readonly issuer: string;
	readonly key: string;
	readonly now: number;
}

function endSessionKey(key: string): Uint8Array<ArrayBuffer> {
	return new TextEncoder().encode(z.string().min(32).parse(key));
}

export async function mintEndSessionProof(
	props: EndSessionProofAuthority & {
		readonly sid: string;
		readonly sub: string;
		readonly jti: string;
	},
): Promise<string> {
	const issuedAt = Math.floor(props.now / 1000);
	const claims = endSessionProofClaimsSchema.parse({
		iss: props.issuer,
		aud: props.issuer,
		sid: props.sid,
		sub: props.sub,
		jti: props.jti,
		iat: issuedAt,
		exp: issuedAt + 60,
	});
	return new SignJWT(claims)
		.setProtectedHeader({ alg: 'HS256', typ: 'switchboard-end-session+jwt' })
		.sign(endSessionKey(props.key));
}

export async function verifyEndSessionProof(
	props: EndSessionProofAuthority & {
		readonly proof: string;
	},
): Promise<
	| { readonly kind: 'verified'; readonly claims: EndSessionProofClaims }
	| { readonly kind: 'refused' }
> {
	try {
		const verified = await jwtVerify(props.proof, endSessionKey(props.key), {
			algorithms: ['HS256'],
			typ: 'switchboard-end-session+jwt',
			issuer: props.issuer,
			audience: props.issuer,
			currentDate: new Date(props.now),
		});
		const parsed = endSessionProofClaimsSchema.safeParse(verified.payload);
		if (
			verified.protectedHeader.alg !== 'HS256' ||
			verified.protectedHeader.typ !== 'switchboard-end-session+jwt' ||
			!parsed.success ||
			parsed.data.iat > Math.floor(props.now / 1000)
		)
			return { kind: 'refused' };
		return { kind: 'verified', claims: parsed.data };
	} catch {
		return { kind: 'refused' };
	}
}
