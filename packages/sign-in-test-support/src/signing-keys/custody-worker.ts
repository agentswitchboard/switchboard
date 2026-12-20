import { createCloudflareSignInPqCrypto } from '@agent-collaboration/sign-in-host-cloudflare';

import {
	executeScenario,
	scenarioSchema,
	type DatabasePort,
} from '#sign-in-test-support/signing-keys/custody-scenarios';

import {
	openSignInDatabase,
	createD1AtomicRunner,
} from '../../../sign-in-host-cloudflare/src/sign-in-database';
function port(binding: AuthWorkerEnv['DB']): DatabasePort {
	const openDatabase = (): ReturnType<typeof openSignInDatabase> => openSignInDatabase(binding);
	return { openDatabase, runAtomically: createD1AtomicRunner(openDatabase) };
}
export default {
	async fetch(
		request: Request,
		env: { OLD: AuthWorkerEnv['DB']; RESTORED: AuthWorkerEnv['DB'] },
	): Promise<Response> {
		const command = scenarioSchema.parse(await request.json());
		const result = await executeScenario(
			{
				old: port(env.OLD),
				restored: port(env.RESTORED),
				pqCrypto: createCloudflareSignInPqCrypto(),
			},
			command,
		);
		return Response.json(result);
	},
};
