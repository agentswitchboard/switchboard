import type { OAuthClaimExtensionInput } from '@better-auth/oauth-provider';
import { APIError } from 'better-auth/api';
import { z } from 'zod';

import type { MachineLoginProviderProps } from '#sign-in-core/better-auth/machine-login-provider-context';
import type { ProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import type { MachineTokenClaims } from '#sign-in-core/central-link/generated/central-sign-in.gen';
import {
	machineEnrollmentMetadataSchema,
	machineTokenDecisionSchema,
	parseMachineEnrollmentMetadata,
} from '#sign-in-core/machine-login/machine-login-contracts';
import {
	isMachineDecisionCurrent,
	MACHINE_TEMPORARY_UNAVAILABLE_RETRY_AFTER_SECONDS,
} from '#sign-in-core/machine-login/machine-token-policy';
import { disableMachineEnrollmentClient } from '#sign-in-core/storage/machine-client-store';

const machineFamilySchema = machineEnrollmentMetadataSchema.pick({
	organizationId: true,
	enrollmentId: true,
});
export type MachineGrant = {
	readonly claims: MachineTokenClaims;
	readonly state: Extract<ProviderRequestState['machineToken'], { kind: 'granted' }>;
};

export function machineTokenUnavailableError(): APIError {
	return new APIError(
		'SERVICE_UNAVAILABLE',
		{ error: 'temporarily_unavailable' },
		{ 'retry-after': String(MACHINE_TEMPORARY_UNAVAILABLE_RETRY_AFTER_SECONDS) },
	);
}

/** The reference belongs to the persisted token family. No request field routes
 * a machine grant; the client metadata must independently name that reference. */
export async function contributeMachineTokenClaims(
	login: MachineLoginProviderProps,
	input: OAuthClaimExtensionInput,
): Promise<Record<string, unknown>> {
	const metadata = parseMachineEnrollmentMetadata(input.metadata);
	if (metadata === null) return {};
	const reference = z.string().safeParse(input.referenceId);
	if (!reference.success) throw machineTokenUnavailableError();
	const parts = reference.data.split(':');
	const family = machineFamilySchema.safeParse({
		organizationId: parts.length === 2 ? parts[0] : undefined,
		enrollmentId: parts[1],
	});
	if (
		!family.success ||
		family.data.organizationId !== metadata.organizationId ||
		family.data.enrollmentId !== metadata.enrollmentId ||
		input.client.clientId !== metadata.enrollmentId ||
		input.resources?.length !== 1 ||
		input.resources[0] !== login.configuration.machineAudience
	)
		throw machineTokenUnavailableError();
	const grant = await decideAndValidateMachineGrant({ login, family: family.data });
	login.requestState.machineToken = grant.state;
	return grant.claims;
}

export async function decideAndValidateMachineGrant(props: {
	readonly login: Pick<MachineLoginProviderProps, 'decisions' | 'openDatabase' | 'platform'>;
	readonly family: z.infer<typeof machineFamilySchema>;
	readonly onRefused?: () => Promise<void>;
}): Promise<MachineGrant> {
	const { login, family } = props;
	const { organizationId, enrollmentId } = family;
	const clientId = enrollmentId;
	const reply = await login.decisions
		.decideMachineToken({ organizationId, enrollmentId, clientId })
		.catch(() => {
			throw machineTokenUnavailableError();
		});
	if (reply.kind !== 'answered') throw machineTokenUnavailableError();
	const parsed = machineTokenDecisionSchema.safeParse(reply.decision);
	if (!parsed.success) throw machineTokenUnavailableError();
	const decision = parsed.data;
	if (decision.result === 'refuse') {
		if (['enrollmentNotActive', 'superseded', 'idleExpired'].includes(decision.reason.kind))
			await disableMachineEnrollmentClient({
				...login,
				organizationId,
				enrollmentId,
				clientId,
				clock: login.platform.clock,
			});
		await props.onRefused?.();
		throw new APIError('BAD_REQUEST', { error: 'invalid_grant', reason: decision.reason });
	}
	const now = Math.floor(login.platform.clock.now() / 1000);
	if (decision.enrollmentId !== family.enrollmentId || !isMachineDecisionCurrent(decision, now))
		throw machineTokenUnavailableError();
	if (decision.superseded !== undefined)
		await disableMachineEnrollmentClient({
			...login,
			organizationId: family.organizationId,
			...decision.superseded,
			clock: login.platform.clock,
		});
	return {
		state: {
			kind: 'granted',
			organizationId,
			enrollmentId,
			machineId: decision.machineId,
			clientId,
			decidedAt: decision.decidedAt,
			grantExpiresAt: decision.grantExpiresAt,
		},
		claims: {
			principal: {
				kind: 'machine',
				machine_id: decision.machineId,
				enrollment_id: family.enrollmentId,
			},
			organization_id: family.organizationId,
			grant_expires_at: decision.grantExpiresAt,
		},
	};
}
