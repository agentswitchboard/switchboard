import type { WorkerOptions, Miniflare } from 'miniflare';
import { z } from 'zod';
export const signingSettings = {
	dbIdentity: '019f0000-0000-7000-8000-000000000001',
	keyWrapKeks: [
		{
			kek_id: '019f0000-0000-7000-8000-000000000002',
			role: 'write',
			generation: 1,
			key_b64url: 'A'.repeat(43),
		},
	],
};
export const signingBindings = {
	SIGN_IN_DB_IDENTITY: signingSettings.dbIdentity,
	SIGN_IN_KEY_WRAP_KEKS: JSON.stringify(signingSettings.keyWrapKeks),
};
export const genesisRequest = { opId: '019f0000-0000-7000-8000-000000000003' };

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
 const {method,input}=await request.json();
 switch(method){
 case 'initializeEmptyStore':return Response.json(await env.ADMIN.initializeEmptyStore(input));
case 'status':return Response.json(await env.ADMIN.status());
case 'activate':return Response.json(await env.ADMIN.activate(input));
case 'stage':return Response.json(await env.ADMIN.stage(input));
case 'retire':return Response.json(await env.ADMIN.retire(input));
case 'revoke':return Response.json(await env.ADMIN.revoke(input));
case 'rewrap':return Response.json(await env.ADMIN.rewrap(input));
case 'fenceOldDatabase':return Response.json(await env.ADMIN.fenceOldDatabase(input));
case 'beginRecovery':return Response.json(await env.ADMIN.beginRecovery(input));
case 'completeRecovery':return Response.json(await env.ADMIN.completeRecovery(input));
case 'reSignOrganizationsForKeyChange':return Response.json(await env.ADMIN.reSignOrganizationsForKeyChange());
 default:return new Response(null,{status:404});
 }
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
	input?: unknown,
): Promise<unknown> {
	const caller = await runtime.getWorker('signing-key-caller');
	const response = await caller.fetch('https://fixture.invalid/', {
		method: 'POST',
		body: JSON.stringify({ method, input }),
	});
	if (!response.ok) throw new Error('Recovery caller failed: ' + response.status);
	return response.json();
}
export async function initializeWorkerKeys(runtime: Miniflare): Promise<void> {
	z.object({ kind: z.enum(['committed', 'acknowledged-prior']) }).parse(
		await invokeRecovery(runtime, 'initializeEmptyStore', genesisRequest),
	);
}
