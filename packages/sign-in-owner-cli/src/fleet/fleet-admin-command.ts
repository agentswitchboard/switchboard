import {
	callPersonLink,
	personLinkPathPrefix,
	signPersonLinkUpgradeProof,
	type LinkCallRefusal,
	type OrganizationWorkspace,
	type PersonLinkCallAnswer,
	type PersonLinkCallBody,
	type PersonLinkCallName,
} from '@agent-collaboration/sign-in-core';

import type { FleetTarget } from '#sign-in-owner-cli/auth-target';
import {
	refreshFleetCli,
	type FleetCliIo,
	type FleetCliSession,
} from '#sign-in-owner-cli/fleet/fleet-credential';
import type { ProofKeyStore } from '#sign-in-owner-cli/fleet/proof-key-store';

/** One admin call to central, made over the person's own C8 person link. */
export interface FleetAdminCall<Name extends PersonLinkCallName> {
	readonly call: Name;
	readonly body: PersonLinkCallBody<Name>;
}

export type FleetAdminOutcome<Name extends PersonLinkCallName> =
	| { readonly kind: 'answered'; readonly answer: PersonLinkCallAnswer<Name> }
	/**
	 * Central answered a create `nameInUse`, and one lookup at `workspaceId = operationId` found
	 * this very operation's workspace under the same name: an earlier send of it created the
	 * workspace. Never inferred from the refusal alone.
	 */
	| { readonly kind: 'created-earlier'; readonly workspace: OrganizationWorkspace }
	/** Central refused the call itself, for a reason that does not change on a retry. */
	| { readonly kind: 'link-refused'; readonly reason: LinkCallRefusal }
	/** Central asked for a recent second factor the person declined or could not give. */
	| { readonly kind: 'not-confirmed' }
	| { readonly kind: 'unauthenticated' }
	/** No answer: the same command, with the same operation ID, is safe to repeat. */
	| { readonly kind: 'unknown' };

interface FleetAdminCommandProps<Name extends PersonLinkCallName> {
	readonly target: FleetTarget;
	readonly store: ProofKeyStore;
	readonly session: FleetCliSession;
	readonly request: FleetAdminCall<Name>;
	readonly io: FleetCliIo;
	readonly confirmSecondFactor: () => Promise<boolean>;
}

/** Opens one person link, makes one call on it and closes it. */
async function send<Name extends PersonLinkCallName>(props: {
	readonly target: FleetTarget;
	readonly session: FleetCliSession;
	readonly request: FleetAdminCall<Name>;
	readonly io: FleetCliIo;
}): Promise<FleetAdminOutcome<Name>> {
	const route = new URL(
		`${personLinkPathPrefix}${props.target.organizationId}`,
		props.target.issuer,
	);
	const proof = await signPersonLinkUpgradeProof(props.io.crypto, {
		key: props.session.key,
		htu: route.toString(),
		jti: props.io.nextId(),
		issuedAtSeconds: Math.floor(props.io.now() / 1000),
		accessToken: props.session.accessToken,
	});
	const link = new URL(route);
	link.protocol = route.protocol === 'https:' ? 'wss:' : 'ws:';
	const connection = await props.io.openPersonLink({
		url: link.toString(),
		headers: { authorization: `DPoP ${props.session.accessToken}`, dpop: proof },
	});
	if (connection.kind === 'not-opened') return { kind: 'unknown' };
	try {
		const outcome = await callPersonLink({
			socket: connection.socket,
			call: props.request.call,
			correlationId: props.io.nextId(),
			organizationId: props.target.organizationId,
			body: props.request.body,
		});
		switch (outcome.kind) {
			case 'answered':
				return { kind: 'answered', answer: outcome.answer };
			case 'refused':
				return outcome.reason.kind === 'centralFault'
					? { kind: 'unknown' }
					: { kind: 'link-refused', reason: outcome.reason };
			case 'reconnect':
			case 'protocol-violation':
				return { kind: 'unknown' };
			default:
				return unreachable(outcome);
		}
	} finally {
		connection.close();
	}
}

/**
 * One admin command. On `secondFactorRequired` the person confirms in the browser; only after
 * a confirmed step-up does the CLI refresh with the same key and open a new link, whose
 * person-link token carries the renewed factor, then retry once with the same operation. Nothing
 * else is retried.
 */
export async function runFleetAdminCommand<Name extends PersonLinkCallName>(
	props: FleetAdminCommandProps<Name>,
): Promise<FleetAdminOutcome<Name>> {
	return sendConfirmingOnce(props);
}

/**
 * A create, as `runFleetAdminCommand`, plus the one lookup a `nameInUse` answer allows: the
 * workspace at `workspaceId = operationId` under the same name was created by an earlier send.
 */
export async function runCreateWorkspaceCommand(
	props: Omit<FleetAdminCommandProps<'createOrganizationWorkspace'>, 'request'> & {
		readonly body: PersonLinkCallBody<'createOrganizationWorkspace'>;
	},
): Promise<FleetAdminOutcome<'createOrganizationWorkspace'>> {
	const created = props.body;
	const outcome = await sendConfirmingOnce({
		...props,
		request: { call: 'createOrganizationWorkspace', body: created },
	});
	if (
		outcome.kind !== 'answered' ||
		outcome.answer.result !== 'refused' ||
		outcome.answer.reason.kind !== 'nameInUse'
	)
		return outcome;
	const lookup = await sendConfirmingOnce({
		...props,
		request: {
			call: 'lookupOrganizationWorkspace',
			body: { workspaceId: created.operationId },
		},
	});
	return lookup.kind === 'answered' &&
		lookup.answer.result === 'found' &&
		lookup.answer.workspace.name === created.name
		? { kind: 'created-earlier', workspace: lookup.answer.workspace }
		: outcome;
}

async function sendConfirmingOnce<Name extends PersonLinkCallName>(
	props: FleetAdminCommandProps<Name>,
): Promise<FleetAdminOutcome<Name>> {
	const first = await send(props);
	if (!refusedFor(first, 'secondFactorRequired')) return first;
	if (!(await props.confirmSecondFactor())) return { kind: 'not-confirmed' };
	const renewed = await refreshFleetCli(props);
	if (renewed === null) return { kind: 'unauthenticated' };
	return send({ ...props, session: renewed });
}

/** Whether central answered the call itself with a refusal of this kind. */
function refusedFor(
	outcome: FleetAdminOutcome<PersonLinkCallName>,
	reason: 'nameInUse' | 'secondFactorRequired',
): boolean {
	return (
		outcome.kind === 'answered' &&
		'result' in outcome.answer &&
		outcome.answer.result === 'refused' &&
		outcome.answer.reason.kind === reason
	);
}

function unreachable(_outcome: never): never {
	throw new Error('Unknown person-link call outcome');
}
