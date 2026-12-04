import { uuid7Schema } from '@agent-collaboration/sign-in-core';
import { expect, it } from 'vitest';

import { createProofBrowserAddresses } from '#sign-in-test-support/test-fixtures/proof-browser-addresses';

it('keeps a browser address stable and resolves its old session cookie after another browser is selected', () => {
	let sequence = 0;
	const addresses = createProofBrowserAddresses({
		nextId: () => {
			sequence += 1;
			return uuid7Schema.parse(`11111111-1111-7111-8111-${sequence.toString().padStart(12, '0')}`);
		},
	});
	addresses.useBrowser('first-browser');
	const first = addresses.current();
	expect(addresses.forCookie(undefined)).toBe(first);
	addresses.rememberResponse(
		new Headers({ 'set-cookie': 'better-auth.session_token=fixture-first.signature; HttpOnly' }),
		first,
	);
	addresses.useBrowser('second-browser');
	expect(addresses.current()).not.toBe(first);
	expect(addresses.forCookie('better-auth.session_token=fixture-first.signature')).toBe(first);
	const secondTransport = addresses.transportFor('second-browser');
	expect(addresses.transportFor('second-browser')).toBe(secondTransport);
	expect(
		addresses.forCookie('better-auth.session_token=fixture-first.signature', secondTransport),
	).toBe(addresses.current());
	addresses.useBrowser('first-browser');
	expect(addresses.current()).toBe(first);
	expect(addresses.forCookie(undefined)).toBe(first);
});

it('reset clears prior browser/session maps and binds baseline cookies to fresh per-case addresses', () => {
	let sequence = 0;
	const addresses = createProofBrowserAddresses({
		nextId: () => {
			sequence += 1;
			return uuid7Schema.parse(`22222222-2222-7222-8222-${sequence.toString().padStart(12, '0')}`);
		},
	});
	const ownerCookie = 'better-auth.session_token=fixture-owner.signature';
	const memberCookie = 'better-auth.session_token=fixture-member.signature';

	addresses.reset({
		currentBrowserKey: 'owner@example.invalid',
		sessions: [{ cookie: ownerCookie, browserKey: 'owner@example.invalid' }],
	});
	const case1OwnerAddress = addresses.current();
	expect(addresses.mapCounts()).toEqual({ browsers: 1, transports: 1, sessions: 1 });
	expect(addresses.forCookie(ownerCookie)).toBe(case1OwnerAddress);

	addresses.useBrowser('member@example.invalid');
	const case1MemberAddress = addresses.current();
	expect(case1MemberAddress).not.toBe(case1OwnerAddress);
	addresses.rememberResponse(
		new Headers({ 'set-cookie': `${memberCookie}; HttpOnly` }),
		case1MemberAddress,
	);
	// Explicit owner cookie continues to route through owner address even while current browser is member.
	expect(addresses.forCookie(ownerCookie)).toBe(case1OwnerAddress);
	expect(addresses.forCookie(memberCookie)).toBe(case1MemberAddress);
	expect(addresses.mapCounts()).toEqual({ browsers: 2, transports: 2, sessions: 2 });

	// Resetting for case 2 clears member state and allocates a brand-new owner address.
	addresses.reset({
		currentBrowserKey: 'owner@example.invalid',
		sessions: [{ cookie: ownerCookie, browserKey: 'owner@example.invalid' }],
	});
	const case2OwnerAddress = addresses.current();
	expect(case2OwnerAddress).not.toBe(case1OwnerAddress);
	expect(case2OwnerAddress).not.toBe(case1MemberAddress);
	expect(addresses.mapCounts()).toEqual({ browsers: 1, transports: 1, sessions: 1 });
	expect(addresses.forCookie(ownerCookie)).toBe(case2OwnerAddress);
});
