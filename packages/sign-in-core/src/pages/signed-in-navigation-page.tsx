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
	readonly centralWebSocketOrigin?: string;
	readonly contribution?: {
		readonly id: string;
		readonly title: string;
		readonly entryPath?: string;
	};
}): Response {
	const document = pageDocument({
		...(props.contribution?.entryPath === undefined
			? {}
			: { entryPath: props.contribution.entryPath }),
		title: props.contribution?.title ?? signedInNavigationTitle(props.state.page),
		state: {
			kind: 'signed-in-app',
			navigation: props.state,
			centralWebSocketOrigin: props.centralWebSocketOrigin ?? null,
			...(props.contribution === undefined
				? {}
				: { initialRouteContext: { kind: 'contribution', id: props.contribution.id } }),
		},
		nonce: props.nonce,
		challenge: 'none',
	});
	return new Response(document.html, { headers: document.headers });
}
