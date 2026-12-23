import {
	mintBrowserUuidV7,
	openBrowserPersonLink,
	type PrebootPersonLink,
} from '#sign-in-core/pages/islands/browser-person-link';
import type { PersonLinkCallPorts } from '#sign-in-core/pages/islands/organization-admin-calls';

declare global {
	interface Window {
		__switchboardPrebootPersonLink?: PrebootPersonLink;
	}
}
function consumePreboot(): PrebootPersonLink | undefined {
	const handoff = window['__switchboardPrebootPersonLink'];
	delete window['__switchboardPrebootPersonLink'];
	return handoff;
}
export function hasPrebootTokenForOrganization(organizationId: string): boolean {
	return (
		typeof window !== 'undefined' &&
		window['__switchboardPrebootPersonLink']?.organizationId === organizationId
	);
}

export const personLinkCallPorts: PersonLinkCallPorts = {
	openPersonLink: (organizationId) =>
		openBrowserPersonLink({
			organizationId,
			ports: {
				fetch: (input, init) => fetch(input, { ...init, redirect: 'manual' }),
				WebSocket,
				consumePreboot,
			},
		}),
	nextId: mintBrowserUuidV7,
};
