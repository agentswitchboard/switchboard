import { z } from 'zod';

import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import { parseDeviceUserCode } from '#sign-in-core/machine-login/device-user-code';

export const PERSON_CLI_DEVICE_EXPIRES_IN_SECONDS = 600;
export const PERSON_CLI_DEVICE_POLL_INTERVAL_SECONDS = 5;
export const PERSON_CLI_DEVICE_SLOW_DOWN_INCREMENT_SECONDS = 5;
export const PERSON_CLI_DEVICE_SCOPE = 'fleet:admin offline_access';
export const PERSON_CLI_DEVICE_USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PERSON_CLI_DEVICE_USER_CODE_LENGTH = 8;
export const PERSON_CLI_DEVICE_CODE_LENGTH = 40;
export const PERSON_CLI_DEVICE_USER_AGENT_MAX_LENGTH = 256;

export const personCliDeviceCodeRequestSchema = z.strictObject({
	client_id: z.string().min(1),
	organization_id: uuid7Schema,
	resource: z.url(),
	scope: z.literal(PERSON_CLI_DEVICE_SCOPE),
});
export const personCliDeviceCodeResponseSchema = z.strictObject({
	device_code: z.string().min(1),
	user_code: z.string().min(1),
	verification_uri: z.url(),
	expires_in: z.number().int().positive(),
	interval: z.number().int().positive(),
});
export const personCliDeviceTokenRequestSchema = z.strictObject({
	grant_type: z.literal('urn:ietf:params:oauth:grant-type:device_code'),
	client_id: z.string().min(1),
	device_code: z.string().min(1).max(2048),
	resource: z.url(),
});
export const cliDeviceUserCodeRequestSchema = z.strictObject({
	userCode: z.string().refine((code) => parseDeviceUserCode(code) !== null),
});
export const cliDeviceLookupResultSchema = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('review'),
		userCode: z.string(),
		organizationId: uuid7Schema,
		organizationName: z.string(),
		startedAtMs: z.number().int(),
		requestIp: z.string().nullable(),
		requestUserAgent: z.string().nullable(),
		enrollment: z.enum(['enrolled', 'never-enrolled']),
		recentSecondFactor: z.boolean(),
	}),
	z.strictObject({
		kind: z.literal('wrong-organization'),
		userCode: z.string(),
		targetOrganizationId: uuid7Schema,
		targetOrganizationName: z.string(),
		canSwitch: z.boolean(),
	}),
	z.strictObject({ kind: z.literal('machine-device'), userCode: z.string() }),
]);
export type CliDeviceLookupResult = z.infer<typeof cliDeviceLookupResultSchema>;
export const cliDeviceApproveResultSchema = z.strictObject({
	kind: z.literal('approved'),
	userCode: z.string(),
	organizationName: z.string(),
});
export const cliDeviceDenyResultSchema = z.strictObject({ kind: z.literal('denied') });
export const cliDeviceRefusalReasonSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('expired') }),
	z.strictObject({ kind: z.literal('alreadyDecided') }),
	z.strictObject({ kind: z.literal('notMember') }),
	z.strictObject({ kind: z.literal('wrongOrganization'), targetOrganizationId: uuid7Schema }),
	z.strictObject({ kind: z.literal('secondFactorNotEnrolled') }),
	z.strictObject({
		kind: z.literal('secondFactorRequired'),
		withinSeconds: z.number().int().positive(),
	}),
]);
export type CliDeviceRefusalReason = z.infer<typeof cliDeviceRefusalReasonSchema>;
