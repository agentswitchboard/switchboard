import { createAuthEndpoint } from 'better-auth/api';
import { z } from 'zod';

import { signOrganizationStatement } from '#sign-in-core/better-auth/organization-statement-signing';
import type { SignInSigningServices } from '#sign-in-core/better-auth/switchboard-jwt-plugin';
import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import { organizationStatementSigningRequestSchema } from '#sign-in-core/contracts/organization-statement';
import type { SignInPlatform } from '#sign-in-core/contracts/sign-in-platform';
import type { OrganizationRevisionDelivery } from '#sign-in-core/organizations/authorization-revision-drainer';
import {
	recoverForgottenOrganization,
	type ForgottenOrganizationRecovery,
} from '#sign-in-core/organizations/organization-central-recovery';
import {
	drainDueOrganizationRevisions,
	prepareOrganizationFleetCall,
	type OrganizationFleetCallReadiness,
} from '#sign-in-core/organizations/organization-fleet-call';
import {
	keyChangeSchema,
	reSignOrganizationsForKeyChange,
	type OrganizationKeyChangeRun,
	type OrganizationKeyChangeOptions,
} from '#sign-in-core/organizations/organization-key-change';
import type { OrganizationStampRenewalProps } from '#sign-in-core/organizations/organization-stamp-renewal';
import { organizationIdSchema, type SignInStore } from '#sign-in-core/storage/models/sign-in-store';

const fleetCallSchema = z.strictObject({ organizationId: organizationIdSchema });

type FleetCallEndpoint = ReturnType<
	typeof createAuthEndpoint.serverOnly<
		string,
		{ method: 'POST'; body: typeof fleetCallSchema },
		OrganizationFleetCallReadiness
	>
>;
type DrainEndpoint = ReturnType<
	typeof createAuthEndpoint.serverOnly<
		string,
		{ method: 'POST'; body: typeof fleetCallSchema },
		OrganizationRevisionDelivery
	>
>;
type RecoveryEndpoint = ReturnType<
	typeof createAuthEndpoint.serverOnly<
		string,
		{ method: 'POST'; body: typeof fleetCallSchema },
		ForgottenOrganizationRecovery
	>
>;
type KeyChangeEndpoint = ReturnType<
	typeof createAuthEndpoint.serverOnly<
		string,
		{ method: 'POST'; body: typeof keyChangeSchema },
		OrganizationKeyChangeRun
	>
>;

type SigningEndpoint = ReturnType<
	typeof createAuthEndpoint.serverOnly<
		string,
		{ method: 'POST'; body: typeof organizationStatementSigningRequestSchema },
		{ statement: string }
	>
>;

type StatementContext = Pick<SignInSigningServices, 'signingKeys' | 'tokenSigner'> & {
	readonly configuration: SignInConfiguration;
	readonly platform: Pick<SignInPlatform, 'clock' | 'centralClient' | 'crypto' | 'deadlines'>;
	readonly store: Pick<SignInStore, 'organizations' | 'organizationStamps' | 'revisionDelivery'>;
};
async function stampRenewalProps(
	props: StatementContext,
	deadline: AbortSignal,
): Promise<Omit<OrganizationStampRenewalProps, 'organizationId'>> {
	const { state, keys } = await props.signingKeys.readFreshCustodySnapshot();
	const currentKey =
		state?.dbIdentity === props.signingKeys.expectedDbIdentity && state.lifecycleMode === 'normal'
			? keys.find((key) => key.slot === 'active')
			: undefined;
	return {
		stamps: props.store.organizationStamps,
		revisions: props.store.revisionDelivery,
		centralClient: props.platform.centralClient,
		clock: props.platform.clock,
		crypto: props.platform.crypto,
		deadline,
		// Without a key nothing can be signed; a valid stamp still lets the call go out.
		currentSigningKeyId: currentKey?.kid ?? '',
		sign: async (request) => {
			if (currentKey === undefined) throw new Error('Native organization signing key unavailable');
			return signOrganizationStatement({
				tokenSigner: props.tokenSigner,
				request,
				configuration: props.configuration,
				clock: props.platform.clock,
			});
		},
	};
}

export async function resignForKeyChange(
	props: StatementContext,
	options: OrganizationKeyChangeOptions,
): Promise<OrganizationKeyChangeRun> {
	return reSignOrganizationsForKeyChange(
		{
			...(await stampRenewalProps(props, new AbortController().signal)),
			organizations: props.store.organizations,
			startDeadline: () =>
				props.platform.deadlines.start(
					props.configuration.organizationStampRenewalDeadlineMilliseconds,
				),
		},
		options,
	);
}

/** Server-only dispatch gives each Fleet call's stamp guard the native signing context,
 * without an HTTP route (B2 renew-on-use, owner 9 Nov: there is no daily job). */
export function createOrganizationStatementPlugin(props: StatementContext): {
	readonly id: 'organization-statement';
	readonly endpoints: {
		readonly signOrganizationStatement: SigningEndpoint;
		readonly prepareOrganizationFleetCall: FleetCallEndpoint;
		readonly drainDueOrganizationRevisions: DrainEndpoint;
		readonly recoverForgottenOrganization: RecoveryEndpoint;
		readonly reSignOrganizationsForKeyChange: KeyChangeEndpoint;
	};
} {
	return {
		id: 'organization-statement',
		endpoints: {
			signOrganizationStatement: createAuthEndpoint.serverOnly(
				{ method: 'POST', body: organizationStatementSigningRequestSchema },
				async (context) => ({
					statement: await signOrganizationStatement({
						tokenSigner: props.tokenSigner,
						request: context.body,
						configuration: props.configuration,
						clock: props.platform.clock,
					}),
				}),
			),
			prepareOrganizationFleetCall: createAuthEndpoint.serverOnly(
				{ method: 'POST', body: fleetCallSchema },
				async (context) => {
					// D7: the renewal runs inside the original request, so it ends on its own.
					const deadline = props.platform.deadlines.start(
						props.configuration.organizationStampRenewalDeadlineMilliseconds,
					);
					try {
						return await prepareOrganizationFleetCall({
							...(await stampRenewalProps(props, deadline.signal)),
							centralClient: props.platform.centralClient,
							revisions: props.store.revisionDelivery,
							organizationId: context.body.organizationId,
						});
					} finally {
						deadline.cancel();
					}
				},
			),
			drainDueOrganizationRevisions: createAuthEndpoint.serverOnly(
				{ method: 'POST', body: fleetCallSchema },
				async (context) => {
					const deadline = props.platform.deadlines.start(
						props.configuration.organizationStampRenewalDeadlineMilliseconds,
					);
					try {
						return await drainDueOrganizationRevisions({
							...(await stampRenewalProps(props, deadline.signal)),
							centralClient: props.platform.centralClient,
							revisions: props.store.revisionDelivery,
							organizationId: context.body.organizationId,
						});
					} finally {
						deadline.cancel();
					}
				},
			),
			// WS7 R-notdue: the run's step after central's own 503; the run shares its deadline.
			recoverForgottenOrganization: createAuthEndpoint.serverOnly(
				{ method: 'POST', body: fleetCallSchema },
				async (context) => {
					const deadline = props.platform.deadlines.start(
						props.configuration.organizationStampRenewalDeadlineMilliseconds,
					);
					try {
						return await recoverForgottenOrganization({
							...(await stampRenewalProps(props, deadline.signal)),
							organizationId: context.body.organizationId,
						});
					} finally {
						deadline.cancel();
					}
				},
			),
			reSignOrganizationsForKeyChange: createAuthEndpoint.serverOnly(
				{ method: 'POST', body: keyChangeSchema },
				async (context) => resignForKeyChange(props, context.body),
			),
		},
	};
}
