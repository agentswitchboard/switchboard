import type { WorkerOptions, Miniflare } from 'miniflare';
import { z } from 'zod';

import {
	operatorPins,
	signRecoveryCall,
} from '#sign-in-test-support/signing-keys/recovery-operator';
import { controlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';
import {
	signingSettings,
	genesisRequest,
} from '#sign-in-test-support/test-fixtures/signing-key-settings';
export { signingSettings, genesisRequest };
export const signingBindings = {
	SIGN_IN_RECOVERY_OPERATOR_PUBLIC_KEYS: JSON.stringify(operatorPins),
	SIGN_IN_DB_IDENTITY: signingSettings.dbIdentity,
	SIGN_IN_KEY_WRAP_KEK_SLOT_A: JSON.stringify(signingSettings.keyWrapKekSlotA),
};
export function recoveryCaller(worker: string): WorkerOptions {
	return {
		config: {
			name: 'signing-key-caller',
			compatibilityDate: '2026-08-15',
			manifest: {
				mainModule: 'caller.mjs',
				modules: {
					'caller.mjs': {
						type: 'esm',
						contents: `export default {async fetch(request,env){
const {method,input,auth}=await request.json();
return Response.json(await env.ADMIN[method](auth,input));
 }};`,
					},
				},
			},
			env: { ADMIN: { type: 'worker', worker, exportName: 'SignInSigningKeyRecovery' } },
		},
	};
}
export async function invokeRecovery(
	runtime: Miniflare,
	method: string,
	input: unknown = {},
	targetId = signingSettings.dbIdentity,
	now: number = controlledSignInClock.now(),
	auth: unknown = signRecoveryCall({ action: method, payload: input, targetId, now }),
): Promise<unknown> {
	const caller = await runtime.getWorker('signing-key-caller');
	const response = await caller.fetch('https://fixture.invalid/', {
		method: 'POST',
		body: JSON.stringify({ method, input, auth }),
	});
	if (!response.ok) throw new Error('Recovery caller failed: ' + response.status);
	return response.json();
}
export async function initializeWorkerKeys(runtime: Miniflare): Promise<void> {
	z.object({ kind: z.enum(['committed', 'acknowledged-prior']) }).parse(
		await invokeRecovery(runtime, 'initializeEmptyStore', genesisRequest),
	);
}
