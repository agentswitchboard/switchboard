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

const isVisible = (): boolean => !document.hidden;
export const personLinkCallPorts: PersonLinkCallPorts = {
	openPersonLink: (organizationId, canDial = isVisible) =>
		openBrowserPersonLink({
			organizationId,
			ports: {
				fetch: (input, init) => fetch(input, { ...init, redirect: 'manual' }),
				WebSocket,
				isVisible: canDial,
				consumePreboot,
			},
		}),
	nextId: mintBrowserUuidV7,
	lifecycle: {
		isVisible,
		random: () => Math.random(),
		after: (delay, run) => {
			const timer = window.setTimeout(run, delay);
			return (): void => window.clearTimeout(timer);
		},
		listen: (wake) => {
			document.addEventListener('visibilitychange', wake);
			window.addEventListener('online', wake);
			return (): void => {
				document.removeEventListener('visibilitychange', wake);
				window.removeEventListener('online', wake);
			};
		},
	},
};
