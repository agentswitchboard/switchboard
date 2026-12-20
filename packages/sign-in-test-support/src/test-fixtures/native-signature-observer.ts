import { AsyncLocalStorage } from 'node:async_hooks';

import { z } from 'zod';

export interface SignedAgentProjection {
	readonly signed: true;
	readonly clientId: string;
	readonly organizationId: string | null;
	readonly workspaceId: string | null;
}
interface SigningInvocation {
	readonly clientId: string;
	projection: SignedAgentProjection | null;
	readonly afterSigning?: () => void;
}
const invocations = new AsyncLocalStorage<SigningInvocation>();
const nativeSign = crypto.subtle.sign.bind(crypto.subtle);
const nativeVerify = crypto.subtle.verify.bind(crypto.subtle);
const verificationHolds = new AsyncLocalStorage<{ afterVerify?: () => Promise<void> }>();
const claimsSchema = z.object({
	client_id: z.string(),
	organization_id: z.string().optional(),
	workspace_id: z.string().optional(),
});

function decodeSegment(segment: string): unknown {
	const binary = atob(segment.replaceAll('-', '+').replaceAll('_', '/'));
	return JSON.parse(
		new TextDecoder().decode(Uint8Array.from(binary, (character) => character.charCodeAt(0))),
	);
}

function projectSigningInput(data: BufferSource, clientId: string): SignedAgentProjection | null {
	try {
		const [header, payload, extra] = new TextDecoder().decode(data).split('.');
		if (header === undefined || payload === undefined || extra !== undefined) return null;
		if (!z.object({ typ: z.literal('at+jwt') }).safeParse(decodeSegment(header)).success)
			return null;
		const claims = claimsSchema.safeParse(decodeSegment(payload));
		if (!claims.success || claims.data.client_id !== clientId) return null;
		return {
			signed: true,
			clientId,
			organizationId: claims.data.organization_id ?? null,
			workspaceId: claims.data.workspace_id ?? null,
		};
	} catch {
		return null;
	}
}

// Test artifact only. Preserve the native call, its arguments and its exact result.
// No key, signature or JWS input is retained; only the bounded projection is stored
// after successful native completion, and only in the armed invocation's scope.
crypto.subtle.sign = async (
	...parameters: Parameters<SubtleCrypto['sign']>
): Promise<ArrayBuffer> => {
	const signature = await nativeSign(...parameters);
	const invocation = invocations.getStore();
	if (invocation !== undefined) {
		const projection = projectSigningInput(parameters[2], invocation.clientId);
		if (projection !== null && invocation.projection === null) {
			invocation.projection = projection;
			invocation.afterSigning?.();
		}
	}
	return signature;
};

export function withNativeSigningObservation<TValue>(
	clientId: string,
	operation: () => Promise<TValue>,
	afterSigning?: () => void,
): Promise<TValue> {
	return invocations.run(
		{ clientId, projection: null, ...(afterSigning === undefined ? {} : { afterSigning }) },
		operation,
	);
}

export function requireSignedAgentProjection(clientId: string): SignedAgentProjection {
	const invocation = invocations.getStore();
	if (invocation?.clientId !== clientId || invocation.projection === null)
		throw new Error('No completed native signing observation for this invocation');
	return invocation.projection;
}

// The first verification belongs to the provider. Pause only after it has
// verified the signature, before the release fence reads current custody.
crypto.subtle.verify = async (...args: Parameters<SubtleCrypto['verify']>): Promise<boolean> => {
	const verified = await nativeVerify(...args);
	const hold = verificationHolds.getStore();
	if (verified && hold?.afterVerify && args[1].algorithm.name === 'ML-DSA-65') {
		const notify = hold.afterVerify;
		delete hold.afterVerify;
		await notify();
	}
	return verified;
};

export function withIntrospectionHold(
	operation: () => Promise<Response>,
	afterVerify: () => Promise<void>,
): Promise<Response> {
	return verificationHolds.run({ afterVerify }, operation);
}
