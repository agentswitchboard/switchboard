import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { describe, expect, it, vi } from 'vitest';

import {
	approvalContinuationLandingPath,
	readApprovalContinuation,
	readApprovalsPasskeyEnrollment,
	resolveSignedInNavigationTarget,
	readSignedInNavigationAccount,
	respondToSignedInNavigation,
	type SignedInNavigationAccount,
	type SignedInNavigationTarget,
} from '#sign-in-core/better-auth/sign-in-navigation';
import { organizationMembershipSchema } from '#sign-in-core/contracts/organization-membership';
import { pageNonceSchema } from '#sign-in-core/contracts/page-nonce';
import {
	parseApprovalRequestId,
	parseApprovalsDeeplinkPath,
	signedInNavigationStateSchema,
} from '#sign-in-core/contracts/sign-in-navigation';
import {
	uuid7Schema,
	epochMillisecondsSchema,
	type SignInPlatform,
} from '#sign-in-core/contracts/sign-in-platform';
import { organizationSessionViewSchema } from '#sign-in-core/organizations/person-organization-context';
import { factorAction, ownerReadyLocation } from '#sign-in-core/pages/factor-management-cards';
import { signedInRouteAnswerSchema } from '#sign-in-core/pages/islands/sign-in-island-state';
import { signInIslandStateSchema } from '#sign-in-core/pages/islands/sign-in-island-state';
import { renderSignedInNavigationPage } from '#sign-in-core/pages/signed-in-navigation-page';
import { isPublicSignInRoute } from '#sign-in-core/response-release/sign-in-request-handler';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';
import { signInSchema } from '#sign-in-core/storage/sign-in-schema';
import { createSignInStore } from '#sign-in-core/storage/sign-in-store';
import { availableStoreValue } from '#sign-in-core/storage/store-query-results';

const fixedNonce = '000102030405060708090a0b0c0d0e0f';
const centralWebSocketOrigin = 'wss://central.example.invalid';
const approvalRequestId = '019a3dce-2000-7000-8000-0000000000a9';
const organization = {
	organizationId: organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1'),
	organizationName: 'Research',
	role: 'owner' as const,
};

const refusedDeeplinkPaths = [
	'/approvals/',
	'/approvals/not-a-uuid',
	// A UUIDv4 is not a central approval request ID.
	'/approvals/019a3dce-2000-4000-8000-0000000000a9',
	// One canonical spelling per request: uppercase is refused rather than folded.
	'/approvals/019A3DCE-2000-7000-8000-0000000000A9',
	`/approvals/${approvalRequestId}/`,
	`/approvals/${approvalRequestId}/decide`,
	`/approvals/${approvalRequestId}%2F..`,
] as const;

/** Serves one resolved target the way `respondToSignedInNavigation` renders it. */
function servedTarget(target: SignedInNavigationTarget): Response {
	return renderSignedInNavigationPage({
		nonce: pageNonceSchema.parse(fixedNonce),
		centralWebSocketOrigin,
		state: {
			page: target.page,
			activeOrganization: organization,
			choices: [organization],
			destinations: ['/approvals', '/me', '/people'],
			showOrganizationAdmin: true,
			...(target.kind === 'focusedApproval' ? { focusedApprovalId: target.focusedApprovalId } : {}),
		},
	});
}

function requireTarget(pathname: string): SignedInNavigationTarget {
	const target = resolveSignedInNavigationTarget(pathname);
	if (target === null) throw new Error(`Expected ${pathname} to be a signed-in navigation page`);
	return target;
}

function connectSource(response: Response): string | undefined {
	return response.headers
		.get('content-security-policy')
		?.split('; ')
		.find((directive) => directive.startsWith('connect-src '));
}

/** Reads the island state the page document embeds, as the browser entry parses it. */
async function islandState(response: Response): Promise<unknown> {
	const html = await response.text();
	const serialized = /data-island-state="([^"]*)"/u.exec(html)?.[1];
	if (serialized === undefined) throw new Error('Expected an island state attribute');
	const json = serialized
		.replaceAll('&quot;', '"')
		.replaceAll('&#39;', "'")
		.replaceAll('&lt;', '<')
		.replaceAll('&gt;', '>')
		.replaceAll('&amp;', '&');
	return signInIslandStateSchema.parse(JSON.parse(json));
}

describe('parseApprovalsDeeplinkPath', () => {
	it('accepts one canonical UUIDv7 segment under /approvals/', () => {
		// Act
		const parsed = parseApprovalsDeeplinkPath(`/approvals/${approvalRequestId}`);

		// Assert
		expect(parsed).toEqual({ kind: 'deeplink', requestId: approvalRequestId });
	});

	it.each(refusedDeeplinkPaths)('refuses %s', (pathname) => {
		// Act
		const parsed = parseApprovalsDeeplinkPath(pathname);

		// Assert
		expect(parsed).toEqual({ kind: 'refused' });
	});

	it.each(['/approvals', '/me', '/people', '/approvalsx/019a3dce-2000-7000-8000-0000000000a9'])(
		'leaves %s to the other routes',
		(pathname) => {
			// Act
			const parsed = parseApprovalsDeeplinkPath(pathname);

			// Assert
			expect(parsed).toEqual({ kind: 'notDeeplink' });
		},
	);
});

describe('/approvals/:requestId route admission', () => {
	it('admits only GET on a valid deeplink', () => {
		// Act / Assert
		expect(isPublicSignInRoute(`/approvals/${approvalRequestId}`, 'GET')).toBe(true);
		expect(isPublicSignInRoute(`/approvals/${approvalRequestId}`, 'POST')).toBe(false);
	});

	it.each(refusedDeeplinkPaths)(
		'never admits %s, so the handler answers its generic 404',
		(pathname) => {
			// Act / Assert
			expect(isPublicSignInRoute(pathname, 'GET')).toBe(false);
			expect(resolveSignedInNavigationTarget(pathname)).toBeNull();
		},
	);
});

describe('/approvals/:requestId page', () => {
	it('serves the /approvals page focused on the request, with the same central connect-src as /approvals', async () => {
		// Arrange
		const target = requireTarget(`/approvals/${approvalRequestId}`);

		// Act
		const deeplinkResponse = servedTarget(target);
		const listResponse = servedTarget(requireTarget('/approvals'));

		// Assert
		expect(target).toEqual({
			kind: 'focusedApproval',
			page: '/approvals',
			focusedApprovalId: approvalRequestId,
		});
		expect(deeplinkResponse.status).toBe(200);
		expect(connectSource(deeplinkResponse)).toBe(`connect-src 'self' ${centralWebSocketOrigin}`);
		expect(connectSource(deeplinkResponse)).toBe(connectSource(listResponse));
		expect(await islandState(deeplinkResponse)).toMatchObject({
			kind: 'signed-in-app',
			navigation: { page: '/approvals', focusedApprovalId: approvalRequestId },
		});
	});

	it('keeps /approvals without a deeplink unfocused', async () => {
		// Act
		const target = requireTarget('/approvals');
		const state = await islandState(servedTarget(target));

		// Assert
		expect(target).toEqual({ kind: 'page', page: '/approvals' });
		expect(state).toMatchObject({
			kind: 'signed-in-app',
			navigation: { page: '/approvals' },
		});
		expect(JSON.stringify(state)).not.toContain('focusedApprovalId');
	});

	it.each(['/me', '/people'] as const)(
		'%s allows the same central origin before visiting approvals',
		(pathname) => {
			// Act
			const response = servedTarget(requireTarget(pathname));

			// Assert
			expect(connectSource(response)).toBe(`connect-src 'self' ${centralWebSocketOrigin}`);
		},
	);

	it('refuses a focused approval that is not a UUIDv7 in the island state', (): void => {
		// Act
		const parsed = signedInNavigationStateSchema.safeParse({
			page: '/approvals',
			activeOrganization: organization,
			choices: [organization],
			destinations: ['/approvals'],
			showOrganizationAdmin: true,
			focusedApprovalId: 'not-a-uuid',
		});

		// Assert
		expect(parsed.success).toBe(false);
	});
});

describe('/approvals passkey enrollment', () => {
	const userId = '019a3dce-2000-7000-8000-0000000000b1';

	it.each([
		{ listed: [], expected: false },
		{ listed: [{ credentialId: 'passkey-1' }], expected: true },
	] as const)(
		'reads $expected for /approvals when the person has $listed.length passkeys',
		async ({ listed, expected }) => {
			// Arrange
			const listPasskeys = vi.fn(async () => ({ kind: 'available' as const, value: listed }));

			// Act
			const enrolled = await readApprovalsPasskeyEnrollment({
				page: '/approvals',
				userId,
				listPasskeys,
			});

			// Assert
			expect(enrolled).toBe(expected);
			expect(listPasskeys).toHaveBeenCalledExactlyOnceWith(userId);
		},
	);

	it.each(['/me', '/people'] as const)('reads no passkeys for %s', async (page) => {
		// Arrange
		const listPasskeys = vi.fn(async () => ({ kind: 'available' as const, value: [] }));

		// Act
		const enrolled = await readApprovalsPasskeyEnrollment({ page, userId, listPasskeys });

		// Assert
		expect(enrolled).toBeUndefined();
		expect(listPasskeys).not.toHaveBeenCalled();
	});

	it.each([true, false])(
		'carries hasEnrolledPasskey %s into the /approvals island state',
		async (hasEnrolledPasskey) => {
			// Act
			const state = await islandState(
				renderSignedInNavigationPage({
					nonce: pageNonceSchema.parse(fixedNonce),
					centralWebSocketOrigin,
					state: {
						page: '/approvals',
						activeOrganization: organization,
						choices: [organization],
						destinations: ['/approvals', '/me', '/people'],
						showOrganizationAdmin: true,
						hasEnrolledPasskey,
					},
				}),
			);

			// Assert
			expect(state).toMatchObject({
				kind: 'signed-in-app',
				navigation: { page: '/approvals', hasEnrolledPasskey },
			});
		},
	);
});

function account(overrides: Partial<SignedInNavigationAccount> = {}): SignedInNavigationAccount {
	return {
		choices: [organization],
		activeOrganization: organization,
		factorPage: 'confirmed',
		email: 'owner@example.invalid',
		userId: '019a3dce-2000-7000-8000-0000000000b1',
		...overrides,
	};
}

const focusedRequestId = uuid7Schema.parse(approvalRequestId);

/** Every request that reads the continuation: both sign-in pages and a factor route. */
const continuationCarrierPaths = [
	'/sign-in',
	'/owner-ready',
	'/api/auth/two-factor/enable',
	'/api/auth/two-factor/verify-totp',
] as const;

function signInUrl(search: string, pathname = '/sign-in'): URL {
	return new URL(`https://sign-in.invalid${pathname}${search}`);
}

describe('approval= sign-in continuation (D118)', () => {
	it('reads one canonical approval request on the sign-in pages and factor routes', (): void => {
		// Act / Assert
		for (const pathname of continuationCarrierPaths) {
			expect(
				readApprovalContinuation(signInUrl(`?approval=${approvalRequestId}`, pathname)),
			).toEqual({ kind: 'approval', requestId: approvalRequestId });
			expect(readApprovalContinuation(signInUrl('', pathname))).toEqual({ kind: 'absent' });
		}
		expect(parseApprovalRequestId(approvalRequestId)).toBe(approvalRequestId);
	});

	it.each([
		['an empty value', '?approval='],
		['a value that is not a UUID', '?approval=not-a-uuid'],
		['a UUIDv4', '?approval=019a3dce-2000-4000-8000-0000000000a9'],
		['an uppercase spelling', '?approval=019A3DCE-2000-7000-8000-0000000000A9'],
		['a duplicate approval', `?approval=${approvalRequestId}&approval=${approvalRequestId}`],
		['a machine login device code', `?approval=${approvalRequestId}&device=ABCD-EFGH`],
		['a bare /device return', `?approval=${approvalRequestId}&returnTo=%2Fdevice`],
		[
			'a native CLI authorization',
			`?approval=${approvalRequestId}&authorize=${encodeURIComponent('https://sign-in.invalid/api/auth/oauth2/authorize')}`,
		],
		['a flat client_id', `?approval=${approvalRequestId}&client_id=owner-cli`],
	] as const)('refuses %s on the sign-in pages and factor routes', (_case, search): void => {
		// Act / Assert
		for (const pathname of continuationCarrierPaths) {
			expect(readApprovalContinuation(signInUrl(search, pathname))).toEqual({ kind: 'refused' });
		}
	});

	it('sends an account that may use navigation straight to the focused approval', (): void => {
		// Act / Assert
		for (const factorPage of ['confirmed', 'confirm'] as const) {
			expect(
				approvalContinuationLandingPath(
					account({ factorPage }),
					signInUrl(`?approval=${approvalRequestId}`, '/owner-ready'),
					focusedRequestId,
				),
			).toEqual({ kind: 'approval', location: `/approvals/${approvalRequestId}` });
		}
	});

	it.each([
		['signed out', null],
		['without an active organization', account({ activeOrganization: null })],
		['before enrolling a second factor', account({ factorPage: 'enroll-app' })],
		['with a hidden factor state', account({ factorPage: 'hidden' })],
	] as const)(
		'keeps the approval continuation through setup when %s',
		(_case, signedInAccount): void => {
			// Act
			const landing = approvalContinuationLandingPath(
				signedInAccount,
				signInUrl(`?approval=${approvalRequestId}`),
				focusedRequestId,
			);

			// Assert
			expect(landing).toEqual({
				kind: 'setup',
				location: `/owner-ready?approval=${approvalRequestId}`,
			});
		},
	);

	it('carries approval back to /owner-ready after a factor step, behind any other continuation', (): void => {
		// Act / Assert
		expect(ownerReadyLocation(null, undefined, approvalRequestId)).toBe(
			`/owner-ready?approval=${approvalRequestId}`,
		);
		expect(ownerReadyLocation(null, 'ABCD-EFGH', approvalRequestId)).toBe(
			'/owner-ready?device=ABCD-EFGH',
		);
		expect(ownerReadyLocation(null)).toBe('/owner-ready');
	});

	it('carries the bare /device return through setup and factor steps, behind a code or CLI request', (): void => {
		// Act / Assert
		expect(ownerReadyLocation(null, undefined, undefined, '/device')).toBe(
			'/owner-ready?returnTo=%2Fdevice',
		);
		expect(ownerReadyLocation(null, 'ABCDEFGH', undefined, '/device')).toBe(
			'/owner-ready?device=ABCDEFGH',
		);
		expect(ownerReadyLocation('/resume', undefined, undefined, '/device')).toBe(
			'/owner-ready?authorize=%2Fresume',
		);
		expect(factorAction('enable', null, undefined, '/device')).toBe(
			'/api/auth/two-factor/enable?returnTo=%2Fdevice',
		);
		expect(factorAction('verify-totp', null, 'ABCDEFGH', '/device')).toBe(
			'/api/auth/two-factor/verify-totp?device=ABCDEFGH',
		);
	});
});

describe('owner-ready island state approval continuation', () => {
	const ownerReadyState = {
		kind: 'owner-ready',
		callback: 'https://sign-in.invalid/owner-ready',
		continueLocation: '/owner-ready',
		resume: null,
		createOrganization: false,
		noOrganization: false,
		showNavigationLink: true,
		showOrganizationAdmin: true,
		showPeopleLink: true,
		showMachinesLink: false,
		factorPage: 'confirm',
		memberships: [organization],
		selectionRequired: false,
		activeOrganizationId: organization.organizationId,
	} as const;

	it('accepts a canonical approval request and refuses one that is not a UUIDv7', (): void => {
		// Act / Assert
		expect(
			signInIslandStateSchema.safeParse({ ...ownerReadyState, approvalRequestId }).success,
		).toBe(true);
		expect(
			signInIslandStateSchema.safeParse({ ...ownerReadyState, approvalRequestId: 'not-a-uuid' })
				.success,
		).toBe(false);
	});

	it('accepts only the literal /device return', (): void => {
		// Act / Assert
		expect(
			signInIslandStateSchema.safeParse({ ...ownerReadyState, deviceReturnTo: '/device' }).success,
		).toBe(true);
		for (const deviceReturnTo of ['/approvals', '/device/', 'https://evil.example', ''])
			expect(
				signInIslandStateSchema.safeParse({ ...ownerReadyState, deviceReturnTo }).success,
				deviceReturnTo,
			).toBe(false);
	});
});

it.each(['/approvals', '/me'] as const)(
	'projects the existing session confirmation only onto %s approval navigation',
	async (page) => {
		const now = epochMillisecondsSchema.parse(2_208_988_800_000);
		const userId = '019a3dce-2000-7000-8000-0000000000b1';
		const sessionId = uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000b2');
		const platform = {
			clock: { now: () => now },
			ids: { nextId: () => sessionId },
			crypto: globalThis.crypto,
			requestLimiter: { allow: async () => ({ kind: 'allowed' }) },
			deadlines: {
				start: () => ({ signal: new AbortController().signal, cancel: (): void => undefined }),
			},
			runAtomically: async () => ({ kind: 'failed', reason: 'database-error' }),
			centralClient: {
				readStatementDigest: async () => ({ kind: 'unavailable', reason: 'unavailable' }),
				pushAuthorizationRevision: async () => ({ kind: 'unknown', reason: 'unavailable' }),
				provisionOrganization: async () => ({ kind: 'unknown', reason: 'unavailable' }),
			},
			log: (): void => undefined,
		} satisfies SignInPlatform;
		const database = drizzle(async () => ({ rows: [] }), { schema: signInSchema });
		const store = createSignInStore({
			openDatabase: () => database,
			platform,
			ownerEmail: 'owner@example.invalid',
		});
		vi.spyOn(store.organizations, 'membershipsForPerson').mockResolvedValue(
			availableStoreValue([
				organizationMembershipSchema.parse({ ...organization, personId: userId }),
			]),
		);
		const readFactors = vi.spyOn(store.factors, 'readSession').mockResolvedValue(
			availableStoreValue({
				enrollment: { kind: 'enrolled', setAt: now },
				confirmation: {
					kind: 'confirmed',
					at: epochMillisecondsSchema.parse(now - 120_000),
					method: 'passkey',
				},
			}),
		);
		vi.spyOn(store.passkeys, 'listForPerson').mockResolvedValue(availableStoreValue([]));
		const date = new Date(now);
		const session = organizationSessionViewSchema.parse({
			kind: 'session',
			value: {
				session: {
					id: sessionId,
					userId,
					activeOrganizationId: organization.organizationId,
					expiresAt: new Date(now + 3_600_000),
					createdAt: date,
					updatedAt: date,
					ipAddress: null,
					userAgent: null,
				},
				user: {
					id: userId,
					name: 'Synthetic owner',
					email: 'owner@example.invalid',
					emailVerified: true,
					image: null,
					createdAt: date,
					updatedAt: date,
				},
			},
		});
		const navigationAccount = await readSignedInNavigationAccount({
			session,
			store,
			clock: platform.clock,
		});
		expect(navigationAccount?.approvalStepUpRemainingMs).toBe(3_480_000);
		expect(readFactors).toHaveBeenCalledExactlyOnceWith(userId, sessionId);
		expect(navigationAccount).not.toHaveProperty('confirmation');
		const response = await respondToSignedInNavigation({
			page,
			url: new URL(`https://sign-in.invalid${page}`),
			headers: new Headers(),
			readAccount: async () => navigationAccount,
			contextOnly: true,
			store,
			platform,
		});
		const answer = signedInRouteAnswerSchema.parse(await response.json());
		expect(answer.kind).toBe('signed-in-app');
		if (answer.kind !== 'signed-in-app') throw new Error('Expected admitted navigation');
		expect(answer.navigation.approvalStepUpRemainingMs).toBe(
			page === '/approvals' ? 3_480_000 : undefined,
		);
	},
);
