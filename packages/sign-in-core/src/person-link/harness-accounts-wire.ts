import '#sign-in-core/person-link/zod-without-jit';
import { z } from 'zod';

// Checked values and tags follow central-link-protocol/person_link_rpc/harness_accounts.
const id = z.uuidv7().lowercase();
const count = z.uint32();
const limit = z.int().min(1).max(100);
const millis = z.int().nonnegative();
const text = z.string().refine((value: string): boolean => value.isWellFormed());
const label = text.refine(
	(value: string): boolean =>
		value.trim().length > 0 && Array.from(value).length <= 128 && !/\p{Cc}/u.test(value),
);
const harness = z.enum(['codex', 'claude', 'antigravity', 'grok', 'cursor']);
const method = z.enum(['deviceCode', 'browserCodePaste', 'setupToken', 'nativeApiKey']);
const algorithm = z.literal('ML-KEM-768+ML-DSA-65+HKDF-SHA512+AES-256-GCM-v2');
const kid = z.string().regex(/^mldsa65-sha512-[a-f0-9]{32}$/u);
const digest = z.string().regex(/^[a-f0-9]{128}$/u);
function base64(min: number, max: number = min): z.ZodString {
	return z.string().refine((value: string): boolean => {
		if (
			value.length > Math.ceil(max / 3) * 4 ||
			value.length % 4 !== 0 ||
			!/^[A-Za-z0-9+/]+={0,2}$/u.test(value)
		)
			return false;
		const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
		const bytes = (value.length / 4) * 3 - padding;
		return (
			bytes >= min &&
			bytes <= max &&
			(padding === 0 || (padding === 1 ? /[AEIMQUYcgkosw048]=$/u : /[AQgw]==$/u).test(value))
		);
	});
}
function kindOnly<Kind extends string>(
	kind: Kind,
): z.ZodObject<{ kind: z.ZodLiteral<Kind> }, z.core.$strict> {
	return z.strictObject({ kind: z.literal(kind) });
}
const accessRefusals = [
	kindOnly('notPermitted'),
	kindOnly('authorityLapsed'),
	z.strictObject({ kind: z.literal('secondFactorRequired'), withinSeconds: count.positive() }),
] as const;
const listMachineHarnessSnapshotsRefusal = z.strictObject({
	result: z.literal('refused'),
	reason: z.discriminatedUnion('kind', [
		...accessRefusals,
		kindOnly('machineNotFound'),
		kindOnly('invalidCursor'),
	]),
});
const machineOnboardingRefusal = z.strictObject({
	result: z.literal('refused'),
	reason: z.discriminatedUnion('kind', [
		...accessRefusals,
		kindOnly('notMachineOwner'),
		kindOnly('machineNotFound'),
		kindOnly('machineOffline'),
		kindOnly('machineCapabilityUnsupported'),
		kindOnly('ceremonyAlreadyActive'),
		kindOnly('ceremonyNotFound'),
		kindOnly('ceremonyExpired'),
		kindOnly('ceremonyNotReady'),
		kindOnly('invalidEnvelope'),
		kindOnly('unsupportedAlgorithm'),
		kindOnly('handoffKeyNotRegistered'),
	]),
});
const readWorkspaceHarnessUsageRefusal = z.strictObject({
	result: z.literal('refused'),
	reason: z.discriminatedUnion('kind', [
		...accessRefusals,
		kindOnly('workspaceNotFound'),
		kindOnly('workspaceArchived'),
		kindOnly('invalidCursor'),
	]),
});
const setMachineProfilePolicyRefusal = z.strictObject({
	result: z.literal('refused'),
	reason: z.discriminatedUnion('kind', [
		...accessRefusals,
		kindOnly('notMachineOwner'),
		kindOnly('machineNotFound'),
		kindOnly('machineOffline'),
		kindOnly('machineCapabilityUnsupported'),
		kindOnly('invalidWeeklyQuotaFloor'),
		kindOnly('cursorFloorUnsupported'),
		kindOnly('profileNotFound'),
	]),
});
const workspaceExtensionsRefusal = z.strictObject({
	result: z.literal('refused'),
	reason: z.discriminatedUnion('kind', [
		...accessRefusals,
		kindOnly('notWorkspaceManager'),
		kindOnly('notMachineOwner'),
		kindOnly('workspaceNotFound'),
		kindOnly('workspaceArchived'),
		kindOnly('machineNotAllowed'),
		kindOnly('machineOffline'),
		kindOnly('machineCapabilityUnsupported'),
		kindOnly('revisionConflict'),
		kindOnly('bundleNotFound'),
		kindOnly('invalidSkillBundle'),
		kindOnly('invalidCursor'),
	]),
});

const handoffKey = z.strictObject({ enrollmentId: id, kid, mlDsa65PublicKeyB64: base64(1952) });
const cursor = z.strictObject({ machineId: id, harness });
const authMethod = z.enum(['oauth', 'setupToken', 'apiKey']);
const extensionProjectionState = z.enum([
	'unprojected',
	'syncing',
	'projected',
	'drifted',
	'failed',
]);
const extensionDiscoveryStatus = z.enum(['unchecked', 'matched', 'partial', 'failed']);
const profileExtensionDiscovery = z
	.strictObject({
		workspaceId: id,
		bundleRevision: count.positive(),
		writtenState: extensionProjectionState,
		discoveryStatus: extensionDiscoveryStatus,
		expectedSkillNames: z.array(text),
		discoveredSkillNames: z.array(text),
		missingSkillNames: z.array(text),
		observedAtMs: millis.nullable(),
		errorCode: text.nullable(),
	})
	.refine((report) => {
		const missing = new Set(report.expectedSkillNames);
		for (const name of report.discoveredSkillNames) missing.delete(name);
		if (
			missing.size !== report.missingSkillNames.length ||
			!report.missingSkillNames.every((name) => missing.delete(name))
		)
			return false;
		const status = report.discoveryStatus;
		if (report.writtenState === 'failed') return status === 'failed';
		if (report.writtenState !== 'projected' || report.observedAtMs === null)
			return status === 'unchecked';
		if (report.errorCode !== null) return status === 'failed';
		if (report.missingSkillNames.length === 0) return status === 'matched';
		return status === (report.discoveredSkillNames.length === 0 ? 'failed' : 'partial');
	});
const creditsSummary = z.discriminatedUnion('kind', [
	kindOnly('none'),
	kindOnly('availableUnknownBalance'),
	z.strictObject({ kind: z.literal('limited'), balance: z.string().regex(/^\d+(?:\.\d+)?$/u) }),
	kindOnly('unlimited'),
]);
const quotaWindow = z
	.strictObject({
		kind: z.enum(['short', 'weekly', 'rolling']),
		windowMinutes: count.positive(),
		remainingBps: count.max(10000),
		remainingPercent: count.max(100),
		resetsAtMs: millis.nullable(),
		timeUntilResetMs: millis.nullable(),
	})
	.refine((window) => Math.floor(window.remainingBps / 100) === window.remainingPercent);
const ineligible = z.enum([
	'disabled',
	'draining',
	'retired',
	'principalMismatch',
	'signedOut',
	'reauthRequired',
	'authUnavailable',
	'quotaUnavailable',
	'ordinaryUsageDisallowed',
	'spendControlReached',
	'rateLimitReached',
	'bucketExhausted',
	'cooldownActive',
	'ownerMismatch',
	'belowWeeklyQuotaFloor',
	'creditsBlockedByPolicy',
	'harnessMismatch',
	'runtimeUnhealthy',
]);
const creditPolicy = z.enum(['allow', 'disallow']);
const weeklyQuotaFloorBps = count.max(1500).nullable();
const profile = z
	.strictObject({
		profileId: id,
		principalSlotId: id.nullable(),
		label,
		harness,
		ownerPersonId: id,
		authMethod,
		extensionDiscoveries: z.array(profileExtensionDiscovery),
		adminStatus: z.enum(['enabled', 'draining', 'disabled', 'retired']),
		healthState: z.enum(['unknown', 'healthy', 'degraded', 'blocked']),
		principalState: z.enum([
			'authenticated',
			'principalMismatch',
			'signedOut',
			'reauthRequired',
			'unavailable',
		]),
		runtimeState: z.enum(['stopped', 'starting', 'ready', 'unhealthy', 'stopping']),

		creditPolicy,
		creditsSummary,
		creditsBlockedByPolicy: z.boolean(),
		weeklyQuotaFloorBps,
		windows: z.array(quotaWindow),
		ineligibilityReason: ineligible.nullable(),
		load: z.strictObject({
			activeSessions: count,
			inFlightReservations: count,
			fiveMinLoadUnits: count,
			runRateBpsPerHour: count.nullable(),
			confidence: z.enum(['unknown', 'insufficient', 'low', 'normal', 'high', 'stale']),
		}),
	})
	.refine((row) => row.harness !== 'cursor' || !row.weeklyQuotaFloorBps);
const snapshot = z
	.strictObject({
		...cursor.shape,
		enrollmentId: id,
		routerRunId: id,
		snapshotRevision: z
			.string()
			.regex(/^[1-9]\d{0,19}$/u)
			.refine((value) => value.length < 20 || value <= '18446744073709551615'),
		observedAtMs: millis,
		handoffKey: handoffKey.nullable(),
		profiles: z.array(profile),
		exhaustion: z.strictObject({
			exhaustionEpisodeStateTag: z.enum([
				'available',
				'opening',
				'retryOpening',
				'exhausted',
				'closing',
			]),
			earliestResetAtMs: millis.nullable(),
			timeUntilEarliestResetMs: millis.nullable(),
			usableCount: count,
			blockedCount: count,
			blockedWithCreditsCount: count,
			reasons: z.array(z.strictObject({ profileId: id, reason: ineligible })),
		}),
	})
	.refine(
		(row) =>
			(!row.handoffKey || row.handoffKey.enrollmentId === row.enrollmentId) &&
			row.profiles.every(
				(entry) =>
					entry.harness === row.harness && entry.ownerPersonId === row.profiles[0]?.ownerPersonId,
			),
	);
const page = z.strictObject({
	result: z.literal('page'),
	snapshots: z.array(snapshot),
	next: cursor.nullable(),
});
const pagination = { operationId: id, after: cursor.nullable(), limit };

const signedFields = {
	ceremonyId: id,
	machineId: id,
	harness,
	kid,
	expiresAtMs: millis,
	mlDsa65SignatureB64: base64(3309),
};
const challenge = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('sealedMachineHandoff'),
		...signedFields,
		method,
		algorithm,
		ephemeralMlKem768EkB64: base64(1184),
	}),
	z.strictObject({
		kind: z.literal('signedDeviceCode'),
		...signedFields,
		verificationUri: z.url({ protocol: /^https$/u }),
		userCode: text.refine((value) => value.trim().length > 0 && !/\p{Cc}/u.test(value)),
	}),
	z.strictObject({ kind: z.literal('localCliInstruction'), commandHint: text.min(1) }),
]);
const envelope = z.strictObject({
	ceremonyId: id,
	algorithm,
	kemCiphertextB64: base64(1088),
	nonceB64: base64(12),
	aeadCiphertextB64: base64(17, 65552),
});
const onboarding = z.discriminatedUnion('operation', [
	z.strictObject({
		operation: z.literal('begin'),
		operationId: id,
		machineId: id,
		harness,
		method,
		profileLabel: label,
		targetProfileId: id.nullable(),
		expiresInSeconds: count.positive().nullable(),
	}),
	z
		.strictObject({
			operation: z.literal('submitEnvelope'),
			operationId: id,
			ceremonyId: id,
			envelope,
		})
		.refine((body) => body.ceremonyId === body.envelope.ceremonyId),
	z.strictObject({ operation: z.literal('cancel'), operationId: id, ceremonyId: id }),
	z.strictObject({ operation: z.literal('readStatus'), ceremonyId: id }),
]);
const status = z.strictObject({
	result: z.literal('status'),
	ceremonyId: id,
	state: z.enum([
		'pendingChallenge',
		'challengeReady',
		'envelopeRelayed',
		'completed',
		'cancelled',
		'expired',
		'failed',
		'macOffline',
		'unknownOutcome',
	]),
	expiresAtMs: millis,
	challenge: challenge.nullable(),
	lastErrorCode: text.nullable(),
});

const MAX_SKILL_BUNDLE_BYTES = 512 * 1024;
const MAX_WORKSPACE_SKILLS = 8192;
const MAX_WORKSPACE_SKILL_FILES = 21845;
const file = z.strictObject({
	path: z
		.string()
		.max(512)
		.refine((path) =>
			path
				.split('/')
				.every((part) => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/u.test(part) && !part.endsWith('.')),
		),
	content: text.refine((value) => !value.includes('\0')),
});
const skill = z
	.strictObject({
		name: z
			.string()
			.regex(/^[a-z0-9_-][a-z0-9_.-]{0,63}$/u)
			.refine((name) => !name.endsWith('.') && !name.includes('..')),
		relativeFiles: z.array(file),
	})
	.refine((entry) => {
		const paths = new Set<string>();
		const directories = new Map<string, string>();
		for (const { path } of entry.relativeFiles) {
			const key = path.toLowerCase();
			if (paths.has(key)) return false;
			paths.add(key);
			for (let end = path.indexOf('/'); end >= 0; end = path.indexOf('/', end + 1)) {
				const dir = path.slice(0, end);
				const lower = key.slice(0, end);
				const prior = directories.get(lower);
				if (prior !== undefined && prior !== dir) return false;
				directories.set(lower, dir);
			}
		}
		return (
			entry.relativeFiles.some((entryFile) => entryFile.path === 'SKILL.md') &&
			[...directories.keys()].every((dir) => !paths.has(dir))
		);
	});
const skills = z
	.array(skill)
	.max(MAX_WORKSPACE_SKILLS)
	.refine((entries) => {
		const encoder = new TextEncoder();
		let bytes = 4;
		let files = 0;
		const names = new Set<string>();
		for (const entry of entries) {
			if (names.has(entry.name)) return false;
			names.add(entry.name);
			files += entry.relativeFiles.length;
			if (files > MAX_WORKSPACE_SKILL_FILES) return false;
			// Skill names and paths are ASCII. File contents are counted in UTF-8.
			bytes += 8 + entry.name.length;
			for (const { path, content } of entry.relativeFiles) {
				bytes += 8 + path.length + encoder.encode(content).byteLength;
				if (bytes > MAX_SKILL_BUNDLE_BYTES) return false;
			}
		}
		return true;
	});
const bundle = z.strictObject({
	workspaceId: id,
	bundleRevision: count,
	digest,
	skills,
	updatedByPersonId: id,
	updatedAt: millis,
});
const projectionCursor = z.strictObject({ machineId: id, harness });
const projection = z.strictObject({
	...projectionCursor.shape,
	workspaceId: id,
	targetRevision: count,
	observedRevision: count.nullable(),
	observedDigest: digest.nullable(),
	state: extensionProjectionState,
	lastErrorCode: text.nullable(),
	updatedAt: millis,
});
const extensions = z.discriminatedUnion('operation', [
	z.strictObject({ operation: z.literal('readBundle'), workspaceId: id }),
	z.strictObject({
		operation: z.literal('upsertBundle'),
		operationId: id,
		workspaceId: id,
		expectedRevision: count.nullable(),
		skills,
	}),
	z.strictObject({
		operation: z.literal('listProjections'),
		workspaceId: id,
		machineId: id.nullable(),
		after: projectionCursor.nullable(),
		limit,
	}),
	z.strictObject({
		operation: z.literal('triggerSync'),
		operationId: id,
		workspaceId: id,
		machineId: id,
		harness: harness.nullable(),
	}),
]);

export const harnessAccountsCalls = {
	listMachineHarnessSnapshots: {
		body: z.strictObject({ ...pagination, machineId: id.nullable(), harness: harness.nullable() }),
		answer: z.discriminatedUnion('result', [page, listMachineHarnessSnapshotsRefusal]),
	},
	setMachineProfilePolicy: {
		body: z
			.strictObject({
				operationId: id,
				machineId: id,
				harness,
				profileId: id,
				creditPolicy: creditPolicy.nullable().optional(),
				weeklyQuotaFloorBps: weeklyQuotaFloorBps.optional(),
			})
			.refine(
				(patch) =>
					(patch.creditPolicy != null || patch.weeklyQuotaFloorBps !== undefined) &&
					(patch.harness !== 'cursor' || !patch.weeklyQuotaFloorBps),
			),
		answer: z.discriminatedUnion('result', [
			z.strictObject({ result: z.literal('applied'), profileId: id }),
			setMachineProfilePolicyRefusal,
		]),
	},
	machineOnboarding: {
		body: onboarding,
		answer: z.discriminatedUnion('result', [status, machineOnboardingRefusal]),
	},
	readWorkspaceHarnessUsage: {
		body: z.strictObject({ ...pagination, workspaceId: id }),
		answer: z.discriminatedUnion('result', [page, readWorkspaceHarnessUsageRefusal]),
	},
	workspaceExtensions: {
		body: extensions,
		answer: z.discriminatedUnion('result', [
			z.strictObject({ result: z.literal('bundle'), bundle }),
			z.strictObject({
				result: z.literal('projections'),
				projections: z.array(projection),
				next: projectionCursor.nullable(),
			}),
			z.strictObject({ result: z.literal('syncRequested') }),
			workspaceExtensionsRefusal,
		]),
	},
} as const;

export type MachineHarnessSnapshotWire = z.infer<typeof snapshot>;
export type MachineHandoffPublicKeyWire = z.infer<typeof handoffKey>;
export type MachineHarnessSnapshotCursor = z.infer<typeof cursor>;
export type MachineProfileStatusWire = z.infer<typeof profile>;
export type OnboardingChallengeWire = z.infer<typeof challenge>;
export type SealedHandoffEnvelopeWire = z.infer<typeof envelope>;
export type WorkspaceExtensionBundleWire = z.infer<typeof bundle>;
export type WorkspaceExtensionProjectionRecordWire = z.infer<typeof projection>;
export type WorkspaceExtensionProjectionCursor = z.infer<typeof projectionCursor>;
export type WorkspaceSkillEntryWire = z.infer<typeof skill>;
export type HarnessAccountKindWire = z.infer<typeof harness>;
export type OnboardingMethodWire = z.infer<typeof method>;
export type MachineOnboardingStatus = z.infer<typeof status>;
export type CreditUsagePolicyWire = z.infer<typeof creditPolicy>;
export type ListMachineHarnessSnapshotsRefusal = z.infer<
	typeof listMachineHarnessSnapshotsRefusal
>['reason'];
export type SetMachineProfilePolicyRefusal = z.infer<
	typeof setMachineProfilePolicyRefusal
>['reason'];
export type MachineOnboardingRefusal = z.infer<typeof machineOnboardingRefusal>['reason'];
export type ReadWorkspaceHarnessUsageRefusal = z.infer<
	typeof readWorkspaceHarnessUsageRefusal
>['reason'];
export type WorkspaceExtensionsRefusal = z.infer<typeof workspaceExtensionsRefusal>['reason'];

export type HarnessAuthMethodWire = z.infer<typeof authMethod>;
export type ExtensionDiscoveryStatusWire = z.infer<typeof extensionDiscoveryStatus>;
export type ExtensionProjectionStateWire = z.infer<typeof extensionProjectionState>;
export type ProfileExtensionDiscoveryWire = z.infer<typeof profileExtensionDiscovery>;
