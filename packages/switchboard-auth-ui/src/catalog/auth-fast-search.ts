import type { ComposerDestination } from './switchboard-catalog';

export interface AuthFastSearchHit {
	readonly kind: 'destination';
	readonly destination: ComposerDestination;
}

const destinationAliases: Readonly<Record<string, ComposerDestination>> = {
	approvals: 'approvals',
	'pending approvals': 'approvals',
	'show approvals': 'approvals',
	'open approvals': 'approvals',
	workspaces: 'workspaces',
	'show workspaces': 'workspaces',
	'open workspaces': 'workspaces',
	machines: 'machines',
	'show machines': 'machines',
	'open machines': 'machines',
	'enrolled machines': 'machines',
	hosts: 'machines',
	'show hosts': 'machines',
	'open hosts': 'machines',
	people: 'people',
	members: 'people',
	'open people': 'people',
	security: 'security',
	passkeys: 'security',
	'open security': 'security',
	'security & passkeys': 'security',
};

/** Exact navigation phrases, before the host filters by the person's available pages. */
export function matchAuthFastSearchHit(rawPrompt: string): AuthFastSearchHit | null {
	const query = rawPrompt.trim().toLowerCase();
	const destination = Object.hasOwn(destinationAliases, query)
		? destinationAliases[query]
		: undefined;
	return destination === undefined ? null : { kind: 'destination', destination };
}
