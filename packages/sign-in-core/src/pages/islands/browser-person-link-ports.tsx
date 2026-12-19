import {
	mintBrowserUuidV7,
	openBrowserPersonLink,
} from '#sign-in-core/pages/islands/browser-person-link';
import type { PersonLinkCallPorts } from '#sign-in-core/pages/islands/organization-admin-calls';

declare global {
	interface Window {
		__switchboardPrebootWebToken?: {
			readonly organizationId: string;
			readonly promise: Promise<Response>;
		};
	}
}

function consumePrebootTokenResponse(organizationId: string): Promise<Response> | undefined {
	const preboot = window.__switchboardPrebootWebToken;
	if (preboot?.organizationId !== organizationId) return undefined;
	delete window.__switchboardPrebootWebToken;
	return preboot.promise;
}

export function hasPrebootTokenForOrganization(organizationId: string): boolean {
	return (
		typeof window !== 'undefined' &&
		window.__switchboardPrebootWebToken?.organizationId === organizationId
	);
}

export const personLinkCallPorts: PersonLinkCallPorts = {
	openPersonLink: (organizationId) =>
		openBrowserPersonLink({
			organizationId,
			ports: {
				fetch: (input, init) => fetch(input, init),
				WebSocket,
				consumePrebootTokenResponse,
			},
		}),
	nextId: mintBrowserUuidV7,
};
