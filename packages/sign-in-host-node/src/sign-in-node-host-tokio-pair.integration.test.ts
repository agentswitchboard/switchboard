import { constants, accessSync, statSync } from 'node:fs';
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	fleetLoginDiscoveryResponseSchema,
	machineTokenClaimsSchema,
	machineTokenResponseSchema,
} from '@agent-collaboration/sign-in-core/better-auth';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
	signInRunnerExecutable,
	startPairProcess,
} from '#sign-in-host-node/test-fixtures/sign-in-pair-process';
import {
	fixtureSecrets,
	signInRunnerSettings,
} from '#sign-in-host-node/test-fixtures/sign-in-runner-settings';
import {
	callPairOrganization,
	issuePairOwner,
	mintCliPersonLink,
	mintWebPersonLink,
	nextPairId,
	pairHttp,
	pairOwnerJson,
	readMintedPersonLink,
	refusedUpgrade,
} from '#sign-in-host-node/test-fixtures/tokio-pair-person-client';

const routerClientId = '22222222-2222-7222-8222-222222222222';
const machineAudience = 'https://central.example.invalid/machine';
const stagingEntry = { kind: 'enabled' } as const;

function executableCentral(): string | undefined {
	const binary = process.env.SIGN_IN_PAIR_CENTRAL_BIN;
	if (binary === undefined) return undefined;
	try {
		accessSync(binary, constants.X_OK);
		return statSync(binary).isFile() ? binary : undefined;
	} catch {
		return undefined;
	}
}

async function reservePairPorts(): Promise<readonly [number, number]> {
	const listeners = [createServer(), createServer()];
	try {
		const [signIn, central] = await Promise.all(
			listeners.map(async (listener): Promise<number> => {
				await new Promise<void>((resolve, reject) => {
					listener.once('error', reject);
					listener.listen(0, '127.0.0.1', resolve);
				});
				const address = listener.address();
				if (address === null || typeof address === 'string')
					throw new Error('Expected a loopback port');
				return address.port;
			}),
		);
		if (signIn === undefined || central === undefined)
			throw new Error('Expected two loopback ports');
		return [signIn, central];
	} finally {
		await Promise.all(
			listeners.map(
				(listener) =>
					new Promise<void>((resolve) => {
						listener.close((): void => resolve());
					}),
			),
		);
	}
}

interface TokioPair {
	readonly root: string;
	readonly settings: ReturnType<typeof signInRunnerSettings>;
	readonly linkUrlTemplate: string;
	readonly stopCentral: () => Promise<void>;
	readonly startCentral: (jwksPath: string) => Promise<void>;
}

async function withTokioPair(
	binary: string | undefined,
	usePair: (pair: TokioPair) => Promise<void>,
): Promise<void> {
	if (binary === undefined) throw new Error('The Tokio pair needs a Central executable');
	const centralExecutable = binary;
	// Keep the absolute path short enough for macOS's sockaddr_un.
	const root = await mkdtemp('/tmp/signin-tokio-');
	let central: ReturnType<typeof startPairProcess> | undefined;
	let signIn: ReturnType<typeof startPairProcess> | undefined;
	async function stopCentral(): Promise<void> {
		if (central === undefined) return;
		const process = central;
		central = undefined;
		expect(await process.stop()).toEqual({ code: 0, signal: null });
		await process.waitForLine('central stopped');
	}
	try {
		await chmod(root, 0o700);
		const [port, centralPort] = await reservePairPorts();
		const issuer = `http://127.0.0.1:${port}`;
		const centralOrigin = `http://127.0.0.1:${centralPort}`;
		const settings = signInRunnerSettings({ root, issuer, port, centralOrigin });
		const linkUrlTemplate = `https://127.0.0.1:${centralPort}/v1/organizations/{organization_id}/link`;
		const configPath = join(root, 'sign-in.jsonc');
		const secretsFile = join(root, 'secrets.json');
		const centralConfig = join(root, 'central.jsonc');
		const serviceId = nextPairId();
		await writeFile(secretsFile, JSON.stringify(fixtureSecrets), { mode: 0o600 });
		await writeFile(
			configPath,
			JSON.stringify({
				...settings,
				secretsFile,
				configuration: {
					...settings.configuration,
					stagingVerificationEntry: stagingEntry,
					machineLogin: { routerClientId, machineAudience, linkUrlTemplate },
				},
			}),
		);
		async function startCentral(jwksPath: string): Promise<void> {
			await writeFile(
				centralConfig,
				JSON.stringify({
					listen: `127.0.0.1:${centralPort}`,
					root,
					signIn: {
						issuer,
						allowedWebOrigin: issuer,
						publicOrigin: centralOrigin,
						audience: settings.configuration.centralIdentityAudience,
						adminAudience: settings.configuration.centralAdminAudience,
						webLinkAudience: settings.configuration.centralWebLinkAudience,
						cliLinkAudience: settings.configuration.centralCliLinkAudience,
						machineAudience,
						jwksUrl: new URL(jwksPath, issuer).href,
						serviceId,
					},
				}),
			);
			central = startPairProcess(centralExecutable, [
				'central',
				'serve',
				'--config',
				centralConfig,
			]);
			await central.waitForLine('central listening: ');
		}
		await startCentral('/api/auth/jwks');
		signIn = startPairProcess(process.execPath, [
			fileURLToPath(signInRunnerExecutable),
			'serve',
			'--config',
			configPath,
		]);
		await signIn.waitForLine('sign-in listening: ');
		await usePair({ root, settings, linkUrlTemplate, stopCentral, startCentral });
	} finally {
		try {
			if (signIn !== undefined) expect(await signIn.stop()).toEqual({ code: 0, signal: null });
		} finally {
			try {
				await stopCentral();
			} finally {
				await rm(root, { recursive: true, force: true });
			}
		}
	}
}

async function createPairOrganization(
	issuer: string,
): Promise<{ readonly organizationId: string; readonly cookie: string }> {
	const first = await issuePairOwner(issuer);
	expect(first.organizationId).toBeNull();
	const created = await pairOwnerJson(issuer, first.cookie, '/api/auth/organization/create', {
		name: 'Tokio pair proof',
		slug: 'tokio-pair-proof',
	});
	expect(created.status, 'organization creation over the Central socket').toBe(200);
	const { id } = z.object({ id: z.uuidv7() }).parse(JSON.parse(created.body));
	const owner = await issuePairOwner(issuer);
	expect(owner.organizationId).toBe(id);
	return { organizationId: id, cookie: owner.cookie };
}

function pairDeviceForm(
	issuer: string,
	path: string,
	fields: Readonly<Record<string, string>>,
): ReturnType<typeof pairHttp> {
	return pairHttp(new URL(path, issuer), {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams(fields).toString(),
	});
}

async function requestDevice(
	issuer: string,
	organizationId: string,
	machineId: string,
): Promise<{ readonly device_code: string; readonly user_code: string }> {
	const answer = await pairDeviceForm(issuer, '/api/auth/device/code', {
		client_id: routerClientId,
		organization_id: organizationId,
		machine_id: machineId,
		machine_label: 'Proof Mac',
	});
	expect(answer.status, 'machine device code').toBe(200);
	return z
		.object({ device_code: z.string().min(1), user_code: z.string().min(1) })
		.parse(JSON.parse(answer.body));
}

function snapshotCentralMachineRows(root: string, organizationId: string): unknown {
	const database = new Database(join(root, 'central', `${organizationId}.sqlite`), {
		readonly: true,
		fileMustExist: true,
	});
	try {
		return database.transaction(() => ({
			machines: database.prepare('SELECT * FROM login_machines ORDER BY machine_id').all(),
			approvals: database
				.prepare('SELECT * FROM login_machine_approvals ORDER BY approval_id')
				.all(),
			allowances: database
				.prepare('SELECT * FROM login_machine_allowances ORDER BY machine_id, workspace_id')
				.all(),
			audit: database
				.prepare("SELECT * FROM signin_change_records WHERE kind LIKE 'machine%' ORDER BY id")
				.all(),
		}))();
	} finally {
		database.close();
	}
}

function readMachineClaims(token: string): z.infer<typeof machineTokenClaimsSchema> {
	const payload = token.split('.')[1];
	if (payload === undefined) throw new Error('Machine grant did not return a JWT');
	return machineTokenClaimsSchema.parse(JSON.parse(Buffer.from(payload, 'base64url').toString()));
}

const centralBinary = executableCentral();
describe.skipIf(centralBinary === undefined)(
	centralBinary === undefined
		? 'real Tokio pair (set SIGN_IN_PAIR_CENTRAL_BIN to an executable)'
		: 'real Tokio pair',
	(): void => {
		it('reads its organization over both person links and refuses the wrong Origin and replay', async (): Promise<void> => {
			await withTokioPair(centralBinary, async ({ settings }): Promise<void> => {
				const { issuer, centralWebSocketOrigin } = settings.configuration;
				const { organizationId, cookie } = await createPairOrganization(issuer);
				const web = readMintedPersonLink(await mintWebPersonLink(issuer, organizationId, cookie));
				expect(web.url).toBe(`${centralWebSocketOrigin}/v1/organizations/${organizationId}/ws/web`);
				expect(await refusedUpgrade(web, 'https://other.example.invalid')).toEqual({
					status: 403,
					body: '',
				});
				const body = { operationId: nextPairId(), after: null, limit: 10 };
				expect(
					await callPairOrganization({
						link: web,
						origin: issuer,
						organizationId,
						call: 'listOrganizationWorkspaces',
						body,
					}),
				).toEqual({ workspaces: [], next: null });
				expect(await refusedUpgrade(web, issuer)).toEqual({ status: 401, body: '' });

				const cli = await mintCliPersonLink(settings.configuration, organizationId, cookie);
				expect(cli.url).toBe(`${centralWebSocketOrigin}/v1/organizations/${organizationId}/ws/cli`);
				expect(
					await callPairOrganization({
						link: cli,
						organizationId,
						call: 'listOrganizationWorkspaces',
						body: { ...body, operationId: nextPairId() },
					}),
				).toEqual({ workspaces: [], next: null });
			});
		}, 60_000);

		it('returns unavailable when the pinned Central restarts with an unreachable key set', async (): Promise<void> => {
			await withTokioPair(
				centralBinary,
				async ({ settings, stopCentral, startCentral }): Promise<void> => {
					const { issuer } = settings.configuration;
					const { organizationId, cookie } = await createPairOrganization(issuer);
					const web = readMintedPersonLink(await mintWebPersonLink(issuer, organizationId, cookie));
					await stopCentral();
					await startCentral('/wrong-jwks-path');

					expect(await refusedUpgrade(web, issuer)).toEqual({ status: 503, body: '' });
				},
			);
		}, 60_000);

		it('approves and refreshes a machine grant, refuses a repeat with changed bound fields, and fails closed without the socket', async (): Promise<void> => {
			await withTokioPair(
				centralBinary,
				async ({ root, settings, linkUrlTemplate, stopCentral }): Promise<void> => {
					const { issuer } = settings.configuration;
					const { organizationId, cookie } = await createPairOrganization(issuer);
					const workspaceId = nextPairId();
					const workspace = await callPairOrganization({
						link: readMintedPersonLink(await mintWebPersonLink(issuer, organizationId, cookie)),
						origin: issuer,
						organizationId,
						call: 'createOrganizationWorkspace',
						body: { operationId: workspaceId, name: 'Pair workspace', description: '' },
					});
					expect(workspace).toMatchObject({ result: 'created', workspace: { workspaceId } });
					// Each listed workspace carries the caller's own membership: its creator manages it.
					expect(
						await callPairOrganization({
							link: readMintedPersonLink(await mintWebPersonLink(issuer, organizationId, cookie)),
							origin: issuer,
							organizationId,
							call: 'listOrganizationWorkspaces',
							body: { operationId: nextPairId(), after: null, limit: 10 },
						}),
					).toEqual({
						workspaces: [
							{
								workspace: {
									workspaceId,
									name: 'Pair workspace',
									description: '',
									state: 'active',
								},
								callerMembership: 'activeManager',
							},
						],
						next: null,
					});
					const discovery = await pairHttp(new URL('/.well-known/fleet-login', issuer));
					expect(discovery.status).toBe(200);
					expect(fleetLoginDiscoveryResponseSchema.parse(JSON.parse(discovery.body))).toEqual({
						client_id: routerClientId,
						link_url: linkUrlTemplate,
					});

					const machineId = nextPairId();
					const device = await requestDevice(issuer, organizationId, machineId);
					async function readDevicePageState(userCode: string): Promise<unknown> {
						const page = await pairHttp(
							new URL(`/device?user_code=${encodeURIComponent(userCode)}`, issuer),
							{ headers: { cookie } },
						);
						expect(page.status).toBe(200);
						const islandRoot = /<div(?=\s)[^>]*\sid="switchboard-root"[^>]*>/u.exec(page.body)?.[0];
						const encodedState = /\sdata-island-state="([^"]*)"/u.exec(islandRoot ?? '')?.[1];
						if (encodedState === undefined)
							throw new Error('Device approval island state is missing');
						// Decode ampersands last so a literal entity in the JSON stays literal.
						return JSON.parse(
							encodedState
								.replaceAll('&lt;', '<')
								.replaceAll('&gt;', '>')
								.replaceAll('&quot;', '"')
								.replaceAll('&#39;', "'")
								.replaceAll('&amp;', '&'),
						);
					}
					async function review(userCode: string): Promise<void> {
						z.object({
							kind: z.literal('device-approval'),
							device: z.object({
								kind: z.literal('review'),
								userCode: z.literal(userCode),
								organizationId: z.literal(organizationId),
								machineLabel: z.literal('Proof Mac'),
							}),
						}).parse(await readDevicePageState(userCode));
					}
					const approve = (
						userCode: string,
						allowedWorkspaces: readonly string[],
					): ReturnType<typeof pairOwnerJson> =>
						pairOwnerJson(issuer, cookie, '/api/auth/machine-login/approve', {
							userCode,
							allowedWorkspaces,
						});
					await review(device.user_code);
					const approved = await approve(device.user_code, [workspaceId]);
					expect(approved.status, 'Central device approval').toBe(200);
					const grant = z
						.object({
							enrollmentId: z.uuidv7(),
							label: z.literal('Proof Mac'),
							allowedWorkspaces: z.tuple([z.literal(workspaceId)]),
						})
						.parse(JSON.parse(approved.body));

					const before = snapshotCentralMachineRows(root, organizationId);
					const conflict = await approve(device.user_code, []);
					expect(conflict.status, 'changed workspaces on the same approval request').toBe(409);
					expect(JSON.parse(conflict.body)).toMatchObject({ reason: { kind: 'requestConflict' } });
					expect(snapshotCentralMachineRows(root, organizationId)).toEqual(before);

					const tokenPath = '/api/auth/oauth2/token';
					const pollDeviceGrant = (deviceCode: string): ReturnType<typeof pairDeviceForm> =>
						pairDeviceForm(issuer, tokenPath, {
							grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
							client_id: routerClientId,
							device_code: deviceCode,
						});
					const minted = await pollDeviceGrant(device.device_code);
					expect(minted.status, 'device token granted').toBe(200);
					const tokens = machineTokenResponseSchema.parse(JSON.parse(minted.body));
					const expectedClaims = {
						aud: machineAudience,
						organization_id: organizationId,
						principal: {
							kind: 'machine',
							machine_id: machineId,
							enrollment_id: grant.enrollmentId,
						},
					};
					expect(readMachineClaims(tokens.access_token)).toMatchObject(expectedClaims);
					const refreshed = await pairDeviceForm(issuer, tokenPath, {
						grant_type: 'refresh_token',
						client_id: tokens.machine_client_id,
						refresh_token: tokens.refresh_token,
					});
					expect(refreshed.status, 'machine token refreshed').toBe(200);
					const renewed = machineTokenResponseSchema.parse(JSON.parse(refreshed.body));
					expect(renewed.refresh_token !== tokens.refresh_token).toBe(true);
					expect(readMachineClaims(renewed.access_token)).toMatchObject(expectedClaims);

					const pending = await requestDevice(issuer, organizationId, nextPairId());
					await review(pending.user_code);
					await stopCentral();
					await expect(stat(settings.centralSocketPath)).rejects.toMatchObject({ code: 'ENOENT' });
					const unavailable = await approve(pending.user_code, [workspaceId]);
					expect(unavailable.status, 'device approval without Central').toBe(503);
					expect(JSON.parse(unavailable.body)).toMatchObject({ error: 'temporarily_unavailable' });
					z.object({
						kind: z.literal('device-approval'),
						device: z.object({
							kind: z.literal('recovering'),
							userCode: z.literal(pending.user_code),
							machineLabel: z.literal('Proof Mac'),
							allowedWorkspaces: z.tuple([z.literal(workspaceId)]),
						}),
					}).parse(await readDevicePageState(pending.user_code));
					const pendingGrant = await pollDeviceGrant(pending.device_code);
					expect(pendingGrant.status, 'device grant without recorded approval').toBe(400);
					const pendingGrantBody: unknown = JSON.parse(pendingGrant.body);
					expect(pendingGrantBody).toMatchObject({ error: 'authorization_pending' });
					expect(pendingGrantBody).not.toHaveProperty('access_token');
				},
			);
		}, 60_000);
	},
);
