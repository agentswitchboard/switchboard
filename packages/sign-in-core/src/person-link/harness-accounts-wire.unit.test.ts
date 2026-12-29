import { it, expect } from 'vitest';

import { browserCodecs } from './browser-person-link-codecs';
import {
	harnessAccountsCalls as calls,
	isValidHandoffAuthorizationUri,
} from './harness-accounts-wire';
const id = '019a3dce-2000-7000-8000-0000000000a1';
const scope = { machineId: id, harness: 'claude' };
const page = {
	result: 'page',
	snapshots: [
		{
			...scope,
			enrollmentId: id,
			routerRunId: id,
			snapshotRevision: '1',
			observedAtMs: 1,
			handoffKey: null,
			profiles: [],
			exhaustion: {
				exhaustionEpisodeStateTag: 'available',
				earliestResetAtMs: null,
				timeUntilEarliestResetMs: null,
				usableCount: 0,
				blockedCount: 0,
				blockedWithCreditsCount: 0,
				reasons: [],
			},
		},
	],
	next: scope,
};
const policy = { operationId: id, machineId: id, harness: 'claude', profileId: id };
const algorithm = 'ML-KEM-768+ML-DSA-65+HKDF-SHA512+AES-256-GCM-v2';
function encoded(size: number): string {
	return btoa('a'.repeat(size));
}
const fields = {
	ceremonyId: id,
	machineId: id,
	harness: 'claude',
	kid: 'mldsa65-sha512-' + 'b'.repeat(32),
	expiresAtMs: 12,
	mlDsa65SignatureB64: encoded(3309),
};
const status = {
	result: 'status',
	ceremonyId: id,
	state: 'challengeReady',
	expiresAtMs: 12,
	challenge: null,
	lastErrorCode: null,
};
const skills = [
	{ name: 'review', relativeFiles: [{ path: 'SKILL.md', content: 'Review changes.' }] },
];
const bundle = {
	result: 'bundle',
	bundle: {
		workspaceId: id,
		bundleRevision: 1,
		digest: 'a'.repeat(128),
		updatedAt: 12,
		updatedByPersonId: id,
		skills,
	},
};
const examples = {
	listMachineHarnessSnapshots: [
		[{ operationId: id, machineId: null, harness: null, limit: 100, after: null }, page],
	],
	readWorkspaceHarnessUsage: [
		[{ operationId: id, workspaceId: id, after: scope, limit: 100 }, page],
	],
	setMachineProfilePolicy: [
		[
			{ ...policy, creditPolicy: 'allow' },
			{ result: 'applied', profileId: id },
		],
	],
	machineOnboarding: [
		[
			{
				operation: 'begin',
				operationId: id,
				machineId: id,
				harness: 'claude',
				method: 'setupToken',
				profileLabel: 'Demo',
				targetProfileId: null,
				expiresInSeconds: 300,
			},
			{
				...status,
				challenge: {
					...fields,
					kind: 'sealedMachineHandoff',
					algorithm,
					ephemeralMlKem768EkB64: encoded(1184),
					authorizationUri: null,
					method: 'setupToken',
				},
			},
		],
		[
			{ operation: 'readStatus', ceremonyId: id },
			{
				...status,
				challenge: {
					...fields,
					kind: 'signedDeviceCode',
					verificationUri: 'https://example.invalid/device',
					userCode: 'abc',
				},
			},
		],
		[
			{ operation: 'cancel', operationId: id, ceremonyId: id },
			{ ...status, challenge: { kind: 'localCliInstruction', commandHint: 'login' } },
		],
		[
			{
				operation: 'submitEnvelope',
				operationId: id,
				ceremonyId: id,
				envelope: {
					ceremonyId: id,
					algorithm,
					kemCiphertextB64: encoded(1088),
					nonceB64: encoded(12),
					aeadCiphertextB64: encoded(17),
				},
			},
			{ ...status, state: 'envelopeRelayed' },
		],
	],
	workspaceExtensions: [
		[{ operation: 'readBundle', workspaceId: id }, bundle],
		[
			{
				operation: 'upsertBundle',
				operationId: id,
				workspaceId: id,
				expectedRevision: null,
				skills,
			},
			bundle,
		],
		[
			{ operation: 'listProjections', workspaceId: id, machineId: null, after: null, limit: 100 },
			{
				result: 'projections',
				projections: [
					{
						workspaceId: id,
						machineId: id,
						harness: 'grok',
						targetRevision: 2,
						observedRevision: null,
						observedDigest: null,
						state: 'syncing',
						lastErrorCode: null,
						updatedAt: 5,
					},
				],
				next: null,
			},
		],
		[
			{ operation: 'triggerSync', operationId: id, workspaceId: id, machineId: id, harness: null },
			{ result: 'syncRequested' },
		],
	],
} as const;
const reasons = {
	listMachineHarnessSnapshots: [
		'notPermitted',
		'authorityLapsed',
		'secondFactorRequired',
		'machineNotFound',
		'invalidCursor',
	],
	machineOnboarding: [
		'notPermitted',
		'authorityLapsed',
		'secondFactorRequired',
		'notMachineOwner',
		'machineNotFound',
		'machineOffline',
		'machineCapabilityUnsupported',
		'ceremonyAlreadyActive',
		'ceremonyNotFound',
		'ceremonyExpired',
		'ceremonyNotReady',
		'invalidEnvelope',
		'unsupportedAlgorithm',
		'handoffKeyNotRegistered',
	],
	readWorkspaceHarnessUsage: [
		'notPermitted',
		'authorityLapsed',
		'secondFactorRequired',
		'workspaceNotFound',
		'workspaceArchived',
		'invalidCursor',
	],
	setMachineProfilePolicy: [
		'notPermitted',
		'authorityLapsed',
		'notMachineOwner',
		'secondFactorRequired',
		'machineNotFound',
		'machineOffline',
		'machineCapabilityUnsupported',
		'invalidWeeklyQuotaFloor',
		'cursorFloorUnsupported',
		'profileNotFound',
	],
	workspaceExtensions: [
		'notPermitted',
		'authorityLapsed',
		'secondFactorRequired',
		'notWorkspaceManager',
		'notMachineOwner',
		'workspaceNotFound',
		'workspaceArchived',
		'machineNotAllowed',
		'machineOffline',
		'machineCapabilityUnsupported',
		'revisionConflict',
		'bundleNotFound',
		'invalidSkillBundle',
		'invalidCursor',
	],
} as const;
it.each([
	'listMachineHarnessSnapshots',
	'setMachineProfilePolicy',
	'machineOnboarding',
	'readWorkspaceHarnessUsage',
	'workspaceExtensions',
] as const)(
	'round trips strict %s operations, answers and every refusal through its browser codec',
	async (call): Promise<void> => {
		const codec = await browserCodecs[call]();
		expect(codec).toBe(calls[call]);
		for (const [body, answer] of examples[call]) {
			expect(codec.body.parse(body)).toEqual(body);
			expect(codec.answer.parse(answer)).toEqual(answer);
			expect(() => codec.body.parse({ ...body, unexpected: 1 })).toThrow();
			expect(() => codec.answer.parse({ ...answer, unexpected: 1 })).toThrow();
		}
		for (const kind of reasons[call]) {
			const reason = kind === 'secondFactorRequired' ? { kind, withinSeconds: 300 } : { kind };
			const refusal = { result: 'refused', reason };
			expect(codec.answer.parse(refusal)).toEqual(refusal);
			expect(() =>
				codec.answer.parse({ ...refusal, reason: { ...reason, extra: true } }),
			).toThrow();
		}
		expect(() => codec.answer.parse({ result: 'refused', reason: { kind: 'unknown' } })).toThrow();
	},
);
it('distinguishes clearing a floor from leaving it unchanged', (): void => {
	for (const change of [
		{ creditPolicy: 'allow' },
		{ weeklyQuotaFloorBps: null },
		{ weeklyQuotaFloorBps: 0 },
		{ weeklyQuotaFloorBps: 5000 },
		{ weeklyQuotaFloorBps: 10000 },
		{ creditPolicy: null, weeklyQuotaFloorBps: 500 },
		{ creditPolicy: 'disallow', weeklyQuotaFloorBps: null },
	]) {
		expect(calls.setMachineProfilePolicy.body.parse({ ...policy, ...change })).toStrictEqual({
			...policy,
			...change,
		});
	}
	for (const change of [
		{},
		{ creditPolicy: null },
		{ weeklyQuotaFloorBps: 10001 },
		{ weeklyQuotaFloorBps: 1, harness: 'cursor' },
	])
		expect(calls.setMachineProfilePolicy.body.safeParse({ ...policy, ...change }).success).toBe(
			false,
		);
});
function acceptsFiles(files: readonly object[]): boolean {
	const input = [{ name: 'review', relativeFiles: files }];
	const write = calls.workspaceExtensions.body.safeParse({
		operation: 'upsertBundle',
		operationId: id,
		workspaceId: id,
		expectedRevision: null,
		skills: input,
	});
	const read = calls.workspaceExtensions.answer.safeParse({
		...bundle,
		bundle: { ...bundle.bundle, skills: input },
	});
	expect(read.success).toBe(write.success);
	return write.success;
}
it('accepts executable helpers and example URLs but rejects unsafe paths and malformed text', () => {
	const doc = { path: 'SKILL.md', content: 'https://example.invalid/?code=test&key=value' };
	expect(
		acceptsFiles([
			doc,
			...['scripts/start.sh', 'scripts/start.ts', 'run'].map((path) => ({
				path,
				content: '#!/bin/sh\nexit 0',
			})),
		]),
	).toBe(true);
	expect(acceptsFiles([{ path: 'run', content: '#!' }])).toBe(false);
	for (const file of [
		{ path: '../run', content: 'text' },
		{ path: 'a//b', content: '' },
		{ path: 'a.', content: '' },
		{ path: 'a'.repeat(513), content: '' },
		{ path: 'run', content: 'bad\0' },
		{ path: 'run', content: '\ud800' },
		{ path: 'run', content: 'text', command: 'run' },
		{ path: 'skill.MD', content: 'copy' },
	]) {
		expect(acceptsFiles([doc, file])).toBe(false);
	}
	for (const paths of [
		['Dir/a', 'dir/b'],
		['run', 'RUN/b'],
		['a/b/c', 'a/B'],
		['a', 'A'],
	]) {
		expect(acceptsFiles([doc, ...paths.map((path) => ({ path, content: '' }))])).toBe(false);
	}
});
it('decodes valid extension files beyond the former 512 KiB cap', () => {
	const content = 'é'.repeat((512 * 1024 - 4 - 8 - 6 - 8 - 8) / 2);
	expect(acceptsFiles([{ path: 'SKILL.md', content }])).toBe(true);
	expect(acceptsFiles([{ path: 'SKILL.md', content: content + 'x' }])).toBe(true);
});
const profile = {
	profileId: id,
	principalSlotId: null,
	label: 'Demo',
	harness: 'claude',
	ownerPersonId: id,
	authMethod: 'oauth',
	extensionDiscoveries: [],
	adminStatus: 'enabled',
	healthState: 'healthy',
	principalState: 'authenticated',
	runtimeState: 'ready',
	creditPolicy: 'disallow',
	creditsSummary: { kind: 'none' },
	creditsBlockedByPolicy: false,
	weeklyQuotaFloorBps: 300,
	windows: [],
	ineligibilityReason: null,
	load: {
		activeSessions: 0,
		inFlightReservations: 0,
		fiveMinLoadUnits: 0,
		runRateBpsPerHour: null,
		confidence: 'high',
	},
};
function acceptsProfiles(profiles: readonly object[]): boolean {
	return calls.listMachineHarnessSnapshots.answer.safeParse({
		...page,
		snapshots: [{ ...page.snapshots[0], profiles }],
	}).success;
}
const otherId = '019a3dce-2000-7000-8000-0000000000a2';
it('accepts multiple owners but requires each profile to match the snapshot harness', () => {
	const second = { ...profile, profileId: otherId, ownerPersonId: otherId };
	expect(acceptsProfiles([profile, second])).toBe(true);
	for (const change of [
		{ ownerPersonId: 'invalid' },
		{ harness: 'codex' },
		{ authMethod: 'other' },
		{ weeklyQuotaFloorBps: 10001 },
		{ unknown: true },
	]) {
		expect(acceptsProfiles([profile, { ...second, ...change }])).toBe(false);
	}
});

it('preserves reported discovery status and missing names while validating their shape', () => {
	const report = {
		workspaceId: id,
		bundleRevision: 1,
		writtenState: 'projected',
		discoveryStatus: 'unchecked',
		expectedSkillNames: ['a', 'b'],
		discoveredSkillNames: ['a'],
		missingSkillNames: [],
		observedAtMs: 1,
		errorCode: null,
	};
	const accepts = (change: object): boolean =>
		acceptsProfiles([{ ...profile, extensionDiscoveries: [{ ...report, ...change }] }]);
	for (const discoveryStatus of ['unchecked', 'matched', 'partial', 'failed'])
		expect(accepts({ discoveryStatus })).toBe(true);
	for (const patch of [
		{ workspaceId: 'invalid' },
		{ bundleRevision: 0 },
		{ writtenState: 'other' },
		{ discoveryStatus: 'other' },
		{ missingSkillNames: [1] },
		{ observedAtMs: -1 },
		{ unknown: true },
	])
		expect(accepts(patch)).toBe(false);
});

it('accepts independent quota rounding and bounds both reported quantities', () => {
	const quota = {
		kind: 'weekly',
		windowMinutes: 10080,
		remainingBps: 9950,
		remainingPercent: 100,
		resetsAtMs: null,
		timeUntilResetMs: null,
	};
	const accepts = (change: object): boolean =>
		acceptsProfiles([{ ...profile, windows: [{ ...quota, ...change }] }]);
	expect(accepts({})).toBe(true);
	for (const change of [
		{ remainingBps: -1 },
		{ remainingBps: 10001 },
		{ remainingPercent: -1 },
		{ remainingPercent: 101 },
		{ windowMinutes: 0 },
	])
		expect(accepts(change)).toBe(false);
});

const pageWithSigningKey = (mlDsa65PublicKeyB64: string, enrollmentId = id): unknown => ({
	...page,
	snapshots: [
		{
			...page.snapshots[0],
			handoffKey: { enrollmentId, kid: fields.kid, mlDsa65PublicKeyB64 },
		},
	],
});

it('rejects a well-formed signing key for a different enrollment', () => {
	const schema = calls.listMachineHarnessSnapshots.answer;
	const publicKey = encoded(1952);
	expect(schema.safeParse(pageWithSigningKey(publicKey, id)).success).toBe(true);
	expect(schema.safeParse(pageWithSigningKey(publicKey, otherId)).success).toBe(false);
});

it('requires a 1952-byte ML-DSA public key with canonical padding bits', (): void => {
	const publicKey = encoded(1952);
	const padded = publicKey.slice(0, -2) + 'F=';
	expect(padded).not.toBe(publicKey);
	expect(atob(padded)).toBe(atob(publicKey));
	const schema = calls.listMachineHarnessSnapshots.answer;
	expect(schema.parse(pageWithSigningKey(publicKey))).toEqual(pageWithSigningKey(publicKey));
	for (const invalid of [padded, encoded(1951), encoded(1953)])
		expect(schema.safeParse(pageWithSigningKey(invalid)).success).toBe(false);
});

it('requires a nullable string address and preserves invalid text for the page to explain', (): void => {
	const reply = examples.machineOnboarding[0][1];
	const schema = calls.machineOnboarding.answer;
	const { authorizationUri: setupUri, ...withoutAddress } = reply.challenge;
	expect(setupUri).toBeNull();
	expect(schema.safeParse({ ...reply, challenge: withoutAddress }).success).toBe(false);
	for (const authorizationUri of [
		null,
		'http://example.test',
		'https://Sign-In.example:443/authorize?state=%2f',
	]) {
		const answer = {
			...reply,
			challenge: { ...withoutAddress, method: 'browserCodePaste', authorizationUri },
		};
		expect(schema.parse(answer)).toEqual(answer);
	}
	expect(
		schema.safeParse({ ...reply, challenge: { ...withoutAddress, authorizationUri: 42 } }).success,
	).toBe(false);
});

it('checks every signed address and method pairing before display', (): void => {
	const query = 'https://Sign-In.example:443/authorize?state=%2f&code_challenge=abc';
	const prefix = 'https://example.test/';
	for (const authorizationUri of [query, prefix.padEnd(4096, 'a')]) {
		expect(isValidHandoffAuthorizationUri('browserCodePaste', authorizationUri)).toBe(true);
	}
	for (const authorizationUri of [
		null,
		'',
		'http://example.test',
		'HTTPS://example.test',
		'https://?query',
		'https://user@example.test',
		'https://:password@example.test',
		'https://example.test/#fragment',
		'https://example.test/#',
		'https://example.test/a b',
		'https://example.test/a\tb',
		'https://example.test/a\nb',
		'https://example.test/é',
		prefix.padEnd(4097, 'a'),
	]) {
		expect(isValidHandoffAuthorizationUri('browserCodePaste', authorizationUri)).toBe(false);
	}
	for (const method of ['setupToken', 'nativeApiKey', 'deviceCode'] as const) {
		expect(isValidHandoffAuthorizationUri(method, query)).toBe(false);
		expect(isValidHandoffAuthorizationUri(method, null)).toBe(method !== 'deviceCode');
	}
});

it.each([
	['mlDsa65SignatureB64', 3309],
	['ephemeralMlKem768EkB64', 1184],
] as const)('checks the exact decoded size of %s', (field, size): void => {
	const reply = examples.machineOnboarding[0][1];
	const schema = calls.machineOnboarding.answer;
	expect(schema.parse(reply)).toEqual(reply);
	for (const length of [size - 1, size + 1]) {
		expect(
			schema.safeParse({ ...reply, challenge: { ...reply.challenge, [field]: encoded(length) } })
				.success,
		).toBe(false);
	}
});

it.each([
	['kemCiphertextB64', 1088, 1088],
	['nonceB64', 12, 12],
	['aeadCiphertextB64', 17, 65552],
] as const)('enforces decoded envelope bounds for %s', (field, min, max): void => {
	const submit = examples.machineOnboarding[3][0];
	const accepts = (size: number): boolean =>
		calls.machineOnboarding.body.safeParse({
			...submit,
			envelope: { ...submit.envelope, [field]: encoded(size) },
		}).success;
	expect(accepts(min)).toBe(true);
	expect(accepts(max)).toBe(true);
	expect(accepts(min - 1)).toBe(false);
	expect(accepts(max + 1)).toBe(false);
});
