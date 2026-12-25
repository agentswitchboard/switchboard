import { expect, it } from 'vitest';

import {
	parseDeviceForm,
	personCliDeviceStartResponse,
} from '#sign-in-core/better-auth/person-cli-device-start';
import { personCliDeviceCodeResponseSchema } from '#sign-in-core/cli-device-login/person-cli-device-contracts';

const client_id = 'owner-fleet-cli-local';
const resource = 'https://central.example.invalid/admin';
const configuration = { ownerFleetCliClientId: client_id, centralAdminAudience: resource };
const start = {
	client_id,
	resource,
	organization_id: '019a3dce-2000-7000-8000-000000000001',
	scope: 'fleet:admin offline_access',
};
const reply = {
	device_code: 'A'.repeat(40),
	user_code: 'ABCD-EFGH',
	verification_uri: 'https://sign-in.example.invalid/device',
	expires_in: 600,
	interval: 5,
};
const poll = {
	client_id,
	resource,
	device_code: reply.device_code,
	grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
};

it('admits only the five start fields and refuses a complete verification link', async () => {
	const response = personCliDeviceStartResponse(
		{ deviceCode: reply.device_code, userCode: 'ABCDEFGH' },
		'https://sign-in.example.invalid',
	);
	expect(await response.json()).toEqual(reply);
	expect(personCliDeviceCodeResponseSchema.parse(reply)).toEqual(reply);
	expect(
		personCliDeviceCodeResponseSchema.safeParse({
			...reply,
			verification_uri_complete: reply.verification_uri + '?user_code=' + reply.user_code,
		}).success,
	).toBe(false);
	for (const key of Object.keys(reply))
		expect(
			personCliDeviceCodeResponseSchema.safeParse({ ...reply, [key]: undefined }).success,
		).toBe(false);
});
it.each(['start', 'poll'] as const)(
	'requires the exact four %s form fields and excludes browser credentials',
	(phase) => {
		const body = new URLSearchParams(phase === 'start' ? start : poll);
		const url =
			'https://sign-in.example.invalid/api/auth/' +
			(phase === 'start' ? 'device/code' : 'oauth2/token');
		function parse(
			headers: Record<string, string>,
			form = body,
			query = '',
		): ReturnType<typeof parseDeviceForm> {
			return parseDeviceForm({
				request: new Request(url + query, { method: 'POST', body: form, headers }),
				body: form,
				configuration,
				phase,
			});
		}
		expect(parse({})).toEqual(phase === 'start' ? start : poll);
		expect(parse({ dpop: 'proof' }) !== null).toBe(phase === 'poll');
		expect(parse({ authorization: 'unexpected' })).toBeNull();
		expect(parse({ cookie: 'session=unexpected' })).toBeNull();
		expect(parse({ 'content-type': 'application/json' })).toBeNull();
		expect(parse({}, body, '?extra=1')).toBeNull();
		for (const [key, value] of body) {
			const modified = new URLSearchParams(body);
			modified.delete(key);
			expect(parse({}, modified)).toBeNull();
			modified.append(key, value);
			modified.append(key, value);
			expect(parse({}, modified)).toBeNull();
		}
		for (const key of [
			'client_id',
			'resource',
			'scope',
			'machine_id',
			'machine_label',
			'unexpected',
		]) {
			const modified = new URLSearchParams(body);
			modified.set(key, 'https://wrong.example.invalid/');
			expect(parse({}, modified)).toBeNull();
		}
	},
);
