import type { BetterAuthPlugin, GenericEndpointContext } from '@better-auth/core';
import {
	APIError,
	createAuthEndpoint,
	formCsrfMiddleware,
	getSessionFromCtx,
	originCheckMiddleware,
} from 'better-auth/api';

import type { SignInProviderProps } from '#sign-in-core/better-auth/provider-configuration';
import { requireStoredValue } from '#sign-in-core/better-auth/store-result-adapters';
import {
	cliDeviceUserCodeRequestSchema,
	cliDeviceLookupResultSchema,
	cliDeviceApproveResultSchema,
	cliDeviceDenyResultSchema,
	type CliDeviceRefusalReason,
} from '#sign-in-core/cli-device-login/person-cli-device-contracts';
import {
	decidePersonCliDeviceApproval,
	hasRecentCliConfirmation,
} from '#sign-in-core/cli-device-login/person-cli-device-rules';
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import { parseDeviceUserCode } from '#sign-in-core/machine-login/device-user-code';
import { readDeviceCodeForPage } from '#sign-in-core/storage/device-code-store';
import { personIdSchema } from '#sign-in-core/storage/models/sign-in-store';
import {
	decidePersonCliDeviceCodeAtomically,
	readPersonCliDeviceCodeByUserCode,
} from '#sign-in-core/storage/person-cli-device-code-store';

type Action = 'lookup' | 'approve' | 'deny';
export function personCliDeviceEndpoints(
	props: SignInProviderProps,
): NonNullable<BetterAuthPlugin['endpoints']> {
	function endpoint(action: Action): NonNullable<BetterAuthPlugin['endpoints']>[string] {
		return createAuthEndpoint(
			`/cli-device/${action}`,
			{
				method: 'POST',
				body: cliDeviceUserCodeRequestSchema,
				use: [originCheckMiddleware, formCsrfMiddleware],
			},
			async (context) => {
				context.setHeader('Cache-Control', 'no-store');
				return context.json(await handleDeviceAction(context, props, action));
			},
		);
	}
	return {
		lookupCliDevice: endpoint('lookup'),
		approveCliDevice: endpoint('approve'),
		denyCliDevice: endpoint('deny'),
	};
}

function refuse(reason: CliDeviceRefusalReason): never {
	if (reason.kind === 'expired')
		throw new APIError('BAD_REQUEST', { error: 'expired_token', reason });
	if (reason.kind === 'alreadyDecided')
		throw new APIError('CONFLICT', { error: 'already_decided', reason });
	throw new APIError('FORBIDDEN', { error: 'access_denied', reason });
}

async function handleDeviceAction(
	context: GenericEndpointContext,
	props: SignInProviderProps,
	action: Action,
): Promise<Record<string, unknown>> {
	const { store, platform, openDatabase, configuration } = props;
	if (context.headers?.has('authorization')) throw new APIError('FORBIDDEN');
	const session = await getSessionFromCtx(context, { disableCookieCache: true });
	if (!session?.user.emailVerified) throw new APIError('UNAUTHORIZED');
	const userId = personIdSchema.parse(session.user.id);
	const sessionId = uuid7Schema.parse(session.session.id);
	const live = requireStoredValue(await store.persons.readPersonSession(userId, sessionId));
	if (!live?.user.emailVerified || live.session.expiresAt.getTime() <= platform.clock.now())
		throw new APIError('UNAUTHORIZED');
	const userCode = parseDeviceUserCode(cliDeviceUserCodeRequestSchema.parse(context.body).userCode);
	if (!userCode) throw new APIError('BAD_REQUEST', { error: 'invalid_request' });
	const record = await readPersonCliDeviceCodeByUserCode(openDatabase, userCode);
	if (!record) {
		if (
			action === 'lookup' &&
			configuration.machineLogin &&
			(await readDeviceCodeForPage({ openDatabase, userCode }))
		)
			return cliDeviceLookupResultSchema.parse({ kind: 'machine-device', userCode });
		refuse({ kind: 'expired' });
	}
	if (record.expiresAt.getTime() <= platform.clock.now()) refuse({ kind: 'expired' });
	if (record.status !== 'pending') refuse({ kind: 'alreadyDecided' });
	const { activeOrganizationId } = live.session;
	const membership = requireStoredValue(
		await store.organizations.membershipsForPerson(userId),
	).find((member) => member.organizationId === record.organizationId);
	if (action === 'lookup' && activeOrganizationId !== record.organizationId)
		return cliDeviceLookupResultSchema.parse({
			kind: 'wrong-organization',
			userCode,
			targetOrganizationId: record.organizationId,
			targetOrganizationName: membership?.organizationName ?? 'another organization',
			canSwitch: membership !== undefined,
		});
	if (!membership) refuse({ kind: 'notMember' });
	const factors = requireStoredValue(await store.factors.readSession(userId, sessionId));
	if (!factors) throw new APIError('UNAUTHORIZED');
	const now = platform.clock.now();
	const { organizationName } = membership;
	if (action === 'lookup')
		return cliDeviceLookupResultSchema.parse({
			kind: 'review',
			userCode,
			organizationId: record.organizationId,
			organizationName,
			startedAtMs: record.createdAt.getTime(),
			requestIp: record.requestIp,
			requestUserAgent: record.requestUserAgent,
			enrollment: factors.enrollment.kind,
			recentSecondFactor:
				factors.enrollment.kind === 'enrolled' &&
				hasRecentCliConfirmation(now, factors.confirmation),
		});
	const decision = decidePersonCliDeviceApproval({
		action,
		record,
		now,
		activeOrganizationId,
		isMemberOfTargetOrg: true,
		enrollment: factors.enrollment,
		confirmation: factors.confirmation,
	});
	if (decision.kind === 'refuse') refuse(decision.reason);
	const row = await decidePersonCliDeviceCodeAtomically({
		openDatabase,
		id: record.id,
		status: decision.kind === 'approve' ? 'approved' : 'denied',
		userId,
		approverSessionId: sessionId,
		now,
	});
	if (!row) refuse({ kind: 'alreadyDecided' });
	return decision.kind === 'approve'
		? cliDeviceApproveResultSchema.parse({ kind: 'approved', userCode, organizationName })
		: cliDeviceDenyResultSchema.parse({ kind: 'denied' });
}
