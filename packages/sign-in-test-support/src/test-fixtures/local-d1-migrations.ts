import { existsSync } from 'node:fs';
import path from 'node:path';

import {
	localD1MigrationAbortMessage,
	localSignInCompatibilityDate,
	localSignInDatabaseId,
	runLiveLocalSignInMigrations,
	writeLocalSignInWranglerConfig,
	type MigrationCommandOverride,
} from '#sign-in-test-support/test-fixtures/local-d1-migration-process';
import {
	tryCopyPrebuiltLocalD1Template,
	type PrebuiltLocalD1TemplateCopyHooks,
} from '#sign-in-test-support/test-fixtures/local-d1-migration-template';
import {
	StartupAbortedError,
	StartupCleanupError,
} from '#sign-in-test-support/test-fixtures/startup-abort-race';

export { localSignInCompatibilityDate, localSignInDatabaseId, type MigrationCommandOverride };

export type LocalD1MigrationLiveReason =
	| 'bypass-template'
	| 'command-override'
	| 'spawn-callback'
	| 'custom-migrations-folder'
	| 'existing-state-upgrade'
	| 'template-unavailable-or-invalid';

export type LocalD1MigrationTraceEvent =
	| {
			readonly event: 'local-d1-migration';
			readonly mode: 'template-copy';
			readonly reason: 'verified-template';
	  }
	| {
			readonly event: 'local-d1-migration';
			readonly mode: 'live-wrangler';
			readonly reason: LocalD1MigrationLiveReason;
	  };

type TemplateEligibility =
	| { readonly eligible: true }
	| {
			readonly eligible: false;
			readonly reason: Exclude<LocalD1MigrationLiveReason, 'template-unavailable-or-invalid'>;
	  };

function emitLocalD1MigrationTrace(trace: LocalD1MigrationTraceEvent): void {
	if (process.env.SWITCHBOARD_D1_TEMPLATE_TRACE !== '1') return;
	process.stdout.write(`${JSON.stringify(trace)}\n`);
}

function resolveTemplateCopyEligibility(props: {
	readonly repositoryRoot: string;
	readonly persistRoot: string;
	readonly migrationsFolder?: string;
	readonly migrationCommandOverride?: MigrationCommandOverride;
	readonly onProcessSpawned?: (pid: number) => void;
	readonly bypassTemplate?: boolean;
}): TemplateEligibility {
	if (props.bypassTemplate === true) return { eligible: false, reason: 'bypass-template' };
	if (props.migrationCommandOverride !== undefined) {
		return { eligible: false, reason: 'command-override' };
	}
	if (props.onProcessSpawned !== undefined) return { eligible: false, reason: 'spawn-callback' };
	if (
		props.migrationsFolder !== undefined &&
		path.resolve(props.migrationsFolder) !==
			path.resolve(props.repositoryRoot, 'packages/sign-in-core/drizzle')
	) {
		return { eligible: false, reason: 'custom-migrations-folder' };
	}
	if (existsSync(props.persistRoot)) return { eligible: false, reason: 'existing-state-upgrade' };
	return { eligible: true };
}

/** Wrangler applies the checked-in migrations before the test Worker can serve. */
export async function applyLocalSignInMigrations(props: {
	readonly repositoryRoot: string;
	readonly runtimeDirectory: string;
	readonly migrationsFolder?: string;
	readonly signal?: AbortSignal;
	readonly migrationCommandOverride?: MigrationCommandOverride;
	readonly onProcessSpawned?: (pid: number) => void;
	readonly bypassTemplate?: boolean;
	readonly templateCopyHooks?: PrebuiltLocalD1TemplateCopyHooks;
}): Promise<string> {
	if (props.signal?.aborted) throw new StartupAbortedError(localD1MigrationAbortMessage);
	const persistRoot = path.join(props.runtimeDirectory, 'state');
	const configPath = await writeLocalSignInWranglerConfig({
		repositoryRoot: props.repositoryRoot,
		runtimeDirectory: props.runtimeDirectory,
		...(props.migrationsFolder === undefined ? {} : { migrationsFolder: props.migrationsFolder }),
	});
	if (props.signal?.aborted) throw new StartupAbortedError(localD1MigrationAbortMessage);

	const eligibility = resolveTemplateCopyEligibility({
		repositoryRoot: props.repositoryRoot,
		persistRoot,
		...(props.migrationsFolder === undefined ? {} : { migrationsFolder: props.migrationsFolder }),
		...(props.migrationCommandOverride === undefined
			? {}
			: { migrationCommandOverride: props.migrationCommandOverride }),
		...(props.onProcessSpawned === undefined ? {} : { onProcessSpawned: props.onProcessSpawned }),
		...(props.bypassTemplate === undefined ? {} : { bypassTemplate: props.bypassTemplate }),
	});

	let liveReason: LocalD1MigrationLiveReason;
	if (eligibility.eligible) {
		const copied = await tryCopyPrebuiltLocalD1Template({
			repositoryRoot: props.repositoryRoot,
			runtimeDirectory: props.runtimeDirectory,
			persistRoot,
			...(props.signal === undefined ? {} : { signal: props.signal }),
			...(props.templateCopyHooks === undefined ? {} : { hooks: props.templateCopyHooks }),
		});
		if (copied) {
			emitLocalD1MigrationTrace({
				event: 'local-d1-migration',
				mode: 'template-copy',
				reason: 'verified-template',
			});
			return path.join(persistRoot, 'v3');
		}
		if (existsSync(persistRoot)) {
			throw new StartupCleanupError(
				'Refusing live D1 migration fallback into contaminated persistRoot',
				[new Error(`Destination unexpectedly exists before live fallback: ${persistRoot}`)],
				new Error('Local D1 template copy did not leave a clean destination'),
			);
		}
		liveReason = 'template-unavailable-or-invalid';
	} else {
		liveReason = eligibility.reason;
	}

	emitLocalD1MigrationTrace({
		event: 'local-d1-migration',
		mode: 'live-wrangler',
		reason: liveReason,
	});
	return await runLiveLocalSignInMigrations({
		repositoryRoot: props.repositoryRoot,
		runtimeDirectory: props.runtimeDirectory,
		configPath,
		persistRoot,
		...(props.signal === undefined ? {} : { signal: props.signal }),
		...(props.migrationCommandOverride === undefined
			? {}
			: { migrationCommandOverride: props.migrationCommandOverride }),
		...(props.onProcessSpawned === undefined ? {} : { onProcessSpawned: props.onProcessSpawned }),
	});
}
