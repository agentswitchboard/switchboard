import { betterAuth } from 'better-auth';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { beforeEach, expect, it, vi } from 'vitest';

import { machineDeviceDecisionEndpoints } from '#sign-in-core/better-auth/machine-device-decisions';
import {
	authorizeMachineDeviceAction,
	machineDeviceRecordSchema,
	type MachineLoginProviderProps,
} from '#sign-in-core/better-auth/machine-login-provider-context';
import { createProviderRequestState } from '#sign-in-core/better-auth/provider-request-state';
import { createCentralLinkClient } from '#sign-in-core/central-link/central-link-client';
import {
	epochMillisecondsSchema,
	uuid7Schema,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import {
	transitionDeviceApproval,
	type DeviceApprovalState,
} from '#sign-in-core/machine-login/device-approval-claim';
import {
	machineLoginConfigurationSchema,
	type DeviceLoginDecision,
	type MachineDecisionReply,
	type MachineLoginDecisions,
} from '#sign-in-core/machine-login/machine-login-contracts';
import { deviceDecisionOutcome } from '#sign-in-core/pages/islands/device-decision-outcome';
import { applyDeviceApprovalAction } from '#sign-in-core/storage/device-approval-store';
import { signInSchema } from '#sign-in-core/storage/sign-in-schema';
import { createSignInStore } from '#sign-in-core/storage/sign-in-store';

vi.mock('#sign-in-core/better-auth/machine-login-provider-context', async (importOriginal) => {
	const original =
		await importOriginal<
			typeof import('#sign-in-core/better-auth/machine-login-provider-context')
		>();
	return { ...original, authorizeMachineDeviceAction: vi.fn() };
});
vi.mock('#sign-in-core/storage/device-approval-store', () => ({
	applyDeviceApprovalAction: vi.fn(),
}));

const issuer = 'https://sign-in.example.invalid';
const now = epochMillisecondsSchema.parse(Date.UTC(2030, 0, 1));
const approver = uuid7Schema.parse('019a3dce-2000-7000-8000-000000000011');
const organizationId = '019a3dce-2000-7000-8000-0000000000a1';
const pickedWorkspace = '019a3dce-2000-7000-8000-0000000000b1';
const machineLogin = machineLoginConfigurationSchema.parse({
	routerClientId: '019a3dce-2000-7000-8000-0000000000f1',
	machineAudience: 'https://central.example.invalid/machine',
	linkUrlTemplate: 'https://central.example.invalid/link/{organization_id}',
});
const record = machineDeviceRecordSchema.parse({
	id: '019a3dce-2000-7000-8000-000000000021',
	deviceCode: 'test-only-device-code',
	userCode: 'ABCDEFGH',
	clientId: machineLogin.routerClientId,
	status: 'pending',
	userId: approver,
	expiresAt: new Date(now + 600_000),
	machineId: '019a3dce-2000-7000-8000-000000000031',
	machineLabel: 'build-mac',
	organizationId,
});

/** The device code's decision claim, as the store would hold it, moved by the real transitions. */
let storedClaim: DeviceApprovalState = { kind: 'unclaimed' };
beforeEach(() => {
	vi.clearAllMocks();
	storedClaim = { kind: 'unclaimed' };
	vi.mocked(authorizeMachineDeviceAction).mockResolvedValue({
		record,
		approver,
		permitted: true,
		secondFactorAt: null,
	});
	vi.mocked(applyDeviceApprovalAction).mockImplementation(async (_scope, action) => {
		const transition = transitionDeviceApproval(storedClaim, action);
		storedClaim = transition.next;
		return transition.outcome;
	});
});

/** The approve endpoint on a real Better Auth router, with central's decision scripted. */
function approvalFixture(decision: DeviceLoginDecision): {
	readonly approve: (allowedWorkspaces: readonly string[]) => Promise<Response>;
	readonly decideDeviceLogin: ReturnType<typeof vi.fn<MachineLoginDecisions['decideDeviceLogin']>>;
	readonly centralFetch: ReturnType<typeof vi.fn<(request: Request) => Promise<Response>>>;
} {
	const centralFetch = vi.fn(async (_request: Request): Promise<Response> => {
		throw new Error('The decision must not call central over the sign-in link');
	});
	let nextIdNumber = 0x100;
	const platform: SignInPlatform = {
		requestLimiter: { allow: async () => ({ kind: 'allowed' }) },
		centralClient: createCentralLinkClient({ fetch: centralFetch }),
		clock: { now: () => now },
		crypto: globalThis.crypto,
		deadlines: {
			start: () => ({ signal: new AbortController().signal, cancel: (): void => {} }),
		},
		ids: {
			nextId: () => {
				nextIdNumber += 1;
				return uuid7Schema.parse(
					`019a3dce-2000-7000-8000-${nextIdNumber.toString(16).padStart(12, '0')}`,
				);
			},
		},
		runAtomically: async () => ({ kind: 'failed', reason: 'database-error' }),
		log: (): void => undefined,
	};
	// The claim store and the session check are scripted above; storage is never reached.
	const database = drizzle(
		async () => {
			throw new Error('The approve endpoint test must not query storage');
		},
		{ schema: signInSchema },
	);
	const decideDeviceLogin = vi.fn<MachineLoginDecisions['decideDeviceLogin']>(
		async (): Promise<MachineDecisionReply<DeviceLoginDecision>> => ({
			kind: 'answered',
			decision,
		}),
	);
	const login: MachineLoginProviderProps = {
		configuration: machineLogin,
		issuer,
		secret: 'test-only-machine-decision-secret-'.repeat(3),
		decisions: {
			decideDeviceLogin,
			decideMachineToken: async () => ({ kind: 'unavailable', reason: 'unavailable' }),
		},
		platform,
		openDatabase: () => database,
		store: createSignInStore({
			openDatabase: () => database,
			ownerEmail: 'owner@example.invalid',
			platform,
		}),
		requestState: createProviderRequestState(),
		providerOptions: () => {
			throw new Error('The approve endpoint does not read provider options');
		},
	};
	const auth = betterAuth({
		baseURL: issuer,
		secret: 'test-only-machine-decision-secret-'.repeat(3),
		plugins: [
			{
				id: 'machine-device-decisions-under-test',
				endpoints: machineDeviceDecisionEndpoints(login),
			},
		],
	});
	return {
		decideDeviceLogin,
		centralFetch,
		approve: async (allowedWorkspaces): Promise<Response> =>
			auth.handler(
				new Request(`${issuer}/api/auth/machine-login/approve`, {
					method: 'POST',
					headers: { origin: issuer, 'content-type': 'application/json' },
					body: JSON.stringify({ userCode: record.userCode, allowedWorkspaces }),
				}),
			),
	};
}

it("answers central's unknownWorkspace refusal as the page's unknown-workspace outcome, with no listing first", async () => {
	// Arrange
	const fixture = approvalFixture({ result: 'refused', reason: { kind: 'unknownWorkspace' } });

	// Act
	const response = await fixture.approve([pickedWorkspace]);
	const body: unknown = await response.json();

	// Assert
	expect(response.status).toBe(403);
	expect(body).toMatchObject({ error: 'access_denied', reason: { kind: 'unknownWorkspace' } });
	expect(deviceDecisionOutcome('approve', response.status, body)).toEqual({
		kind: 'refused',
		refusal: 'unknown-workspace',
	});
	expect(fixture.decideDeviceLogin).toHaveBeenCalledTimes(1);
	expect(fixture.decideDeviceLogin.mock.calls[0]?.[0]).toMatchObject({
		organizationId,
		allowedWorkspaces: [pickedWorkspace],
		label: 'build-mac',
	});
	expect(fixture.centralFetch).not.toHaveBeenCalled();
	expect(vi.mocked(applyDeviceApprovalAction).mock.calls.map(([, action]) => action.kind)).toEqual([
		'begin',
		'settle',
	]);
	// A definitive refusal retires the only attempt, so the person can choose again.
	expect(storedClaim).toEqual({ kind: 'unclaimed' });
});

it("sends the person's selection to central and returns central's stored approval", async () => {
	// Arrange
	const enrollmentId = uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000e1');
	const fixture = approvalFixture({
		result: 'approved',
		enrollmentId,
		label: 'build-mac',
		allowedWorkspaces: [uuid7Schema.parse(pickedWorkspace)],
	});

	// Act
	const response = await fixture.approve([pickedWorkspace]);

	// Assert
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({
		enrollmentId,
		label: 'build-mac',
		allowedWorkspaces: [pickedWorkspace],
	});
	expect(fixture.decideDeviceLogin).toHaveBeenCalledTimes(1);
	expect(fixture.centralFetch).not.toHaveBeenCalled();
	expect(storedClaim).toEqual({ kind: 'approved', enrollmentId });
});
