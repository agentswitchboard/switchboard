import { z } from 'zod';

/**
 * The browser half of sign-in's passkey step-up: ask sign-in for a challenge, let the
 * authenticator answer it, and hand the assertion back. Sign-in's own verifier decides; this
 * module only carries the ceremony, encoded as the server-rendered passkey page script encodes
 * it (`better-auth/passkey-page-script.ts`).
 */

export type PasskeyStepUpOutcome =
	| { readonly kind: 'confirmed' }
	/** The person dismissed the authenticator prompt or it timed out. */
	| { readonly kind: 'cancelled' }
	/** Sign-in has no passkey for this person, or this browser cannot use one. */
	| { readonly kind: 'no-passkey' }
	| { readonly kind: 'failed'; readonly message: string };

/** The parts of a WebAuthn assertion sign-in's `/passkey/confirm` reads. */
export interface PasskeyAssertion {
	readonly id: string;
	readonly rawId: ArrayBuffer;
	readonly type: string;
	readonly authenticatorAttachment: string | null;
	readonly clientExtensionResults: AuthenticationExtensionsClientOutputs;
	readonly response: {
		readonly clientDataJSON: ArrayBuffer;
		readonly authenticatorData: ArrayBuffer;
		readonly signature: ArrayBuffer;
		readonly userHandle: ArrayBuffer | null;
	};
}

/** What the ceremony reads from the browser, injected so tests can stand in for both. */
export interface PasskeyStepUpPorts {
	readonly fetch: (input: string, init: RequestInit) => Promise<Response>;
	/** The authenticator's answer, null when dismissed; absent where the browser has no WebAuthn. */
	readonly getAssertion:
		| ((options: PublicKeyCredentialRequestOptions) => Promise<PasskeyAssertion | null>)
		| null;
}

const confirmOptionsPath = '/api/auth/passkey/confirm-options';
const confirmPath = '/api/auth/passkey/confirm';

const transportSchema = z.enum(['ble', 'hybrid', 'internal', 'nfc', 'usb']);
const confirmOptionsSchema = z.object({
	challengeId: z.string().min(1),
	options: z.object({
		challenge: z.string().min(1),
		rpId: z.string().optional(),
		timeout: z.number().optional(),
		userVerification: z.enum(['required', 'preferred', 'discouraged']).optional(),
		allowCredentials: z
			.array(z.object({ id: z.string().min(1), transports: z.array(transportSchema).optional() }))
			.default([]),
	}),
});
type ConfirmOptions = z.infer<typeof confirmOptionsSchema>['options'];

function fromBase64url(value: string): ArrayBuffer {
	return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (character) =>
		character.charCodeAt(0),
	).buffer;
}

function toBase64url(value: ArrayBuffer): string {
	return btoa(String.fromCharCode(...new Uint8Array(value)))
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replaceAll('=', '');
}

function requestOptions(options: ConfirmOptions): PublicKeyCredentialRequestOptions {
	return {
		challenge: fromBase64url(options.challenge),
		...(options.rpId === undefined ? {} : { rpId: options.rpId }),
		...(options.timeout === undefined ? {} : { timeout: options.timeout }),
		...(options.userVerification === undefined
			? {}
			: { userVerification: options.userVerification }),
		allowCredentials: options.allowCredentials.map((allowed) => ({
			type: 'public-key',
			id: fromBase64url(allowed.id),
			...(allowed.transports === undefined ? {} : { transports: allowed.transports }),
		})),
	};
}

/** The assertion as sign-in's `/passkey/confirm` reads it. */
export function encodePasskeyAssertion(assertion: PasskeyAssertion): Record<string, unknown> {
	const { response } = assertion;
	return {
		id: assertion.id,
		rawId: toBase64url(assertion.rawId),
		type: assertion.type,
		clientExtensionResults: assertion.clientExtensionResults,
		...(assertion.authenticatorAttachment === null
			? {}
			: { authenticatorAttachment: assertion.authenticatorAttachment }),
		response: {
			clientDataJSON: toBase64url(response.clientDataJSON),
			authenticatorData: toBase64url(response.authenticatorData),
			signature: toBase64url(response.signature),
			...(response.userHandle === null ? {} : { userHandle: toBase64url(response.userHandle) }),
		},
	};
}

function postJson(ports: PasskeyStepUpPorts, path: string, body: unknown): Promise<Response> {
	return ports.fetch(path, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
}

const unavailableMessage = "Couldn't confirm with a passkey right now. Try again, or use a code.";
const notAcceptedMessage = "That passkey wasn't accepted. Try again, or use a code.";

/** Runs one passkey confirmation; never rejects. */
export async function confirmWithPasskey(ports: PasskeyStepUpPorts): Promise<PasskeyStepUpOutcome> {
	if (ports.getAssertion === null) return { kind: 'no-passkey' };
	let challenge: z.infer<typeof confirmOptionsSchema>;
	try {
		const response = await postJson(ports, confirmOptionsPath, {});
		// Sign-in answers 404 when the person has no passkey, 403 before an app is set up.
		if (response.status === 404 || response.status === 403) return { kind: 'no-passkey' };
		if (!response.ok) return { kind: 'failed', message: unavailableMessage };
		const parsed = confirmOptionsSchema.safeParse(await response.json());
		if (!parsed.success) return { kind: 'failed', message: unavailableMessage };
		challenge = parsed.data;
	} catch {
		return { kind: 'failed', message: unavailableMessage };
	}
	let assertion: PasskeyAssertion | null;
	try {
		assertion = await ports.getAssertion(requestOptions(challenge.options));
	} catch (error) {
		if (error instanceof DOMException) {
			if (error.name === 'NotAllowedError' || error.name === 'AbortError')
				return { kind: 'cancelled' };
			if (error.name === 'NotSupportedError') return { kind: 'no-passkey' };
		}
		return { kind: 'failed', message: unavailableMessage };
	}
	if (assertion === null) return { kind: 'cancelled' };
	try {
		const response = await postJson(ports, confirmPath, {
			challengeId: challenge.challengeId,
			response: encodePasskeyAssertion(assertion),
		});
		return response.ok ? { kind: 'confirmed' } : { kind: 'failed', message: notAcceptedMessage };
	} catch {
		return { kind: 'failed', message: unavailableMessage };
	}
}

/** `navigator.credentials.get`, narrowed to an assertion; throws on anything else. */
async function browserAssertion(
	options: PublicKeyCredentialRequestOptions,
): Promise<PasskeyAssertion | null> {
	const credential = await navigator.credentials.get({ publicKey: options });
	if (credential === null) return null;
	if (
		!(credential instanceof PublicKeyCredential) ||
		!(credential.response instanceof AuthenticatorAssertionResponse)
	)
		throw new Error('The authenticator did not return an assertion.');
	return {
		id: credential.id,
		rawId: credential.rawId,
		type: credential.type,
		authenticatorAttachment: credential.authenticatorAttachment,
		clientExtensionResults: credential.getClientExtensionResults(),
		response: {
			clientDataJSON: credential.response.clientDataJSON,
			authenticatorData: credential.response.authenticatorData,
			signature: credential.response.signature,
			userHandle: credential.response.userHandle,
		},
	};
}

/** Whether this browser can run a WebAuthn assertion at all. */
export function browserHasWebAuthn(): boolean {
	return typeof PublicKeyCredential !== 'undefined' && navigator.credentials !== undefined;
}

/** The browser's own ports: fetch and WebAuthn where this browser has it. */
export function browserPasskeyStepUpPorts(): PasskeyStepUpPorts {
	return {
		fetch: (input, init) => fetch(input, init),
		getAssertion: browserHasWebAuthn() ? browserAssertion : null,
	};
}

/** One browser passkey confirmation as the pages' step-up ports read it: true once accepted. */
export async function confirmBrowserPasskey(): Promise<boolean> {
	return (await confirmWithPasskey(browserPasskeyStepUpPorts())).kind === 'confirmed';
}
