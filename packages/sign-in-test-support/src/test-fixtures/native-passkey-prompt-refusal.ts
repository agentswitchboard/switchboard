import type { Request } from 'playwright';
import { expect } from 'vitest';
import { z } from 'zod';

import type { PlaywrightBrowserPage } from '#sign-in-test-support/test-fixtures/playwright-browser';

const verifyPath = '/api/auth/passkey/verify-authentication';
const browserSession =
	"fetch('/api/auth/get-session').then(async response=>({status:response.status,session:await response.json()}))";

/** A virtual user-verification refusal ends the browser ceremony before a verification POST. */
export async function observeNativePasskeyPromptRefusal(props: {
	readonly page: PlaywrightBrowserPage;
	readonly authenticatorId: string;
	readonly email: string;
	readonly challengeAccepted: (action: () => Promise<void>) => Promise<void>;
}): Promise<void> {
	const { page, authenticatorId, email, challengeAccepted } = props;
	const card = page.page.locator('[data-sb-view="sign-in-card"]');
	const button = card.getByRole('button', { name: 'Continue with Passkey', exact: true });
	let verificationRequests = 0;
	const observeRequest = (request: Request): void => {
		if (request.method() === 'POST' && new URL(request.url()).pathname === verifyPath)
			verificationRequests += 1;
	};
	const click = (): Promise<void> =>
		page.click('[data-sign-in-island] button', 'Continue with Passkey');
	page.page.on('request', observeRequest);
	try {
		await page.protocol.send('WebAuthn.setUserVerified', {
			authenticatorId,
			isUserVerified: false,
		});
		await challengeAccepted(click);
		await card.getByText('Passkey sign-in failed', { exact: true }).waitFor({ state: 'visible' });
		expect(await card.getByText('Auth cancelled', { exact: true }).isVisible()).toBe(true);
		expect(await button.isEnabled()).toBe(true);
		expect(verificationRequests, 'Chrome refusal sends no verification POST').toBe(0);
		await page.evaluate(browserSession, z.object({ status: z.literal(200), session: z.null() }));

		await page.protocol.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: true });
		const verified = await page.responseTo(verifyPath, () =>
			page.afterNavigation('/owner-ready', () => challengeAccepted(click)),
		);
		expect(verified.response.status).toBe(200);
		expect(verificationRequests, 'only the retry submits a credential').toBe(1);
		await page.evaluate(
			browserSession,
			z.object({
				status: z.literal(200),
				session: z.object({ user: z.object({ id: z.uuidv7(), email: z.literal(email) }) }),
			}),
		);
	} finally {
		page.page.off('request', observeRequest);
	}
}
