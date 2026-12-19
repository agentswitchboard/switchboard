/**
 * A disposable loopback HTTP server for one Bombadil fixture surface. It serves a page that mounts
 * real Switchboard UI components (bundled by esbuild from a fixture app entry) under a strict
 * nonce CSP, accepts the surface's decision posts after a caller-supplied wire check, and records
 * every request it receives as the run's reach log. It talks to nothing else.
 */
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build as esbuild } from 'esbuild';

import type { LoopbackRequestRecord } from '#sign-in-test-support/bombadil/exploration-evidence';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..');

interface FixtureSurfaceAssets {
	readonly bundleJs: string;
	readonly stylesheetCss: string;
	readonly interFont: Buffer;
	readonly jetbrainsMonoFont: Buffer;
}

async function buildFixtureSurfaceAssets(appEntryPath: string): Promise<FixtureSurfaceAssets> {
	const compiled = await esbuild({
		entryPoints: [appEntryPath],
		bundle: true,
		format: 'esm',
		platform: 'browser',
		target: 'es2022',
		jsx: 'automatic',
		write: false,
		define: { 'process.env.NODE_ENV': '"production"' },
	});
	const bundle = compiled.outputFiles[0];
	if (bundle === undefined) throw new Error(`esbuild produced no bundle for ${appEntryPath}`);
	const [rawCss, interFont, jetbrainsMonoFont] = await Promise.all([
		readFile(join(repoRoot, 'packages/sign-in-core/__generated__/sign-in.css'), 'utf8'),
		readFile(join(repoRoot, 'packages/switchboard-ui/dist/fonts/inter-latin-wght-normal.woff2')),
		readFile(
			join(repoRoot, 'packages/switchboard-ui/dist/fonts/jetbrains-mono-latin-wght-normal.woff2'),
		),
	]);
	return {
		bundleJs: bundle.text,
		stylesheetCss: rawCss
			.replaceAll('__SB_FONT_INTER__', '/assets/fonts/inter.woff2')
			.replaceAll('__SB_FONT_JETBRAINS_MONO__', '/assets/fonts/jetbrains-mono.woff2'),
		interFont,
		jetbrainsMonoFont,
	};
}

function strictFixtureCsp(nonce: string): string {
	return [
		"default-src 'none'",
		`script-src 'nonce-${nonce}'`,
		"style-src 'self'",
		"font-src 'self'",
		"img-src 'self' data:",
		"connect-src 'self'",
		"base-uri 'none'",
		"frame-ancestors 'none'",
	].join('; ');
}

function fixturePageHtml(props: { readonly title: string; readonly nonce: string }): string {
	return [
		'<!doctype html>',
		'<html lang="en" class="dark">',
		'<head>',
		'<meta charset="utf-8" />',
		'<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />',
		`<title>${props.title}</title>`,
		// An inline icon, so Chromium asks the fixture for no /favicon.ico it doesn't serve.
		'<link rel="icon" href="data:," />',
		'<link rel="stylesheet" href="/assets/fixture.css" />',
		'</head>',
		'<body class="bg-background text-foreground antialiased">',
		'<div id="switchboard-root"></div>',
		`<script nonce="${props.nonce}" type="module" src="/assets/fixture-app.js"></script>`,
		'</body>',
		'</html>',
	].join('');
}

function readRequestBody(request: IncomingMessage): Promise<string> {
	return new Promise((resolveBody, rejectBody) => {
		const chunks: Buffer[] = [];
		request.on('data', (chunk: Buffer) => {
			chunks.push(chunk);
		});
		request.on('end', () => {
			resolveBody(Buffer.concat(chunks).toString('utf8'));
		});
		request.on('error', rejectBody);
	});
}

function reply(
	response: ServerResponse,
	status: number,
	headers: Readonly<Record<string, string>>,
	body: string | Buffer,
): void {
	response.writeHead(status, headers);
	response.end(body);
}

/** The surface's own wire check for one posted decision: `true` records it, `false` answers 400. */
export type FixtureDecisionCheck = (decoded: unknown) => boolean;

export interface FixtureSurfaceServer {
	readonly origin: string;
	/** Every request received so far, in arrival order. */
	readonly requests: () => readonly LoopbackRequestRecord[];
	/** Decisions the page posted that passed the wire check. */
	readonly decisions: () => readonly unknown[];
	readonly close: () => Promise<void>;
}

export const fixtureDecisionPath = '/api/fixture-decide';

export async function startFixtureSurfaceServer(props: {
	readonly title: string;
	readonly appEntryPath: string;
	readonly acceptDecision: FixtureDecisionCheck;
}): Promise<FixtureSurfaceServer> {
	const assets = await buildFixtureSurfaceAssets(props.appEntryPath);
	const requests: LoopbackRequestRecord[] = [];
	const decisions: unknown[] = [];

	const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
		const url = new URL(request.url ?? '/', 'http://fixture.invalid');
		const route = `${request.method ?? 'GET'} ${url.pathname}`;
		switch (route) {
			case 'GET /': {
				const nonce = randomBytes(16).toString('hex');
				reply(
					response,
					200,
					{
						'content-type': 'text/html; charset=utf-8',
						'cache-control': 'no-store',
						'content-security-policy': strictFixtureCsp(nonce),
						'x-content-type-options': 'nosniff',
					},
					fixturePageHtml({ title: props.title, nonce }),
				);
				return;
			}
			case 'GET /assets/fixture.css':
				reply(response, 200, { 'content-type': 'text/css; charset=utf-8' }, assets.stylesheetCss);
				return;
			case 'GET /assets/fixture-app.js':
				reply(response, 200, { 'content-type': 'text/javascript; charset=utf-8' }, assets.bundleJs);
				return;
			case 'GET /assets/fonts/inter.woff2':
				reply(response, 200, { 'content-type': 'font/woff2' }, assets.interFont);
				return;
			case 'GET /assets/fonts/jetbrains-mono.woff2':
				reply(response, 200, { 'content-type': 'font/woff2' }, assets.jetbrainsMonoFont);
				return;
			case `POST ${fixtureDecisionPath}`: {
				let decoded: unknown;
				try {
					decoded = JSON.parse(await readRequestBody(request));
				} catch {
					reply(response, 400, { 'content-type': 'application/json' }, '{"ok":false}');
					return;
				}
				if (!props.acceptDecision(decoded)) {
					reply(response, 400, { 'content-type': 'application/json' }, '{"ok":false}');
					return;
				}
				decisions.push(decoded);
				reply(response, 200, { 'content-type': 'application/json' }, '{"ok":true}');
				return;
			}
			default:
				reply(response, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'Not found');
		}
	};

	const server: Server = createServer((request, response) => {
		response.on('finish', () => {
			requests.push({
				method: request.method ?? 'GET',
				path: request.url ?? '/',
				host: request.headers.host ?? null,
				status: response.statusCode,
			});
		});
		void handle(request, response).catch(() => {
			if (!response.headersSent) reply(response, 500, { 'content-type': 'text/plain' }, 'error');
			else response.destroy();
		});
	});
	await new Promise<void>((resolveListen, rejectListen) => {
		server.once('error', rejectListen);
		server.listen(0, '127.0.0.1', resolveListen);
	});
	const address = server.address();
	if (address === null || typeof address === 'string') {
		server.close();
		throw new Error('Fixture surface server did not bind to an IPv4 port');
	}
	return {
		origin: `http://127.0.0.1:${String(address.port)}`,
		requests: (): readonly LoopbackRequestRecord[] => [...requests],
		decisions: (): readonly unknown[] => [...decisions],
		close: (): Promise<void> =>
			new Promise((resolveClose, rejectClose) => {
				server.closeAllConnections();
				server.close((error) => {
					if (error !== undefined) rejectClose(error);
					else resolveClose();
				});
			}),
	};
}
