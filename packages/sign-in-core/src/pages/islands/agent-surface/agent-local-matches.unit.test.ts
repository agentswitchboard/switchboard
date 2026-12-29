import { it, expect } from 'vitest';

import { signedInNavigationStateSchema } from '#sign-in-core/contracts/sign-in-navigation';

import { matchAgentLocalHits, resolveAgentEnterDefault } from './agent-local-matches';
import { containsEmailText, loadedScopeLabel, type AgentLocalSearch } from './agent-local-search';

it.each(['or', 'ro', 'si', 'rotate key', 'signing keys', 'organization keys'])(
	'only offers the organization keys shortcut to owners with Security for %s',
	(query) => {
		const activeOrganization = {
			organizationId: '019f0000-0000-7000-8000-000000000001',
			organizationName: 'Research',
			role: 'owner',
		};
		for (const [owner, security] of [
			[true, true],
			[false, true],
			[true, false],
		] as const) {
			const navigation = signedInNavigationStateSchema.parse({
				activeOrganization,
				choices: [activeOrganization],
				destinations: security ? ['/me', '/approvals'] : ['/approvals'],
				page: '/approvals',
				showOrganizationAdmin: owner,
			});
			const matches = matchAgentLocalHits(query, {
				navigation,
				knownPasskeys: [],
				knownWorkspaces: [],
			});
			expect(matches).toEqual(
				owner && security
					? [
							{
								kind: 'navigate',
								matchId: 'security-signing-keys',
								label: 'Organization signing keys',
								href: '/me?tab=signing-keys',
							},
						]
					: [],
			);
		}
	},
);

const organization = {
	organizationId: '019f0000-0000-7000-8000-000000000001',
	organizationName: 'Research',
	role: 'owner',
};
const navigation = signedInNavigationStateSchema.parse({
	activeOrganization: organization,
	choices: [organization],
	destinations: ['/me', '/approvals', '/machines', '/people'],
	page: '/people',
	showOrganizationAdmin: true,
});
const localSearch: AgentLocalSearch = {
	scopeLabel: '8 people loaded',
	onSelectItem: () => {},
	items: [
		...Array.from({ length: 7 }, (_, index) => ({
			label: `Peer ${String(index)}`,
			detail: `peer-${String(index)}@example.invalid`,
			searchText: `Peer ${String(index)}\npeer-${String(index)}@example.invalid\nMember`,
			target: {
				kind: 'select-item',
				itemKind: 'member',
				itemId: `member-${String(index + 1)}`,
			} as const,
		})),
		{
			label: 'build-mac',
			searchText: 'WDJB-MJHT build-mac',
			target: { kind: 'navigate', href: '/device?user_code=WDJB-MJHT' },
		},
	],
};
const context = { navigation, knownPasskeys: [], knownWorkspaces: [], localSearch };

it('returns every matching item, above partly typed pages and below a page named in full', () => {
	const labels = (query: string): string[] =>
		matchAgentLocalHits(query, context).map((match) => match.label);
	expect(labels('PEER')).toHaveLength(7);
	expect(labels('pee')).toHaveLength(7);
	expect(labels('pe').slice(-2)).toEqual(['Go to Approvals', 'Go to People']);
	expect(labels('people')).toEqual(['Go to People']);
	expect(labels('peer-3@example.invalid')).toEqual(['Peer 3']);
	expect(labels('nobody')).toEqual([]);
});

it('keeps an item match as an item and a machine login as its device link', () => {
	expect(matchAgentLocalHits('peer 2', context)).toEqual([
		{
			kind: 'select-item',
			itemKind: 'member',
			itemId: 'member-3',
			matchId: 'member-member-3',
			label: 'Peer 2',
			detail: 'peer-2@example.invalid',
		},
	]);
	expect(matchAgentLocalHits('build-mac', context)).toEqual([
		{
			kind: 'navigate',
			href: '/device?user_code=WDJB-MJHT',
			matchId: 'link-/device?user_code=WDJB-MJHT',
			label: 'build-mac',
		},
	]);
});

it.each([
	{ text: 'Sunbook', matchCount: 2, replying: false, expected: 'open-first-match' },
	{ text: 'What is waiting?', matchCount: 0, replying: false, expected: 'ask' },
	{ text: 'ada@example.invalid', matchCount: 0, replying: false, expected: 'nothing' },
	{ text: 'ada@example.invalid', matchCount: 1, replying: false, expected: 'open-first-match' },
	{ text: 'Sunbook', matchCount: 2, replying: true, expected: 'reply' },
	{ text: '   ', matchCount: 0, replying: false, expected: 'nothing' },
])('on Enter does $expected for "$text" ($matchCount matches, replying $replying)', (state) => {
	expect(resolveAgentEnterDefault(state)).toBe(state.expected);
});

it('treats a half-typed address as an email and a bare @ as text', () => {
	expect(['ada@example.invalid', 'mail ada@', 'a@b'].map(containsEmailText)).toEqual([
		true,
		true,
		true,
	]);
	expect(['ask @ noon', '@ada'].map(containsEmailText)).toEqual([false, false]);
});

it('counts the searched items in words', () => {
	expect([1, 9].map((count) => loadedScopeLabel(count, 'person', 'people'))).toEqual([
		'1 person loaded',
		'9 people loaded',
	]);
});
