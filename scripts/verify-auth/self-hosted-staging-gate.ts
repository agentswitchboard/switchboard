import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { validateAkpJwksDocument } from '@agent-collaboration/sign-in-core';
import { chromium } from 'playwright';
import { z } from 'zod';

import { initializePairSigningKeys } from '../../packages/sign-in-host-node/src/pair/initialize-pair-signing-keys.js';
import {
	binaries,
	enrollLoopbackOwner,
	loopbackPorts,
	loopbackSettings,
} from '../../packages/sign-in-host-node/src/test-fixtures/self-hosted-profile.js';
import { startPairProcess } from '../../packages/sign-in-host-node/src/test-fixtures/sign-in-pair-process.js';
import { createWebSignInCapabilities } from '../../packages/sign-in-platform-web/dist/index.js';

const boundary =
	'production Router wss:// WebPKI dial requires HTTPS/Tailscale Serve and is not exercised by loopback Tier 3';
interface Options {
	readonly binary: string;
	readonly portalSocket: string;
	readonly kek?: string;
	readonly composer: boolean;
}

const usage = `Usage: pnpm verify:self-hosted:staging --central-bin <path> [--composer]
  --central-bin <path>            Executable codex-router (defaults to SIGN_IN_PAIR_CENTRAL_BIN)
  --central-portal-socket <name>  Central socket name (default signin.sock)
  --central-kek-file <path>       Owner-only 0600 file for Central ticket signing
  --composer                      Check Composer startup and socket readiness
  -h, --help                      Show this help and exit
`;

async function options(): Promise<Options | 'help'> {
	const { values } = parseArgs({
		options: {
			help: { type: 'boolean', short: 'h' },
			'central-bin': { type: 'string' },
			'central-portal-socket': { type: 'string' },
			'central-kek-file': { type: 'string' },
			composer: { type: 'boolean' },
		},
	});
	if (values.help) return 'help';
	const binary = values['central-bin'] ?? process.env.SIGN_IN_PAIR_CENTRAL_BIN;
	const portalSocket = values['central-portal-socket'] ?? 'signin.sock';
	if (
		!binary ||
		!portalSocket ||
		portalSocket !== basename(portalSocket) ||
		portalSocket === '.' ||
		portalSocket === '..'
	)
		throw new Error('Invalid arguments');
	await access(binary, constants.X_OK);
	if (!(await stat(binary)).isFile()) throw new Error('Expected executable');
	const kek = values['central-kek-file'];
	if (kek !== undefined) {
		const file = await lstat(kek);
		if (!file.isFile() || file.uid !== process.geteuid?.() || (file.mode & 0o777) !== 0o600)
			throw new Error('Expected private key file');
	}
	return {
		binary: resolve(binary),
		portalSocket,
		...(kek === undefined ? {} : { kek: resolve(kek) }),
		composer: values.composer ?? false,
	};
}

function secret(): string {
	return randomBytes(32).toString('base64url');
}
async function save(path: string, contents: unknown): Promise<void> {
	await writeFile(path, JSON.stringify(contents), { mode: 0o600, flag: 'wx' });
}

function ownerSession(issuer: string, token: string): Promise<string> {
	// The staging entry refuses browser fetch metadata and existing cookies.
	return new Promise((accept, reject) => {
		const outgoing = request(
			issuer + '/api/staging-verification/owner-session',
			{
				method: 'POST',
				agent: false,
				signal: AbortSignal.timeout(5000),
				headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
			},
			(response) => {
				response.resume();
				const cookie = response.headers['set-cookie']?.[0]?.split(';')[0];
				if (response.statusCode !== 200 || !cookie) reject(new Error('No staging session'));
				else accept(cookie);
			},
		);
		outgoing.once('error', reject);
		outgoing.end('{}');
	});
}

async function provisionOwner(
	issuer: string,
	token: string,
	email: string,
): Promise<{ cookie: string; org: string }> {
	await enrollLoopbackOwner(issuer, await ownerSession(issuer, token), email);
	const response = await fetch(issuer + '/api/auth/organization/create', {
		method: 'POST',
		headers: {
			origin: issuer,
			cookie: await ownerSession(issuer, token),
			'content-type': 'application/json',
		},
		body: JSON.stringify({ name: 'Staging verification', slug: 'loopback-staging' }),
		signal: AbortSignal.timeout(8000),
		redirect: 'manual',
	});
	if (response.status !== 200) throw new Error('Organization provisioning refused');
	const { id } = z.object({ id: z.uuidv7() }).parse(await response.json());
	return { org: id, cookie: await ownerSession(issuer, token) };
}

function refusedWebLink(url: string, origin: string): Promise<void> {
	return new Promise((accept, reject) => {
		const probe = request(
			url,
			{
				agent: false,
				signal: AbortSignal.timeout(5000),
				headers: {
					origin,
					connection: 'Upgrade',
					upgrade: 'websocket',
					'sec-websocket-version': '13',
					'sec-websocket-key': randomBytes(16).toString('base64'),
					'sec-websocket-protocol': 'switchboard.v1',
				},
			},
			(response) => {
				response.resume();
				if (response.statusCode === 401) accept();
				else reject(new Error('Expected HTTP 401'));
			},
		);
		probe.once('upgrade', (_response, socket) => {
			socket.destroy();
			reject(new Error('Unexpected upgrade'));
		});
		probe.once('error', reject);
		probe.end();
	});
}

async function checkBrowser(issuer: string, cookie: string): Promise<void> {
	const browser = await chromium.launch({ headless: true }).catch((error: unknown) => {
		const message = error instanceof Error ? error.message : '';
		const problem = message.includes("Executable doesn't exist")
			? 'missing executable'
			: /not permitted|permission denied|MachPort|bootstrap_check_in/iu.test(message)
				? 'permission denied'
				: 'launch failed';
		throw new Error('Chromium ' + problem);
	});
	try {
		const context = await browser.newContext();
		const split = cookie.indexOf('=');
		if (split < 1) throw new Error('Invalid cookie');
		await context.addCookies([
			{ url: issuer, name: cookie.slice(0, split), value: cookie.slice(split + 1), httpOnly: true },
		]);
		const page = await context.newPage();
		let faults = 0;
		page.on('pageerror', () => {
			faults++;
		});
		page.on('console', (message) => {
			if (message.type() === 'error' || /content security policy/iu.test(message.text())) faults++;
		});
		await page.addInitScript(() => {
			document.addEventListener('securitypolicyviolation', () => {
				document.documentElement.dataset.cspViolation = 'true';
			});
		});
		async function visit(path: string): Promise<void> {
			process.stdout.write('Checking authenticated ' + path + '\n');
			const response = await page.goto(issuer + path, { waitUntil: 'load', timeout: 10000 });
			if (response?.status() !== 200 || new URL(page.url()).pathname !== path)
				throw new Error('Navigation failed');
			await page
				.locator('[data-sign-in-island-mounted]')
				.first()
				.waitFor({ state: 'visible', timeout: 8000 });
			if (faults || (await page.locator('[data-csp-violation]').count()))
				throw new Error('Browser console or CSP violation');
		}
		await visit('/approvals');
		await visit('/organization-admin');
		await visit('/machines');
		await visit('/people');
		await visit('/me');
	} finally {
		await browser.close();
	}
}

async function checkedGet(url: string, status: number): Promise<Response> {
	const reply = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
	if (reply.status !== status) throw new Error('Unexpected status');
	return reply;
}

async function stage(opts: Options): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), 'sb-'));
	const children: ReturnType<typeof startPairProcess>[] = [];
	let step = 'profile creation';
	async function stopChildren(): Promise<void> {
		const results = await Promise.allSettled(
			children.toReversed().map((child) => child.stop('SIGTERM')),
		);
		if (
			results.some(
				(result) =>
					result.status === 'rejected' || result.value.code !== 0 || result.value.signal !== null,
			)
		)
			throw new Error('Child exit failed at ' + step);
		if (
			(await readdir(root, { withFileTypes: true, recursive: true })).some(
				(entry) => entry.isSocket() || entry.name.endsWith('.sock'),
			)
		)
			throw new Error('Socket remained after shutdown');
	}
	async function launch(
		binary: string,
		args: string[],
		prefix: string,
		extra: NodeJS.ProcessEnv = {},
	): Promise<string> {
		const child = startPairProcess(binary, args, {
			HOME: root,
			TMPDIR: root,
			PATH: process.env.PATH,
			...extra,
		});
		children.push(child);
		return child.waitForLine(prefix);
	}
	try {
		const ports = await loopbackPorts();
		const issuer = 'http://127.0.0.1:' + ports.port;
		const centralOrigin = 'http://127.0.0.1:' + ports.centralPort;
		const centralSocketPath = join(root, opts.portalSocket);
		const vaultOAuthSocketPath = join(root, 'vault-oauth.sock');
		const composerProxySocketPath = join(root, 'composer.sock');
		const portalFile = join(root, 'portal.jsonc');
		const centralFile = join(root, 'central.jsonc');
		const signInFile = join(root, 'sign-in.jsonc');
		const rootKeyRingFile = join(root, 'ring.json');
		const jwksUrl = issuer + '/api/auth/jwks';
		const stagingVerificationSecret = secret();
		await save(rootKeyRingFile, {
			activeRootKeyRef: 'staging',
			keys: [{ rootKeyRef: 'staging', keyBase64Url: secret() }],
		});
		await save(portalFile, {
			port: 0,
			centralSocketPath,
			vaultOAuthSocketPath,
			vaultDirectory: join(root, 'vault'),
			vaultEnvironment: 'staging',
			rootKeyRingFile,
			callerAuth: { issuer, jwksUrl },
		});
		step = 'portal startup';
		const ready = await launch(
			process.execPath,
			[binaries.portal, 'portal', '--config', portalFile],
			'{',
		);
		const portal = z
			.object({
				event: z.literal('ready'),
				kind: z.literal('mcp-portal'),
				origin: z.url(),
				vaultOAuthSocketPath: z.literal(vaultOAuthSocketPath),
			})
			.parse(JSON.parse(ready));
		const settings = loopbackSettings({ root, ...ports, portalOrigin: portal.origin });
		const config = settings.configuration;
		await save(settings.secretsFile, {
			keyWrapKeks: [
				{
					kek_id: createWebSignInCapabilities().ids.nextId(),
					role: 'write',
					generation: 1,
					key_b64url: randomBytes(32).toString('base64url'),
				},
			],
			secret: secret(),
			stagingVerificationSecret,
			google: { clientSecret: secret() },
			github: { clientSecret: secret() },
		});
		await save(signInFile, { ...settings, ...(opts.composer ? { composerProxySocketPath } : {}) });
		await initializePairSigningKeys(signInFile, createWebSignInCapabilities().ids.nextId());
		await save(centralFile, {
			listen: '127.0.0.1:' + ports.centralPort,
			root,
			...(opts.kek ? { ticketSigningKekFile: opts.kek } : {}),
			signIn: {
				issuer,
				allowedWebOrigin: issuer,
				publicOrigin: centralOrigin,
				audience: config.centralIdentityAudience,
				adminAudience: config.centralAdminAudience,
				webLinkAudience: config.centralWebLinkAudience,
				cliLinkAudience: config.centralCliLinkAudience,
				machineAudience: config.machineLogin?.machineAudience,
				jwksUrl,
				serviceId: createWebSignInCapabilities().ids.nextId(),
			},
		});
		step = 'central serve readiness';
		await launch(opts.binary, ['central', 'serve', '--config', centralFile], 'central listening: ');
		if (opts.composer) {
			step = 'Composer startup';
			const line = await launch(
				process.execPath,
				[binaries.composer, 'serve', '--socket', composerProxySocketPath],
				'{',
				{ OPENROUTER_API_KEY: secret(), COMPOSER_UPSTREAM_URL: 'http://127.0.0.1:1/' },
			);
			z.object({
				event: z.literal('ready'),
				kind: z.literal('composer-proxy'),
				socketPath: z.literal(composerProxySocketPath),
			}).parse(JSON.parse(line));
		}
		step = 'sign-in startup';
		await launch(
			process.execPath,
			[binaries.signIn, 'serve', '--config', signInFile],
			'sign-in listening: ' + issuer + ' ',
		);
		step = 'private socket readiness';
		await Promise.all(
			[
				settings.centralSocketPath,
				centralSocketPath,
				vaultOAuthSocketPath,
				...(opts.composer ? [composerProxySocketPath] : []),
			].map(async (path) => {
				const socket = await lstat(path);
				if (
					!socket.isSocket() ||
					(socket.mode & 0o777) !== 0o600 ||
					socket.uid !== process.geteuid?.()
				)
					throw new Error('Socket refused');
			}),
		);
		step = 'discovery and keys';
		const discovery = await checkedGet(issuer + '/.well-known/fleet-login', 200);
		z.object({ link_url: z.literal(config.machineLogin?.linkUrlTemplate ?? '') }).parse(
			await discovery.json(),
		);
		validateAkpJwksDocument(await (await checkedGet(jwksUrl, 200)).json());
		step = 'owner enrollment and organization creation';
		const { org, cookie } = await provisionOwner(
			issuer,
			stagingVerificationSecret,
			config.ownerEmail,
		);
		step = 'unauthenticated link refusals';
		const orgUrl = centralOrigin + '/v1/organizations/' + org;
		await (await checkedGet(orgUrl + '/link', 426)).body?.cancel();
		await refusedWebLink(orgUrl + '/ws/web', issuer);
		step = 'authenticated Chromium navigation';
		await checkBrowser(issuer, cookie).catch((error: unknown) => {
			if (error instanceof Error && error.message.startsWith('Chromium ')) step = error.message;
			throw error;
		});
	} catch {
		throw new Error('Failed during ' + step);
	} finally {
		try {
			await stopChildren();
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	}
}

const parsed = await options().catch(() => undefined);
if (parsed === 'help') {
	process.stdout.write(usage);
} else if (!parsed) {
	process.stderr.write(
		'Invalid staging options. Provide an executable --central-bin <path> or SIGN_IN_PAIR_CENTRAL_BIN.\n' +
			usage,
	);
	process.exitCode = 2;
} else {
	process.stdout.write(boundary + '\n');
	try {
		await stage(parsed);
		process.stdout.write('Loopback Tier 3 passed, including shutdown.\n');
	} catch (error) {
		process.stderr.write(
			(error instanceof Error ? error.message : 'Loopback staging failed') + '\n',
		);
		process.exitCode = 1;
	}
}
