import { describe, expect, it } from 'vitest';

import {
	rewritePageForLoopback,
	turnstileStandInPath,
} from '#sign-in-test-support/bombadil/sign-in-surface-proxy';

const loopbackOrigin = 'http://127.0.0.1:4100';
const nonce = '5fa36ec2dbad72f7586c99fcbed21d01';
const contentSecurityPolicy = `default-src 'none'; script-src 'nonce-${nonce}' https://challenges.cloudflare.com`;
/** The tag as the local auth harness serves `/sign-in`: the page writes its nonce before the id. */
const servedVendorTag = `<script nonce="${nonce}" id="sign-in-turnstile-script" src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onSignInTurnstileReady&amp;render=explicit" async defer></script>`;

describe('rewritePageForLoopback', () => {
	it('swaps the Turnstile vendor tag the harness serves for the nonced loopback stand-in', () => {
		const html = `<head><script nonce="${nonce}" type="module" src="/assets/island.js"></script></head><body>${servedVendorTag}</body>`;

		const rewrite = rewritePageForLoopback({ html, contentSecurityPolicy, loopbackOrigin });

		expect(rewrite).toEqual({
			kind: 'served',
			html: `<head><script nonce="${nonce}" type="module" src="/assets/island.js"></script></head><body><script id="sign-in-turnstile-script" nonce="${nonce}" src="${turnstileStandInPath}" defer></script></body>`,
		});
	});

	it('refuses a page that would still load something off loopback by itself', () => {
		const html = `<body><iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge"></iframe><img src="${loopbackOrigin}/logo.png"><a href="https://github.com/login">GitHub</a></body>`;

		expect(rewritePageForLoopback({ html, contentSecurityPolicy, loopbackOrigin })).toEqual({
			kind: 'refused',
			offLoopbackReferences: ['https://challenges.cloudflare.com/cdn-cgi/challenge'],
		});
	});

	it('refuses the vendor tag when the policy carries no nonce to give its stand-in', () => {
		expect(
			rewritePageForLoopback({
				html: servedVendorTag,
				contentSecurityPolicy: "default-src 'none'",
				loopbackOrigin,
			}),
		).toEqual({
			kind: 'refused',
			offLoopbackReferences: [
				'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onSignInTurnstileReady&amp;render=explicit',
			],
		});
	});
});
