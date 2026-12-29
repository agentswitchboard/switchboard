import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
	loadAndValidateFlakeQuarantine,
	main,
	validateFlakeQuarantine,
} from './validate-flake-quarantine.js';

const entryWithoutCause = {
	id: 'sample-test',
	suite: 'unit',
	testName: 'packages/switchboard-ui/src/tokens/layout-grid.unit.test.ts > reports completion',
	reason: 'Intermittent ordering failure',
	issueUrl: 'https://github.com/agentswitchboard/switchboard/issues/123',
	approvedByLead: 'Example Lead',
	addedAt: '2026-02-01T00:00:00Z',
	expiresAt: '2026-02-15T00:00:00.000Z',
};
const entry = { ...entryWithoutCause, cause: 'cause unknown, being looked at' };
const nowMs = Date.parse(entry.addedAt);
const registry = { version: 1, entries: [entry] };

describe('flake quarantine', (): void => {
	it('requires a cause even when the reason and tracking ticket are present', (): void => {
		expect((): unknown =>
			validateFlakeQuarantine({ version: 1, entries: [entryWithoutCause] }, nowMs),
		).toThrow('cause');
	});

	it.each(['  too short  ', ' ', 'x'.repeat(301)])(
		'rejects an invalid cause (%s)',
		(cause: string): void => {
			expect((): unknown =>
				validateFlakeQuarantine({ version: 1, entries: [{ ...entry, cause }] }, nowMs),
			).toThrow('cause');
		},
	);

	it.each([
		'packages/switchboard-ui/src/tokens/layout-grid.unit.test.ts > wraps narrow columns cleanly',
		'packages/switchboard-ui/src/layout/spinner.unit.test.ts > spinning icons in the unstoppable animation',
		'packages/switchboard-ui-demo/src/gallery.unit.test.ts > renders narrow cards',
		'packages/switchboard-genui/src/grid.unit.test.ts > wraps columns',
	])('allows non-safety layout tests such as %s', (testName: string): void => {
		const layout = { ...entry, testName, cause: '  Font metrics change during layout  ' };
		expect(validateFlakeQuarantine({ version: 1, entries: [layout] }, nowMs).entries).toEqual([
			{ ...layout, cause: 'Font metrics change during layout' },
		]);
	});

	it.each([
		'packages/sign-in-core/src/render.unit.test.ts',
		'packages/oauth-broker/src/render.unit.test.ts',
		'packages/tool-vault-core/src/render.unit.test.ts',
		'packages/tool-access/src/render.unit.test.ts',
		'packages/tool-engine/src/render.unit.test.ts',
		'packages/sign-in-host-cloudflare/src/render.unit.test.ts',
		'packages/sign-in-host-node/src/render.unit.test.ts',
		'packages/sign-in-owner-cli/src/render.unit.test.ts',
		'packages/sign-in-platform-web/src/render.unit.test.ts',
		'packages/oauth-approval-ui/src/render.unit.test.ts',
		'packages/switchboard-auth-ui/src/render.unit.test.ts',
		'packages/tool-access-ui/src/render.unit.test.ts',
		'packages/tool-host-cloudflare/src/render.unit.test.ts',
		'packages/tool-host-core/src/render.unit.test.ts',
		'packages/tool-host-node/src/render.unit.test.ts',
		'packages/state-machine-core/src/render.unit.test.ts',
		'packages/app-host-cloudflare/src/render.unit.test.ts',
		'packages/composer-proxy/src/render.unit.test.ts',
		'packages/future-security-pkg/src/render.unit.test.ts',
		'packages/future-widget/src/render.unit.test.ts',
		'packages/switchboard-ui-extra/src/render.unit.test.ts',
		'reports completion',
		'packages/switchboard-ui/../sign-in-core/src/a.unit.test.ts',
		'packages/switchboard-ui/src/../grid.unit.test.ts',
		'packages/switchboard-ui/src\\grid.unit.test.ts',
		'packages/switchboard-ui/src/packages/composer-proxy/src/grid.unit.test.ts',
		'packages/switchboard-genui/src/grid.unit.test.ts > packages/switchboard-ui/src/grid.unit.test.ts',
	])('requires a single allowed UI package path for %s', (testName: string): void => {
		expect((): unknown =>
			validateFlakeQuarantine({ version: 1, entries: [{ ...entry, testName }] }, nowMs),
		).toThrow('requires a single allowed UI package path');
	});

	it.each([
		'queue::lost_message',
		'lost messages',
		'message.loss',
		'MESSAGE-Delivery',
		'message::settlement',
		'outbox',
		'mail',
		'receipt',
		'durable',
		'run::INTERRUPT',
		'agent_stop',
		'cancel',
		'abort',
		'revoke',
		'revocation',
		'approval',
		'Approvals.unit.test.ts',
		'auth',
		'authorize',
		'authorization',
		'signin',
		'sign-in',
		'people-passkey',
		'webauthn',
		'dpop',
		'keychain',
		'secret',
		'custody',
		'mldsa',
		'ML_DSA',
		'pq2',
		'tls',
		'pin',
		'refusal',
		'security',
		'permission',
		'boundary',
		'management-boundaries',
		'step up',
		'stepup',
		'migration',
		'store/migrations',
		'upgrade',
		'store upgrades',
		'rollback',
		'schema',
		'corrupt',
		'recovery',
		'reopen',
		'persist',
		'authentication',
		'authenticated',
		'authenticate',
		'authenticating',
		'authorized',
		'authorizing',
		'cancels',
		'canceled',
		'cancelled',
		'canceling',
		'cancelling',
		'cancellation',
		'stops',
		'stopped',
		'stopping',
		'interrupts',
		'interrupted',
		'interrupting',
		'interruption',
		'aborts',
		'aborted',
		'aborting',
		'revokes',
		'revoked',
		'revoking',
		'receipts',
		'approve',
		'approves',
		'approved',
		'approving',
		'permissions',
		'persists',
		'persisted',
		'persisting',
		'persistence',
		'secrets',
		'refusals',
		'message-deliveries',
		'outboxes',
		'durability',
		'migrate',
		'migrated',
		'migrating',
		'upgraded',
		'upgrading',
		'rollbacks',
		'schemas',
		'corrupted',
		'corruption',
		'recover',
		'recovered',
		'recovering',
		'reopens',
		'reopened',
		'reopening',
		'passkeys',
		'mlkem',
		'ml-kem',
		'mtls',
		'pins',
		'pinned',
		'pinning',
		'Message_Deliveries',
		'run::INTERRUPTED',
	])('forbids quarantine of %s inside an allowed UI package', (term: string): void => {
		const testName = `packages/switchboard-ui/src/grid.unit.test.ts > ${term}`;
		expect((): unknown =>
			validateFlakeQuarantine({ version: 1, entries: [{ ...entry, testName }] }, nowMs),
		).toThrow('cannot quarantine core safety or invariant tests');
	});

	it('loads the checked-in registry', (): void => {
		const file = 'scripts/flake-quarantine.json';
		const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
		const { entries } = z
			.object({ entries: z.array(z.object({ addedAt: z.string() })) })
			.parse(raw);
		const starts = entries.map(({ addedAt }: { addedAt: string }): number => Date.parse(addedAt));
		const registryNowMs = starts.length === 0 ? nowMs : Math.max(...starts);
		expect(loadAndValidateFlakeQuarantine(file, registryNowMs).version).toBe(1);
	});

	it('accepts the instant addedAt but rejects one millisecond earlier', (): void => {
		expect(validateFlakeQuarantine(registry, nowMs)).toEqual(registry);
		expect((): unknown => validateFlakeQuarantine(registry, nowMs - 1)).toThrow(
			'sample-test: addedAt is in the future',
		);
	});

	it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
		'rejects a non-finite validation clock (%s) even without entries',
		(clock: number): void => {
			expect((): unknown => validateFlakeQuarantine({ version: 1, entries: [] }, clock)).toThrow(
				'Invalid validation clock: nowMs must be finite',
			);
		},
	);

	it('accepts exactly 14 days through the last millisecond and rejects the next', (): void => {
		const expiry = Date.parse(entry.expiresAt);
		expect(validateFlakeQuarantine(registry, expiry)).toEqual(registry);
		expect((): unknown => validateFlakeQuarantine(registry, expiry + 1)).toThrow('expired');
	});

	it('accepts a shorter Linear quarantine and the same test name in a different suite', (): void => {
		const second = {
			...entry,
			id: 'second',
			suite: 'browser',
			issueUrl: 'https://linear.app/example-team/issue/CI-42',
			expiresAt: '2026-02-02T00:00:00Z',
		};
		expect(
			validateFlakeQuarantine({ version: 1, entries: [entry, second] }, nowMs).entries,
		).toEqual([entry, second]);
	});

	it.each([
		['2026-02-15T00:00:00.001Z', 'exceeds 14 days'],
		[entry.addedAt, 'expiresAt must follow'],
		['2026-01-31T23:59:59.999Z', 'expiresAt must follow'],
	])('rejects expiration %s', (expiresAt: string, diagnostic: string): void => {
		expect((): unknown =>
			validateFlakeQuarantine({ version: 1, entries: [{ ...entry, expiresAt }] }, nowMs),
		).toThrow(diagnostic);
	});

	it.each([
		{ addedAt: '2026-02-30T00:00:00Z' },
		{ expiresAt: '2026-02-30T00:00:00Z' },
		{ expiresAt: '2026-02-02T00:00:00+00:00' },
		{ addedAt: '2026-02-01T00:00:00.1Z' },
		{ issueUrl: 'https://github.com/other/switchboard/issues/123' },
		{ issueUrl: entry.issueUrl + '?extra' },
		{ id: 'bad id' },
		{ suite: 'other' },
		{ testName: '  ' },
		{ testName: 'name\n' },
		{ testName: 'a\u0000b' },
		{ testName: 'x'.repeat(257) },
		{ reason: 'too short' },
		{ approvedByLead: '  ' },
		{ extra: true },
	])('rejects invalid entry fields %o', (fields: Record<string, unknown>): void => {
		expect((): unknown =>
			validateFlakeQuarantine({ version: 1, entries: [{ ...entry, ...fields }] }, nowMs),
		).toThrow(/valid UTC|Invalid|Too small|Too big|Unrecognized/u);
	});

	it('rejects extra root keys and unsupported versions', (): void => {
		expect((): unknown => validateFlakeQuarantine({ ...registry, extra: true }, nowMs)).toThrow(
			'Unrecognized',
		);
		expect((): unknown => validateFlakeQuarantine({ ...registry, version: 2 }, nowMs)).toThrow(
			'version',
		);
	});

	it('checks each uniqueness rule independently after trimming', (): void => {
		const sameId = { ...entry, id: ' sample-test ', testName: `${entry.testName} again` };
		const sameTest = { ...entry, id: 'another-id', testName: ` ${entry.testName} ` };
		expect((): unknown =>
			validateFlakeQuarantine({ version: 1, entries: [entry, sameId] }, nowMs),
		).toThrow('Duplicate quarantine id');
		expect((): unknown =>
			validateFlakeQuarantine({ version: 1, entries: [entry, sameTest] }, nowMs),
		).toThrow('Duplicate quarantined test');
	});

	it('reads --file and distinguishes valid, expired, malformed and usage errors', (): void => {
		const directory = mkdtempSync(join(tmpdir(), 'flake-quarantine-'));
		const file = join(directory, 'registry.json');
		try {
			writeFileSync(file, JSON.stringify(registry));
			expect(main(['--file', file], nowMs)).toBe(0);
			expect(main(['--file', file], Date.parse(entry.expiresAt) + 1)).toBe(1);
			writeFileSync(file, '{');
			expect((): unknown => loadAndValidateFlakeQuarantine(file, nowMs)).toThrow(SyntaxError);
			expect(main(['--file', file], nowMs)).toBe(1);
			expect(main(['--file'], nowMs)).toBe(2);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
});
