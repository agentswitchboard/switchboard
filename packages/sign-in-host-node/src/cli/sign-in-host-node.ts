#!/usr/bin/env node
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { PassThrough } from 'node:stream';
import { parseArgs } from 'node:util';

import {
	createOrganizationPolicyDigestOperations,
	createOrganizationRosterOperations,
} from '@agent-collaboration/sign-in-core';
import {
	createProviderRequestState,
	createSignInProvider,
} from '@agent-collaboration/sign-in-core/better-auth';
import { z } from 'zod';

import { createCentralUnixTransport } from '#sign-in-host-node/central-unix-transport';
import {
	loadSignInSettings,
	signInIssuePaths,
	type SignInDiagnosticPaths,
} from '#sign-in-host-node/cli/load-sign-in-settings';
import { openNodeSignInDatabase } from '#sign-in-host-node/sign-in-database';
import {
	createNodeSignInConfiguration,
	nodeSignInSettingsSchema,
	startNodeSignInHost,
	type NodeSignInHost,
} from '#sign-in-host-node/sign-in-node-host';
import {
	isPrivateSocketDirectory,
	pinPasskeyRelyingPartyId,
} from '#sign-in-host-node/sign-in-startup-guards';

function writeFailure(error: string, paths: SignInDiagnosticPaths, exitCode: 1 | 2): void {
	process.stderr.write(`${JSON.stringify({ error, paths })}\n`, (): never =>
		process.exit(exitCode),
	);
}

function parseConfigPath(args: readonly string[]): string | undefined {
	const [command, ...options] = args;
	if (
		command !== 'serve' &&
		command !== 'advance-organization-policy-digest' &&
		command !== 'verify-organization-policy-digest-completeness' &&
		command !== 'backfill-organization-roster' &&
		command !== 'verify-organization-roster-completeness'
	)
		return undefined;
	try {
		const parsed = parseArgs({
			args: options,
			options: { config: { type: 'string' } },
			tokens: true,
		});
		return parsed.tokens.length === 1 && parsed.values.config !== ''
			? parsed.values.config
			: undefined;
	} catch {
		return undefined;
	}
}

function rejectedSettingsPaths(settings: unknown): SignInDiagnosticPaths {
	try {
		const parsed = nodeSignInSettingsSchema.safeParse(settings);
		return parsed.success ? [] : signInIssuePaths(parsed.error);
	} catch (error) {
		return error instanceof z.ZodError ? signInIssuePaths(error) : [];
	}
}

async function withOperatorConfiguration(
	configPath: string,
	run: (
		configuration: ReturnType<typeof createNodeSignInConfiguration>,
		centralSocketPath: string,
	) => Promise<void>,
): Promise<void> {
	const loaded = await loadSignInSettings(configPath);
	if (loaded.kind === 'refused') return writeFailure(loaded.error, loaded.paths, 2);
	const parsed = nodeSignInSettingsSchema.safeParse(loaded.settings);
	if (!parsed.success)
		return writeFailure('invalid-configuration', signInIssuePaths(parsed.error), 2);
	const settings = parsed.data;
	if (!(await isPrivateSocketDirectory(settings.centralSocketPath)))
		return writeFailure('central-socket-directory-refused', [['centralSocketPath']], 2);
	// A mistyped state directory must not create an empty database and pass the audit.
	const file = await stat(join(settings.stateDirectory, 'sign-in.sqlite')).catch(() => undefined);
	if (!file?.isFile() || file.size === 0) return writeFailure('database-error', [], 1);
	if (!(await pinPasskeyRelyingPartyId(settings.stateDirectory, settings.configuration.issuer)))
		return writeFailure('passkey-relying-party-changed', [], 2);
	const opened = await openNodeSignInDatabase({ stateDirectory: settings.stateDirectory });
	if (opened.kind === 'unavailable') return writeFailure(opened.reason, [], 1);
	try {
		const configuration = createNodeSignInConfiguration({
			settings,
			database: opened.database,
			log: () => undefined,
		});
		await run(configuration, settings.centralSocketPath);
	} finally {
		opened.database.close();
	}
}

async function runRosterCommand(
	command: 'backfill-organization-roster' | 'verify-organization-roster-completeness',
	configPath: string,
): Promise<void> {
	return withOperatorConfiguration(configPath, async (configuration, centralSocketPath) => {
		const operations = createOrganizationRosterOperations({
			...configuration,
			transport: createCentralUnixTransport(centralSocketPath),
			native: (deadlines) =>
				createSignInProvider({
					...configuration,
					platform: { ...configuration.platform, deadlines },
					authority: { kind: 'public' },
					requestState: createProviderRequestState(),
				}).api,
		});
		const result =
			command === 'backfill-organization-roster'
				? await operations.backfillOrganizationRoster()
				: await operations.verifyOrganizationRosterCompleteness();
		const incomplete =
			'failed' in result
				? result.failed.length > 0
				: result.missingFromRoster.length > 0 ||
					result.digestErrors.length > 0 ||
					result.rosterErrors.length > 0;
		process.stdout.write(`${JSON.stringify(result)}\n`);
		process.exitCode = incomplete ? 1 : 0;
	});
}

async function runPolicyDigestCommand(
	command: 'advance-organization-policy-digest' | 'verify-organization-policy-digest-completeness',
	configPath: string,
): Promise<void> {
	return withOperatorConfiguration(configPath, async (configuration) => {
		const operations = createOrganizationPolicyDigestOperations({
			...configuration,
			native: () =>
				createSignInProvider({
					...configuration,
					authority: { kind: 'public' },
					requestState: createProviderRequestState(),
				}).api,
		});
		if (command === 'advance-organization-policy-digest') {
			const result = await operations.advanceOrganizationPolicyDigest();
			process.stdout.write(`${JSON.stringify(result)}\n`);
			process.exitCode =
				result.failed.length === 0 &&
				result.stillPendingOrganizationIds.length === 0 &&
				result.missingFenceOrganizationIds.length === 0 &&
				result.orphanActiveFenceOrganizationIds.length === 0
					? 0
					: 1;
			return;
		}
		const result = await operations.verifyOrganizationPolicyDigestCompleteness();
		process.stdout.write(`${JSON.stringify(result)}\n`);
		process.exitCode =
			result.mismatchedDigestOrganizationIds.length === 0 &&
			result.unacknowledgedReadyOrganizationIds.length === 0 &&
			result.missingFenceOrganizationIds.length === 0 &&
			result.orphanActiveFenceOrganizationIds.length === 0
				? 0
				: 1;
	});
}

async function runSignInHost(args: readonly string[]): Promise<void> {
	if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
		process.stdout.write(
			[
				'Usage: sign-in-host-node serve --config <sign-in.jsonc>',
				'       sign-in-host-node backfill-organization-roster --config <sign-in.jsonc>',
				'       sign-in-host-node verify-organization-roster-completeness --config <sign-in.jsonc>',
				'       sign-in-host-node advance-organization-policy-digest --config <sign-in.jsonc>',
				'       sign-in-host-node verify-organization-policy-digest-completeness --config <sign-in.jsonc>',
				'',
			].join('\n'),
		);
		return;
	}
	const configPath = parseConfigPath(args);
	if (configPath === undefined) return writeFailure('invalid-arguments', [], 2);
	const command = args[0];
	if (
		command === 'advance-organization-policy-digest' ||
		command === 'verify-organization-policy-digest-completeness'
	) {
		return runPolicyDigestCommand(command, configPath).catch((error: unknown) => {
			if (error instanceof z.ZodError)
				return writeFailure('invalid-configuration', signInIssuePaths(error), 2);
			return writeFailure('policy-digest-operation-unavailable', [], 1);
		});
	}
	if (
		command === 'backfill-organization-roster' ||
		command === 'verify-organization-roster-completeness'
	) {
		return runRosterCommand(command, configPath).catch((error: unknown) => {
			if (error instanceof z.ZodError)
				return writeFailure('invalid-configuration', signInIssuePaths(error), 2);
			return writeFailure('roster-operation-unavailable', [], 1);
		});
	}

	let host: NodeSignInHost | undefined;
	let stopping = false;
	// Keep startup logs private until a listener exists. A failed start emits just its diagnostic.
	const startupOutput = new PassThrough();
	function removeSignalHandlers(): void {
		process.off('SIGTERM', onSignal);
		process.off('SIGINT', onSignal);
	}
	async function closeHost(startedHost: NodeSignInHost): Promise<void> {
		try {
			await startedHost.close();
			await new Promise<void>((resolve) => {
				process.stdout.write('', (): void => resolve());
			});
			await new Promise<void>((resolve) => {
				process.stderr.write('', (): void => resolve());
			});
			process.exit(0);
		} catch {
			writeFailure('listener-error', [], 1);
		} finally {
			removeSignalHandlers();
		}
	}
	function onSignal(): void {
		if (stopping) process.exit(1);
		stopping = true;
		if (host !== undefined) void closeHost(host);
	}
	process.on('SIGTERM', onSignal);
	process.on('SIGINT', onSignal);
	try {
		const loaded = await loadSignInSettings(configPath);
		if (loaded.kind === 'refused') return writeFailure(loaded.error, loaded.paths, 2);
		const started = await startNodeSignInHost({ settings: loaded.settings, output: startupOutput });
		if (started.kind === 'unavailable') {
			const reason = started.reason;
			switch (reason) {
				case 'database-error':
				case 'listener-error':
					return writeFailure(reason, [], 1);
				case 'invalid-configuration':
					return writeFailure(reason, rejectedSettingsPaths(loaded.settings), 2);
				case 'composer-proxy-socket-directory-refused':
					return writeFailure(reason, [['composerProxySocketPath']], 2);
				case 'central-socket-directory-refused':
					return writeFailure(reason, [['centralSocketPath']], 2);
				case 'vault-oauth-socket-directory-refused':
					return writeFailure(reason, [['vaultOAuthSocketPath']], 2);
				case 'passkey-relying-party-changed':
					return writeFailure(reason, [], 2);
			}
		}
		host = started.host;
		startupOutput.pipe(process.stderr, { end: false });
		if (stopping) return await closeHost(host);
		const socketPath = String(loaded.centralSocketPath)
			.replaceAll('\r', '\\r')
			.replaceAll('\n', '\\n');
		process.stdout.write(
			`sign-in listening: ${host.address.origin} (central socket ${socketPath})\n`,
		);
	} finally {
		if (host === undefined) {
			startupOutput.destroy();
			removeSignalHandlers();
		}
	}
}

void runSignInHost(process.argv.slice(2)).catch((): void => writeFailure('listener-error', [], 1));
