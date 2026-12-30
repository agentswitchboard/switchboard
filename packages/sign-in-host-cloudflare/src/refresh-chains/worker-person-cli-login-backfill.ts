import { runPersonCliLoginBackfill } from '@agent-collaboration/sign-in-core';

import { signInWorkerConfiguration } from '#sign-in-host-cloudflare/worker-configuration';

const isolateBackfill = { completed: false };

/**
 * Gives command-line logins from before migration 0009 their own row before this isolate can end
 * the browser session they still depend on. Each early request awaits its own run, because a
 * Worker request cannot wait on another request's I/O; the runs add nothing twice. A failed run
 * is logged and left to the next request.
 */
export async function ensurePersonCliLoginsAdopted(env: AuthWorkerEnv): Promise<void> {
	if (isolateBackfill.completed) return;
	const configuration = signInWorkerConfiguration(env);
	const result = await runPersonCliLoginBackfill({
		openDatabase: configuration.openDatabase,
		platform: configuration.platform,
	});
	if (result.kind === 'available') isolateBackfill.completed = true;
}
