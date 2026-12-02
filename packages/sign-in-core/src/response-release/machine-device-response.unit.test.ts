import { expect, it } from 'vitest';

import { projectMachineDeviceResponse } from '#sign-in-core/response-release/machine-device-response';

const enrollmentId = '019a3dce-2000-7000-8000-0000000000b3';

it('projects the approved decision without any credentials or unrecognized fields', async (): Promise<void> => {
	const provider = Response.json(
		{
			enrollmentId,
			label: 'Proof Mac',
			allowedWorkspaces: [],
			access_token: 'synthetic-credential',
			refresh_token: 'synthetic-refresh',
		},
		{
			headers: {
				'set-cookie': 'synthetic_session=fixture',
				authorization: 'Bearer fixture',
				dpop: 'fixture-proof',
				'x-provider-credential': 'fixture',
			},
		},
	);
	const response = await projectMachineDeviceResponse('/api/auth/machine-login/approve', provider);
	expect(response.status).toBe(200);
	expect(response.headers.get('cache-control')).toBe('no-store');
	for (const credentialHeader of ['set-cookie', 'authorization', 'dpop', 'x-provider-credential'])
		expect(response.headers.has(credentialHeader), credentialHeader).toBe(false);
	expect(await response.json()).toEqual({
		enrollmentId,
		label: 'Proof Mac',
		allowedWorkspaces: [],
	});
});

it('keeps the conflict reason without releasing unrelated provider fields', async (): Promise<void> => {
	const provider = Response.json(
		{
			error: 'access_denied',
			reason: { kind: 'requestConflict' },
			access_token: 'synthetic-credential',
		},
		{ status: 409 },
	);
	const response = await projectMachineDeviceResponse('/api/auth/machine-login/approve', provider);
	expect(response.status).toBe(409);
	expect(await response.json()).toEqual({
		error: 'access_denied',
		reason: { kind: 'requestConflict' },
	});
});

it('fails closed if an approval response cannot be projected', async (): Promise<void> => {
	const provider = Response.json({ access_token: 'synthetic-credential' });
	const response = await projectMachineDeviceResponse('/api/auth/machine-login/approve', provider);
	expect(response.status).toBe(503);
	expect(await response.json()).toEqual({ error: 'temporarily_unavailable' });
});

it.each(['enrollmentNotActive', 'superseded', 'wrongClient', 'idleExpired'] as const)(
	"releases central's %s refusal of a machine refresh as the documented 400 invalid_grant",
	async (kind): Promise<void> => {
		// Arrange: the token contributor's refusal, carrying central's own reason.
		const provider = Response.json(
			{ error: 'invalid_grant', reason: { kind }, access_token: 'synthetic-credential' },
			{ status: 400 },
		);

		// Act
		const response = await projectMachineDeviceResponse('/api/auth/oauth2/token', provider);

		// Assert: the flat body the machine's decoder reads, so it retires the enrollment.
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: 'invalid_grant' });
	},
);

it('keeps the token endpoint closed to a reason central never gives', async (): Promise<void> => {
	// Arrange
	const provider = Response.json(
		{ error: 'invalid_grant', reason: { kind: 'notPermitted' } },
		{ status: 400 },
	);

	// Act
	const response = await projectMachineDeviceResponse('/api/auth/oauth2/token', provider);

	// Assert
	expect(response.status).toBe(400);
	expect(await response.json()).toEqual({ error: 'invalid_request' });
});

it.each([
	{ status: 500, hint: '', retry: '5' },
	{ status: 502, hint: 'later', retry: '5' },
	{ status: 503, hint: '12', retry: '12' },
])(
	'projects provider $status as a machine retry with Retry-After $retry',
	async ({ status, hint, retry }): Promise<void> => {
		const provider = Response.json(
			{ error: 'invalid_grant', access_token: 'fixture-only' },
			{ status, headers: { 'retry-after': hint, 'set-cookie': 'fixture=session' } },
		);
		const response = await projectMachineDeviceResponse('/api/auth/oauth2/token', provider);
		expect(response.status).toBe(503);
		expect(response.headers.get('retry-after')).toBe(retry);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(response.headers.get('pragma')).toBe('no-cache');
		expect(response.headers.has('set-cookie')).toBe(false);
		expect(await response.json()).toEqual({ error: 'temporarily_unavailable' });
	},
);
