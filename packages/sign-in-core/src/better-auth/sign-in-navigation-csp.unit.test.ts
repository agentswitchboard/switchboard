import { expect, it } from 'vitest';

import { signedInNavigationCentralOrigin } from '#sign-in-core/better-auth/sign-in-navigation';
import { pageNonceSchema } from '#sign-in-core/contracts/page-nonce';
import type { SignedInNavigationPath } from '#sign-in-core/contracts/sign-in-navigation';
import { renderSignedInNavigationPage } from '#sign-in-core/pages/signed-in-navigation-page';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const fixedNonce = '000102030405060708090a0b0c0d0e0f';
const centralWebSocketOrigin = 'wss://central.example.invalid';
const organization = {
	organizationId: organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1'),
	organizationName: 'Research',
	role: 'owner' as const,
};

/** The whole policy a signed-in navigation page sends, with `connect-src` as given. */
function policyWithConnectSource(connectSource: string): string {
	return `default-src 'none'; script-src 'nonce-${fixedNonce}'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src ${connectSource}; frame-src blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
}

/** Renders one page the way `respondToSignedInNavigation` does, offering it central's origin. */
function servedPolicy(page: SignedInNavigationPath): string | null {
	const origin = signedInNavigationCentralOrigin(page, centralWebSocketOrigin);
	const response = renderSignedInNavigationPage({
		nonce: pageNonceSchema.parse(fixedNonce),
		...(origin === undefined ? {} : { centralWebSocketOrigin: origin }),
		state: {
			page,
			activeOrganization: organization,
			choices: [organization],
			destinations: ['/approvals', '/me', '/people'],
			showOrganizationAdmin: true,
		},
	});
	return response.headers.get('content-security-policy');
}

it("C3: /approvals may dial central's person link: connect-src names central's origin exactly", () => {
	// Act
	const policy = servedPolicy('/approvals');

	// Assert
	expect(policy).toBe(policyWithConnectSource(`'self' ${centralWebSocketOrigin}`));
});

it.each(['/me', '/people'] as const)(
	"C3: %s connects only to sign-in itself even when central's origin is configured",
	(page) => {
		// Act
		const policy = servedPolicy(page);

		// Assert
		expect(policy).toBe(policyWithConnectSource("'self'"));
		expect(signedInNavigationCentralOrigin(page, centralWebSocketOrigin)).toBeUndefined();
	},
);

it('names no central origin on /approvals when none is configured', () => {
	// Act
	const origin = signedInNavigationCentralOrigin('/approvals', undefined);

	// Assert
	expect(origin).toBeUndefined();
});
