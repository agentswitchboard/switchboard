import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { RunPairCommand } from '#sign-in-host-node/pair/pair-commands';
import { hasFileError } from '#sign-in-host-node/pair/pair-files';
import { PairRefusal, pairPaths, type PairSettings } from '#sign-in-host-node/pair/pair-settings';

export interface PairService {
	readonly label: string;
	readonly program: string;
	readonly args: readonly string[];
	readonly workingDirectory: string;
	readonly port: number;
}

export function pairServices(
	settings: PairSettings,
	signInRunner: string,
): readonly [PairService, PairService] {
	const prefix = `dev.switchboard.pair.${settings.name}`;
	const paths = pairPaths(settings.root);
	return [
		{
			label: `${prefix}.central`,
			program: settings.centralBinary,
			args: ['central', 'serve', '--config', paths.centralConfig],
			workingDirectory: paths.centralDirectory,
			port: settings.ports.central,
		},
		{
			label: `${prefix}.signin`,
			program: settings.nodeBinary,
			args: [signInRunner, 'serve', '--config', paths.signInConfig],
			workingDirectory: paths.signInDirectory,
			port: settings.ports.signIn,
		},
	];
}

function xmlString(value: string): string {
	return `<string>${value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</string>`;
}

export function renderLaunchAgent(service: PairService): string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	${xmlString(service.label)}
	<key>ProgramArguments</key>
	<array>
		${[service.program, ...service.args].map(xmlString).join('\n\t\t')}
	</array>
	<key>WorkingDirectory</key>
	${xmlString(service.workingDirectory)}
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<true/>
	<key>StandardOutPath</key>
	${xmlString(join(service.workingDirectory, 'stdout.log'))}
	<key>StandardErrorPath</key>
	${xmlString(join(service.workingDirectory, 'stderr.log'))}
</dict>
</plist>
`;
}

export type LaunchAgentStatus =
	| { readonly kind: 'unloaded'; readonly label: string }
	| {
			readonly kind: 'loaded';
			readonly label: string;
			readonly owned: boolean;
			readonly pid: number | null;
			readonly lastExitStatus: string | null;
	  };

export interface LaunchAgents {
	readonly inspect: (service: PairService) => Promise<LaunchAgentStatus>;
	readonly install: (service: PairService) => Promise<void>;
	readonly bootstrap: (service: PairService) => Promise<'started' | 'already-loaded'>;
	readonly bootout: (service: PairService) => Promise<void>;
}

function plistPath(home: string, service: PairService): string {
	return join(home, 'Library', 'LaunchAgents', `${service.label}.plist`);
}

export async function writeLaunchAgent(home: string, service: PairService): Promise<void> {
	const path = plistPath(home, service);
	const contents = renderLaunchAgent(service);
	await mkdir(dirname(path), { recursive: true, mode: 0o700 });
	try {
		await writeFile(path, contents, { mode: 0o600, flag: 'wx' });
	} catch (error) {
		if (!hasFileError(error, 'EEXIST')) throw error;
		if ((await readFile(path, 'utf8')) !== contents)
			throw new PairRefusal(
				`LaunchAgent plist already has a different definition: ${service.label}.`,
			);
	}
}

export function createLaunchAgents(home: string, uid: number, run: RunPairCommand): LaunchAgents {
	const domain = `gui/${uid}`;
	const launchctl = '/bin/launchctl';
	async function inspect(service: PairService): Promise<LaunchAgentStatus> {
		const result = await run(launchctl, ['print', `${domain}/${service.label}`]);
		if (
			result.kind === 'returned' &&
			result.code !== 0 &&
			result.stderr.includes(`Could not find service "${service.label}"`)
		)
			return { kind: 'unloaded', label: service.label };
		if (result.kind !== 'returned' || result.code !== 0)
			throw new Error(
				`Could not inspect LaunchAgent ${service.label}. Use a logged-in macOS user.`,
			);
		const text = result.stdout;
		const args = /^\s*arguments = \{\s*\n([\s\S]*?)^\s*\}/mu
			.exec(text)?.[1]
			?.trim()
			.split('\n')
			.map((argument) => argument.trim());
		const expectedArgs = [service.program, ...service.args];
		const path = /^\s*path = ([^\r\n]+)$/mu.exec(text)?.[1];
		const program = /^\s*program = ([^\r\n]+)$/mu.exec(text)?.[1];
		const pid = /^\s*pid = (\d+)$/mu.exec(text)?.[1];
		return {
			kind: 'loaded',
			label: service.label,
			owned:
				path === plistPath(home, service) &&
				program === service.program &&
				args?.length === expectedArgs.length &&
				args.every((argument, index) => argument === expectedArgs[index]),
			pid: pid === undefined ? null : Number(pid),
			lastExitStatus: /^\s*last exit (?:code|status) = ([^\r\n]+)$/mu.exec(text)?.[1] ?? null,
		};
	}
	return {
		inspect,
		install: (service) => writeLaunchAgent(home, service),
		async bootstrap(service): Promise<'started' | 'already-loaded'> {
			const result = await run(launchctl, ['bootstrap', domain, plistPath(home, service)]);
			if (result.kind !== 'returned' || result.code !== 0) {
				const state = await inspect(service);
				if (state.kind === 'loaded' && state.owned) return 'already-loaded';
				throw new Error(`Could not load LaunchAgent ${service.label}.`);
			}
			return 'started';
		},
		async bootout(service): Promise<void> {
			const state = await inspect(service);
			if (state.kind === 'unloaded') return;
			assertOwnAgent(state);
			const result = await run(launchctl, ['bootout', `${domain}/${service.label}`]);
			if (result.kind !== 'returned' || result.code !== 0) {
				if ((await inspect(service)).kind === 'unloaded') return;
				throw new Error(`Could not stop LaunchAgent ${service.label}.`);
			}
		},
	};
}

export function assertOwnAgent(state: LaunchAgentStatus): void {
	if (state.kind === 'loaded' && !state.owned)
		throw new PairRefusal(`LaunchAgent label has a different definition: ${state.label}.`);
}
