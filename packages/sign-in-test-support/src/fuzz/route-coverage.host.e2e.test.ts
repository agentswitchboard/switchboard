import { afterAll, beforeAll, expect, it } from 'vitest';

import { createFuzzMachineOptions } from '#sign-in-test-support/fuzz/machine-login-fixture';
import {
	actualOuterRoutes,
	ambiguousMethodMismatches,
	discoverOuterResponder,
	discoverWorkerOuterRoutes,
	liveServedButNotStatic,
	providerRequestHookRoutes,
	servedOuterRoutes,
	staticServedOuterRoutes,
} from '#sign-in-test-support/fuzz/outer-handler-routes';
import { requestFamilies } from '#sign-in-test-support/fuzz/request-families/index';
import { mcpMintFamilies } from '#sign-in-test-support/fuzz/request-families/mcp-portal-mint';
import {
	personLinkCliMintFamily,
	personLinkTuiGatewayMintFamily,
	personLinkWebMintFamily,
} from '#sign-in-test-support/fuzz/request-families/person-link-mint';
import {
	routeClassification,
	routeKey,
	unofferedDeploymentRoutes,
} from '#sign-in-test-support/fuzz/route-classification';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { startLocalAuthHarness } from '#sign-in-test-support/test-fixtures/local-auth-harness';
import { installedProviderEndpointInventory } from '#sign-in-test-support/test-fixtures/provider-endpoint-inventory';

useControlledSignInClock();

let harness: Awaited<ReturnType<typeof startLocalAuthHarness>>;
beforeAll(async () => {
	harness = await startLocalAuthHarness(createFuzzMachineOptions());
});
afterAll(async () => {
	await harness?.close();
});

it('classifies exactly the installed provider and outer-handler routes, and gives every reachable route a family', async () => {
	const inventory = await installedProviderEndpointInventory(
		harness.miniflare,
		harness.providerConfiguration,
	);
	expect(inventory.noHttpPathApis).toEqual([
		{ endpointName: 'addMember', serverOnly: false },
		{ endpointName: 'drainDueOrganizationRevisions', serverOnly: true },
		{ endpointName: 'generateTOTP', serverOnly: true },
		{ endpointName: 'prepareOrganizationFleetCall', serverOnly: true },
		{ endpointName: 'readShellSession', serverOnly: true },
		{ endpointName: 'recoverForgottenOrganization', serverOnly: true },
		{ endpointName: 'reSignOrganizationsForKeyChange', serverOnly: true },
		{ endpointName: 'setPassword', serverOnly: true },
		{ endpointName: 'signMcpConnectGrantToken', serverOnly: true },
		{ endpointName: 'signMcpPortalCallerToken', serverOnly: true },
		{ endpointName: 'signOrganizationStatement', serverOnly: true },
		{ endpointName: 'signPersonLinkToken', serverOnly: true },
		{ endpointName: 'signVaultAdminOperatorToken', serverOnly: true },
		{ endpointName: 'viewBackupCodes', serverOnly: true },
	]);
	const classificationKeys = routeClassification.map(routeKey);
	expect(new Set(classificationKeys).size).toBe(classificationKeys.length);
	const classified = new Set(classificationKeys);
	const providerKeys = new Set(inventory.httpRoutes.map(routeKey));
	const workerKeys = new Set(discoverWorkerOuterRoutes().map(routeKey));
	expect([...workerKeys].filter((key) => !classified.has(key))).toEqual([]);
	// Every installed provider route is classified, and every classified route is installed or an
	// outer pair the real route predicate admits (no stale row).
	expect([...providerKeys].filter((key) => !classified.has(key))).toEqual([]);
	const predicateAdmitted = new Set(
		actualOuterRoutes(routeClassification.map((row) => row.path)).map(routeKey),
	);
	// A deployment-gated route is classified for the handler's own dispatch, and this host does not
	// offer it: the predicate never admits it, and the live host answers it the generic 404.
	const unofferedKeys = new Set(unofferedDeploymentRoutes.map(routeKey));
	expect(
		classificationKeys.filter((key) => unofferedKeys.has(key) && predicateAdmitted.has(key)),
	).toEqual([]);
	expect(
		classificationKeys.filter(
			(key) =>
				!providerKeys.has(key) &&
				!predicateAdmitted.has(key) &&
				!workerKeys.has(key) &&
				!unofferedKeys.has(key),
		),
	).toEqual([]);
	// Every pair the live outer handler serves is classified, and every classified method of a path
	// admitted under every method is served: a new page, a new method on a known path, a stale method
	// or a method the plain probe cannot tell from a refusal all fail here. Each probe is a well-formed
	// request of its kind from a fresh browser address, so no quota skews an answer.
	let probe = 0;
	const classifiedPaths = routeClassification.map((row) => row.path);
	// The coverage authority: the methods and paths the handlers' own dispatch serves (read from the
	// source, provider-owned paths from the installed endpoints). A served pair that is not classified
	// fails even when its signed-out answer equals the reference method's; the live probe below is the
	// cross-check.
	const { responder, checker } = discoverOuterResponder();
	const staticServed = staticServedOuterRoutes({
		responder,
		checker,
		admitted: actualOuterRoutes(classifiedPaths),
		providerRoutes: [
			...inventory.httpRoutes.filter((route) => !route.serverOnly),
			...providerRequestHookRoutes,
		],
	});
	expect(
		ambiguousMethodMismatches({
			served: staticServed,
			classification: routeClassification,
			admitted: actualOuterRoutes(classifiedPaths),
		}),
	).toEqual([]);
	const served = await servedOuterRoutes({
		classifiedPaths,
		issuerOrigin: new URL(harness.issuer).origin,
		answer: async (route, init) => {
			probe += 1;
			harness.useBrowser(`route-probe-${probe}`);
			// No cookie from an earlier probe, and a fresh captcha token for
			// the routes that demand one before they look at the method.
			harness.clearBrowserSession();
			const response = await harness.auth(route.path, {
				...init,
				headers: {
					...Object.fromEntries(new Headers(init.headers)),
					'x-captcha-response': harness.turnstile.issueToken({
						action: 'sign_in_social',
						hostname: new URL(harness.issuer).hostname,
						verdict: 'accepted',
					}),
				},
				redirect: 'manual',
			});
			return `${response.status} ${await response.text()}`;
		},
	});
	expect(served.map(routeKey).filter((key) => !classified.has(key))).toEqual([]);
	// The live host answers each deployment-gated route the generic 404. These requests run after
	// the synchronous source scans above, so no idle keep-alive socket outlives the server's timeout.
	for (const route of unofferedDeploymentRoutes) {
		harness.useBrowser(`unoffered-deployment-probe-${routeKey(route)}`);
		harness.clearBrowserSession();
		const answer = await harness.auth(route.path, {
			method: route.method,
			headers: { 'content-type': 'application/json' },
			body: '{}',
		});
		expect(`${answer.status} ${await answer.text()}`).toBe('404 {"error":"not-found"}');
	}
	// One way: a pair the live host serves that the static inventory lacks. A static pair the probe cannot
	// tell from the reference answer is not a failure.
	expect(liveServedButNotStatic({ live: served, staticPairs: staticServed })).toEqual([]);
	for (const route of inventory.httpRoutes) {
		const row = routeClassification.find((candidate) => routeKey(candidate) === routeKey(route));
		expect(row?.providerServerOnly).toBe(route.serverOnly);
	}
	const reachableKeys = routeClassification
		.filter((row) => !row.exposure.includes('blocked') && !row.exposure.includes('server-only'))
		.map(routeKey)
		.toSorted();
	const familyKeys = [
		...requestFamilies,
		...mcpMintFamilies,
		personLinkWebMintFamily,
		personLinkCliMintFamily,
		personLinkTuiGatewayMintFamily,
	].map((family) => routeKey(family.route));
	expect(new Set(familyKeys).size).toBe(familyKeys.length);
	expect(familyKeys.toSorted()).toEqual(reachableKeys);
});

it('the Worker entry carries no route of its own before sign-in: no machine or person link', () => {
	// H1: the retired machine-link carrier was the only route the Worker answered itself.
	expect(discoverWorkerOuterRoutes()).toEqual([]);
});

it('keeps native JWT minting and key administration off the HTTP surface', async () => {
	expect((await harness.auth('/api/auth/token')).status).toBe(404);
	expect(
		(
			await harness.auth('/api/auth/signing-keys/initialize', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{}',
			})
		).status,
	).toBe(404);
});
