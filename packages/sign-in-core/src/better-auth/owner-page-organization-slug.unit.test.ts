// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { minimalOwnerPage } from '#sign-in-core/better-auth/minimal-owner-pages';
import { signInConfigurationSchema } from '#sign-in-core/contracts/deployment-configuration';
import type { SignInCrypto } from '#sign-in-core/contracts/sign-in-platform';
import { mountSignInIslands } from '#sign-in-core/pages/islands/sign-in-pages-island';

/** Known random bytes 00…0f, so every page's nonce is the same fixed value. */
const fixedBytesCrypto: SignInCrypto = {
	getRandomValues: (bytes) => {
		bytes.set(Array.from({ length: bytes.byteLength }, (_, index) => index % 256));
		return bytes;
	},
	subtle: globalThis.crypto.subtle,
};

const configuration = signInConfigurationSchema.parse({
	issuer: 'http://127.0.0.1:3000',
	mode: 'private',
	ownerEmail: 'owner@example.invalid',
	toolPortalOrigin: 'https://portal.invalid',
	managementAudience: 'https://portal.invalid/management',
	centralIdentityAudience: 'https://central.example.invalid/identity',
	centralAdminAudience: 'https://central.example.invalid/admin',
	centralWebLinkAudience: 'https://central.example.invalid/ws-web',
	centralCliLinkAudience: 'https://central.example.invalid/ws-cli',
	centralWebSocketOrigin: 'wss://central.example.invalid',
	centralPublicOrigin: 'https://central.example.invalid',
	adminPageClientId: 'admin-page-local',
	ownerFleetCliClientId: 'owner-fleet-cli-local',
	organizationStatementLifetimeSeconds: 10_368_000,
	organizationIds: ['11111111-1111-7111-8111-111111111111'],
	ownerCliClientId: 'owner-cli-local',
	ownerCliRedirectUri: 'http://127.0.0.1/callback',
	turnstile: { kind: 'local', siteKey: '1x00000000000000000000AA' },
});

/** Mounts the Zero-SSR owner page's React island and locates the organization form inputs. */
async function servedOrganizationForm(): Promise<{
	readonly name: HTMLInputElement;
	readonly slug: HTMLInputElement;
}> {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	const response = minimalOwnerPage({
		crypto: fixedBytesCrypto,
		ready: true,
		configuration,
		resume: null,
		factorPage: 'confirmed',
		createOrganization: true,
	});
	document.open();
	document.write(await response.text());
	document.close();
	await React.act(async () => {
		mountSignInIslands(document);
		await Promise.resolve();
	});
	await vi.waitFor(() => {
		expect(document.querySelector('input[name="organizationName"]')).not.toBeNull();
	});
	const editHandleButton = [...document.querySelectorAll('button')].find((button) =>
		/Edit handle/iu.test(button.textContent ?? ''),
	);
	if (editHandleButton !== undefined) {
		await React.act(async () => {
			editHandleButton.click();
		});
	}
	const name = document.querySelector('input[name="organizationName"]');
	const slug = document.querySelector('input[name="organizationSlug"]');
	if (!(name instanceof HTMLInputElement) || !(slug instanceof HTMLInputElement))
		throw new Error('The served organization form is missing');
	return { name, slug };
}

const nativeInputValueDescriptor = Object.getOwnPropertyDescriptor(
	HTMLInputElement.prototype,
	'value',
);

async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
	await React.act(async () => {
		nativeInputValueDescriptor?.set?.call(input, value);
		input.dispatchEvent(new Event('input', { bubbles: true }));
	});
}

afterEach(() => {
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

it('derives the short name from the organization name until the person edits it', async () => {
	const { name, slug } = await servedOrganizationForm();

	await typeInto(name, '  Research & Tools Lab!  ');
	expect(slug.value).toBe('research-tools-lab');
	expect(slug.checkValidity()).toBe(true);

	await typeInto(slug, 'lab');
	await typeInto(name, 'Renamed Lab');
	expect(slug.value).toBe('lab');

	await typeInto(slug, '');
	await typeInto(name, 'Second Lab');
	expect(slug.value).toBe('second-lab');
});
