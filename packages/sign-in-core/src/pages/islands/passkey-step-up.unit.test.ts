import { expect, it } from 'vitest';

import {
	confirmWithPasskey,
	type PasskeyAssertion,
	type PasskeyStepUpPorts,
} from '#sign-in-core/pages/islands/passkey-step-up';

interface SentRequest {
	readonly path: string;
	readonly credentials: RequestCredentials | undefined;
	readonly body: unknown;
}

function bytes(...values: number[]): ArrayBuffer {
	return Uint8Array.from(values).buffer;
}

/** base64url of 0xfb 0xff 0xfe: exercises both URL-safe substitutions and the padding strip. */
const challengeText = '-__-';
const credentialIdText = 'AQID';
const options = {
	challenge: challengeText,
	rpId: 'sign-in.example.invalid',
	userVerification: 'required',
	allowCredentials: [{ id: credentialIdText, type: 'public-key', transports: ['internal'] }],
};
const assertion: PasskeyAssertion = {
	id: 'credential-1',
	rawId: bytes(1, 2, 3),
	type: 'public-key',
	authenticatorAttachment: 'platform',
	clientExtensionResults: {},
	response: {
		clientDataJSON: bytes(0xfb, 0xff),
		authenticatorData: bytes(4),
		signature: bytes(5, 6),
		userHandle: null,
	},
};

/** Sign-in's two routes, answered in order with the given statuses and bodies. */
function signIn(props: {
	readonly options?: { readonly status: number; readonly body: unknown };
	readonly confirm?: { readonly status: number };
	readonly getAssertion: PasskeyStepUpPorts['getAssertion'];
}): { readonly ports: PasskeyStepUpPorts; readonly sent: SentRequest[] } {
	const sent: SentRequest[] = [];
	return {
		sent,
		ports: {
			fetch: async (path: string, init: RequestInit): Promise<Response> => {
				sent.push({
					path,
					credentials: init.credentials,
					body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
				});
				if (path === '/api/auth/passkey/confirm-options') {
					const answer = props.options ?? { status: 200, body: { challengeId: 'c-1', options } };
					return Response.json(answer.body, { status: answer.status });
				}
				return Response.json({ status: true }, { status: props.confirm?.status ?? 200 });
			},
			getAssertion: props.getAssertion,
		},
	};
}

it('answers sign-in challenge with the assertion encoded as base64url and reports confirmed', async () => {
	// Arrange
	let requested: PublicKeyCredentialRequestOptions | null = null;
	const { ports, sent } = signIn({
		getAssertion: async (publicKey): Promise<PasskeyAssertion> => {
			requested = publicKey;
			return assertion;
		},
	});

	// Act
	const outcome = await confirmWithPasskey(ports);

	// Assert
	expect(outcome).toEqual({ kind: 'confirmed' });
	expect(requested).toEqual({
		challenge: bytes(0xfb, 0xff, 0xfe),
		rpId: 'sign-in.example.invalid',
		userVerification: 'required',
		allowCredentials: [{ type: 'public-key', id: bytes(1, 2, 3), transports: ['internal'] }],
	});
	expect(sent).toEqual([
		{ path: '/api/auth/passkey/confirm-options', credentials: 'same-origin', body: {} },
		{
			path: '/api/auth/passkey/confirm',
			credentials: 'same-origin',
			body: {
				challengeId: 'c-1',
				response: {
					id: 'credential-1',
					rawId: 'AQID',
					type: 'public-key',
					authenticatorAttachment: 'platform',
					clientExtensionResults: {},
					response: { clientDataJSON: '-_8', authenticatorData: 'BA', signature: 'BQY' },
				},
			},
		},
	]);
});

it.each([
	{ status: 404, ending: 'no passkey is enrolled' },
	{ status: 403, ending: 'no app is set up yet' },
])('reports no-passkey and asks nothing of the browser when $ending', async ({ status }) => {
	// Arrange
	let asked = false;
	const { ports, sent } = signIn({
		options: { status, body: { message: 'passkey-not-found' } },
		getAssertion: async (): Promise<null> => {
			asked = true;
			return null;
		},
	});

	// Act
	const outcome = await confirmWithPasskey(ports);

	// Assert
	expect(outcome).toEqual({ kind: 'no-passkey' });
	expect(asked).toBe(false);
	expect(sent).toHaveLength(1);
});

it('reports no-passkey without calling sign-in where the browser has no WebAuthn', async () => {
	// Arrange
	const { ports, sent } = signIn({ getAssertion: null });

	// Act
	const outcome = await confirmWithPasskey(ports);

	// Assert
	expect(outcome).toEqual({ kind: 'no-passkey' });
	expect(sent).toEqual([]);
});

it.each([
	{ name: 'the person dismisses the prompt', thrown: new DOMException('no', 'NotAllowedError') },
	{ name: 'the prompt is aborted', thrown: new DOMException('stop', 'AbortError') },
])('reports cancelled and confirms nothing when $name', async ({ thrown }) => {
	// Arrange
	const { ports, sent } = signIn({
		getAssertion: async (): Promise<never> => {
			throw thrown;
		},
	});

	// Act
	const outcome = await confirmWithPasskey(ports);

	// Assert
	expect(outcome).toEqual({ kind: 'cancelled' });
	expect(sent.map((request) => request.path)).toEqual(['/api/auth/passkey/confirm-options']);
});

it('reports failed, never rejecting, when sign-in refuses the assertion or the network fails', async () => {
	// Arrange
	const refused = signIn({ confirm: { status: 401 }, getAssertion: async () => assertion });
	const unreachable: PasskeyStepUpPorts = {
		fetch: async (): Promise<Response> => {
			throw new TypeError('Failed to fetch');
		},
		getAssertion: async () => assertion,
	};
	const malformed = signIn({
		options: { status: 200, body: { challengeId: 'c-1' } },
		getAssertion: async () => assertion,
	});

	// Act
	const outcomes = await Promise.all([
		confirmWithPasskey(refused.ports),
		confirmWithPasskey(unreachable),
		confirmWithPasskey(malformed.ports),
	]);

	// Assert
	expect(outcomes.map((outcome) => outcome.kind)).toEqual(['failed', 'failed', 'failed']);
	expect(malformed.sent).toHaveLength(1);
});
