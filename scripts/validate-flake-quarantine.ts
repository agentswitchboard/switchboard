import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

export const MAX_QUARANTINE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

const allowedQuarantinePathPrefixes = [
	'packages/switchboard-ui/src/tokens/',
	'packages/switchboard-ui/src/topology/',
] as const;

function hasAllowedQuarantinePath(testName: string): boolean {
	const prefix = allowedQuarantinePathPrefixes.find((path: string): boolean =>
		testName.startsWith(path),
	);
	if (!prefix || testName.includes('..') || testName.includes('\\')) return false;
	const remainder = testName.slice(prefix.length);
	return remainder.length > 0 && !/\bpackages\//iu.test(remainder);
}

const protectedTestTerms = [
	'sign-in-core',
	'oauth-broker',
	'tool-vault-core',
	'tool-access',
	'tool-engine',
	'lost-message',
	'lost-messages',
	'message-loss',
	'message-delivery',
	'message-deliveries',
	'message-settlement',
	'outbox',
	'outboxes',
	'mail',
	'receipt',
	'receipts',
	'durable',
	'durability',
	'interrupt',
	'interrupts',
	'interrupted',
	'interrupting',
	'interruption',
	'stop',
	'stops',
	'stopped',
	'stopping',
	'cancel',
	'cancels',
	'canceled',
	'cancelled',
	'canceling',
	'cancelling',
	'cancellation',
	'abort',
	'aborts',
	'aborted',
	'aborting',
	'revoke',
	'revokes',
	'revoked',
	'revoking',
	'revocation',
	'approval',
	'approvals',
	'approve',
	'approves',
	'approved',
	'approving',
	'auth',
	'authentication',
	'authenticated',
	'authenticate',
	'authenticates',
	'authenticating',
	'authorize',
	'authorizes',
	'authorized',
	'authorizing',
	'authorization',
	'signin',
	'sign-in',
	'passkey',
	'passkeys',
	'webauthn',
	'dpop',
	'keychain',
	'secret',
	'secrets',
	'custody',
	'crypto',
	'cryptographic',
	'webcrypto',
	'mldsa',
	'ml-dsa',
	'mlkem',
	'ml-kem',
	'pq2',
	'tls',
	'mtls',
	'pin',
	'pins',
	'pinned',
	'pinning',
	'refusal',
	'refusals',
	'reject',
	'rejects',
	'rejected',
	'security',
	'permission',
	'permissions',
	'boundary',
	'boundaries',
	'step-up',
	'stepup',
	'migration',
	'migrations',
	'migrate',
	'migrates',
	'migrated',
	'migrating',
	'upgrade',
	'upgrades',
	'upgraded',
	'upgrading',
	'rollback',
	'rollbacks',
	'schema',
	'schemas',
	'corrupt',
	'corrupted',
	'corruption',
	'recovery',
	'recover',
	'recovers',
	'recovered',
	'recovering',
	'reopen',
	'reopens',
	'reopened',
	'reopening',
	'persist',
	'persists',
	'persisted',
	'persisting',
	'persistence',
];

function isProtectedTest(testName: string): boolean {
	const splitCamel = testName
		.replace(/([a-z0-9])([A-Z])/gu, '$1-$2')
		.replace(/([A-Z]+)([A-Z][a-z])/gu, '$1-$2');
	// Keep the original spelling for mixed-case terms such as WebAuthn, DPoP and mTLS.
	return (
		containsProtectedTerm(splitCamel) ||
		(splitCamel !== testName && containsProtectedTerm(testName))
	);
}

function containsProtectedTerm(testName: string): boolean {
	// Pad both ends so only complete segments match (e.g. "pin" never matches "spinning").
	const segments = testName.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-');
	const paddedName = `-${segments}-`;
	return protectedTestTerms.some((term: string): boolean => paddedName.includes(`-${term}-`));
}

const utcTimestamp = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u)
	.refine((value: string): boolean => {
		const milliseconds = Date.parse(value);
		const canonical = value.includes('.') ? value : value.replace(/Z$/u, '.000Z');
		return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === canonical;
	}, 'Expected a valid UTC calendar timestamp');

const quarantineEntrySchema = z
	.object({
		id: z
			.string()
			.trim()
			.regex(/^[a-z0-9][a-z0-9._-]{2,63}$/u),
		suite: z.enum(['unit', 'integration', 'browser', 'e2e-host']),
		testName: z
			.string()
			.regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u)
			.trim()
			.min(1)
			.max(256),
		reason: z.string().trim().min(10).max(300),
		cause: z.string().trim().min(10).max(300),
		issueUrl: z
			.string()
			.regex(
				/^https:\/\/(?:github\.com\/agentswitchboard\/switchboard\/issues\/\d+|linear\.app\/[a-z0-9-]+\/issue\/[A-Z][A-Z0-9]*-\d+)$/u,
			),
		approvedByLead: z.string().trim().min(3).max(120),
		addedAt: utcTimestamp,
		expiresAt: utcTimestamp,
	})
	.strict();

const quarantineSchema = z
	.object({
		version: z.literal(1),
		entries: z.array(quarantineEntrySchema),
	})
	.strict();

type FlakeQuarantine = z.infer<typeof quarantineSchema>;

export function validateFlakeQuarantine(raw: unknown, nowMs: number): FlakeQuarantine {
	if (!Number.isFinite(nowMs)) throw new Error('Invalid validation clock: nowMs must be finite');
	const quarantine = quarantineSchema.parse(raw);
	const ids = new Set<string>();
	const tests = new Set<string>();
	for (const entry of quarantine.entries) {
		if (!hasAllowedQuarantinePath(entry.testName))
			throw new Error(`${entry.id}: quarantine requires a single allowed UI package path`);
		if (isProtectedTest(entry.testName))
			throw new Error(`${entry.id}: cannot quarantine core safety or invariant tests`);
		const addedAtMs = Date.parse(entry.addedAt);
		const expiresAtMs = Date.parse(entry.expiresAt);
		if (nowMs < addedAtMs) throw new Error(`${entry.id}: addedAt is in the future`);
		if (expiresAtMs <= addedAtMs) throw new Error(`${entry.id}: expiresAt must follow addedAt`);
		if (expiresAtMs - addedAtMs > MAX_QUARANTINE_TTL_MS)
			throw new Error(`${entry.id}: quarantine exceeds 14 days`);
		if (nowMs > expiresAtMs) throw new Error(`${entry.id}: quarantine expired`);
		if (ids.has(entry.id)) throw new Error(`Duplicate quarantine id: ${entry.id}`);
		ids.add(entry.id);
		const testKey = `${entry.suite}:${entry.testName}`;
		if (tests.has(testKey)) throw new Error(`Duplicate quarantined test: ${testKey}`);
		tests.add(testKey);
	}
	return quarantine;
}

export function loadAndValidateFlakeQuarantine(file: string, nowMs: number): FlakeQuarantine {
	const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
	return validateFlakeQuarantine(raw, nowMs);
}

export function main(argv: readonly string[], nowMs: number): 0 | 1 | 2 {
	let file = fileURLToPath(new URL('./flake-quarantine.json', import.meta.url));
	if (argv.length !== 0) {
		const [flag, path] = argv;
		if (argv.length !== 2 || flag !== '--file' || !path?.trim() || path.startsWith('--')) {
			process.stderr.write('Usage: node scripts/validate-flake-quarantine.ts [--file <path>]\n');
			return 2;
		}
		file = path;
	}
	try {
		const { entries } = loadAndValidateFlakeQuarantine(file, nowMs);
		process.stdout.write(`Flake quarantine valid. Entries: ${entries.length}\n`);
		return 0;
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		process.stderr.write(`Invalid flake quarantine: ${message}\n`);
		return 1;
	}
}

if (import.meta.main) {
	process.exitCode = main(process.argv.slice(2), Date.now());
}
