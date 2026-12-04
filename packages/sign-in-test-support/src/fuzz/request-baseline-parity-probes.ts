import { expect } from 'vitest';
import { z } from 'zod';

import { readCentralAcknowledgements } from '#sign-in-test-support/fuzz/central-acknowledgements';
import { assertDocumentedAnswer } from '#sign-in-test-support/fuzz/documented-answer';
import {
	createRequestCaseFixture,
	type RequestCaller,
	type RequestHarness,
} from '#sign-in-test-support/fuzz/request-case-fixture';
import {
	assertDocumentedErrorBody,
	assertGenericRefusalBody,
	assertRequestDisclosure,
	isBoundMachineRefresh,
	observeRequestAnswer,
} from '#sign-in-test-support/fuzz/request-disclosure';
import type { GeneratedRequest } from '#sign-in-test-support/fuzz/request-families/index';
import { assertRequestRefusalEffects } from '#sign-in-test-support/fuzz/request-refusal-effects';
import {
	readRequestStorageRowCounts,
	readRequestStorageSnapshot,
	rowsAdded,
	type RequestStorageSnapshot,
	type StoredRow,
} from '#sign-in-test-support/fuzz/request-storage-snapshot';
import { routeClassification } from '#sign-in-test-support/fuzz/route-classification';

export interface BaselineParityProbe {
	readonly name: string;
	readonly caller: RequestCaller;
	readonly method: 'GET' | 'POST';
	readonly path: string;
	readonly expectedStatus: number;
	readonly buildRequest: (
		fixture: Awaited<ReturnType<typeof createRequestCaseFixture>>,
	) => GeneratedRequest;
}

export interface NormalizedCentralAck {
	readonly kind: 'organization' | 'person';
	readonly revision: number;
	readonly acknowledgedRevision: number;
}

export interface ObservedParityOutcome {
	readonly status: number;
	readonly hasSession: boolean;
	readonly sessionMatchesResponse: boolean | null;
	readonly errorShape: string | null;
	readonly beforeCounts: Readonly<Record<string, number>>;
	readonly afterCounts: Readonly<Record<string, number>>;
	readonly addedRowsByTable: Readonly<Record<string, readonly StoredRow[]>>;
	readonly removedRowsByTable: Readonly<Record<string, readonly StoredRow[]>>;
	readonly centralAcknowledgements: readonly NormalizedCentralAck[];
}

const volatileColumnNames = new Set([
	'id',
	'userId',
	'sessionId',
	'organizationId',
	'organization_id',
	'personId',
	'person_id',
	'actor_user_id',
	'request_id',
	'target_id',
	'inviterId',
	'accountId',
	'token',
	'secret',
	'backupCodes',
	'publicKey',
	'privateKey',
	'fleetStampDigest',
	'fleetStampSigningKeyId',
	'fleetStampSent',
	'permission_policy_digest',
	'ipAddress',
	'activeOrganizationId',
	'createdAt',
	'updatedAt',
	'expiresAt',
	'created_at',
	'updated_at',
	'next_attempt_at',
	'acknowledged_at',
	'at',
	'secondFactorAt',
	'secondFactorSetAt',
	'fleetStampExpiresAt',
	'fleetStampRenewedAt',
	'fleetStampLastTryAt',
]);

function normalizeRow(row: StoredRow): StoredRow {
	return Object.fromEntries(
		Object.entries(row)
			.toSorted(([left], [right]) => left.localeCompare(right))
			.map(([column, value]) => {
				if (volatileColumnNames.has(column)) {
					return [column, value === null ? null : `<${typeof value}>`] as const;
				}
				return [column, value] as const;
			}),
	);
}

function normalizedTableDiff(
	before: RequestStorageSnapshot,
	after: RequestStorageSnapshot,
): {
	readonly addedRowsByTable: Readonly<Record<string, readonly StoredRow[]>>;
	readonly removedRowsByTable: Readonly<Record<string, readonly StoredRow[]>>;
} {
	const addedEntries: (readonly [string, readonly StoredRow[]])[] = [];
	const removedEntries: (readonly [string, readonly StoredRow[]])[] = [];
	for (const table of Object.keys(after).toSorted((left, right) => left.localeCompare(right))) {
		const beforeRows = before[table] ?? [];
		const afterRows = after[table] ?? [];
		const added = rowsAdded({ before: beforeRows, after: afterRows })
			.map(normalizeRow)
			.toSorted((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
		const removed = rowsAdded({ before: afterRows, after: beforeRows })
			.map(normalizeRow)
			.toSorted((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
		if (added.length > 0) addedEntries.push([table, added]);
		if (removed.length > 0) removedEntries.push([table, removed]);
	}
	return {
		addedRowsByTable: Object.fromEntries(addedEntries),
		removedRowsByTable: Object.fromEntries(removedEntries),
	};
}

function normalizedErrorShape(body: unknown): string | null {
	if (typeof body !== 'object' || body === null) return null;
	const code = Reflect.get(body, 'code');
	const error = Reflect.get(body, 'error');
	if (typeof code === 'string') return `code:${code}`;
	if (typeof error === 'string') return `error:${error}`;
	return null;
}

/** Derive a 6-digit TOTP code guaranteed to differ from the current live code. */
export function wrongTotpCodeDerivedFrom(liveCode: string): string {
	const firstDigit = Number(liveCode[0]);
	if (!Number.isInteger(firstDigit) || liveCode.length === 0)
		throw new Error('Expected live numeric TOTP code');
	return `${String((firstDigit + 1) % 10)}${liveCode.slice(1)}`;
}

export const baselineParityProbes: readonly BaselineParityProbe[] = [
	{
		name: 'GET /api/auth/get-session as owner',
		caller: 'owner',
		method: 'GET',
		path: '/api/auth/get-session',
		expectedStatus: 200,
		buildRequest: () => ({
			pathname: '/api/auth/get-session',
			label: 'owner-get-session',
			variant: { encoding: 'query', field: null, mutation: 'valid' },
			expectation: 'success-or-refusal',
			init: { method: 'GET' },
		}),
	},
	{
		name: 'GET /api/auth/get-session as member',
		caller: 'member',
		method: 'GET',
		path: '/api/auth/get-session',
		expectedStatus: 200,
		buildRequest: () => ({
			pathname: '/api/auth/get-session',
			label: 'member-get-session',
			variant: { encoding: 'query', field: null, mutation: 'valid' },
			expectation: 'success-or-refusal',
			init: { method: 'GET' },
		}),
	},
	{
		name: 'GET /api/auth/get-session as signed-out',
		caller: 'signed-out',
		method: 'GET',
		path: '/api/auth/get-session',
		expectedStatus: 200,
		buildRequest: () => ({
			pathname: '/api/auth/get-session',
			label: 'signed-out-get-session',
			variant: { encoding: 'query', field: null, mutation: 'valid' },
			expectation: 'success-or-refusal',
			init: { method: 'GET' },
		}),
	},
	{
		name: 'POST /api/auth/two-factor/verify-totp valid as owner',
		caller: 'owner',
		method: 'POST',
		path: '/api/auth/two-factor/verify-totp',
		expectedStatus: 200,
		buildRequest: (fixture) => ({
			pathname: '/api/auth/two-factor/verify-totp',
			label: 'owner-valid-totp',
			variant: { encoding: 'json', field: null, mutation: 'valid' },
			expectation: 'success-or-refusal',
			init: {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ code: fixture.context.totpCode }),
			},
		}),
	},
	{
		name: 'POST /api/auth/two-factor/verify-totp invalid as member',
		caller: 'member',
		method: 'POST',
		path: '/api/auth/two-factor/verify-totp',
		expectedStatus: 401,
		buildRequest: (fixture) => ({
			pathname: '/api/auth/two-factor/verify-totp',
			label: 'member-invalid-totp',
			variant: { encoding: 'json', field: 'code', mutation: 'near-valid' },
			expectation: 'success-or-refusal',
			init: {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ code: wrongTotpCodeDerivedFrom(fixture.context.totpCode) }),
			},
		}),
	},
	{
		name: 'POST /api/auth/organization/create refused as member',
		caller: 'member',
		method: 'POST',
		path: '/api/auth/organization/create',
		expectedStatus: 403,
		buildRequest: () => ({
			pathname: '/api/auth/organization/create',
			label: 'member-org-create-refusal',
			variant: { encoding: 'json', field: null, mutation: 'valid' },
			expectation: 'success-or-refusal',
			init: {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ name: 'Forbidden org', slug: 'forbidden-org' }),
			},
		}),
	},
	{
		name: 'POST /api/auth/organization/create permitted as owner',
		caller: 'owner',
		method: 'POST',
		path: '/api/auth/organization/create',
		expectedStatus: 200,
		buildRequest: () => ({
			pathname: '/api/auth/organization/create',
			label: 'owner-org-create',
			variant: { encoding: 'json', field: null, mutation: 'valid' },
			expectation: 'success-or-refusal',
			init: {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ name: 'Parity org', slug: 'parity-org' }),
			},
		}),
	},
	{
		name: 'POST /api/auth/organization/remove-member permitted as owner',
		caller: 'owner',
		method: 'POST',
		path: '/api/auth/organization/remove-member',
		expectedStatus: 200,
		buildRequest: (fixture) => ({
			pathname: '/api/auth/organization/remove-member',
			label: 'owner-remove-member',
			variant: { encoding: 'json', field: null, mutation: 'valid' },
			expectation: 'success-or-refusal',
			init: {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					organizationId: fixture.context.organizationId,
					memberIdOrEmail: 'fuzz-member@example.invalid',
				}),
			},
		}),
	},
	{
		name: 'POST /api/ui/compose malformed JSON as owner',
		caller: 'owner',
		method: 'POST',
		path: '/api/ui/compose',
		expectedStatus: 400,
		buildRequest: () => ({
			pathname: '/api/ui/compose',
			label: 'owner-compose-malformed-json',
			variant: { encoding: 'malformed-json', field: null, mutation: 'wrong-type' },
			expectation: 'success-or-refusal',
			init: {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{bad',
			},
		}),
	},
];

export async function runBaselineParityProbe(props: {
	readonly host: RequestHarness;
	readonly probe: BaselineParityProbe;
	readonly forceColdBaseline: boolean;
}): Promise<ObservedParityOutcome> {
	const { host, probe, forceColdBaseline } = props;
	const classification = routeClassification.find(
		(row) => row.method === probe.method && row.path === probe.path,
	);
	if (classification === undefined)
		throw new Error(`Missing route classification for ${probe.method} ${probe.path}`);

	const fixture = await createRequestCaseFixture({
		caller: probe.caller,
		path: probe.path,
		existingHarness: host,
		forceColdBaseline,
	});
	const request = probe.buildRequest(fixture);
	const before = await readRequestStorageSnapshot(fixture.harness.database);
	const beforeCounts = await readRequestStorageRowCounts(fixture.harness.database);
	const exchangesBefore = fixture.harness.centralProvisioning.exchanges.length;
	const response = await fixture.harness.auth(request.pathname, {
		...request.init,
		headers: {
			...Object.fromEntries(new Headers(request.init.headers)),
			cookie: fixture.cookie,
		},
	});
	const answer = await observeRequestAnswer(response);
	await fixture.harness.settleDeferredWork();
	const after = await readRequestStorageSnapshot(fixture.harness.database);
	const afterCounts = await readRequestStorageRowCounts(fixture.harness.database);
	const acknowledgements = readCentralAcknowledgements(
		fixture.harness.centralProvisioning.exchanges.slice(exchangesBefore),
	);

	// Run the full S2 campaign oracle stack, plus pinned expected status.
	expect(answer.status, `${probe.name}: no-server-error`).toBeLessThan(500);
	expect(answer.status, `${probe.name}: expected status`).toBe(probe.expectedStatus);
	assertDocumentedAnswer({
		classification,
		caller: probe.caller,
		request,
		status: answer.status,
		boundMachineRefresh: isBoundMachineRefresh(fixture.context, request),
	});
	assertDocumentedErrorBody({
		documentedErrorBodies: classification.documentedErrorBodies,
		answer,
		caller: probe.caller,
		request,
	});
	assertGenericRefusalBody(answer, {
		htmlRefusalDocumented: classification.htmlRefusals?.includes(answer.status) === true,
		...(classification.deviceDecisionRefusal === undefined
			? {}
			: { deviceDecisionRefusal: classification.deviceDecisionRefusal }),
	});
	assertRequestDisclosure({
		fixture,
		path: probe.path,
		request,
		answer,
		before,
		after,
	});
	if (answer.status >= 400 || answer.headers.get('location')?.includes('error=')) {
		assertRequestRefusalEffects({
			classification,
			fixture,
			before,
			after,
			request,
			answer,
			central: { acknowledgements },
		});
	}

	let sessionMatchesResponse: boolean | null = null;
	if (probe.path === '/api/auth/get-session') {
		if (probe.caller === 'signed-out') {
			expect(answer.body, `${probe.name}: signed-out session body is null`).toBeNull();
			sessionMatchesResponse = fixture.sessionId === null;
		} else {
			const parsed = z.object({ session: z.object({ id: z.uuidv7() }) }).parse(answer.body);
			sessionMatchesResponse = parsed.session.id === fixture.sessionId;
		}
		expect(sessionMatchesResponse, `${probe.name}: live session matches fixture`).toBe(true);
	}

	const { addedRowsByTable, removedRowsByTable } = normalizedTableDiff(before, after);
	const centralAcknowledgements = acknowledgements
		.map((ack): NormalizedCentralAck => ({
			kind: ack.kind,
			revision: ack.revision,
			acknowledgedRevision: ack.acknowledgedRevision,
		}))
		.toSorted((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));

	return {
		status: answer.status,
		hasSession: fixture.sessionId !== null,
		sessionMatchesResponse,
		errorShape: normalizedErrorShape(answer.body),
		beforeCounts,
		afterCounts,
		addedRowsByTable,
		removedRowsByTable,
		centralAcknowledgements,
	};
}
