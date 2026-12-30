import { expect, it } from 'vitest';

import { personLinkTokenClaimsSchema } from '#sign-in-core/contracts/person-link-token';
import { epochMillisecondsSchema, uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import type { FleetPermission } from '#sign-in-core/organizations/fleet-permission';
import type { PersonFleetAuthorizationSnapshot } from '#sign-in-core/organizations/person-fleet-issuance';
import { decidePersonLinkClaims } from '#sign-in-core/organizations/person-link-claims';
import { personIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const snapshotAt = epochMillisecondsSchema.parse(2_208_988_800_000);
const issuedAtSeconds = 2_208_988_801;
const digest = 'd'.repeat(64);
const organizationId = '019a3dce-2000-7000-8000-000000000001';
const subjectId = '019a3dce-2000-7000-8000-000000000002';
const personId = personIdSchema.parse('019a3dce-2000-7000-8000-000000000003');
const tokenId = uuid7Schema.parse('019a3dce-2000-7000-8000-000000000004');
const sessionId = uuid7Schema.parse('019a3dce-2000-7000-8000-000000000005');
const issuer = 'https://sign-in.example.invalid';
const webAudience = 'central-ws-web';
const cliAudience = 'central-ws-cli';
const targetMachineId = uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000ab');
const ownerPermissions: readonly FleetPermission[] = ['workspace:create', 'organization:view'];

function snapshot(
	overrides: Partial<PersonFleetAuthorizationSnapshot> = {},
): PersonFleetAuthorizationSnapshot {
	return {
		sessionExpiresAt: epochMillisecondsSchema.parse(snapshotAt + 3_600_000),
		organizationId,
		confirmation: {
			kind: 'confirmed',
			at: epochMillisecondsSchema.parse(snapshotAt - 600_000),
			method: 'passkey',
		},
		memberRole: 'owner',
		subject: { id: subjectId, revision: 3, state: 'active' },
		organizationFence: { revision: 2, state: 'active', permissionPolicyDigest: digest },
		...overrides,
	};
}

function decide(
	value: PersonFleetAuthorizationSnapshot | null,
	client: 'web' | 'cli' | 'tui-gateway' = 'web',
): ReturnType<typeof decidePersonLinkClaims> {
	return decidePersonLinkClaims({
		issuance: {
			snapshot: value,
			snapshotAt,
			tokenLifetimeMilliseconds: 300_000,
			loadedPolicyDigest: digest,
			permissionsForRole: (role) =>
				role === 'owner' ? ownerPermissions : role === 'member' ? [] : null,
		},
		...(client === 'tui-gateway' ? { client, targetMachineId } : { client }),
		issuer,
		audience: client === 'web' ? webAudience : cliAudience,
		subject: personId,
		sessionId,
		issuedAtSeconds,
		tokenId,
	});
}

it('mints every web person-link claim: the person-fleet facts under the web profile, audience, the session and a 60 s lifetime', (): void => {
	// Expected values: C8 part B's claim list, written out, not derived from the builder.
	expect(decide(snapshot())).toEqual({
		kind: 'mint',
		claims: {
			iss: issuer,
			aud: webAudience,
			sub: personId,
			sid: sessionId,
			iat: issuedAtSeconds,
			exp: issuedAtSeconds + 60,
			jti: tokenId,
			token_profile: 'person-ws-web',
			organization_id: organizationId,
			authorization_subject_id: subjectId,
			person_revision: 3,
			organization_revision: 2,
			permission_policy_digest: digest,
			permissions: ['organization:view', 'workspace:create'],
			session_expires_at_ms: snapshotAt + 3_600_000,
			authorization_snapshot_at_ms: snapshotAt,
			authorization_snapshot_valid_until_ms: snapshotAt + 3_600_000,
			second_factor_at: Math.floor((snapshotAt - 600_000) / 1000),
			second_factor_method: 'passkey',
		},
	});
});

it('mints a CLI token under the CLI audience and profile, with the same facts', (): void => {
	const decided = decide(snapshot(), 'cli');
	if (decided.kind !== 'mint') throw new Error('Expected a token');
	expect(decided.claims).toMatchObject({
		aud: cliAudience,
		token_profile: 'person-ws-cli',
		sid: sessionId,
		jti: tokenId,
	});
});

it.each(['confirmed', 'unconfirmed'] as const)(
	'pins only the gateway profile to a machine for a %s session',
	(kind): void => {
		const facts = kind === 'confirmed' ? snapshot() : snapshot({ confirmation: { kind } });
		const cli = decide(facts, 'cli');
		const gateway = decide(facts, 'tui-gateway');
		if (cli.kind !== 'mint' || gateway.kind !== 'mint') throw new Error('Expected both tokens');
		expect(gateway.claims).toStrictEqual({
			...cli.claims,
			aud: cliAudience,
			token_profile: 'person-ws-tui-gateway',
			target_machine_id: targetMachineId,
		});
		expect(gateway.claims.exp - gateway.claims.iat).toBe(60);
		expect(gateway.claims).not.toHaveProperty('cnf');
		expect('second_factor_at' in gateway.claims).toBe(kind === 'confirmed');
		expect('second_factor_method' in gateway.claims).toBe(kind === 'confirmed');
		const unpinned = { ...cli.claims, token_profile: 'person-ws-tui-gateway' };
		for (const invalid of [
			unpinned,
			{ ...unpinned, target_machine_id: '019a3dce-2000-4000-8000-0000000000ab' },
			{ ...unpinned, target_machine_id: targetMachineId.toUpperCase() },
			{ ...gateway.claims, cnf: { jkt: 'thumbprint' } },
			{ ...gateway.claims, token_profile: 'person-ws-cli' },
			{ ...gateway.claims, token_profile: 'person-ws-web', aud: webAudience },
		])
			expect(personLinkTokenClaimsSchema.safeParse(invalid).success).toBe(false);
	},
);

it('carries no cnf and no factor facts for an unconfirmed session', (): void => {
	const decided = decide(snapshot({ confirmation: { kind: 'unconfirmed' } }));
	if (decided.kind !== 'mint') throw new Error('Expected a token');
	const names = Object.keys(decided.claims);
	for (const absent of ['cnf', 'second_factor_at', 'second_factor_method'])
		expect(names).not.toContain(absent);
	expect(decided.claims.exp - decided.claims.iat).toBe(60);
});

it.each<{ readonly name: string; readonly value: PersonFleetAuthorizationSnapshot | null }>([
	{ name: 'no-session', value: null },
	{ name: 'no-membership', value: snapshot({ memberRole: null }) },
	{
		name: 'organization-inactive',
		value: snapshot({
			organizationFence: { revision: 2, state: 'stopped', permissionPolicyDigest: digest },
		}),
	},
	{ name: 'unknown-role', value: snapshot({ memberRole: 'auditor' }) },
])('refuses as the person-fleet issuance does: $name', ({ name, value }): void => {
	expect(decide(value)).toEqual({ kind: 'refused', reason: name });
});

it('the closed schema refuses cnf, a missing or non-UUIDv7 sid, an aud array, another profile, and a lifetime other than 60 s', (): void => {
	const decided = decide(snapshot());
	if (decided.kind !== 'mint') throw new Error('Expected a token');
	const minted = decided.claims;
	expect(personLinkTokenClaimsSchema.safeParse(minted).success).toBe(true);
	expect(
		personLinkTokenClaimsSchema.safeParse({ ...minted, cnf: { jkt: 'thumbprint' } }).success,
	).toBe(false);
	const { sid: _sid, ...withoutSession } = minted;
	expect(personLinkTokenClaimsSchema.safeParse(withoutSession).success).toBe(false);
	expect(personLinkTokenClaimsSchema.safeParse({ ...minted, sid: 'session' }).success).toBe(false);
	expect(personLinkTokenClaimsSchema.safeParse({ ...minted, aud: [webAudience] }).success).toBe(
		false,
	);
	for (const profile of ['person-fleet', 'person-link'])
		expect(
			personLinkTokenClaimsSchema.safeParse({ ...minted, token_profile: profile }).success,
		).toBe(false);
	expect(personLinkTokenClaimsSchema.safeParse({ ...minted, exp: minted.iat + 59 }).success).toBe(
		false,
	);
	expect(personLinkTokenClaimsSchema.safeParse({ ...minted, exp: minted.iat + 61 }).success).toBe(
		false,
	);
	expect(personLinkTokenClaimsSchema.safeParse({ ...minted, exp: minted.iat }).success).toBe(false);
});

it.each(['web', 'cli', 'tui-gateway'] as const)(
	'bounds the %s snapshot independently of the 60 second token',
	(client): void => {
		const long = decide(
			snapshot({ sessionExpiresAt: epochMillisecondsSchema.parse(snapshotAt + 7_200_000) }),
			client,
		);
		if (long.kind !== 'mint') throw new Error('Expected a mint');
		expect(long.claims.exp - long.claims.iat).toBe(60);
		expect(long.claims.authorization_snapshot_valid_until_ms - snapshotAt).toBe(
			client === 'web' ? 3_600_000 : 300_000,
		);
		for (const duration of client === 'web' ? [0, 3_600_001, 3_660_000] : [0, 300_001, 3_600_000]) {
			expect(
				personLinkTokenClaimsSchema.safeParse({
					...long.claims,
					authorization_snapshot_valid_until_ms: snapshotAt + duration,
				}).success,
			).toBe(false);
		}
		const end = epochMillisecondsSchema.parse(snapshotAt + (client === 'web' ? 12 : 2) * 60_000);
		expect(decide(snapshot({ sessionExpiresAt: end }), client)).toMatchObject({
			kind: 'mint',
			claims: { authorization_snapshot_valid_until_ms: end },
		});
		expect(decide(snapshot({ sessionExpiresAt: snapshotAt }), client)).toEqual({
			kind: 'refused',
			reason: 'session-expired',
		});
	},
);
