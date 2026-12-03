import { betterAuth, type Auth, type BetterAuthOptions } from 'better-auth';
import { APIError, createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { z } from 'zod';

import {
	createSignInProvider,
	type SignInProviderOptions,
	type SignInProviderProps,
} from '#sign-in-core/better-auth/provider-configuration';
import { requireStoredValue } from '#sign-in-core/better-auth/store-result-adapters';
import { isStagingVerificationIssuer } from '#sign-in-core/contracts/deployment-configuration';
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import { privateResponseHeaders } from '#sign-in-core/response-release/private-response';
import {
	decideStagingVerificationRequest,
	isStagingVerificationRequest,
	stagingVerificationRefusalResponse,
	type StagingVerificationOffering,
} from '#sign-in-core/staging-verification/staging-verification-request';
import { personIdSchema } from '#sign-in-core/storage/models/sign-in-store';

/**
 * What the entry answers a staging verification agent: the owner's person ID and the session's
 * active organization, the owner's only membership, or `null` when there is none or several. The
 * agent then creates or selects one through the native organization routes with this cookie.
 */
export const stagingVerificationOwnerSessionSchema = z.strictObject({
	userId: z.uuidv7(),
	organizationId: z.uuidv7().nullable(),
});
export type StagingVerificationOwnerSession = z.infer<typeof stagingVerificationOwnerSessionSchema>;

/** The provisioning source this entry names when it creates the configured owner. */
const stagingVerificationProvisioningMethod = 'staging-verification-entry';

const issuedOwnerSessionSchema = z.object({
	personId: uuid7Schema,
	sessionId: uuid7Schema,
	activeOrganizationId: z.uuidv7().nullable(),
});

/**
 * Answers the offered entry (Tier-1 staging only): after its request checks, issues the configured
 * owner a real native session (creating the owner's verified person when absent), confirms that
 * session's second factor through the same store stamp every factor uses, and returns its cookie.
 * Nothing else is provisioned: organizations and memberships come only from their native routes.
 *
 * A thrown error reaches the HTTP handler's catch, which deletes this request's issued sessions and
 * unbound created persons and answers 503.
 */
export async function respondToStagingVerificationEntry(props: {
	readonly request: Request;
	readonly offering: Extract<StagingVerificationOffering, { kind: 'offered' }>;
	readonly provider: Omit<SignInProviderProps, 'authority'>;
}): Promise<Response> {
	const issuer = props.provider.configuration.issuer;
	if (
		!isStagingVerificationIssuer(issuer) ||
		issuer !== props.offering.issuerOrigin ||
		!isStagingVerificationRequest(props.request, props.offering)
	)
		return Response.json({ error: 'not-found' }, { status: 404 });
	const decision = await decideStagingVerificationRequest({
		request: props.request,
		expectedSecretDigest: props.offering.expectedSecretDigest,
		crypto: props.provider.platform.crypto,
	});
	if (decision.kind === 'refused') return stagingVerificationRefusalResponse(decision.refusal);
	const { issued, cookies } = await issueNativeOwnerSession(props.provider);
	const stamped = requireStoredValue(
		// The session's confirmation only: an owner with no factor stays never-enrolled.
		await props.provider.store.factors.stampSessionWithoutEnrollment({
			personId: personIdSchema.parse(issued.personId),
			sessionId: issued.sessionId,
			// The token contract carries only app, recovery code or passkey (Lead, 29 Nov: 'app').
			method: 'app',
		}),
	);
	if (stamped.kind !== 'stamped') throw new Error('Staging verification session is not live');
	if (cookies.length === 0) throw new Error('Staging verification session returned no cookie');
	const answer = new Headers(privateResponseHeaders);
	for (const cookie of cookies) answer.append('set-cookie', cookie);
	return Response.json(
		stagingVerificationOwnerSessionSchema.parse({
			userId: issued.personId,
			organizationId: issued.activeOrganizationId,
		}),
		{ status: 200, headers: answer },
	);
}

type IssuedOwnerSession = z.infer<typeof issuedOwnerSessionSchema>;
type IssueOwnerSessionEndpoint = ReturnType<
	typeof createAuthEndpoint.serverOnly<string, { method: 'POST' }, IssuedOwnerSession>
>;
interface StagingVerificationEntryPlugin {
	readonly id: 'switchboard-staging-verification-entry';
	readonly endpoints: { readonly issueStagingVerificationOwnerSession: IssueOwnerSessionEndpoint };
}
type StagingVerificationProviderOptions = BetterAuthOptions & {
	plugins: [...SignInProviderOptions['plugins'], StagingVerificationEntryPlugin];
};

/**
 * Issues the owner's session through the production provider plus one server-only endpoint, which
 * no HTTP route reaches, and a user gate that admits exactly one more creation: the verified
 * configured owner, from this entry. Every other identity still meets the production gate.
 */
async function issueNativeOwnerSession(
	props: Omit<SignInProviderProps, 'authority'>,
): Promise<{ readonly issued: IssuedOwnerSession; readonly cookies: readonly string[] }> {
	const base = createSignInProvider({ ...props, authority: { kind: 'public' } });
	const productionGate = base.options.user?.validateUserInfo;
	const ownerEmail = props.configuration.ownerEmail;
	const validateUserInfo: NonNullable<
		NonNullable<BetterAuthOptions['user']>['validateUserInfo']
	> = async (info, context) => {
		if (info.source.method !== stagingVerificationProvisioningMethod)
			return productionGate?.(info, context);
		return info.source.action === 'create-user' &&
			typeof info.user.email === 'string' &&
			info.user.email.toLowerCase() === ownerEmail &&
			info.user.emailVerified === true
			? undefined
			: { error: 'not-allowed' };
	};
	const entryPlugin: StagingVerificationEntryPlugin = {
		id: 'switchboard-staging-verification-entry',
		endpoints: {
			issueStagingVerificationOwnerSession: createAuthEndpoint.serverOnly(
				{ method: 'POST' },
				async (context): Promise<IssuedOwnerSession> => {
					const adapter = context.context.internalAdapter;
					const existing = await adapter.findUserByEmail(ownerEmail);
					const owner =
						existing?.user ??
						(await adapter.createUser(
							{ email: ownerEmail, name: ownerEmail, emailVerified: true },
							{ method: stagingVerificationProvisioningMethod },
						));
					// An unverified person under the owner's address is not the owner.
					if (!owner.emailVerified)
						throw new APIError('FORBIDDEN', { message: 'owner-unverified' });
					const session = await adapter.createSession(owner.id);
					await setSessionCookie(context, { session, user: owner });
					const activeOrganizationId: unknown =
						'activeOrganizationId' in session ? session.activeOrganizationId : null;
					return issuedOwnerSessionSchema.parse({
						personId: owner.id,
						sessionId: session.id,
						activeOrganizationId: activeOrganizationId ?? null,
					});
				},
			),
		},
	};
	const options: StagingVerificationProviderOptions = {
		...base.options,
		user: { ...base.options.user, validateUserInfo },
		plugins: [...base.options.plugins, entryPlugin],
	};
	const provider: Auth<StagingVerificationProviderOptions> = betterAuth(options);
	const { headers, response } = await provider.api.issueStagingVerificationOwnerSession({
		headers: new Headers(),
		returnHeaders: true,
	});
	return { issued: issuedOwnerSessionSchema.parse(response), cookies: headers.getSetCookie() };
}
