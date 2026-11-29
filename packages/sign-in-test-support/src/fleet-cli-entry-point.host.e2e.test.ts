import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { oauthAccessToken } from '@agent-collaboration/sign-in-core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { useCentralProcessTeardown } from '#sign-in-test-support/test-fixtures/b2e/central-control-process';
import { observeCentral } from '#sign-in-test-support/test-fixtures/b2e/central-observation';
import { jointSelected } from '#sign-in-test-support/test-fixtures/b2e/joint-selection';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	setupFleetCli,
	setupJointFleetCli,
	type FleetFixture,
} from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';

useControlledSignInClock();
useCentralProcessTeardown();
const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * The real source-checkout CLI entry (`scripts/verify-auth/owner-cli.ts`) plus built
 * dependencies, as a person runs it from the checkout; only the clock is preloaded. It is not
 * a built CLI artifact.
 */
async function runDeliveredCli(props: {
	readonly fixture: FleetFixture;
	readonly args: readonly string[];
}): Promise<{
	readonly exitCode: number;
	readonly stdout: readonly string[];
	readonly stderr: readonly string[];
}> {
	const { harness } = props.fixture;
	const targetFile = path.join(
		path.dirname(harness.target.tokenCachePath),
		'fleet-cli-target.json',
	);
	await writeFile(
		targetFile,
		JSON.stringify({ ...harness.target, organizationId: props.fixture.target.organizationId }),
		{ mode: 0o600 },
	);
	const child = spawn(
		process.execPath,
		[
			'--import',
			'./packages/sign-in-test-support/src/test-fixtures/controlled-native-cli-clock.ts',
			'scripts/verify-auth/owner-cli.ts',
			'--target',
			targetFile,
			...props.args,
		],
		{ cwd: repositoryRoot, stdio: ['ignore', 'pipe', 'pipe'] },
	);
	const ended = new Promise<number>((resolveEnd, rejectEnd) => {
		child.once('error', rejectEnd);
		child.once('exit', (code) => resolveEnd(code ?? 1));
	});
	const stdout: string[] = [];
	const stderr: string[] = [];
	const readOut = (async (): Promise<void> => {
		for await (const line of createInterface({ input: child.stdout })) {
			stdout.push(line);
			// The person opens the printed URL; the fixture's browser follows it with their cookie.
			if (line.startsWith('AUTHORIZATION_URL='))
				await props.fixture.io.browser(line.slice('AUTHORIZATION_URL='.length));
		}
	})();
	const readErr = (async (): Promise<void> => {
		for await (const line of createInterface({ input: child.stderr })) stderr.push(line);
	})();
	const [exitCode] = await Promise.all([ended, readOut, readErr]);
	return { exitCode, stdout, stderr };
}

const workspaceSchema = z.strictObject({
	workspaceId: z.string(),
	name: z.string(),
	description: z.string(),
	state: z.string(),
});
const recordsPageSchema = z.strictObject({
	result: z.literal('records'),
	records: z.array(z.looseObject({ id: z.string(), kind: z.string() })),
	next: z.string().nullable(),
});
/** The JSON line a command printed last: central's person-link answer. */
function printedAnswer(cli: { readonly stdout: readonly string[] }): unknown {
	return JSON.parse(cli.stdout.at(-1) ?? 'null');
}

describe.runIf(jointSelected)('fleet CLI source-checkout entry against real central (B2e)', () => {
	it('--no-browser --memory-only create, lookup and records each sign in from the printed URL, reach central over the person link with their flags, and print no credential', async () => {
		// Arrange
		const fixture = await setupJointFleetCli();
		const { joint } = fixture;
		const organizationId = fixture.target.organizationId;
		try {
			const operationId = fixture.io.nextId();
			const run = async (args: readonly string[]): ReturnType<typeof runDeliveredCli> =>
				runDeliveredCli({ fixture, args: ['--no-browser', '--memory-only', ...args] });
			// Act
			const created = await run([
				'fleet-create-workspace',
				'--operation-id',
				operationId,
				'--name',
				'research',
				'--description',
				'notes',
			]);
			const lookedUp = await run(['fleet-workspace-lookup', '--workspace-id', operationId]);
			const firstPage = await run(['fleet-change-records']);
			const firstRecords = recordsPageSchema.parse(printedAnswer(firstPage)).records;
			const afterId = firstRecords[0]?.id ?? '';
			const afterFirst = await run(['fleet-change-records', '--after', afterId, '--limit', '1']);
			// Assert: every command exited 0 after signing in from its own printed URL.
			const runs = [created, lookedUp, firstPage, afterFirst];
			expect(runs.map((cli) => cli.exitCode)).toEqual([0, 0, 0, 0]);
			for (const cli of runs) {
				expect(cli.stdout.filter((line) => line.startsWith('AUTHORIZATION_URL='))).toHaveLength(1);
				expect(cli.stderr).toContain(
					'Holding the fleet key and refresh credential in memory for this command only; the next command signs in again.',
				);
			}
			// Each command printed central's answer to the call its flags name.
			const workspace = workspaceSchema.parse({
				workspaceId: operationId,
				name: 'research',
				description: 'notes',
				state: 'active',
			});
			expect(printedAnswer(created)).toEqual({ result: 'created', workspace });
			expect(printedAnswer(lookedUp)).toEqual({ result: 'found', workspace });
			expect(firstRecords).toContainEqual(
				expect.objectContaining({
					kind: 'workspaceCreated',
					requestId: operationId,
					targetId: operationId,
				}),
			);
			// --after and --limit reached central: one record, the one after the named record.
			expect(printedAnswer(afterFirst)).toEqual({
				result: 'records',
				records: firstRecords.slice(1, 2),
				next: firstRecords.length > 2 ? (firstRecords[1]?.id ?? null) : null,
			});
			// Central holds the workspace the create named, once.
			const observed = await observeCentral(joint, organizationId);
			expect(observed.workspaces).toEqual([{ workspaceId: operationId, name: 'research' }]);
			// No token or proof (each a compact JWS) is printed by any command.
			const output = runs.flatMap((cli) => [...cli.stdout, ...cli.stderr]).join('\n');
			expect(output).not.toMatch(/eyJ[A-Za-z0-9_-]+\.eyJ/u);
		} finally {
			await joint.close();
		}
	});
});

it('fleet CLI source-checkout entry: --device exits non-zero with the named message and nothing is sent', async () => {
	const fixture = await setupFleetCli();
	const { harness } = fixture;
	try {
		const tokensBefore = await harness.database.select().from(oauthAccessToken);
		const run = await runDeliveredCli({
			fixture,
			args: ['--device', '--memory-only', 'fleet-login'],
		});
		expect(run.exitCode).toBe(1);
		expect(run.stderr).toEqual([
			"Device sign-in isn't available yet; use --no-browser to sign in from another machine's browser.",
		]);
		expect(run.stdout).toEqual([]);
		// Nothing was sent: the issuer issued no access token.
		expect(await harness.database.select().from(oauthAccessToken)).toEqual(tokensBefore);
	} finally {
		await harness.close();
	}
});
