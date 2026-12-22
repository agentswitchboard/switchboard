import { createInterface } from 'node:readline/promises';

import {
	bindPersonProofCrypto,
	fleetAdminCreateWords,
	type PersonLinkCallName,
} from '@agent-collaboration/sign-in-core';
import { createWebSignInCapabilities } from '@agent-collaboration/sign-in-platform-web';
import { z } from 'zod';

import { requireFleetTarget, type AuthTarget } from '#sign-in-owner-cli/auth-target';
import {
	runCreateWorkspaceCommand,
	runFleetAdminCommand,
	type FleetAdminCall,
	type FleetAdminOutcome,
} from '#sign-in-owner-cli/fleet/fleet-admin-command';
import {
	fleetCliSession,
	signInFleetCli,
	type FleetCliIo,
} from '#sign-in-owner-cli/fleet/fleet-credential';
import { postJsonWithNodeHttp } from '#sign-in-owner-cli/fleet/node-json-post';
import { openNodePersonLink } from '#sign-in-owner-cli/fleet/person-link-connection';
import {
	nodeSecurityCommandRunner,
	selectProofKeyStore,
	type ProofKeyStore,
} from '#sign-in-owner-cli/fleet/proof-key-store';

export const fleetCommands = [
	'fleet-login',
	'fleet-create-workspace',
	'fleet-workspace-lookup',
	'fleet-change-records',
] as const;
export type FleetCommand = (typeof fleetCommands)[number];
export function isFleetCommand(command: string | undefined): command is FleetCommand {
	return fleetCommands.some((candidate) => candidate === command);
}
export const deviceSignInUnavailable =
	"Device sign-in isn't available yet; use --no-browser to sign in from another machine's browser.";

export interface FleetCommandOptions {
	readonly 'operation-id'?: string | undefined;
	readonly name?: string | undefined;
	readonly description?: string | undefined;
	readonly 'workspace-id'?: string | undefined;
	readonly after?: string | undefined;
	readonly limit?: string | undefined;
	readonly 'no-browser'?: boolean | undefined;
	readonly 'memory-only'?: boolean | undefined;
}

/** The process's real effects; tests replace any of them. */
export interface FleetCliEnvironment {
	readonly io: FleetCliIo;
	readonly store: (target: { readonly issuer: string; readonly clientId: string }) => ProofKeyStore;
	readonly confirmSecondFactor: (confirmationUrl: string) => Promise<boolean>;
	readonly write: (line: string) => void;
}

export function nodeFleetCliEnvironment(props: {
	readonly noBrowser: boolean;
	readonly memoryOnly: boolean;
	readonly openBrowser: (url: string) => Promise<void>;
}): FleetCliEnvironment {
	const capabilities = createWebSignInCapabilities();
	const crypto = bindPersonProofCrypto(capabilities.crypto);
	const show = async (url: string): Promise<void> => {
		if (props.noBrowser) process.stdout.write(`AUTHORIZATION_URL=${url}\n`);
		else await props.openBrowser(url);
	};
	return {
		io: {
			fetch: async (input, init) => fetch(input, init),
			postJson: postJsonWithNodeHttp,
			openPersonLink: openNodePersonLink,
			now: () => capabilities.clock.now(),
			nextId: () => capabilities.ids.nextId(),
			crypto,
			browser: show,
		},
		store: ({ issuer, clientId }) =>
			selectProofKeyStore({
				platform: process.platform,
				memoryOnly: props.memoryOnly,
				runner: nodeSecurityCommandRunner,
				crypto,
				issuer,
				clientId,
				warn: (message) => process.stderr.write(`${message}\n`),
			}),
		async confirmSecondFactor(confirmationUrl): Promise<boolean> {
			if (props.noBrowser) process.stdout.write(`CONFIRMATION_URL=${confirmationUrl}\n`);
			else await props.openBrowser(confirmationUrl);
			process.stdout.write(
				'Central needs a recent second factor. Confirm it in the browser, then press Enter (type "cancel" to stop).\n',
			);
			const lines = createInterface({ input: process.stdin });
			try {
				const answer = await lines.question('');
				return answer.trim().toLowerCase() !== 'cancel';
			} catch {
				return false;
			} finally {
				lines.close();
			}
		},
		write: (line) => process.stdout.write(`${line}\n`),
	};
}

const changeRecordLimitSchema = z.coerce.number().int().min(1).max(100);

/** Runs one fleet command; returns the process exit code. No token or key is ever printed. */
export async function runFleetCommand(props: {
	readonly command: FleetCommand;
	readonly target: AuthTarget;
	readonly options: FleetCommandOptions;
	readonly environment: FleetCliEnvironment;
}): Promise<number> {
	const target = requireFleetTarget(props.target);
	const environment = props.environment;
	const store = environment.store({
		issuer: target.issuer,
		clientId: target.ownerFleetCliClientId,
	});
	const io = environment.io;
	if (props.command === 'fleet-login') {
		await signInFleetCli({ target, store, io });
		environment.write(`Fleet credential ready (${store.custody}).`);
		return 0;
	}
	const session = await fleetCliSession({ target, store, io });
	const command = {
		target,
		store,
		session,
		io,
		confirmSecondFactor: async (): Promise<boolean> =>
			environment.confirmSecondFactor(new URL('/owner-ready', target.issuer).toString()),
	};
	const run = async <Name extends PersonLinkCallName>(
		request: FleetAdminCall<Name>,
	): Promise<FleetAdminOutcome<Name>> => runFleetAdminCommand({ ...command, request });
	const options = props.options;
	switch (props.command) {
		case 'fleet-create-workspace': {
			const operationId = z.uuidv7().parse(options['operation-id']);
			const outcome = await runCreateWorkspaceCommand({
				...command,
				body: {
					operationId,
					name: z.string().parse(options.name),
					description: options.description ?? '',
				},
			});
			if (outcome.kind === 'answered' && outcome.answer.result === 'refused') {
				const reason = outcome.answer.reason.kind;
				if (reason === 'nameInUse' || reason === 'conflict') {
					environment.write(fleetAdminCreateWords[reason]);
					return 2;
				}
			}
			return report(
				environment,
				outcome,
				`Repeat the command with --operation-id ${operationId}; it will not run twice.`,
			);
		}
		case 'fleet-workspace-lookup':
			return report(
				environment,
				await run({
					call: 'lookupOrganizationWorkspace',
					body: { workspaceId: z.uuidv7().parse(options['workspace-id']) },
				}),
				'Repeat the command.',
			);
		case 'fleet-change-records':
			return report(
				environment,
				await run({
					call: 'readOrganizationChangeRecords',
					body: {
						after: options.after ?? null,
						limit: options.limit === undefined ? 100 : changeRecordLimitSchema.parse(options.limit),
					},
				}),
				'Repeat the command.',
			);
		default:
			return unreachableCommand(props.command);
	}
}

/**
 * Prints one outcome; a refusal by central or the link exits 2, no answer (or an unconfirmed
 * collision, which the same operation may repeat) exits 1.
 */
function report<Name extends PersonLinkCallName>(
	environment: FleetCliEnvironment,
	outcome: FleetAdminOutcome<Name>,
	repeat: string,
): number {
	switch (outcome.kind) {
		case 'answered':
			environment.write(JSON.stringify(outcome.answer));
			return 'result' in outcome.answer && outcome.answer.result === 'refused' ? 2 : 0;
		case 'created-earlier':
			environment.write(fleetAdminCreateWords.created);
			environment.write(JSON.stringify({ workspace: outcome.workspace }));
			return 0;
		case 'name-in-use-unconfirmed':
			environment.write(
				`Central could not confirm whether this operation already created the workspace. ${repeat}`,
			);
			return 1;
		case 'link-refused':
			environment.write(`Central refused the call (${outcome.reason.kind}).`);
			return 2;
		case 'not-confirmed':
			environment.write('Not confirmed; nothing was retried.');
			return 2;
		case 'unauthenticated':
			environment.write('Central refused the fleet credential; run fleet-login again.');
			return 1;
		case 'unknown':
			environment.write(`Central did not answer. ${repeat}`);
			return 1;
		default:
			return unreachableOutcome(outcome);
	}
}

function unreachableOutcome(_outcome: never): never {
	throw new Error('Unknown fleet admin outcome');
}

function unreachableCommand(_command: never): never {
	throw new Error('Unknown fleet command');
}
