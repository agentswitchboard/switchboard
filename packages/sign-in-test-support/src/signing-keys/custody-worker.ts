import { createCloudflareSignInPqCrypto } from '@agent-collaboration/sign-in-host-cloudflare';
import {
	createD1AtomicRunner,
	openSignInDatabase,
} from '@agent-collaboration/sign-in-host-cloudflare/configuration';

import {
	executeScenario,
	scenarioSchema,
	type DatabasePort,
} from '#sign-in-test-support/signing-keys/custody-scenarios';

function port(binding: AuthWorkerEnv['DB']): DatabasePort {
	const openDatabase = (): ReturnType<typeof openSignInDatabase> => openSignInDatabase(binding);
	return { openDatabase, runAtomically: createD1AtomicRunner(openDatabase) };
}
// Miniflare has no replicas. A reused session sees the pre-revocation copy for
// later custody reads. Fresh first-primary sessions and all writes hit the primary.
function simulateReplicaLag(
	primary: AuthWorkerEnv['DB'],
	replica: AuthWorkerEnv['DB'],
): AuthWorkerEnv['DB'] {
	return {
		prepare: primary.prepare.bind(primary),
		batch: primary.batch.bind(primary),
		exec: primary.exec.bind(primary),
		dump: primary.dump.bind(primary),
		withSession(constraint) {
			if (constraint !== 'first-primary') throw new Error('Expected primary session');
			const live = primary.withSession(constraint);
			const stale = replica.withSession(constraint);
			let first = true;
			return {
				batch: live.batch.bind(live),
				getBookmark: live.getBookmark.bind(live),
				prepare(query) {
					const routeToCopy =
						!first && /^select/iu.test(query) && query.includes('sign_in_signing_key_state');
					first = false;
					return (routeToCopy ? stale : live).prepare(query);
				},
			};
		},
	};
}
export default {
	async fetch(
		request: Request,
		env: { OLD: AuthWorkerEnv['DB']; RESTORED: AuthWorkerEnv['DB'] },
	): Promise<Response> {
		const command = scenarioSchema.parse(await request.json());
		const lag =
			command.kind === 'dual-slot' &&
			(command.history === 'release' || command.history === 'staleControl');
		const old = port(lag ? simulateReplicaLag(env.OLD, env.RESTORED) : env.OLD);
		const result = await executeScenario(
			{
				old,
				restored: port(env.RESTORED),
				pqCrypto: createCloudflareSignInPqCrypto(),
			},
			command,
		);
		return Response.json(result);
	},
};

export { SignInSigningKeyRecovery } from '@agent-collaboration/sign-in-host-cloudflare';
