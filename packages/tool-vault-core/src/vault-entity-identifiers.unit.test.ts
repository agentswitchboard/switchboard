import { describe, expect, it } from 'vitest';

import {
	openOAuthStateV2,
	openPollCapabilityV2,
	sealOAuthStateV2,
	sealPollCapabilityV2,
} from '#tool-vault-core/vault-capability-v2-sealing';
import {
	decodeVaultCredentialPayload,
	encodeVaultCredentialPayload,
	type VaultCredentialPayload,
} from '#tool-vault-core/vault-credential-payload';
import {
	areCanonicalUuidV7s,
	canonicalUuidV7Schema,
	isCanonicalUuidV7,
} from '#tool-vault-core/vault-entity-identifiers';
import {
	accountLinear,
	alice,
	connectorLinear,
	orgA,
	syntheticRootKeyRing,
	vaultEnvironment,
} from '#tool-vault-core/vault-store-test-fixture';

const validUuidV7 = '01936f3a-8b2c-7d4e-9f10-a1b2c3d4e5f6';

/** Each spelling D10 forbids for an entity id, next to the one it allows. */
const rejectedIdentifiers = [
	['uppercase UUIDv7', '01936F3A-8B2C-7D4E-9F10-A1B2C3D4E5F6'],
	['UUIDv4', '3b241101-e2bb-4255-8caf-4136c566a962'],
	['nil UUID', '00000000-0000-0000-0000-000000000000'],
	['RFC 4122 variant bits wrong', '01936f3a-8b2c-7d4e-cf10-a1b2c3d4e5f6'],
	['braced', '{01936f3a-8b2c-7d4e-9f10-a1b2c3d4e5f6}'],
	['no hyphens', '01936f3a8b2c7d4e9f10a1b2c3d4e5f6'],
	['trailing newline', `${validUuidV7}\n`],
	['malformed', 'ceremony-connect'],
	['empty', ''],
] as const;

const keyRing = syntheticRootKeyRing(1);

describe('canonical lowercase UUIDv7 entity identifiers', () => {
	it('accepts a canonical lowercase UUIDv7', () => {
		// Act
		const parsed = canonicalUuidV7Schema.safeParse(validUuidV7);

		// Assert
		expect(parsed.success).toBe(true);
		expect(isCanonicalUuidV7(validUuidV7)).toBe(true);
	});

	it.each(rejectedIdentifiers)('rejects %s', (_label, identifier) => {
		// Act
		const parsed = canonicalUuidV7Schema.safeParse(identifier);

		// Assert
		expect(parsed.success).toBe(false);
		expect(isCanonicalUuidV7(identifier)).toBe(false);
	});

	it('treats null as an absent optional id and still checks every present one', () => {
		// Act
		const withAbsent = areCanonicalUuidV7s([validUuidV7, null]);
		const withBad = areCanonicalUuidV7s([validUuidV7, null, 'ceremony-connect']);

		// Assert
		expect(withAbsent).toBe(true);
		expect(withBad).toBe(false);
	});
});

describe('entity identifiers at the sealed-payload boundary', () => {
	it.each(rejectedIdentifiers)(
		'refuses to seal OAuth state whose ceremony id is %s',
		async (_label, identifier) => {
			// Act
			const sealing = sealOAuthStateV2({
				keyRing,
				vaultEnvironment,
				nowMs: 0,
				payload: {
					orgId: orgA,
					personId: alice,
					connectorId: connectorLinear,
					accountId: accountLinear,
					ceremonyId: identifier,
					expectedPriorGeneration: 0,
					targetGeneration: 1,
					expiresAtMs: 900_000,
				},
			});

			// Assert
			await expect(sealing).resolves.toEqual({ ok: false, reason: 'malformed' });
		},
	);

	it('refuses to open OAuth state for a session person that is not a UUIDv7', async () => {
		// Arrange
		const sealedState = await sealOAuthStateV2({
			keyRing,
			vaultEnvironment,
			nowMs: 0,
			payload: {
				orgId: orgA,
				personId: alice,
				connectorId: connectorLinear,
				accountId: accountLinear,
				ceremonyId: validUuidV7,
				expectedPriorGeneration: 0,
				targetGeneration: 1,
				expiresAtMs: 900_000,
			},
		});

		// Act
		if (!sealedState.ok) throw new Error(sealedState.reason);
		const opened = await openOAuthStateV2({
			keyRing,
			vaultEnvironment,
			sealedState: sealedState.token,
			sessionPersonId: alice.toUpperCase(),
			nowMs: 1,
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'invalid_identifier' });
	});

	it.each([
		['operation id', { operationId: 'operation-1' }],
		['workspace id', { workspaceId: '3b241101-e2bb-4255-8caf-4136c566a962' }],
		['claimed org id', { claimedOrgId: orgA.toUpperCase() }],
	] as const)('refuses a poll request whose %s is not a UUIDv7', async (_label, override) => {
		// Arrange
		const pollCapability = await sealPollCapabilityV2({
			keyRing,
			vaultEnvironment,
			nowMs: 0,
			centralExpiresAtMs: 400_000,
			payload: {
				orgId: orgA,
				workspaceId: validUuidV7,
				operationId: validUuidV7,
				principal: 'machine-session-7',
				centralPollToken: 'central-poll-token-1',
			},
		});

		// Act
		if (!pollCapability.ok) throw new Error(pollCapability.reason);
		const opened = await openPollCapabilityV2({
			keyRing,
			vaultEnvironment,
			pollCapability: pollCapability.token,
			requestedMethod: 'pollDecision',
			operationId: validUuidV7,
			workspaceId: validUuidV7,
			claimedOrgId: orgA,
			nowMs: 1,
			...override,
		});

		// Assert
		expect(opened).toEqual({ ok: false, reason: 'invalid_identifier' });
	});

	it('refuses to decode a credential payload whose account id is a UUIDv4', () => {
		// Arrange
		const payload: VaultCredentialPayload = {
			orgId: orgA,
			accountId: accountLinear,
			accountGeneration: 1,
			ownerPersonId: null,
			providerSubject: 'linear-user-42',
			connectorId: connectorLinear,
			grantedScopes: ['issues:write'],
			allowedHosts: ['api.linear.example'],
			tokenType: 'Bearer',
			accessToken: 'token',
			refreshToken: null,
			accessExpiresAtMs: null,
		};
		const tampered = new TextEncoder().encode(
			new TextDecoder()
				.decode(encodeVaultCredentialPayload(payload))
				.replace(accountLinear, '3b241101-e2bb-4255-8caf-4136c566a962'),
		);

		// Act
		const decoded = decodeVaultCredentialPayload(tampered);

		// Assert
		expect(decodeVaultCredentialPayload(encodeVaultCredentialPayload(payload))).toEqual(payload);
		expect(decoded).toBeNull();
	});
});
