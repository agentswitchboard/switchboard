#!/usr/bin/env node
import { composerCommand } from '../node-command.js';
import { privateComposerSocketDirectory, startComposerUnixServer } from '../node-unix-server.js';

function refuse(error: string, exitCode: 1 | 2): void {
	process.stderr.write(JSON.stringify({ error, paths: [] }) + '\n');
	process.exitCode = exitCode;
}

async function run(): Promise<void> {
	const command = composerCommand(process.argv.slice(2), process.env);
	if (command.kind === 'help') {
		process.stdout.write('Usage: composer-proxy-node serve --socket <absolute-socket-path>\n');
		return;
	}
	if (command.kind === 'refused') return refuse(command.error, 2);
	const { socketPath, env } = command;
	if (!(await privateComposerSocketDirectory(socketPath)))
		return refuse('socket-directory-refused', 2);
	const server = await startComposerUnixServer(socketPath, env);
	function stop(): void {
		void server.close().catch(() => {
			process.exitCode = 1;
		});
	}
	process.once('SIGINT', stop);
	process.once('SIGTERM', stop);
	process.stdout.write(
		JSON.stringify({ event: 'ready', kind: 'composer-proxy', socketPath }) + '\n',
	);
}
await run().catch(() => refuse('listener-error', 1));
