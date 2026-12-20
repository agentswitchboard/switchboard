import { createPrivateKey, createPublicKey, createHash, sign } from 'node:crypto';

import type { IndependentRecoveryAuthEnvelope } from '@agent-collaboration/sign-in-core';
import { z } from 'zod';

import { controlledSignInIds } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';

const operators = [31, 32].map((value) => {
	const key = createPrivateKey({
		format: 'der',
		type: 'pkcs8',
		key: Buffer.concat([
			Buffer.from('3034020100300b060960864801650304031204228020', 'hex'),
			Buffer.alloc(32, value),
		]),
	});
	return {
		key,
		keyId: '019f0000-0000-7000-8000-0000000000' + value,
		publicKeyB64url: createPublicKey(key)
			.export({ format: 'der', type: 'spki' })
			.subarray(-1952)
			.toString('base64url'),
	};
});
export const operatorPins = operators.map(({ keyId, publicKeyB64url }) => ({
	keyId,
	publicKeyB64url,
}));
function canonical(input: unknown): string {
	return JSON.stringify(input, (_key, value: unknown) =>
		value && typeof value === 'object' && !Array.isArray(value)
			? Object.fromEntries(
					Object.entries(value).toSorted(([left], [right]) =>
						left < right ? -1 : left > right ? 1 : 0,
					),
				)
			: value,
	);
}
export function signRecoveryCall(props: {
	action: string;
	payload: unknown;
	targetId: string;
	now: number;
	index?: number;
}): IndependentRecoveryAuthEnvelope {
	const operator = operators[props.index ?? 0];
	if (!operator) throw new Error('Missing test operator');
	const { action, payload, targetId, now } = props;
	const opId =
		z.object({ opId: z.string().optional() }).parse(payload).opId ?? controlledSignInIds.nextId();
	const body = {
		opId,
		action,
		domain: 'sign-in' as const,
		environment: 'test',
		targetId,
		issuedAtMs: now,
		expiresAtMs: now + 120000,
		signerKeyId: operator.keyId,
		payloadSha512: createHash('sha512').update(canonical(payload)).digest('hex'),
	};
	return {
		...body,
		signatureB64url: sign(
			null,
			Buffer.from('switchboard/recovery-auth/v1\0' + canonical(body)),
			operator.key,
		).toString('base64url'),
	};
}
