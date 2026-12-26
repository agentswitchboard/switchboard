import { constants, accessSync, statSync } from 'node:fs';
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { request as sendHttpRequest } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	mcpPortalTokenAnswerSchema,
	mcpSessionTokenPath,
	type PersonLinkCallBody,
	type PersonLinkCallName,
} from '@agent-collaboration/sign-in-core';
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

/** One Mac as it leaves a real device login: its Central enrollment and its machine token. */
interface PairMac {
	readonly machineId: string;
	readonly enrollmentId: string;
	readonly accessToken: string;
}

async function enrollPairMac(props: {
	readonly issuer: string;
	readonly organizationId: string;
	readonly cookie: string;
	readonly allowedWorkspaces: readonly string[];
}): Promise<PairMac> {
	const { issuer, organizationId, cookie, allowedWorkspaces } = props;
	const machineId = nextPairId();
	const device = await requestDevice(issuer, organizationId, machineId);
	const page = await pairHttp(
		new URL(`/device?user_code=${encodeURIComponent(device.user_code)}`, issuer),
		{ headers: { cookie } },
	);
	expect(page.status, 'device approval page').toBe(200);
	const approved = await pairOwnerJson(issuer, cookie, '/api/auth/machine-login/approve', {
		userCode: device.user_code,
		allowedWorkspaces,
	});
	expect(approved.status, 'Central device approval').toBe(200);
	const granted = await pairDeviceForm(issuer, '/api/auth/oauth2/token', {
		grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
		client_id: routerClientId,
		device_code: device.device_code,
	});
	expect(granted.status, 'device token granted').toBe(200);
	const tokens = machineTokenResponseSchema.parse(JSON.parse(granted.body));
	return {
		machineId,
		enrollmentId: tokens.machine_client_id,
		accessToken: tokens.access_token,
	};
}

/**
 * Session and Router run rows as Central's own Tokio portal test writes them: a Router registers
 * these over its link, which this pair does not run. Everything that reads them is Central's own.
 */
function openCentralSessionRows(
	root: string,
	organizationId: string,
): {
	readonly addSession: (mac: PairMac, workspaceId: string) => string;
	readonly addRouterRun: (mac: PairMac, order: number, state: 'live' | 'retired') => string;
	readonly endSession: (centralSessionId: string) => void;
	readonly close: () => void;
} {
	const at = '2030-03-17T17:46:40.000Z';
	const database = new Database(join(root, 'central', `${organizationId}.sqlite`), {
		fileMustExist: true,
	});
	return {
		addSession(mac, workspaceId): string {
			const centralSessionId = nextPairId();
			database
				.prepare(
					`INSERT INTO actor_identities (actor_id, actor_kind, created_at, updated_at)
					 VALUES (?, 'session', ?, ?)`,
				)
				.run(centralSessionId, at, at);
			database
				.prepare(
					`INSERT INTO actor_machine_sessions (
						central_session_id, launch_machine_id, launch_enrollment_id, launch_agent_session_id,
						current_machine_id, current_enrollment_id, current_agent_session_id,
						attachment_generation, workspace_id, agent_program, session_kind, creator_kind,
						secret_hash, secret_binding_state, session_state, registered_at, created_at, updated_at)
					 VALUES (@session, @machine, @enrollment, @session, @machine, @enrollment, @session,
						1, @workspace, 'claude', 'ordinary', 'operator', 'hash', 'confirmed', 'active',
						@at, @at, @at)`,
				)
				.run({
					session: centralSessionId,
					machine: mac.machineId,
					enrollment: mac.enrollmentId,
					workspace: workspaceId,
					at,
				});
			return centralSessionId;
		},
		addRouterRun(mac, order, state): string {
			const routerRunId = nextPairId();
			database
				.prepare(
					`INSERT INTO approval_router_runs (
						router_run_id, organization_id, machine_id, enrollment_id, registration_order,
						registered_at, retired_at, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.run(
					routerRunId,
					organizationId,
					mac.machineId,
					mac.enrollmentId,
					order,
					at,
					state === 'retired' ? at : null,
					at,
					at,
				);
			return routerRunId;
		},
		endSession(centralSessionId): void {
			const ended = database
				.prepare(
					`UPDATE actor_machine_sessions
					 SET session_state = 'ended', settled_cause = 'given_up', settled_at = ?
					 WHERE central_session_id = ? AND session_state = 'active'`,
				)
				.run(at, centralSessionId);
			expect(ended.changes).toBe(1);
		},
		close(): void {
			database.close();
		},
	};
}

/** `listTools` on Central's private listener, exactly as the Portal asks it. */
function listPortalTools(props: {
	readonly socketPath: string;
	readonly organizationId: string;
	readonly workspaceId: string;
	readonly callerToken: string;
}): Promise<unknown> {
	const { socketPath, organizationId, workspaceId, callerToken } = props;
	const body = JSON.stringify({
		organizationId,
		call: { operation: 'listTools', callerToken, workspaceId },
	});
	return new Promise((resolve, reject): void => {
		const outgoing = sendHttpRequest(
			{
				socketPath,
				path: '/internal/mcp-portal',
				method: 'POST',
				agent: false,
				signal: AbortSignal.timeout(8_000),
				headers: {
					'content-type': 'application/json',
					'content-length': Buffer.byteLength(body),
					'x-central-entry': 'private-mcp-portal',
				},
			},
			(answer): void => {
				let text = '';
				answer.setEncoding('utf8');
				answer.on('data', (chunk: string): void => {
					text += chunk;
				});
				answer.once('error', reject);
				answer.once('end', (): void => {
					if (answer.statusCode === 200) resolve(JSON.parse(text));
					else reject(new Error(`Central answered the portal ${String(answer.statusCode)}`));
				});
			},
		);
		outgoing.once('error', reject);
		outgoing.end(body);
	});
}

/** One POST whose `Authorization` goes out on as many header lines as there are values. */
function sendAuthorizationLines(
	url: URL,
	authorization: readonly string[],
	body: string,
): Promise<{ readonly status: number; readonly body: string }> {
	return new Promise((resolve, reject): void => {
		const outgoing = sendHttpRequest(
			url,
			{
				method: 'POST',
				agent: false,
				signal: AbortSignal.timeout(8_000),
				headers: {
					'content-type': 'application/json',
					'content-length': Buffer.byteLength(body),
				},
			},
			(answer): void => {
				let text = '';
				answer.setEncoding('utf8');
				answer.on('data', (chunk: string): void => {
					text += chunk;
				});
				answer.once('error', reject);
				answer.once('end', (): void => resolve({ status: answer.statusCode ?? 0, body: text }));
			},
		);
		outgoing.setHeader('authorization', authorization);
		outgoing.once('error', reject);
		outgoing.end(body);
	});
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

		it('mints a session token Central admits only for a live session of this Mac, in this workspace, under its live run', async (): Promise<void> => {
			await withTokioPair(centralBinary, async ({ root, settings }): Promise<void> => {
				const { issuer } = settings.configuration;
				const { organizationId, cookie } = await createPairOrganization(issuer);
				const callAsOwner = async <Name extends PersonLinkCallName>(
					call: Name,
					body: PersonLinkCallBody<Name>,
				): ReturnType<typeof callPairOrganization<Name>> =>
					callPairOrganization({
						link: readMintedPersonLink(await mintWebPersonLink(issuer, organizationId, cookie)),
						origin: issuer,
						organizationId,
						call,
						body,
					});
				const createWorkspace = async (name: string): Promise<string> => {
					const operationId = nextPairId();
					const created = await callAsOwner('createOrganizationWorkspace', {
						operationId,
						name,
						description: '',
					});
					expect(created).toMatchObject({ result: 'created' });
					return operationId;
				};
				const workspace = await createWorkspace('Connector workspace');
				const otherWorkspace = await createWorkspace('Other workspace');
				const both = [workspace, otherWorkspace];
				const enrolled = { issuer, organizationId, cookie };
				const mac = await enrollPairMac({ ...enrolled, allowedWorkspaces: both });
				const otherMac = await enrollPairMac({ ...enrolled, allowedWorkspaces: both });

				const rows = openCentralSessionRows(root, organizationId);
				try {
					const retiredRun = rows.addRouterRun(mac, 1, 'retired');
					const liveRun = rows.addRouterRun(mac, 2, 'live');
					const otherMacRun = rows.addRouterRun(otherMac, 1, 'live');
					const session = rows.addSession(mac, workspace);
					const endingSession = rows.addSession(mac, workspace);
					const otherWorkspaceSession = rows.addSession(mac, otherWorkspace);
					const otherMacSession = rows.addSession(otherMac, workspace);

					interface MintRequest {
						readonly from?: PairMac;
						readonly workspaceId?: string;
						readonly organization?: string;
						readonly centralSessionId?: string;
						readonly routerRunId?: string;
						readonly headers?: Readonly<Record<string, string>>;
					}
					const post = (request: MintRequest): ReturnType<typeof pairHttp> =>
						pairHttp(
							new URL(
								mcpSessionTokenPath({
									organizationId: request.organization ?? organizationId,
									workspaceId: request.workspaceId ?? workspace,
								}),
								issuer,
							),
							{
								method: 'POST',
								headers: {
									authorization: `Bearer ${(request.from ?? mac).accessToken}`,
									'content-type': 'application/json',
									...request.headers,
								},
								body: JSON.stringify({
									centralSessionId: request.centralSessionId ?? session,
									routerRunId: request.routerRunId ?? liveRun,
								}),
							},
						);
					/** Sign-in always mints here: whether the session is the Mac's is Central's to say. */
					const mint = async (request: MintRequest = {}): Promise<string> => {
						const answer = await post(request);
						expect(answer.status, answer.body).toBe(200);
						return mcpPortalTokenAnswerSchema.parse(JSON.parse(answer.body)).token;
					};
					const ask = (callerToken: string, workspaceId = workspace): Promise<unknown> =>
						listPortalTools({
							socketPath: settings.centralSocketPath,
							organizationId,
							workspaceId,
							callerToken,
						});
					const admitted = { result: 'tools', tools: [] };
					const notPermitted = { result: 'refused', reason: { kind: 'notPermitted' } };
					const unauthenticated = { result: 'refused', reason: { kind: 'unauthenticated' } };

					const live = await mint();
					expect(await ask(live), 'a live session of this Mac').toEqual(admitted);
					expect(await ask(live, otherWorkspace), 'the token elsewhere').toEqual(unauthenticated);
					expect(await ask(mac.accessToken), 'the machine token itself').toEqual(unauthenticated);

					expect(
						await ask(await mint({ centralSessionId: otherMacSession })),
						'the session of another Mac',
					).toEqual(notPermitted);
					expect(
						await ask(
							await mint({
								from: otherMac,
								centralSessionId: otherMacSession,
								routerRunId: otherMacRun,
							}),
						),
						'the same session from its own Mac',
					).toEqual(admitted);

					expect(
						await ask(await mint({ centralSessionId: otherWorkspaceSession })),
						'the session of another workspace',
					).toEqual(notPermitted);
					const elsewhere = await mint({
						workspaceId: otherWorkspace,
						centralSessionId: otherWorkspaceSession,
					});
					expect(await ask(elsewhere, otherWorkspace), 'that session at home').toEqual(admitted);

					expect(
						await ask(await mint({ routerRunId: retiredRun })),
						'a retired Router run',
					).toEqual(notPermitted);
					expect(
						await ask(await mint({ routerRunId: otherMacRun })),
						'the run of another Mac',
					).toEqual(notPermitted);

					const beforeEnd = await mint({ centralSessionId: endingSession });
					expect(await ask(beforeEnd), 'a session about to end').toEqual(admitted);
					rows.endSession(endingSession);
					expect(await ask(beforeEnd), 'its token after it ended').toEqual(notPermitted);
					expect(
						await ask(await mint({ centralSessionId: endingSession })),
						'a new token for it',
					).toEqual(notPermitted);

					expect(
						await callAsOwner('setMachineWorkspaceAllowance', {
							operationId: nextPairId(),
							machineId: mac.machineId,
							workspaceId: otherWorkspace,
							state: 'withdrawn',
						}),
					).toMatchObject({ result: 'applied' });
					expect(
						await ask(elsewhere, otherWorkspace),
						'its token after the Mac lost the workspace',
					).toEqual(notPermitted);
					expect(await ask(live), 'the workspace the Mac kept').toEqual(admitted);

					const expectRefusal = async (
						request: MintRequest,
						status: number,
						error: string,
					): Promise<void> => {
						const answer = await post(request);
						expect(answer.body).toBe(JSON.stringify({ error }));
						expect(answer.status).toBe(status);
						expect(answer.headers.get('cache-control')).toBe('no-store');
					};
					await expectRefusal({ organization: workspace }, 403, 'organization-refused');
					await expectRefusal(
						{ from: { ...mac, accessToken: live } },
						401,
						'machine-token-invalid',
					);
					await expectRefusal({ headers: { cookie } }, 401, 'credential-ambiguous');
					await expectRefusal({ headers: { dpop: 'proof' } }, 401, 'credential-ambiguous');
					expect(
						await sendAuthorizationLines(
							new URL(mcpSessionTokenPath({ organizationId, workspaceId: workspace }), issuer),
							[`Bearer ${mac.accessToken}`, `Bearer ${mac.accessToken}`],
							JSON.stringify({ centralSessionId: session, routerRunId: liveRun }),
						),
						'one valid token on two Authorization lines',
					).toEqual({ status: 401, body: '{"error":"machine-token-invalid"}' });

					expect(
						await callAsOwner('revokeOrganizationMachineEnrollment', {
							operationId: nextPairId(),
							enrollmentId: mac.enrollmentId,
						}),
					).toMatchObject({ result: 'revoked' });
					await expectRefusal({}, 403, 'enrollment-refused');
					expect(await ask(live), 'its token after the Mac was revoked').toEqual(notPermitted);
					expect(
						await ask(
							await mint({
								from: otherMac,
								centralSessionId: otherMacSession,
								routerRunId: otherMacRun,
							}),
						),
						'the Mac that was not revoked',
					).toEqual(admitted);
				} finally {
					rows.close();
				}
			});
		}, 60_000);
	},
);
