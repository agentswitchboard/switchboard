import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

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
		expect(loadAndValidateFlakeQuarantine('scripts/flake-quarantine.json', nowMs).version).toBe(1);
	});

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
