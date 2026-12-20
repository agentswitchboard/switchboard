import { resignForKeyChange } from '#sign-in-core/better-auth/organization-statement-plugin';
import { createSignInProvider } from '#sign-in-core/better-auth/provider-configuration';
import { createProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import type { SignInHttpConfiguration } from '#sign-in-core/better-auth/sign-in-http-handler';
import { requireStoredValue } from '#sign-in-core/better-auth/store-result-adapters';
import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import type { SignInDeadlines, SignInPlatform } from '#sign-in-core/contracts/sign-in-platform';
import type { OrganizationRevisionDelivery } from '#sign-in-core/organizations/authorization-revision-drainer';
import {
	runOrganizationFleetCall,
	type OrganizationFleetCallReadiness,
	type PrepareOrganizationFleetCall,
	type RunOrganizationFleetCall,
} from '#sign-in-core/organizations/organization-fleet-call';
import type {
	OrganizationKeyChangeOptions,
	OrganizationKeyChangeRun,
} from '#sign-in-core/organizations/organization-key-change';
import {
	createSwitchboardTokenSigner,
	type SignInSigningKeyCustody,
	type SignInPqCrypto,
} from '#sign-in-core/signing-keys/index';
import { createAuthorizationRevisionDeliveryStore } from '#sign-in-core/storage/authorization-revision-delivery-store';
import type { SignInDatabaseFactory } from '#sign-in-core/storage/models/sign-in-database';
import { createOrganizationMembershipStore } from '#sign-in-core/storage/organization-membership-store';
import { createOrganizationStampStore } from '#sign-in-core/storage/organization-stamp-store';
import { createWorkspaceResourceStore } from '#sign-in-core/storage/workspace-resource-store';

/** Each guard run enters native server-only dispatch with fresh request state, so signing
 * keeps the provider's own key selection. A failed dispatch never lets the call out. */
export function createOrganizationFleetCallGuard(
	configuration: SignInHttpConfiguration,
): PrepareOrganizationFleetCall {
	return async (organizationId) => {
		const provider = createSignInProvider({
			...configuration,
			authority: { kind: 'public' },
			requestState: createProviderRequestState(),
		});
		try {
			return await provider.api.prepareOrganizationFleetCall({ body: { organizationId } });
		} catch {
			return {
				kind: 'unavailable',
				renewal: { kind: 'signing-unavailable' },
				revisions: { kind: 'not-attempted' },
			};
		}
	};
}

const heldByFailedDispatch: OrganizationFleetCallReadiness = {
	kind: 'unavailable',
	renewal: { kind: 'signing-unavailable' },
	revisions: { kind: 'not-attempted' },
};

/** Every step of one run gets the run's own deadline, so they share one budget (D7). */
function oneRunDeadline(signal: AbortSignal): SignInDeadlines {
	return { start: () => ({ signal, cancel: () => undefined }) };
}

/**
 * WS7 (Lead, 13 Nov): one deadline per sign-in to Fleet call, started here and shared by the
 * guard, and after central's own 503, the probe, the recovery and the one retry. Each step still
 * enters native server-only dispatch, so signing keeps the provider's own key selection.
 */
export function createOrganizationFleetCallRunner(
	configuration: SignInHttpConfiguration,
): RunOrganizationFleetCall {
	return async (call) => {
		const deadline = configuration.platform.deadlines.start(
			configuration.configuration.organizationStampRenewalDeadlineMilliseconds,
		);
		try {
			const provider = createSignInProvider({
				...configuration,
				platform: { ...configuration.platform, deadlines: oneRunDeadline(deadline.signal) },
				authority: { kind: 'public' },
				requestState: createProviderRequestState(),
			});
			const body = { organizationId: call.organizationId };
			return await runOrganizationFleetCall({
				deadline: deadline.signal,
				call,
				steps: {
					prepare: async () =>
						provider.api.prepareOrganizationFleetCall({ body }).catch(() => heldByFailedDispatch),
					recover: async () =>
						provider.api.recoverForgottenOrganization({ body }).catch(() => ({
							kind: 'not-recovered' as const,
							renewal: { kind: 'signing-unavailable' as const },
						})),
				},
			});
		} finally {
			deadline.cancel();
		}
	};
}

async function withGraceWatermark(
	custody: SignInSigningKeyCustody,
	options: OrganizationKeyChangeOptions,
): Promise<OrganizationKeyChangeOptions> {
	if (options.mode === 'recovery') return options;
	const { keys } = await custody.readFreshCustodySnapshot();
	const grace = keys.find((key) => key.slot === 'grace');
	// Only the stored watermark can establish that every grace statement has expired.
	return {
		mode: 'routine-retire',
		retiredKeyMaxStatementExpEpochSeconds: grace?.maxStatementExpEpochSeconds,
	};
}

export async function resignWithRecoveryBindings(
	props: {
		readonly configuration: SignInConfiguration;
		readonly openDatabase: SignInDatabaseFactory;
		readonly signingKeys: SignInSigningKeyCustody;
		readonly pqCrypto: SignInPqCrypto;
		readonly platform: Pick<
			SignInPlatform,
			'crypto' | 'clock' | 'deadlines' | 'centralClient' | 'runAtomically'
		>;
	},
	options: OrganizationKeyChangeOptions = {},
): Promise<OrganizationKeyChangeRun> {
	const { openDatabase, platform, configuration, signingKeys, pqCrypto } = props;
	const resources = createWorkspaceResourceStore(openDatabase);
	const tokenSigner = createSwitchboardTokenSigner({
		custody: signingKeys,
		platform,
		pqCrypto,
		audiences: {
			...configuration,
			isWorkspaceResourceAudience: async (audience) =>
				requireStoredValue(await resources.read(audience)) !== null,
		},
	});
	return resignForKeyChange(
		{
			configuration,
			platform,
			signingKeys,
			tokenSigner,
			store: {
				organizations: createOrganizationMembershipStore({ openDatabase, platform }),
				organizationStamps: createOrganizationStampStore(openDatabase),
				revisionDelivery: createAuthorizationRevisionDeliveryStore({ openDatabase, platform }),
			},
		},
		await withGraceWatermark(signingKeys, options),
	);
}

/** B2 rule 6's server-only entry, for the operator's key change; no host schedules it. */
export function createOrganizationKeyChangeResign(
	configuration: SignInHttpConfiguration,
): (options?: OrganizationKeyChangeOptions) => Promise<OrganizationKeyChangeRun> {
	return async (options = {}) =>
		createSignInProvider({
			...configuration,
			authority: { kind: 'public' },
			requestState: createProviderRequestState(),
		}).api.reSignOrganizationsForKeyChange({
			body: await withGraceWatermark(configuration.signingKeys, options),
		});
}

/** Background hints enter native signing dispatch without granting Fleet readiness. */
export function createOrganizationRevisionDrainTarget(
	configuration: SignInHttpConfiguration,
): (organizationId: string) => Promise<OrganizationRevisionDelivery> {
	return async (organizationId) => {
		try {
			const provider = createSignInProvider({
				...configuration,
				authority: { kind: 'public' },
				requestState: createProviderRequestState(),
			});
			return await provider.api.drainDueOrganizationRevisions({ body: { organizationId } });
		} catch {
			return { kind: 'not-attempted' };
		}
	};
}
