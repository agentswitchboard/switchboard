/** @jsxImportSource react */
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
	Skeleton,
} from '@agent-collaboration/tool-access-ui/server';
import type * as React from 'react';

import type { PageNonce } from '#sign-in-core/contracts/page-nonce';
import {
	signedInNavigationStateSchema,
	type SignedInNavigationState,
} from '#sign-in-core/contracts/sign-in-navigation';
import type { Uuid7 } from '#sign-in-core/contracts/sign-in-platform';
import {
	IslandRoot,
	pageDocument,
	signInPagesIslandScript,
} from '#sign-in-core/pages/page-document';
import { organizationSwitcherButton, SignedInShell } from '#sign-in-core/pages/signed-in-shell';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

/** The admin page: its island dials central's `/ws/web` directly; the server sends no data. */
export function renderOrganizationAdminPage(props: {
	readonly organizationId: OrganizationId;
	readonly organizationName: string;
	readonly operationId: Uuid7;
	readonly showPeopleLink: boolean;
	readonly navigation?: SignedInNavigationState;
	readonly nonce: PageNonce;
	/** The one central origin the island's link may connect to (C3). */
	readonly centralWebSocketOrigin: string;
}): Response {
	const peopleLink = props.showPeopleLink ? (
		<CardDescription>
			<a href="/people">People</a>
		</CardDescription>
	) : null;
	const fallbackCard = (
		<Card>
			<CardHeader>
				<CardTitle className="break-words">{props.organizationName}</CardTitle>
				{peopleLink}
			</CardHeader>
			<CardContent>
				<Skeleton className="h-16 w-full" />
				<noscript>Enable JavaScript to manage this organization's workspaces.</noscript>
			</CardContent>
		</Card>
	);
	const navigation =
		props.navigation === undefined
			? undefined
			: signedInNavigationStateSchema.parse(props.navigation);
	const fallback =
		navigation === undefined ? (
			fallbackCard
		) : (
			<SignedInShell
				state={navigation}
				switcher={organizationSwitcherButton(navigation.activeOrganization.organizationName, true)}
			>
				{fallbackCard}
			</SignedInShell>
		);
	const content: React.ReactElement = (
		<IslandRoot
			state={{
				kind: 'organization-admin',
				organizationId: props.organizationId,
				organizationName: props.organizationName,
				operationId: props.operationId,
				showPeopleLink: props.showPeopleLink,
				...(navigation === undefined ? {} : { navigation }),
			}}
			fallback={fallback}
		/>
	);
	const document = pageDocument({
		title: 'Organization admin',
		...(props.navigation === undefined ? {} : { layout: 'shell' as const }),
		nonce: props.nonce,
		centralWebSocketOrigin: props.centralWebSocketOrigin,
		challenge: 'none',
		scripts: signInPagesIslandScript,
		children: content,
	});
	return new Response(document.html, { headers: document.headers });
}
