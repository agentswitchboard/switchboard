import { expect, it, vi } from 'vitest';

import { createOrganizationProvisioningClient } from '#sign-in-core/central-link/organization-provisioning-client';
import {
	epochMillisecondsSchema,
	type EpochMilliseconds,
} from '#sign-in-core/contracts/sign-in-platform';
import {
	recoverForgottenOrganization,
	reprovisionFresh,
} from '#sign-in-core/organizations/organization-central-recovery';
import type { ProvisionOrganizationAnswer } from '#sign-in-core/organizations/organization-provisioning';
import {
	readOrganizationStatementFacts,
	renewOrganizationStampForUse,
	type OrganizationStampRecord,
	type OrganizationStampRenewalProps,
} from '#sign-in-core/organizations/organization-stamp-renewal';
import type { SignInStoreResult } from '#sign-in-core/storage/models/sign-in-database';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const organizationId = organizationIdSchema.parse('11111111-1111-7111-8111-111111111111');
const current = { digest: 'a'.repeat(128), expiresAt: 10_368_000, signingKeyId: 'k' };
const legacyDigest = 'b'.repeat(64);

function compactStatement(replaces?: string): string {
	const claims = {
		purpose: 'fleet-organization-stamp',
		version: 1,
		iss: 'https://i.test',
		aud: 'https://a.test',
		sub: organizationId,
		organization_id: organizationId,
		iat: 1,
		exp: 2,
		replaces,
	};
	return `eyJraWQiOiJrIn0.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.c2ln`;
}

it('hashes the exact compact statement including both separators and the signature', async (): Promise<void> => {
	await expect(
		readOrganizationStatementFacts(globalThis.crypto, compactStatement()),
	).resolves.toEqual({
		digest:
			'e0b72c7e969d5cc831b76c2ebdcecfb4ca115538275f914406d33f7de13b34b5d35355443d69de7adab738d52c140dd9140b6dc72831cc1f339f7316b7802a1c',
		expiresAt: 2,
		signingKeyId: 'k',
	});
});

function renewalWithLegacyReply(
	record: Pick<OrganizationStampRecord, 'confirmed' | 'sent'>,
): OrganizationStampRenewalProps {
	const unexpected = vi.fn(async (): Promise<never> => {
		throw new Error('Invalid stamp must not trigger signing, replacement or recovery');
	});
	return {
		organizationId,
		stamps: {
			readStampRecord: async (): Promise<SignInStoreResult<OrganizationStampRecord>> => ({
				kind: 'available',
				value: {
					...record,
					fleetState: 'ready',
					renewedAt: null,
					unansweredTries: 0,
					refusedTries: 0,
					lastTry: null,
				},
			}),
			seedConfirmedStamp: unexpected,
			recordUnsentTry: vi.fn(async (): Promise<SignInStoreResult<boolean>> => ({
				kind: 'available',
				value: true,
			})),
			forgetConfirmedStamp: unexpected,
			claimSentStamp: unexpected,
			confirmSentStamp: unexpected,
			recordStampTry: unexpected,
		},
		revisions: { forgetCentralAcknowledgements: unexpected },
		centralClient: createOrganizationProvisioningClient({
			fetch: async (): Promise<Response> => Response.json({ ...current, digest: legacyDigest }),
		}),
		clock: { now: (): EpochMilliseconds => epochMillisecondsSchema.parse(1000) },
		crypto: globalThis.crypto,
		currentSigningKeyId: current.signingKeyId,
		deadline: new AbortController().signal,
		sign: unexpected,
	};
}

it.each([
	{
		name: 'a stored 64-hex confirmed digest',
		confirmed: { ...current, digest: legacyDigest },
		sent: null,
	},
	{
		name: 'a stored 64-hex replaces claim',
		confirmed: current,
		sent: compactStatement(legacyDigest),
	},
	{ name: 'an unreadable sent statement', confirmed: current, sent: 'invalid' },
])(
	'blocks $name even with an unexpired stamp',
	async ({
		confirmed,
		sent,
	}: Pick<OrganizationStampRecord, 'confirmed' | 'sent'>): Promise<void> => {
		const props = renewalWithLegacyReply({ confirmed, sent });
		await expect(renewOrganizationStampForUse(props)).resolves.toEqual({
			kind: 'unavailable',
			renewal: { kind: 'store-unavailable', reason: 'row-unparseable' },
		});
		expect(props.sign).not.toHaveBeenCalled();
		expect(props.stamps.recordStampTry).not.toHaveBeenCalled();
		expect(props.stamps.recordUnsentTry).not.toHaveBeenCalled();
	},
);

it('blocks a 64-hex Central digest without seeding or recovering as an empty store', async (): Promise<void> => {
	const props = renewalWithLegacyReply({ confirmed: null, sent: null });
	await expect(renewOrganizationStampForUse(props)).resolves.toEqual({
		kind: 'unavailable',
		renewal: { kind: 'unanswered', reason: 'malformed-reply' },
	});
	await expect(recoverForgottenOrganization(props)).resolves.toEqual({
		kind: 'not-forgotten',
		probe: 'malformed-reply',
	});
	expect(props.stamps.seedConfirmedStamp).not.toHaveBeenCalled();
	expect(props.stamps.recordUnsentTry).toHaveBeenCalledExactlyOnceWith({
		organizationId,
		outcome: 'unanswered-malformed-reply',
		now: 1000,
	});
});

it('records a malformed digest after fresh provisioning and leaves the stamp unseeded', async (): Promise<void> => {
	const props = renewalWithLegacyReply({ confirmed: null, sent: null });
	const renewal = await reprovisionFresh({
		...props,
		revisions: {
			forgetCentralAcknowledgements: async (): Promise<SignInStoreResult<void>> => ({
				kind: 'available',
				value: undefined,
			}),
		},
		sign: async (): Promise<string> => compactStatement(),
		centralClient: {
			...props.centralClient,
			provisionOrganization: async (): Promise<ProvisionOrganizationAnswer> => ({
				kind: 'provisioned',
			}),
		},
	});
	expect(renewal).toEqual({ kind: 'central-empty' });
	expect(props.stamps.seedConfirmedStamp).not.toHaveBeenCalled();
	expect(props.stamps.recordUnsentTry).toHaveBeenCalledExactlyOnceWith({
		organizationId,
		outcome: 'unanswered-malformed-reply',
		now: 1000,
	});
});

it('keeps a stale replacement in doubt and blocks the call on a 64-hex reconciliation reply', async (): Promise<void> => {
	const sent = compactStatement(current.digest);
	const props = renewalWithLegacyReply({ confirmed: current, sent });
	const recordStampTry = vi.fn(async (): Promise<SignInStoreResult<boolean>> => ({
		kind: 'available',
		value: true,
	}));
	const readiness = await renewOrganizationStampForUse({
		...props,
		stamps: { ...props.stamps, recordStampTry },
		centralClient: {
			...props.centralClient,
			provisionOrganization: async (): Promise<ProvisionOrganizationAnswer> => ({
				kind: 'refused',
				reason: 'stale',
			}),
		},
	});
	expect(readiness).toEqual({
		kind: 'unavailable',
		renewal: { kind: 'unanswered', reason: 'malformed-reply' },
	});
	expect(recordStampTry).toHaveBeenCalledWith({
		organizationId,
		statement: sent,
		settlement: { kind: 'keep-sent' },
		outcome: 'unanswered-malformed-reply',
		now: 1000,
	});
});
