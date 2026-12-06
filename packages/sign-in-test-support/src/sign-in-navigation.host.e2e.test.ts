import { it } from 'vitest';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { runProofBrowserScenario } from '#sign-in-test-support/test-fixtures/playwright-browser';
import { observeApprovalsDeeplink } from '#sign-in-test-support/test-fixtures/sign-in-navigation-approvals-deeplink';
import {
	withFreshNavigationBrowser,
	withNavigationBrowser,
	withNavigationHost,
	type NavigationBrowser,
	type NavigationSession,
} from '#sign-in-test-support/test-fixtures/sign-in-navigation-browser';
import {
	observeOrganizationAdminFromMenu,
	observeNavigationComposition,
	observePasskeyLayout,
} from '#sign-in-test-support/test-fixtures/sign-in-navigation-layout';
import {
	observeActiveOrganizationPermissions,
	observeNavigationPermissions,
	observeNavigationSwitch,
	observePeopleInShell,
} from '#sign-in-test-support/test-fixtures/sign-in-navigation-permissions';
import {
	observeFreshOwnerEnrollment,
	observeNavigationCliContinuation,
} from '#sign-in-test-support/test-fixtures/sign-in-navigation-setup';
import {
	observeEndpointSignOutOrigin,
	observeExpiredAndInvalidSignOut,
	observeExpiredShellEntry,
	observeInvalidShellCookie,
	observeNavigationSignOut,
} from '#sign-in-test-support/test-fixtures/sign-in-navigation-sign-out';

useControlledSignInClock();

const hosts = ['node', 'cloudflare'] as const;
const httpCases = [
	['B1 expired shell session redirects without a write', observeExpiredShellEntry],
	['C1 invalid shell cookie is refused without a write', observeInvalidShellCookie],
	['B2 sign-out origin refusal precedes token lookup', observeEndpointSignOutOrigin],
	[
		'S1 expired signed session is fenced and bad signature is refused',
		observeExpiredAndInvalidSignOut,
	],
	[
		'D118 approvals deeplink focuses, refuses malformed segments and sends signed-out to sign-in',
		observeApprovalsDeeplink,
	],
] as const satisfies readonly (readonly [string, (session: NavigationSession) => Promise<void>])[];
// N4 (observeNavigationFactors) and N7 readiness (observeNavigationReadiness) run in full on both
// Node and Cloudflare inside sign-in-navigation-factors-settle and sign-in-navigation-me-settle.
const browserCases = [
	['N1/N2 exact owner and member links and direct People refusals', observeNavigationPermissions],
	[
		'B3 active member role displaces inactive ownership and Back is refused',
		observeActiveOrganizationPermissions,
	],
	[
		'N3 committed, unanswered and refused switches with fresh readback and Back',
		observeNavigationSwitch,
	],
	[
		'N5 current-session sign-out, fenced failures and retained-cookie replay',
		observeNavigationSignOut,
	],
	['N6 owner reaches a working checked People island from the shell', observePeopleInShell],
	['N7 exact continuation query and the same CLI callback', observeNavigationCliContinuation],
	['N8 stable Add and following controls during real list delivery', observePasskeyLayout],
	['N9 rendered Sidebar, mobile Sheet and passkey Item', observeNavigationComposition],
	[
		'N10 the menu opens the organization admin page, whose island opens its person link',
		observeOrganizationAdminFromMenu,
	],
] as const satisfies readonly (readonly [string, (browser: NavigationBrowser) => Promise<void>])[];

it.each(
	hosts.flatMap((host) => httpCases.map(([name, exercise]) => [name, host, exercise] as const)),
)('sign-in navigation %s on %s', async (_name, host, exercise): Promise<void> => {
	await withNavigationHost({ host, exercise });
});

it.each(
	hosts.flatMap((host) => browserCases.map(([name, exercise]) => [name, host, exercise] as const)),
)('sign-in navigation %s on %s', async (_name, host, exercise): Promise<void> => {
	await runProofBrowserScenario((signal) => withNavigationBrowser({ host, exercise, signal }));
});

it.each(hosts)(
	'sign-in navigation S3 fresh owner completes first enrollment and organization setup on %s',
	async (host): Promise<void> => {
		await runProofBrowserScenario((signal) =>
			withFreshNavigationBrowser({
				host,
				signal,
				exercise: observeFreshOwnerEnrollment,
			}),
		);
	},
);
