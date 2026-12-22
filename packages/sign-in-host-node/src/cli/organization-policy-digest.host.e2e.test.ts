import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	fleetPermissionPolicyDigest,
	organization,
	organizationAuthorizationRevisions as fence,
	organizationRevisionPushSchema,
} from '@agent-collaboration/sign-in-core';
import { expect, it } from 'vitest';

import { openNodeSignInDatabase } from '#sign-in-host-node/sign-in-database';
import { signInRunnerExecutable } from '#sign-in-host-node/test-fixtures/sign-in-pair-process';
import {
	fixtureSecrets,
	signInRunnerSettings,
} from '#sign-in-host-node/test-fixtures/sign-in-runner-settings';

const advance = 'advance-organization-policy-digest';
const verify = 'verify-organization-policy-digest-completeness';
const ready = '01900000-0000-7000-8000-000000000001';
const settingUp = '01900000-0000-7000-8000-000000000002';
const stopped = '01900000-0000-7000-8000-000000000003';
const deleted = '01900000-0000-7000-8000-000000000004';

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

it.each([verify, advance])(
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

it.each([false, true])(
	'advances once over the private socket and audits persisted ACKs (initial 503: %s)',
	async (failFirst) => {
		const root = await mkdtemp(join(tmpdir(), 'p-'));
		const settings = signInRunnerSettings({ root });
		const config = join(root, 'sign-in.jsonc');
		const secretsFile = join(root, 'secrets.json');
		const pushes: unknown[] = [];
		const calls: string[] = [];
		const peer = createServer((request, response) => {
			let data = '';
			request.setEncoding('utf8');
			request.on('data', (chunk: string) => {
				data += chunk;
			});
			request.on('end', () => {
				calls.push(`${request.method} ${request.url}`);
				if (request.method !== 'POST') return response.writeHead(405).end();
				if (request.url === '/internal/organization-provisioning')
					return response.end(JSON.stringify({ result: 'provisioned' }));
				if (request.url !== '/internal/organization-authorization-revisions')
					return response.writeHead(404).end();
				const parsed = organizationRevisionPushSchema.safeParse(JSON.parse(data));
				if (!parsed.success) return response.writeHead(400).end();
				pushes.push(parsed.data);
				if (failFirst && pushes.length === 1) return response.writeHead(503).end();
				return response.end(JSON.stringify({ acknowledgedRevision: parsed.data.revision }));
			});
		});
		try {
			const opened = await openNodeSignInDatabase(settings);
			if (opened.kind !== 'available') throw new Error('Database unavailable');
			try {
				const db = opened.database.openDatabase();
				await writeFile(config, JSON.stringify({ ...settings, secretsFile }));
				await writeFile(secretsFile, JSON.stringify(fixtureSecrets), { mode: 0o600 });
				await db.insert(organization).values(
					[ready, settingUp, stopped, deleted].map((id) => ({
						id,
						name: id,
						slug: id,
						createdAt: new Date(1),
						fleetState: id === settingUp ? 'settingUp' : 'ready',
						fleetStampDigest: id === ready ? 'b'.repeat(64) : null,
						fleetStampExpiresAt: id === ready ? 2_500_000_000 : null,
						fleetStampSigningKeyId: id === ready ? 'original' : null,
					})),
				);
				const old = {
					permissionPolicyDigest: 'a'.repeat(64),
					revision: 1,
					acknowledgedRevision: 1,
					acknowledgedAt: 1,
					nextAttemptAt: 0,
					createdAt: 1,
					updatedAt: 1,
				};
				await db.insert(fence).values([
					{ ...old, id: ready, state: 'active' },
					{ ...old, id: settingUp, state: 'active' },
					{ ...old, id: stopped, state: 'stopped' },
					{ ...old, id: deleted, state: 'deleted' },
				]);
				const snapshot = async (): Promise<(typeof fence.$inferSelect)[]> =>
					db.select().from(fence).orderBy(fence.id);
				const before = await snapshot();
				await new Promise<void>((resolve, reject) => {
					peer.once('error', reject);
					peer.listen(settings.centralSocketPath, resolve);
				});
				const complete = {
					targetPolicyDigest: fleetPermissionPolicyDigest,
					totalActiveOrganizations: 2,
					totalReadyOrganizations: 1,
					matchingAndAcknowledged: 1,
					settingUpOrganizationIds: [settingUp],
					missingFenceOrganizationIds: [],
					orphanActiveFenceOrganizationIds: [],
					mismatchedDigestOrganizationIds: [],
					unacknowledgedReadyOrganizationIds: [],
				};
				expect(await runOperator(verify, config, 1)).toEqual({
					...complete,
					matchingAndAcknowledged: 0,
					settingUpOrganizationIds: [],
					mismatchedDigestOrganizationIds: [ready, settingUp],
				});
				expect(await snapshot()).toEqual(before);
				expect(calls).toEqual([]);
				const unchanged = {
					targetPolicyDigest: fleetPermissionPolicyDigest,
					advancedOrganizationIds: [],
					drainedOrganizationIds: [],
					settingUpOrganizationIds: [settingUp],
					missingFenceOrganizationIds: [],
					orphanActiveFenceOrganizationIds: [],
					stillPendingOrganizationIds: [],
					failed: [],
				};
				const push = {
					kind: 'organization',
					organizationId: ready,
					state: 'active',
					revision: 2,
					permissionPolicyDigest: fleetPermissionPolicyDigest,
				};
				expect(await runOperator(advance, config, failFirst ? 1 : 0)).toEqual({
					...unchanged,
					advancedOrganizationIds: [ready, settingUp],
					drainedOrganizationIds: failFirst ? [] : [ready],
					stillPendingOrganizationIds: failFirst ? [ready] : [],
					failed: failFirst
						? [{ organizationId: ready, reason: 'central-answered-unavailable' }]
						: [],
				});
				expect(pushes).toEqual([push]);
				if (failFirst) {
					expect((await snapshot())[0]).toMatchObject({ revision: 2, acknowledgedRevision: 1 });
					expect(await runOperator(verify, config, 1)).toEqual({
						...complete,
						matchingAndAcknowledged: 0,
						unacknowledgedReadyOrganizationIds: [ready],
					});
					expect(await runOperator(advance, config)).toEqual({
						...unchanged,
						drainedOrganizationIds: [ready],
					});
					expect(pushes).toEqual([push, push]);
				}
				const settled = await snapshot();
				expect(settled[0]).toMatchObject({
					id: ready,
					revision: 2,
					acknowledgedRevision: 2,
					permissionPolicyDigest: fleetPermissionPolicyDigest,
				});
				expect(settled[1]).toMatchObject({
					id: settingUp,
					revision: 2,
					acknowledgedRevision: 1,
					permissionPolicyDigest: fleetPermissionPolicyDigest,
				});
				expect(settled.slice(2)).toEqual(before.slice(2));
				const callCount = calls.length;
				expect(await runOperator(advance, config)).toEqual(unchanged);
				expect(await runOperator(verify, config)).toEqual(complete);
				expect(calls).toHaveLength(callCount);
				expect(await snapshot()).toEqual(settled);
			} finally {
				opened.database.close();
			}
		} finally {
			peer.closeAllConnections();
			await new Promise<void>((resolve) => peer.close(() => resolve()));
			await rm(root, { recursive: true, force: true });
		}
	},
);
