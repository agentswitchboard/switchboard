import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	organization,
	organizationAuthorizationRevisions,
	personOrganizationAuthorizationRevisions,
	organizationIdSchema,
} from '@agent-collaboration/sign-in-core';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { openNodeSignInDatabase } from '#sign-in-host-node/sign-in-database';
import { signInRunnerExecutable } from '#sign-in-host-node/test-fixtures/sign-in-pair-process';
import {
	fixtureSecrets,
	signInRunnerSettings,
} from '#sign-in-host-node/test-fixtures/sign-in-runner-settings';

const first = '01900000-0000-7000-8000-000000000001';
const second = '01900000-0000-7000-8000-000000000002';
const third = '01900000-0000-7000-8000-000000000003';
const stamp = { digest: 'a'.repeat(64), signingKeyId: 'held', expiresAt: 2_500_000_000 };
const digest = (id: string): string => `POST /internal/organization-statement-digest ${id}`;
const setup = (id: string): string => `POST /internal/organization-provisioning ${id}`;
const peerRequest = z.strictObject({
	organizationId: organizationIdSchema,
	operation: z.string().optional(),
	organizationStatement: z.string().optional(),
});

interface OperatorExit {
	readonly code: unknown;
	readonly stdout: string;
	readonly stderr: string;
}

function executeOperator(command: string, config: string): Promise<OperatorExit> {
	return new Promise<OperatorExit>((resolve) => {
		execFile(
			process.execPath,
			[fileURLToPath(signInRunnerExecutable), command, '--config', config],
			{ timeout: 10000, killSignal: 'SIGKILL' },
			(error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }),
		);
	});
}

async function runOperator(command: string, config: string, expectedCode = 0): Promise<unknown> {
	const result = await executeOperator(command, config);
	expect(result.code).toBe(expectedCode);
	expect(result.stderr).toBe('');
	expect(result.stdout.includes(fixtureSecrets.secret)).toBe(false);
	return JSON.parse(result.stdout);
}

it.each(['verify-organization-roster-completeness', 'backfill-organization-roster'])(
	'%s refuses a missing database without creating sign-in.sqlite',
	async (command) => {
		const root = await mkdtemp(join(tmpdir(), 'r-'));
		try {
			const settings = signInRunnerSettings({ root });
			const config = join(root, 'sign-in.jsonc');
			const secretsFile = join(root, 'secrets.json');
			await mkdir(settings.stateDirectory, { mode: 0o700 });
			await writeFile(config, JSON.stringify({ ...settings, secretsFile }));
			await writeFile(secretsFile, JSON.stringify(fixtureSecrets), { mode: 0o600 });

			const result = await executeOperator(command, config);

			expect(result.code).toBe(1);
			expect(result.stdout).toBe('');
			expect(JSON.parse(result.stderr)).toEqual({ error: 'database-error', paths: [] });
			expect(await readdir(settings.stateDirectory)).not.toContain('sign-in.sqlite');
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	},
);

it('runs both one-shot commands over the private socket and persists recovery before reporting completeness', async () => {
	const root = await mkdtemp(join(tmpdir(), 'r-'));
	const settings = signInRunnerSettings({ root });
	const config = join(root, 'sign-in.jsonc');
	const secretsFile = join(root, 'secrets.json');
	const opened = await openNodeSignInDatabase(settings);
	if (opened.kind !== 'available') throw new Error('Database unavailable');
	const db = opened.database.openDatabase();
	const calls: string[] = [];
	const acks: number[] = [];
	let recovered = false;
	let missing = true;
	const peer = createServer((request, response) => {
		let data = '';
		request.setEncoding('utf8');
		request.on('data', (chunk: string) => {
			data += chunk;
		});
		request.on('end', () => {
			const input = peerRequest.parse(JSON.parse(data));
			const { organizationId } = input;
			calls.push(`${request.method} ${request.url} ${organizationId}`);
			if (request.url === '/internal/organization-statement-digest') {
				if (organizationId === second && !recovered) response.writeHead(404).end();
				else response.end(JSON.stringify(stamp));
			} else if (
				request.url === '/internal/organization-provisioning' &&
				input.organizationStatement
			) {
				if (organizationId === second) {
					const orgRows = db.select().from(organizationAuthorizationRevisions).all();
					const personRows = db.select().from(personOrganizationAuthorizationRevisions).all();
					if (!Array.isArray(orgRows) || !Array.isArray(personRows))
						throw new Error('Expected synchronous SQLite reads');
					acks.push(...[...orgRows, ...personRows].map((row) => row.acknowledgedRevision));
					recovered = true;
				}
				response.end(JSON.stringify({ result: 'provisioned' }));
			} else if (
				request.url === '/internal/organization-roster' &&
				input.operation === 'organizationExists' &&
				request.headers['x-central-entry'] === 'private-mcp-portal'
			) {
				response.end(
					JSON.stringify({
						result: 'organizationExists',
						organizationId,
						exists: !missing || organizationId !== third,
					}),
				);
			} else response.writeHead(400).end();
		});
	});
	try {
		await writeFile(config, JSON.stringify({ ...settings, secretsFile }));
		await writeFile(secretsFile, JSON.stringify(fixtureSecrets), { mode: 0o600 });
		await db.insert(organization).values(
			[third, second, first].map((id) => ({
				id,
				name: id,
				slug: id,
				createdAt: new Date(1),
				fleetState: id === third ? 'settingUp' : 'ready',
				fleetStampDigest: id === third ? null : 'b'.repeat(64),
				fleetStampExpiresAt: id === third ? null : stamp.expiresAt,
				fleetStampSigningKeyId: id === third ? null : 'original',
			})),
		);
		const revision = {
			revision: 3,
			acknowledgedRevision: 3,
			state: 'active',
			nextAttemptAt: 0,
			createdAt: 1,
			updatedAt: 1,
		} as const;
		await db
			.insert(organizationAuthorizationRevisions)
			.values({ ...revision, id: second, permissionPolicyDigest: 'a'.repeat(64) });
		await db
			.insert(personOrganizationAuthorizationRevisions)
			.values({ ...revision, id: first, organizationId: second, personId: third });
		await new Promise<void>((resolve, reject) => {
			peer.once('error', reject);
			peer.listen(settings.centralSocketPath, resolve);
		});
		expect(await runOperator('backfill-organization-roster', config)).toEqual({
			replayed: 1,
			recoveredForgotten: 1,
			provisionedFromSettingUp: 1,
			renewed: 0,
			failed: [],
		});
		expect(calls).toEqual([
			digest(first),
			setup(first),
			digest(second),
			digest(second),
			setup(second),
			digest(second),
			setup(third),
			digest(third),
		]);
		expect(acks).toEqual([0, 0]);
		expect(
			await db
				.select({ fleetState: organization.fleetState, digest: organization.fleetStampDigest })
				.from(organization)
				.orderBy(organization.id),
		).toEqual([
			{ fleetState: 'ready', digest: 'b'.repeat(64) },
			{ fleetState: 'ready', digest: stamp.digest },
			{ fleetState: 'ready', digest: stamp.digest },
		]);
		calls.length = 0;
		const clean = {
			totalChecked: 3,
			centralStampedCount: 3,
			verifiedInRoster: 3,
			digestErrors: [],
			rosterErrors: [],
			missingFromRoster: [],
		};
		expect(await runOperator('verify-organization-roster-completeness', config, 1)).toEqual({
			...clean,
			verifiedInRoster: 2,
			missingFromRoster: [third],
		});
		missing = false;
		expect(await runOperator('verify-organization-roster-completeness', config)).toEqual(clean);
		const audit = [first, second, third].flatMap((id) => [
			digest(id),
			`POST /internal/organization-roster ${id}`,
		]);
		expect(calls).toEqual([...audit, ...audit]);
	} finally {
		peer.closeAllConnections();
		await new Promise<void>((resolve) => peer.close(() => resolve()));
		opened.database.close();
		await rm(root, { recursive: true, force: true });
	}
});
