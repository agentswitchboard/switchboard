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

const entry = {
	id: 'sample-test',
	suite: 'unit',
	testName: 'reports completion',
	reason: 'Intermittent ordering failure',
	issueUrl: 'https://github.com/agentswitchboard/switchboard/issues/123',
	approvedByLead: 'Example Lead',
	addedAt: '2026-02-01T00:00:00Z',
	expiresAt: '2026-02-15T00:00:00.000Z',
};
const nowMs = Date.parse(entry.addedAt);
const registry = { version: 1, entries: [entry] };

describe('flake quarantine', (): void => {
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
		const sameId = { ...entry, id: ' sample-test ', testName: 'another test' };
		const sameTest = { ...entry, id: 'another-id', testName: ' reports completion ' };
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
