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
import { tryCopyPrebuiltLocalD1Template } from '#sign-in-test-support/test-fixtures/local-d1-migration-template';
import { StartupAbortedError } from '#sign-in-test-support/test-fixtures/startup-abort-race';

export { localSignInCompatibilityDate, localSignInDatabaseId, type MigrationCommandOverride };

function isTemplateCopyEligible(props: {
	readonly repositoryRoot: string;
	readonly persistRoot: string;
	readonly migrationsFolder?: string;
	readonly migrationCommandOverride?: MigrationCommandOverride;
	readonly onProcessSpawned?: (pid: number) => void;
	readonly bypassTemplate?: boolean;
}): boolean {
	if (props.bypassTemplate === true) return false;
	if (props.migrationCommandOverride !== undefined) return false;
	if (props.onProcessSpawned !== undefined) return false;
	if (
		props.migrationsFolder !== undefined &&
		path.resolve(props.migrationsFolder) !==
			path.resolve(props.repositoryRoot, 'packages/sign-in-core/drizzle')
	) {
		return false;
	}
	if (existsSync(props.persistRoot)) return false;
	return true;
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
}): Promise<string> {
	if (props.signal?.aborted) throw new StartupAbortedError(localD1MigrationAbortMessage);
	const persistRoot = path.join(props.runtimeDirectory, 'state');
	const configPath = await writeLocalSignInWranglerConfig({
		repositoryRoot: props.repositoryRoot,
		runtimeDirectory: props.runtimeDirectory,
		...(props.migrationsFolder === undefined ? {} : { migrationsFolder: props.migrationsFolder }),
	});
	if (props.signal?.aborted) throw new StartupAbortedError(localD1MigrationAbortMessage);

	if (
		isTemplateCopyEligible({
			repositoryRoot: props.repositoryRoot,
			persistRoot,
			...(props.migrationsFolder === undefined ? {} : { migrationsFolder: props.migrationsFolder }),
			...(props.migrationCommandOverride === undefined
				? {}
				: { migrationCommandOverride: props.migrationCommandOverride }),
			...(props.onProcessSpawned === undefined ? {} : { onProcessSpawned: props.onProcessSpawned }),
			...(props.bypassTemplate === undefined ? {} : { bypassTemplate: props.bypassTemplate }),
		})
	) {
		const copied = await tryCopyPrebuiltLocalD1Template({
			repositoryRoot: props.repositoryRoot,
			runtimeDirectory: props.runtimeDirectory,
			persistRoot,
			...(props.signal === undefined ? {} : { signal: props.signal }),
		});
		if (copied) {
			return path.join(persistRoot, 'v3');
		}
	}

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
