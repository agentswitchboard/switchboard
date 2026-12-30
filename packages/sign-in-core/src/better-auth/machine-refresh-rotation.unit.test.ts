import { betterAuth } from 'better-auth';
import { createAuthEndpoint } from 'better-auth/api';
import { signJWT } from 'better-auth/plugins/jwt';
import { generateKeyPair, SignJWT } from 'jose';
import { beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { MachineLoginProviderProps } from '#sign-in-core/better-auth/machine-login-provider-context';
import { handleAtomicMachineRefresh } from '#sign-in-core/better-auth/machine-refresh-rotation';
import { createProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import { createCentralLinkClient } from '#sign-in-core/central-link/central-link-client';
import {
	epochMillisecondsSchema,
	uuid7Schema,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import {
	machineEnrollmentMetadataSchema,
	machineLoginConfigurationSchema,
	machineTokenDecisionSchema,
	unavailableMachineLoginDecisions,
} from '#sign-in-core/machine-login/machine-login-contracts';
import {
	commitAtomicRefreshRotation,
	readRefreshToken,
	revokeRefreshChain,
} from '#sign-in-core/refresh-chains/refresh-chain-store';
import { readMachineEnrollmentClient } from '#sign-in-core/storage/machine-client-store';
import {
	machineRefreshClientIsEnabled,
	machineRefreshUserExists,
	refreshResourceIsEnabled,
} from '#sign-in-core/storage/machine-refresh-store';
import { createSignInStore } from '#sign-in-core/storage/sign-in-store';

vi.mock('better-auth/plugins/jwt', async (importOriginal) => ({
	...(await importOriginal<typeof import('better-auth/plugins/jwt')>()),
	signJWT: vi.fn(),
}));
vi.mock('#sign-in-core/storage/machine-client-store', () => ({
	readMachineEnrollmentClient: vi.fn(),
	disableMachineEnrollmentClient: vi.fn(),
}));
vi.mock('#sign-in-core/storage/machine-refresh-store', async (importOriginal) => ({
	...(await importOriginal<typeof import('#sign-in-core/storage/machine-refresh-store')>()),
	machineRefreshClientIsEnabled: vi.fn(),
	refreshResourceIsEnabled: vi.fn(),
	machineRefreshUserExists: vi.fn(),
}));
vi.mock('#sign-in-core/refresh-chains/refresh-chain-store', async (importOriginal) => ({
	...(await importOriginal<typeof import('#sign-in-core/refresh-chains/refresh-chain-store')>()),
	readRefreshToken: vi.fn(),
	commitAtomicRefreshRotation: vi.fn(),
	revokeRefreshChain: vi.fn(),
}));

const issuer = 'https://sign-in.example.invalid';
const secret = 'test-only-refresh-rotation-secret-'.repeat(3);
const start = 1_800_000_000_000;
const clientId = uuid7Schema.parse('019a3dce-2000-7000-8000-000000000001');
const organizationId = uuid7Schema.parse('019a3dce-2000-7000-8000-000000000002');
const personId = uuid7Schema.parse('019a3dce-2000-7000-8000-000000000003');
const successorId = uuid7Schema.parse('019a3dce-2000-7000-8000-000000000004');
const audience = 'https://central.example.invalid/machine';
const route = '/test-refresh';
const requestBody = {
	grant_type: 'refresh_token',
	client_id: clientId,
	refresh_token: 'test-only-predecessor',
};

beforeEach(() => {
	vi.resetAllMocks();
	vi.mocked(readMachineEnrollmentClient).mockResolvedValue(
		machineEnrollmentMetadataSchema.parse({
			kind: 'machineEnrollment',
			organizationId,
			enrollmentId: clientId,
		}),
	);
	vi.mocked(machineRefreshClientIsEnabled).mockResolvedValue(true);
	vi.mocked(refreshResourceIsEnabled).mockResolvedValue(true);
	vi.mocked(machineRefreshUserExists).mockResolvedValue(true);
	vi.mocked(readRefreshToken).mockResolvedValue({
		id: clientId,
		token: 'test-only-digest',
		clientId,
		sessionId: null,
		userId: personId,
		referenceId: `${organizationId}:${clientId}`,
		authorizationCodeId: null,
		resources: JSON.stringify([audience]),
		requestedUserInfoClaims: null,
		expiresAt: new Date(start + 60_000),
		createdAt: new Date(start),
		revoked: null,
		rotatedAt: null,
		rotationReplayResponse: null,
		rotationReplayExpiresAt: null,
		authTime: null,
		confirmation: null,
		scopes: '["offline_access"]',
		chainId: null,
		legacyAdoptionState: null,
	});
});

function openDatabase(): never {
	throw new Error('Unexpected database access');
}

function fixture(): {
	readonly request: () => Promise<Response>;
	readonly advanceClock: (milliseconds: number) => void;
	readonly requestState: MachineLoginProviderProps['requestState'];
} {
	let now = start;
	const requestState = createProviderRequestState();
	const platform: SignInPlatform = {
		clock: { now: () => epochMillisecondsSchema.parse(now) },
		ids: { nextId: () => successorId },
		crypto: globalThis.crypto,
		runAtomically: async () => {
			throw new Error('Unexpected direct atomic write');
		},
		requestLimiter: { allow: async () => ({ kind: 'allowed' }) },
		centralClient: createCentralLinkClient({
			fetch: async () => {
				throw new Error('Unexpected fetch');
			},
		}),
		deadlines: { start: () => ({ signal: new AbortController().signal, cancel: (): void => {} }) },
		log: (): void => {},
	};
	const login: MachineLoginProviderProps = {
		configuration: machineLoginConfigurationSchema.parse({
			routerClientId: successorId,
			machineAudience: audience,
			linkUrlTemplate: 'https://central.example.invalid/{organization_id}/link',
		}),
		decisions: {
			...unavailableMachineLoginDecisions,
			decideMachineToken: async () => ({
				kind: 'answered',
				decision: machineTokenDecisionSchema.parse({
					result: 'grant',
					machineId: clientId,
					enrollmentId: clientId,
					decidedAt: start / 1000,
					grantExpiresAt: start / 1000 + 30,
				}),
			}),
		},
		platform,
		issuer,
		secret,
		openDatabase,
		store: createSignInStore({ openDatabase, ownerEmail: 'owner@example.invalid', platform }),
		requestState,
		providerOptions: () => ({ loginPage: '/sign-in', consentPage: '/consent' }),
	};
	const auth = betterAuth({
		baseURL: issuer,
		secret,
		plugins: [
			{
				id: 'machine-refresh-unit',
				endpoints: {
					refresh: createAuthEndpoint(
						route,
						{
							method: 'POST',
							body: z.record(z.string(), z.string()),
						},
						async (context) =>
							context.json(
								(await handleAtomicMachineRefresh(context, login)) ?? { delegated: true },
							),
					),
				},
			},
		],
	});
	return {
		request: async () =>
			auth.handler(
				new Request(`${issuer}/api/auth${route}`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(requestBody),
				}),
			),
		advanceClock: (milliseconds): void => {
			now += milliseconds;
		},
		requestState,
	};
}

it('leaves a non-machine refresh to the provider without reading credentials', async (): Promise<void> => {
	vi.mocked(readMachineEnrollmentClient).mockResolvedValue(null);
	const { request } = fixture();
	const response = await request();
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({ delegated: true });
	expect(readRefreshToken).not.toHaveBeenCalled();
});

it('reports a signing failure without attempting rotation or family invalidation', async (): Promise<void> => {
	vi.mocked(signJWT).mockRejectedValue(new Error('Test signing failure'));
	const { request, requestState } = fixture();
	const response = await request();
	expect(response.status).toBe(503);
	expect(response.headers.get('retry-after')).toBe('5');
	expect(await response.json()).toMatchObject({ error: 'temporarily_unavailable' });
	expect(signJWT).toHaveBeenCalledOnce();
	expect(commitAtomicRefreshRotation).not.toHaveBeenCalled();
	expect(revokeRefreshChain).not.toHaveBeenCalled();
	expect(requestState.machineToken).toEqual({ kind: 'none' });
});

it('validates a signed candidate after signing and before the database batch', async (): Promise<void> => {
	const { request, requestState, advanceClock } = fixture();
	const { privateKey } = await generateKeyPair('EdDSA');
	vi.mocked(signJWT).mockImplementation(async (_context, { payload }) => {
		const token = await new SignJWT(payload)
			.setProtectedHeader({ alg: 'EdDSA', typ: 'at+jwt' })
			.sign(privateKey);
		advanceClock(30_000);
		return token;
	});
	const response = await request();
	expect(response.status).toBe(503);
	expect(await response.json()).toMatchObject({ error: 'temporarily_unavailable' });
	expect(signJWT).toHaveBeenCalledOnce();
	expect(commitAtomicRefreshRotation).not.toHaveBeenCalled();
	expect(requestState.machineToken).toEqual({ kind: 'none' });
});
