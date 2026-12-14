import { passkey } from '@agent-collaboration/sign-in-core';
import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { readCurrentBrowserSession } from '#sign-in-test-support/test-fixtures/current-browser-session';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { mountIsolatedSignInDom } from '#sign-in-test-support/test-fixtures/mount-isolated-sign-in-dom';
import {
	peoplePost,
	signInConfirmedPeopleBrowser,
	signInPeopleBrowser,
} from '#sign-in-test-support/test-fixtures/people-browser-login';
import {
	createSoftwarePasskeyAuthenticator,
	type SoftwarePasskeyAuthenticator,
} from '#sign-in-test-support/test-fixtures/software-passkey-authenticator';

useControlledSignInClock();
type Harness = Awaited<ReturnType<typeof startLocalAuthHarness>>;
type BrowserCredential = Pick<
	PublicKeyCredential,
	'id' | 'rawId' | 'type' | 'authenticatorAttachment' | 'getClientExtensionResults'
>;
type RegistrationCredential = BrowserCredential & {
	readonly response: Pick<
		AuthenticatorAttestationResponse,
		'clientDataJSON' | 'attestationObject' | 'getTransports'
	> & {
		readonly getPublicKey: () => null;
		readonly getPublicKeyAlgorithm: () => number;
		readonly getAuthenticatorData: () => ArrayBuffer;
	};
};
type AssertionCredential = BrowserCredential & {
	readonly response: Pick<
		AuthenticatorAssertionResponse,
		'clientDataJSON' | 'authenticatorData' | 'signature' | 'userHandle'
	>;
};

function decodedBytes(value: string): ArrayBuffer {
	return Uint8Array.from(Buffer.from(value, 'base64url')).buffer;
}

const bufferSourceSchema = z
	.union([z.instanceof(Uint8Array), z.instanceof(ArrayBuffer)])
	.transform((value): Uint8Array => (value instanceof Uint8Array ? value : new Uint8Array(value)));

/** Only navigator.credentials is controlled. The delivered DOM/island,
 * binary serialization, HTTP handlers, native verifier and database stay real. */
async function runPageCeremony(props: {
	readonly harness: Harness;
	readonly authenticator: SoftwarePasskeyAuthenticator;
	readonly action: 'add-passkey' | 'confirm-passkey';
}): Promise<void> {
	const routePath = props.action === 'add-passkey' ? '/me' : '/owner-ready';
	const page = await props.harness.auth(routePath);
	expect(page.status).toBe(200);
	const pageUrl = new URL(routePath, props.harness.issuer).toString();
	const expectedVerifyPath =
		'/api/auth/passkey/' + (props.action === 'add-passkey' ? 'verify-registration' : 'confirm');
	const completion = Promise.withResolvers<void>();
	const requests: Promise<Response>[] = [];
	const responses: { readonly path: string; readonly status: number }[] = [];
	const credentials = {
		async create(input: unknown): Promise<RegistrationCredential> {
			const options = z
				.object({
					publicKey: z.object({
						challenge: bufferSourceSchema,
						user: z.object({ id: bufferSourceSchema }),
						// The browser's passkey prompt names Switchboard (A10).
						rp: z.object({ id: z.string().min(1), name: z.literal('Switchboard') }),
						authenticatorSelection: z.object({ userVerification: z.literal('required') }),
					}),
				})
				.parse(input).publicKey;
			expect(options.user.id.byteLength).toBeGreaterThan(0);
			// The relying-party ID is unchanged by naming the app.
			expect(options.rp.id).toBe(new URL(props.harness.issuer).hostname);
			const wire = props.authenticator.registrationResponse({
				challenge: Buffer.from(options.challenge).toString('base64url'),
				rpId: options.rp.id,
				origin: props.harness.issuer,
			});
			return {
				id: wire.id,
				rawId: decodedBytes(wire.rawId),
				type: wire.type,
				authenticatorAttachment: 'cross-platform',
				getClientExtensionResults: () => ({}),
				response: {
					clientDataJSON: decodedBytes(wire.response.clientDataJSON),
					attestationObject: decodedBytes(wire.response.attestationObject),
					getTransports: () => ['usb'],
					getPublicKey: () => null,
					getPublicKeyAlgorithm: () => -7,
					getAuthenticatorData: () => new ArrayBuffer(0),
				},
			};
		},
		async get(input: unknown): Promise<AssertionCredential> {
			const options = z
				.object({
					publicKey: z.object({
						challenge: bufferSourceSchema,
						rpId: z.string().min(1),
						userVerification: z.literal('required'),
						allowCredentials: z.array(z.object({ id: bufferSourceSchema })).length(1),
					}),
				})
				.parse(input).publicKey;
			expect(
				options.allowCredentials.map(({ id }) => Buffer.from(id).toString('base64url')),
			).toEqual([props.authenticator.credentialId]);
			const wire = props.authenticator.authenticationResponse({
				challenge: Buffer.from(options.challenge).toString('base64url'),
				rpId: options.rpId,
				origin: props.harness.issuer,
			});
			const assertionResponse: AssertionCredential['response'] = Object.assign(
				Object.create(AuthenticatorAssertionResponse.prototype),
				{
					clientDataJSON: decodedBytes(wire.response.clientDataJSON),
					authenticatorData: decodedBytes(wire.response.authenticatorData),
					signature: decodedBytes(wire.response.signature),
					userHandle: null,
				},
			);
			const credential: AssertionCredential = Object.assign(
				Object.create(PublicKeyCredential.prototype),
				{
					id: wire.id,
					rawId: decodedBytes(wire.rawId),
					type: wire.type,
					authenticatorAttachment: 'cross-platform',
					getClientExtensionResults: () => ({}),
					response: assertionResponse,
				},
			);
			return credential;
		},
	};
	const mounted = await mountIsolatedSignInDom({
		html: await page.text(),
		url: pageUrl,
		credentials,
		location: {
			href: pageUrl,
			assign: (): void => completion.resolve(),
			replace: (): void => completion.resolve(),
			reload: (): void => completion.resolve(),
		},
		fetch(input, init): Promise<Response> {
			const rawUrl =
				typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			const pathname = new URL(rawUrl, pageUrl).pathname;
			const request = props.harness.auth(rawUrl, init).then((response) => {
				responses.push({ path: pathname, status: response.status });
				if (pathname === expectedVerifyPath && response.status === 200) {
					completion.resolve();
				}
				return response;
			});
			requests.push(request);
			return request;
		},
	});
	try {
		const findControl = (): HTMLElement | null | undefined =>
			props.action === 'add-passkey'
				? [...mounted.document.querySelectorAll('button')].find(
						(candidate) => candidate.textContent?.trim() === 'Add passkey',
					)
				: mounted.document.getElementById('step-up-passkey');
		await new Promise<void>((resolve) => {
			function checkControl(): void {
				if (!findControl()) return;
				observer.disconnect();
				resolve();
			}
			const observer = new mounted.dom.window.MutationObserver(checkControl);
			observer.observe(mounted.document, { childList: true, subtree: true, characterData: true });
			checkControl();
		});
		await Promise.all(requests);
		await mounted.flush();
		const button = findControl();
		if (!(button instanceof mounted.dom.window.HTMLButtonElement))
			throw new Error('Delivered page has no passkey ceremony control');
		button.click();
		await completion.promise;
		async function drainRequests(drained = 0): Promise<void> {
			if (drained >= requests.length) return;
			const batch = requests.slice(drained);
			const nextDrained = requests.length;
			await Promise.allSettled(batch);
			await mounted.flush();
			await drainRequests(nextDrained);
		}
		await drainRequests();
		expect(responses).toContainEqual({
			path: expectedVerifyPath,
			status: 200,
		});
	} finally {
		await mounted.close();
	}
}

it('people: the delivered passkey page registers and confirms through its real binary transport and selected host', async () => {
	const harness = await startLocalAuthHarness();
	try {
		const email = 'owner@example.invalid';
		const personId = await signInConfirmedPeopleBrowser({ harness, email });
		// Passkeys are managed on the account page, after the owner's first setup
		// creates the organization (Lead R-ui Q2: the create step is one task).
		const created = await peoplePost(harness, 'create', {
			name: 'Passkey organization',
			slug: 'passkey-organization',
		});
		expect(created.status).toBe(200);
		const authenticator = await createSoftwarePasskeyAuthenticator();
		await runPageCeremony({ harness, authenticator, action: 'add-passkey' });
		expect(
			await harness.database
				.select({ credentialId: passkey.credentialID })
				.from(passkey)
				.where(eq(passkey.userId, personId)),
		).toEqual([{ credentialId: authenticator.credentialId }]);
		await signInPeopleBrowser({ harness, email });
		const before = await readCurrentBrowserSession({
			cookie: harness.cookie(),
			database: harness.database,
		});
		expect(before.secondFactorAt).toBeNull();
		await runPageCeremony({ harness, authenticator, action: 'confirm-passkey' });
		const after = await readCurrentBrowserSession({
			cookie: harness.cookie(),
			database: harness.database,
		});
		expect(after).toMatchObject({ id: before.id, personId, secondFactorMethod: 'passkey' });
		expect(after.secondFactorAt).not.toBeNull();
	} finally {
		await harness.close();
	}
});
