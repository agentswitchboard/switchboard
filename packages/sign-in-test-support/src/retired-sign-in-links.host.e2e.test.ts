import { expect, it } from 'vitest';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { centralUpgradeAnswer } from '#sign-in-test-support/test-fixtures/direct-person-link';
import {
	organizationOne,
	startLocalAuthHarness,
} from '#sign-in-test-support/test-fixtures/local-auth-harness';

useControlledSignInClock();

/*
 * H1 and spec section 4: sign-in carries no WebSocket and no link. A Mac dials central's own
 * `/v1/organizations/{organization}/link` and a person central's `/ws/web` or `/ws/cli`; sign-in's
 * retired `/api/fleet/link/*` and `/api/fleet/person-link/*` are ordinary unknown routes on both
 * hosts, refused before anything reaches central. Its one hop to central is the private CENTRAL
 * link, for its own calls.
 */
it('sign-in sends provisioning only over its private central link and answers every retired link path with an ordinary 404, never a 101', async (): Promise<void> => {
	const harness = await startLocalAuthHarness({ turnstileSecret: 'published-test' });
	try {
		harness.centralProvisioning.replyWith('provisioned');
		await harness.ownerToken();
		await harness.settleDeferredWork();
		expect(harness.centralProvisioning.arrivals).toContainEqual(
			expect.objectContaining({ method: 'POST', path: '/internal/organization-provisioning' }),
		);
		const before = harness.centralProvisioning.arrivals.length;
		const machineLink = new URL(`/api/fleet/link/${organizationOne}`, harness.issuer).toString();
		const personLink = new URL(
			`/api/fleet/person-link/${organizationOne}`,
			harness.issuer,
		).toString();
		const origin = new URL(harness.issuer).origin;
		const answers = {
			machineUpgrade: (
				await centralUpgradeAnswer({
					url: machineLink,
					origin: null,
					protocols: null,
					headers: { authorization: 'Bearer fixture-only-machine-token' },
				})
			).status,
			machineUpgradeWithQuery: (
				await centralUpgradeAnswer({
					url: `${machineLink}?unexpected=fixture`,
					origin: null,
					protocols: null,
					headers: { authorization: 'Bearer fixture-only-machine-token' },
				})
			).status,
			machineUpgradeWithoutBearer: (
				await centralUpgradeAnswer({ url: machineLink, origin: null, protocols: null })
			).status,
			machinePlainGet: (await harness.auth(`/api/fleet/link/${organizationOne}`)).status,
			personUpgrade: (
				await centralUpgradeAnswer({
					url: personLink,
					origin,
					protocols: ['switchboard.v1', 'bearer.fixture-only'],
					headers: { cookie: harness.cookie() },
				})
			).status,
			personPlainGet: (await harness.auth(`/api/fleet/person-link/${organizationOne}`)).status,
		};
		expect(answers).toEqual({
			machineUpgrade: 404,
			machineUpgradeWithQuery: 404,
			machineUpgradeWithoutBearer: 404,
			machinePlainGet: 404,
			personUpgrade: 404,
			personPlainGet: 404,
		});
		expect(harness.centralProvisioning.arrivals).toHaveLength(before);
	} finally {
		await harness.close();
	}
});
