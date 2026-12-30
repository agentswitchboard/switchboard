import { runPersonCliLoginBackfill } from '@agent-collaboration/sign-in-core';

import { signInWorkerConfiguration } from '#sign-in-host-cloudflare/worker-configuration';

const isolateBackfill = { completed: false };

/**
 * Gives command-line logins from before migration 0009 their own row before this isolate can end
 * the browser session they still depend on. Each early request awaits its own run, because a
 * Worker request cannot wait on another request's I/O; the runs add nothing twice. After a failed
 * run the caller must refuse, or a sign-out could erase the link the adoption needs; the next
 * request tries again.
 */
export async function ensurePersonCliLoginsAdopted(
	env: AuthWorkerEnv,
): Promise<'ready' | 'unavailable'> {
	if (isolateBackfill.completed) return 'ready';
	const configuration = signInWorkerConfiguration(env);
	const result = await runPersonCliLoginBackfill({
		openDatabase: configuration.openDatabase,
		platform: configuration.platform,
	});
	if (result.kind === 'store-unavailable') return 'unavailable';
	isolateBackfill.completed = true;
	return 'ready';
}
