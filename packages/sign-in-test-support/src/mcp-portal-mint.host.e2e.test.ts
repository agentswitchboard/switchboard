import {
	mcpPortalTokenAnswerSchema,
	mcpPortalTokenPath,
	mcpConnectGrantPath,
	signPersonLinkTokenProof,
} from '@agent-collaboration/sign-in-core';
import { createMemoryProofKeyStore, signInFleetCli } from '@agent-collaboration/sign-in-owner-cli';
import {
	createMcpConnectGrantTokenVerifier,
	createMcpPortalCallerTokenVerifier,
} from '@agent-collaboration/tool-access/contracts';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { z } from 'zod';

import { mcpMintFamilies } from '#sign-in-test-support/fuzz/request-families/mcp-portal-mint';
import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	sendExactly,
	type MintAnswer,
} from '#sign-in-test-support/test-fixtures/direct-person-link';
import {
	setupFleetCli,
	type FleetFixture,
} from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';
import {
	browserMint,
	mintPortalCaller,
	mintConnectGrant,
} from '#sign-in-test-support/test-fixtures/mcp-portal-mint';
import { peoplePost } from '#sign-in-test-support/test-fixtures/people-browser-login';
import { webSignInCrypto } from '#sign-in-test-support/test-fixtures/recording-sign-in-capabilities';

useControlledSignInClock();
let fixture: FleetFixture;
const workspaceId = '01940000-0000-7000-8000-000000000002';
beforeAll(async () => {
	fixture = await setupFleetCli();
	fixture.harness.centralProvisioning.replyWith('provisioned');
});
afterAll(async () => {
	await fixture?.harness.close();
});

function expectPortalHeader(token: string): void {
	const header = decodeProtectedHeader(token);
	expect(Object.keys(header).toSorted()).toEqual(['alg', 'kid', 'typ']);
	expect(header.typ).toBe('at+jwt');
	expect(header.alg).toBe('EdDSA');
	expect(typeof header.kid === 'string' && header.kid.length > 0).toBe(true);
}

it('verifies both signers at live JWKS with exact scope, expiry and fresh grant IDs', async () => {
	const { issuer, organizationId } = fixture.target;
	const options = { issuer, jwksUrl: new URL('/api/auth/jwks', issuer), now: fixture.io.now };
	const portal = await mintPortalCaller(fixture, workspaceId);
	expect(portal.portalUrl).toBe(`https://portal-test.invalid/workspaces/${workspaceId}/mcp`);
	expectPortalHeader(portal.token);
	const portalCheck = createMcpPortalCallerTokenVerifier(options);
	const verified = await portalCheck.verify(portal.token, { workspaceId });
	if (verified.kind !== 'verified' || verified.proof.caller.kind !== 'person')
		throw new Error('Missing person proof');
	expect(verified.proof.organizationId).toBe(organizationId);
	expect(verified.proof.expiresAt).toBe(portal.expiresAt);
	expect(portal.expiresAt - Number(decodeJwt(portal.token).iat)).toBe(300);
	const scoped = await mintConnectGrant(fixture, workspaceId);
	expectPortalHeader(scoped.grantToken);
	const org = await mintConnectGrant(fixture);
	expect(scoped.jti).not.toBe(org.jti);
	const grants = createMcpConnectGrantTokenVerifier(options);
	expect(await grants.verify(scoped.grantToken, { organizationId, workspaceId })).toMatchObject({
		kind: 'verified',
		proof: {
			personId: verified.proof.caller.person_id,
			jti: scoped.jti,
			expiresAt: scoped.expiresAt,
		},
	});
	expect(scoped.expiresAt - Number(decodeJwt(scoped.grantToken).iat)).toBe(60);
	expect((await grants.verify(org.grantToken, { organizationId })).kind).toBe('verified');
	expect((await portalCheck.verify(scoped.grantToken, { workspaceId })).kind).toBe('refused');
	expect((await grants.verify(portal.token, { organizationId, workspaceId })).kind).toBe('refused');
});

it('binds CLI DPoP to the route and refuses cross-org mint even for a member of both', async () => {
	const { issuer, organizationId } = fixture.target;
	const session = await signInFleetCli({
		target: fixture.target,
		store: createMemoryProofKeyStore(webSignInCrypto),
		io: fixture.io,
	});
	const send = async (path: string): Promise<MintAnswer> => {
		const url = new URL(path, issuer);
		const proof = await signPersonLinkTokenProof(webSignInCrypto, {
			key: session.key,
			htu: url.toString(),
			jti: fixture.io.nextId(),
			issuedAtSeconds: Math.floor(fixture.io.now() / 1000),
			accessToken: session.accessToken,
		});
		return sendExactly({
			url,
			method: 'POST',
			body: '{}',
			headers: {
				'content-type': 'application/json',
				authorization: `DPoP ${session.accessToken}`,
				dpop: proof,
			},
		});
	};
	const accepted = await send(mcpPortalTokenPath({ organizationId, workspaceId }));
	expect(accepted.status).toBe(200);
	const token = mcpPortalTokenAnswerSchema.parse(accepted.body).token;
	expect(
		(
			await createMcpPortalCallerTokenVerifier({
				issuer,
				jwksUrl: new URL('/api/auth/jwks', issuer),
				now: fixture.io.now,
			}).verify(token, { workspaceId })
		).kind,
	).toBe('verified');
	expect((await send(mcpConnectGrantPath(organizationId))).status).toBe(401);
	const created = await peoplePost(
		fixture.harness,
		'create',
		{ name: 'Second organization', slug: `second-${fixture.io.nextId().slice(-12)}` },
		fixture.cookie,
	);
	expect(created.status).toBe(200);
	const other = z.object({ id: z.uuidv7() }).parse(await created.json()).id;
	await fixture.harness.settleDeferredWork();
	const path = mcpPortalTokenPath({ organizationId: other, workspaceId });
	const before = fixture.harness.centralProvisioning.arrivals.length;
	const refused = await send(path);
	expect(refused.status).toBe(403);
	expect(refused.body).toEqual({ error: 'organization-refused' });
	expect(fixture.harness.centralProvisioning.arrivals).toHaveLength(before);
	expect((await browserMint(fixture, path, '{}')).status).toBe(200);
});

it('refuses malformed mint requests without releasing credentials', async () => {
	const { issuer, organizationId } = fixture.target;
	await Promise.all(
		mcpMintFamilies.map(async (family) => {
			// Node's listener rejects >1024 bytes before the handler. See sign-in-node-host-person-link-mint.integration.test.ts.
			if (fixture.harness.signInHost === 'cloudflare') {
				const path = family.generate(organizationId, workspaceId, issuer, 'non-post').pathname;
				expect((await browserMint(fixture, path, ' '.repeat(1025))).status).toBe(413);
			}
			await Promise.all(
				family.variants.map(async (variant) => {
					const sample = family.generate(organizationId, workspaceId, issuer, variant);
					const answer = await sendExactly({
						url: new URL(sample.pathname, issuer),
						method: sample.init.method,
						body: sample.init.method === 'GET' ? null : sample.init.body,
						headers: Object.fromEntries(sample.init.headers),
					});
					// workerd delivers Upgrade: websocket requests as GET, including a POST on the wire.
					const expected =
						variant === 'upgrade' && fixture.harness.signInHost === 'cloudflare'
							? { status: 405, error: 'method-not-allowed' }
							: sample;
					expect(answer.status, variant).toBe(expected.status);
					expect(answer.body).toEqual({ error: expected.error });
					if (expected.status === 405) expect(answer.headers.get('allow')).toBe('POST');
				}),
			);
		}),
	);
});
