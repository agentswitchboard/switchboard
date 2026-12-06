import type { PageNonce } from '#sign-in-core/contracts/page-nonce';
import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import { pageDocument } from '#sign-in-core/pages/page-document';

function signedInNavigationTitle(page: SignedInNavigationState['page']): string {
	switch (page) {
		case '/approvals':
			return 'Approvals';
		case '/me':
			return 'Security';
		case '/people':
			return 'People';
		case '/organization-admin':
			return 'Workspaces';
		case '/device':
			return 'Approve a machine login';
		default:
			return page satisfies never;
	}
}

export function renderSignedInNavigationPage(props: {
	readonly nonce: PageNonce;
	readonly state: SignedInNavigationState;
	/**
	 * Only for a page whose island dials central's person link (C3): `/approvals` lists and
	 * decides central's approvals over `/ws/web`. Every other page connects only to itself.
	 */
	readonly centralWebSocketOrigin?: string;
}): Response {
	const document = pageDocument({
		title: signedInNavigationTitle(props.state.page),
		state: { kind: 'signed-in-navigation', navigation: props.state },
		nonce: props.nonce,
		challenge: 'none',
		...(props.centralWebSocketOrigin === undefined
			? {}
			: { centralWebSocketOrigin: props.centralWebSocketOrigin }),
	});
	return new Response(document.html, { headers: document.headers });
}
