#!/usr/bin/env node
import { PassThrough } from 'node:stream';

import { createNodeHostDiagnosticLogger } from '#node-host/host-observability/node-host-diagnostics';
import {
	configureProcessLogging,
	createPortalServerLogger,
} from '#node-host/host-observability/process-logging';
import { PortalConfigRefusal } from '#node-host/mcp-portal-server/node-portal-config';
import { startPortalDaemon } from '#node-host/mcp-portal-server/node-portal-daemon';
import { startNodeHost } from '#node-host/node-host-startup';

function refuse(error: string, code: 1 | 2, paths: readonly (readonly string[])[] = []): void {
	process.exitCode = code;
	process.stderr.write(JSON.stringify({ error, paths }) + '\n');
}

async function startLegacy(
	configPath: string,
): Promise<{ ready: { event: string; endpoint: string } | undefined; retire(): Promise<void> }> {
	const host = await startNodeHost({
		configPath,
		secrets: {
			resolve: async (secret) => {
				if (secret.source !== 'environment') throw new Error('Unsupported credential source');
				const value = process.env[secret.name];
				if (!value) throw new Error('Configured credential is unavailable');
				return value;
			},
		},
		onDiagnostic: createNodeHostDiagnosticLogger(createPortalServerLogger()),
	});
	return {
		ready: host.http ? { event: 'ready', endpoint: host.http.endpoint.href } : undefined,
		retire: host.retire,
	};
}

async function run(args: readonly string[]): Promise<void> {
	const portal = args[0] === 'portal';
	const options = portal ? args.slice(1) : args;
	if (options.length === 1 && (options[0] === '--help' || options[0] === '-h')) {
		process.stdout.write(
			'Usage: tool-host-node <configuration.jsonc>\n       tool-host-node portal --config <portal.jsonc>\n',
		);
		return;
	}
	const path = portal
		? options.length === 2 && options[0] === '--config'
			? options[1]
			: undefined
		: options.length === 1
			? options[0]
			: undefined;
	if (!path || path.startsWith('-')) return refuse('invalid-arguments', 2);
	const startup = new PassThrough();
	const logging = await configureProcessLogging({ stderr: startup });
	try {
		const host = portal ? await startPortalDaemon(path) : await startLegacy(path);
		startup.pipe(process.stderr, { end: false });
		async function retire(): Promise<void> {
			try {
				await host.retire();
			} finally {
				await logging.shutdown();
			}
		}
		let stopping = false;
		function stop(): void {
			if (stopping) return;
			stopping = true;
			void retire().catch(() => {
				process.exitCode = 1;
			});
		}
		process.once('SIGTERM', stop);
		process.once('SIGINT', stop);
		if (host.ready === undefined) process.stdin.once('end', stop);
		else process.stdout.write(JSON.stringify(host.ready) + '\n');
	} catch (error) {
		await logging.shutdown();
		startup.destroy();
		if (error instanceof PortalConfigRefusal)
			return refuse('invalid-configuration', 2, error.paths);
		if (
			error instanceof Error &&
			'code' in error &&
			(error.code === 'EACCES' || error.code === 'EPERM')
		)
			return refuse('permissions-refused', 2);
		if (
			!portal &&
			!(
				error instanceof Error &&
				'syscall' in error &&
				(error.syscall === 'listen' || error.syscall === 'bind' || error.syscall === 'getaddrinfo')
			)
		)
			return refuse('invalid-configuration', 2);
		refuse('listener-error', 1);
	}
}
await run(process.argv.slice(2)).catch(() => refuse('runtime-error', 1));
