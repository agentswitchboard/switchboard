import { epochMillisecondsSchema, type SignInClock } from '@agent-collaboration/sign-in-core';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { describe, expect, it } from 'vitest';

import {
	baselineParityProbes,
	evaluateBaselineParityOutcome,
	extractSafeSemanticHeaders,
	pickInvalidTotpCodeOutsideWindow,
	type ParityEvaluatedFixture,
} from '#sign-in-test-support/fuzz/request-baseline-parity-probes';
import type { RequestHarness } from '#sign-in-test-support/fuzz/request-case-fixture';
import type { ObservedRequestAnswer } from '#sign-in-test-support/fuzz/request-disclosure';
import { syntheticRequestFamilyContext } from '#sign-in-test-support/fuzz/request-families/synthetic-context';
import type { RequestStorageSnapshot } from '#sign-in-test-support/fuzz/request-storage-snapshot';
import { routeClassification } from '#sign-in-test-support/fuzz/route-classification';
import { documentedAnswersFor } from '#sign-in-test-support/fuzz/route-classification-types';
import type { CentralPeerExchange } from '#sign-in-test-support/test-fixtures/controlled-central-provisioning';
import { createSoftwareTotpAuthenticator } from '#sign-in-test-support/test-fixtures/software-totp-authenticator';

const ownerOrgId = '0195f000-0000-7000-8000-000000000401';
const ownerPersonId = '0195f000-0000-7000-8000-000000000402';
const createdOrgId = '0195f000-0000-7000-8000-000000000403';
const createdMemberId = '0195f000-0000-7000-8000-000000000404';
const ownerSessionId = '0195f000-0000-7000-8000-000000000405';

function makeSyntheticFixture(): ParityEvaluatedFixture & {
	readonly harness: Pick<RequestHarness, 'totpAuthenticator'>;
} {
	const clock: SignInClock = { now: () => epochMillisecondsSchema.parse(1_893_456_000_000) };
	return {
		harness: { totpAuthenticator: createSoftwareTotpAuthenticator(clock) },
		context: {
			...syntheticRequestFamilyContext,
			personId: ownerPersonId,
			organizationId: ownerOrgId,
		},
		caller: 'owner',
		cookie: 'better-auth.session_token=synthetic-cookie',
		sessionId: ownerSessionId,
		forbiddenIdentities: ['fuzz-foreign@example.invalid'],
		foreignIdentities: ['fuzz-foreign@example.invalid'],
		invitedOrganizationId: '0195f000-0000-7000-8000-000000000406',
		invitedPersonId: '0195f000-0000-7000-8000-000000000407',
		issuedCredentials: [],
		permittedVerificationIds: [],
		registrationChallengeId: null,
	};
}

function makeEmptySnapshot(): RequestStorageSnapshot {
	return {
		organization: [],
		member: [],
		user: [],
		session: [],
	};
}

function makeAnswer(props: {
	readonly status: number;
	readonly body: unknown;
	readonly headers: Record<string, string>;
}): ObservedRequestAnswer {
	return {
		status: props.status,
		body: props.body,
		text: props.body === null ? '' : JSON.stringify(props.body),
		bodyKind: props.body === null ? 'empty' : 'json',
		headers: new Headers(props.headers),
	};
}

describe('request-baseline-parity-probes negative controls', () => {
	const orgCreateProbe = baselineParityProbes.find(
		(probe) => probe.path === '/api/auth/organization/create' && probe.caller === 'owner',
	);
	const orgCreateClassification = routeClassification.find(
		(row) => row.method === 'POST' && row.path === '/api/auth/organization/create',
	);

	it('fails owner organization/create when 200 drops body id, storage rows, or Central provisioning', async () => {
		if (orgCreateProbe === undefined || orgCreateClassification === undefined)
			throw new Error('Expected owner organization/create probe and classification');
		const fixture = makeSyntheticFixture();
		const request = await orgCreateProbe.buildRequest(fixture);
		const before = makeEmptySnapshot();
		const emptyCounts = { organization: 0, member: 0, user: 0, session: 0 };

		// 1) Empty HTTP 200 with unchanged DB and no Central calls must fail.
		expect(() =>
			evaluateBaselineParityOutcome({
				probe: orgCreateProbe,
				classification: orgCreateClassification,
				fixture,
				request,
				answer: makeAnswer({
					status: 200,
					body: null,
					headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
				}),
				before,
				after: before,
				beforeCounts: emptyCounts,
				afterCounts: emptyCounts,
				windowExchanges: [],
			}),
		).toThrow(/created organization id/u);

		// 2) HTTP 200 returning a UUIDv7 id with no added organization/member rows must fail.
		expect(() =>
			evaluateBaselineParityOutcome({
				probe: orgCreateProbe,
				classification: orgCreateClassification,
				fixture,
				request,
				answer: makeAnswer({
					status: 200,
					body: { id: createdOrgId },
					headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
				}),
				before,
				after: before,
				beforeCounts: emptyCounts,
				afterCounts: emptyCounts,
				windowExchanges: [],
			}),
		).toThrow(/adds exactly one organization row/u);

		// 3) Matching organization + member rows without Central provisioning exchange must fail.
		const afterWithOrgAndMember: RequestStorageSnapshot = {
			...before,
			organization: [
				{
					id: createdOrgId,
					name: 'Parity org',
					slug: 'parity-org',
					fleetState: 'ready',
				},
			],
			member: [
				{
					id: createdMemberId,
					organizationId: createdOrgId,
					userId: ownerPersonId,
					role: 'owner',
				},
			],
		};
		const afterCounts = { organization: 1, member: 1, user: 0, session: 0 };
		expect(() =>
			evaluateBaselineParityOutcome({
				probe: orgCreateProbe,
				classification: orgCreateClassification,
				fixture,
				request,
				answer: makeAnswer({
					status: 200,
					body: { id: createdOrgId },
					headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
				}),
				before,
				after: afterWithOrgAndMember,
				beforeCounts: emptyCounts,
				afterCounts,
				windowExchanges: [],
			}),
		).toThrow(/Central provisioning exchange recorded/u);

		// 4) Matching rows + Central provisioning exchange passes with createdOrganizationProvisioned: true.
		const provisioningExchange: CentralPeerExchange = {
			path: '/internal/organization-provisioning',
			requestBody: JSON.stringify({ organizationId: createdOrgId }),
			response: { kind: 'answered', status: 200, body: '{"result":"provisioned"}' },
		};
		const passed = evaluateBaselineParityOutcome({
			probe: orgCreateProbe,
			classification: orgCreateClassification,
			fixture,
			request,
			answer: makeAnswer({
				status: 200,
				body: { id: createdOrgId },
				headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
			}),
			before,
			after: afterWithOrgAndMember,
			beforeCounts: emptyCounts,
			afterCounts,
			windowExchanges: [provisioningExchange],
		});
		expect(passed.createdOrganizationProvisioned).toBe(true);
		expect(passed.centralExchanges).toEqual([
			{ path: '/internal/organization-provisioning', status: 200 },
		]);
	});

	it('detects Cache-Control header divergence between cold and warm outcomes without leaking Set-Cookie', async () => {
		if (orgCreateProbe === undefined || orgCreateClassification === undefined)
			throw new Error('Expected owner organization/create probe and classification');
		const fixture = makeSyntheticFixture();
		const request = await orgCreateProbe.buildRequest(fixture);
		const before = makeEmptySnapshot();
		const after: RequestStorageSnapshot = {
			...before,
			organization: [{ id: createdOrgId, name: 'Parity org', slug: 'parity-org' }],
			member: [
				{
					id: createdMemberId,
					organizationId: createdOrgId,
					userId: ownerPersonId,
					role: 'owner',
				},
			],
		};
		const beforeCounts = { organization: 0, member: 0, user: 0, session: 0 };
		const afterCounts = { organization: 1, member: 1, user: 0, session: 0 };
		const provisioningExchange: CentralPeerExchange = {
			path: '/internal/organization-provisioning',
			requestBody: JSON.stringify({ organizationId: createdOrgId }),
			response: { kind: 'answered', status: 200, body: '{"result":"provisioned"}' },
		};

		const cold = evaluateBaselineParityOutcome({
			probe: orgCreateProbe,
			classification: orgCreateClassification,
			fixture,
			request,
			answer: makeAnswer({
				status: 200,
				body: { id: createdOrgId },
				headers: {
					'content-type': 'application/json; charset=utf-8',
					'cache-control': 'no-store',
				},
			}),
			before,
			after,
			beforeCounts,
			afterCounts,
			windowExchanges: [provisioningExchange],
		});
		const warm = evaluateBaselineParityOutcome({
			probe: orgCreateProbe,
			classification: orgCreateClassification,
			fixture,
			request,
			answer: makeAnswer({
				status: 200,
				body: { id: createdOrgId },
				headers: {
					'content-type': 'application/json; charset=utf-8',
					'cache-control': 'public, max-age=60',
				},
			}),
			before,
			after,
			beforeCounts,
			afterCounts,
			windowExchanges: [provisioningExchange],
		});

		expect(cold.headers.cacheControl).toBe('no-store');
		expect(warm.headers.cacheControl).toBe('public, max-age=60');
		expect(warm).not.toStrictEqual(cold);
		expect(
			JSON.stringify(
				extractSafeSemanticHeaders(
					new Headers({
						'set-cookie': 'better-auth.session_token=secret-cookie-value',
						authorization: 'Bearer secret-token',
					}),
				),
			),
		).not.toContain('secret');
	});

	it('labels the compose probe as a cold-path control and uses the campaign malformed encoding', async () => {
		const composeProbe = baselineParityProbes.find((probe) => probe.path === '/api/ui/compose');
		const composeClassification = routeClassification.find(
			(row) => row.method === 'POST' && row.path === '/api/ui/compose',
		);
		if (composeProbe === undefined || composeClassification === undefined)
			throw new Error('Expected compose probe and classification');
		expect(composeProbe.name).toContain('cold-path control');
		const request = await composeProbe.buildRequest(makeSyntheticFixture());
		expect(request.variant.encoding).toBe('malformed');
		// Confirm the route classification's unreadable-body branch strips 2xx answers for this variant.
		const allowed = documentedAnswersFor(composeClassification, 'owner', request);
		expect(allowed.every((status) => status < 200 || status >= 300)).toBe(true);
	});

	it('selects an invalid TOTP code outside Better Auth ±1 verification window', async () => {
		expect(pickInvalidTotpCodeOutsideWindow(['000000', '111111', '222222'])).toBe('333333');
		expect(pickInvalidTotpCodeOutsideWindow(['111111', '333333', '999999'])).toBe('000000');

		const secrets = ['fixture-secret-alpha', 'fixture-secret-beta', 'fixture-secret-gamma'];
		for (const secret of secrets) {
			const encoded = base32.encode(new TextEncoder().encode(secret)).replace(/=+$/u, '');
			const fixedTime = 1_893_456_000_000;
			const clock: SignInClock = { now: () => epochMillisecondsSchema.parse(fixedTime) };
			const authenticator = createSoftwareTotpAuthenticator(clock);
			authenticator.observeEnrollment('member@example.invalid', {
				method: 'totp',
				totpURI: `otpauth://totp/Switchboard:member@example.invalid?secret=${encoded}&digits=6&period=30`,
				backupCodes: ['backup-one'],
			});
			const windowCodes = await authenticator.codesInWindow('member@example.invalid', 1);
			expect(windowCodes).toHaveLength(3);
			const invalidCode = pickInvalidTotpCodeOutsideWindow(windowCodes);
			expect(windowCodes).not.toContain(invalidCode);
			// Verify against @better-auth/utils/otp's native ±1 window verifier at the same step.
			const otp = createOTP(secret, { digits: 6, period: 30 });
			const step = Math.floor(fixedTime / 30_000);
			const acceptedAtWindow = await Promise.all([
				otp.hotp(step - 1),
				otp.hotp(step),
				otp.hotp(step + 1),
			]);
			expect(acceptedAtWindow).toEqual(windowCodes);
			expect(acceptedAtWindow).not.toContain(invalidCode);
		}
	});
});
