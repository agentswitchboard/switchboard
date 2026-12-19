import { expect, it } from 'vitest';

import { personLinkCalls } from './person-link-calls';
const { body, answer } = personLinkCalls.organizationTicketSigningKeys;
const operationId = '019a3dce-2000-7000-8000-0000000000a2';
const kid = 'ticket-key/alpha';
const key = {
	kid,
	algorithm: 'ML-DSA-65',
	lifecycle: 'staged',
	lifecycleGeneration: 0,
	stagedAtMs: 1000,
	earliestActivateAtMs: 2000,
	activatedAtMs: null,
	gracedAtMs: null,
	lastIssuedExpiresAtMs: null,
	earliestRetireAtMs: null,
	retiredAtMs: null,
	revokedAtMs: null,
};
it('accepts exactly the five request shapes with opaque key identifiers', () => {
	for (const request of [
		{ operation: 'list' },
		{ operation: 'stage', operationId },
		...['activate', 'retire', 'revoke'].map((operation) => ({ operation, kid, operationId })),
	]) {
		expect(body.parse(request)).toEqual(request);
		expect(body.safeParse({ ...request, extra: 1 }).success).toBe(false);
	}
	for (const invalid of [
		{ operation: 'list', operationId },
		{ operation: 'stage' },
		{ operation: 'activate', kid: '', operationId },
		{ operation: 'retire', kid },
		{ operation: 'revoke', operationId },
	]) {
		expect(body.safeParse(invalid).success).toBe(false);
	}
});
it('validates list, transitions and every refusal without widening the decoded wire', () => {
	const reasons = [
		{ kind: 'notPermitted' },
		{ kind: 'freshPasskeyRequired', withinSeconds: 60 },
		{ kind: 'operationConflict' },
		{ kind: 'stagedKeyAlreadyExists', kid },
		{ kind: 'keyNotFound', kid },
		{ kind: 'stageIntervalNotElapsed', kid, earliestActivateAtMs: 123 },
		{ kind: 'retireWindowNotElapsed', kid, earliestRetireAtMs: 456 },
		{ kind: 'invalidTransition', kid, currentLifecycle: 'grace' },
		...['kekUnavailable', 'staleKekWriter', 'ledgerUnavailable', 'cryptoFailure'].map((reason) => ({
			kind: 'keyCustodyUnavailable',
			reason,
		})),
	];
	for (const reply of [
		{ result: 'listed', nowMs: 1000, stageIntervalMs: 1000, retireSkewMs: 0, keys: [key] },
		{ result: 'activated', key, gracedPreviousKid: null },
		...['staged', 'retired', 'revoked'].map((result) => ({ result, key })),
		...reasons.map((reason) => ({ result: 'refused', reason })),
	]) {
		expect(answer.parse(reply)).toEqual(reply);
		expect(answer.safeParse({ ...reply, extra: 1 }).success).toBe(false);
	}
	for (const bad of [
		{ kid: '' },
		{ lifecycleGeneration: -1 },
		{ extra: 1 },
		{ lifecycle: 'unknown' },
	]) {
		expect(answer.safeParse({ result: 'staged', key: { ...key, ...bad } }).success).toBe(false);
	}
	for (const reason of reasons)
		expect(
			answer.safeParse({ result: 'refused', reason: { ...reason, extra: true } }).success,
		).toBe(false);
});
it.each([
	'ticketSigningKeyStaged',
	'ticketSigningKeyActivated',
	'ticketSigningKeyRetired',
	'ticketSigningKeyRevoked',
])('recognizes %s as a strict targeted audit record', (kind) => {
	const reply = {
		result: 'records',
		records: [
			{
				id: operationId,
				requestId: operationId,
				origin: { kind: 'automatic' },
				createdAtMillis: 123,
				kind,
				targetId: kid,
			},
		],
		next: null,
	};
	expect(personLinkCalls.readOrganizationChangeRecords.answer.parse(reply)).toEqual(reply);
});
