// Disable Zod's JIT before constructing any browser schema.
import '#sign-in-core/pages/islands/zod-without-jit';
import { CeremonyFrame } from '@agent-collaboration/switchboard-ui';
import { useState, type ReactElement } from 'react';

import type {
	OrganizationPeopleListRequest,
	OrganizationPersonLookupRequest,
} from '#sign-in-core/contracts/organization-membership';
import { AgentPageLocation } from '#sign-in-core/pages/islands/agent-surface/use-agent-location';
import { browserAuthClient } from '#sign-in-core/pages/islands/browser-auth-client';
import { verifySecondFactor } from '#sign-in-core/pages/islands/browser-second-factor';
import {
	signedInPersonLink,
	LiveSwitchboardShell,
} from '#sign-in-core/pages/islands/live-switchboard-shell';
import {
	memberAgentItem,
	memberSearchItem,
	OrganizationPeople,
	type LoadedPeople,
	type OrganizationPeopleTransport,
} from '#sign-in-core/pages/islands/organization-people';
import {
	peopleChangeOutcomeFromResponse,
	type PeopleChangeOutcome,
} from '#sign-in-core/pages/islands/organization-people-management';
import { confirmBrowserPasskey } from '#sign-in-core/pages/islands/passkey-step-up';
import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';

import { loadedScopeLabel } from './agent-surface/agent-local-search';

async function postPeopleChange(path: string, body: unknown): Promise<PeopleChangeOutcome> {
	const response = await fetch(path, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
	const answer: unknown = await response.json().catch((): null => null);
	return peopleChangeOutcomeFromResponse(response.status, answer);
}

const organizationPeopleTransport: OrganizationPeopleTransport = {
	list: async (request: OrganizationPeopleListRequest): Promise<unknown> => {
		let reply: unknown;
		await browserAuthClient.$fetch<unknown>('/organization/people-list', {
			method: 'GET',
			query: request,
			onResponse: async ({ response }): Promise<void> => {
				reply = await response.clone().json();
			},
		});
		return reply;
	},
	lookup: async (request: OrganizationPersonLookupRequest): Promise<unknown> => {
		let reply: unknown;
		await browserAuthClient.$fetch<unknown>('/organization/person-membership', {
			method: 'POST',
			body: request,
			onResponse: async ({ response }): Promise<void> => {
				reply = await response.clone().json();
			},
		});
		return reply;
	},
};

const ownerPeopleTransport = {
	...organizationPeopleTransport,
	management: {
		invite: (request) => postPeopleChange('/api/auth/organization/invite-member', request),
		removeMember: (request) => postPeopleChange('/api/auth/organization/remove-member', request),
		verifySecondFactor,
		confirmPasskey: confirmBrowserPasskey,
	},
} satisfies OrganizationPeopleTransport;

/** `⌘K` searches members by name and email here; the agent is told only names and made-up IDs. */
function PeopleLocation({
	members,
	selected,
	loaded,
	onSelect,
	onLoadMore,
	canCreateWorkspace = false,
}: LoadedPeople & { readonly canCreateWorkspace?: boolean }): ReactElement {
	return (
		<AgentPageLocation
			page="people"
			selection={selected === undefined ? null : memberAgentItem(selected)}
			listFilter={null}
			visibleItems={members.map(memberAgentItem)}
			availableCardKinds={canCreateWorkspace ? ['createWorkspace'] : []}
			onViewAction={(action) => {
				if ('itemId' in action && action.itemKind === 'member') onSelect(action.itemId);
			}}
			{...(loaded
				? {
						localSearch: {
							items: members.map(memberSearchItem),
							scopeLabel: loadedScopeLabel(members.length, 'person', 'people'),
							...(onLoadMore === undefined
								? {}
								: { loadMore: { label: 'Load more', pending: false, onLoad: onLoadMore } }),
							onSelectItem: (_itemKind: string, itemId: string): void => onSelect(itemId),
						},
					}
				: {})}
		/>
	);
}

function OwnerPeopleLocation(people: LoadedPeople): ReactElement {
	return <PeopleLocation {...people} canCreateWorkspace />;
}

function SignedInPeople({
	state,
}: {
	readonly state: Extract<SignInIslandState, { kind: 'signed-in-app' }>;
}): ReactElement {
	const [refreshSlot, setRefreshSlot] = useState<HTMLDivElement | null>(null);
	const [phoneRefreshSlot, setPhoneRefreshSlot] = useState<HTMLDivElement | null>(null);
	const active = state.navigation.activeOrganization;
	const topLevelStepUp = async (): Promise<boolean> => {
		location.assign('/auth/step-up?returnTo=%2Fpeople');
		return false;
	};
	const ownerTransport =
		state.authOrigin === undefined
			? ownerPeopleTransport
			: {
					...ownerPeopleTransport,
					management: {
						...ownerPeopleTransport.management,
						verifySecondFactor: topLevelStepUp,
						confirmPasskey: topLevelStepUp,
					},
				};
	return (
		<LiveSwitchboardShell
			topbarRightSlot={<div ref={setRefreshSlot} />}
			phoneTopbarRightSlot={<div className="contents" ref={setPhoneRefreshSlot} />}
			navigation={state.navigation}
			personLink={signedInPersonLink}
		>
			<OrganizationPeople
				key={active.organizationId}
				refreshSlot={refreshSlot}
				phoneRefreshSlot={phoneRefreshSlot}
				organizationId={active.organizationId}
				organizationName={active.organizationName}
				transport={active.role === 'owner' ? ownerTransport : organizationPeopleTransport}
				Location={state.navigation.showOrganizationAdmin ? OwnerPeopleLocation : PeopleLocation}
			/>
		</LiveSwitchboardShell>
	);
}
export function renderPeopleIsland(state: SignInIslandState): ReactElement | null {
	if (state.kind === 'signed-in-app') return <SignedInPeople state={state} />;
	if (state.kind !== 'organization-people') return null;
	return (
		<CeremonyFrame wide>
			<OrganizationPeople
				key={state.organizationId}
				organizationId={state.organizationId}
				organizationName={state.organizationName}
				transport={organizationPeopleTransport}
			/>
		</CeremonyFrame>
	);
}
