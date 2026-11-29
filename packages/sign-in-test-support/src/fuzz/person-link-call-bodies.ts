import type { PersonLinkCallName } from '@agent-collaboration/sign-in-core';

/**
 * The person-link call bodies' number fields, mutated as the request families mutate a JSON
 * field (request-family.ts `mutateFields`): near-valid is -1, wrong-type is null, and boundary
 * takes the edges of central's 1..=100 page size on both sides. These bodies travel inside a
 * person-link frame to central, not to a sign-in route, so they are their own family.
 */
export type PersonLinkNumberMutation = 'valid' | 'near-valid' | 'boundary' | 'wrong-type';

export interface PersonLinkBodyVariant {
	readonly call: Extract<
		PersonLinkCallName,
		'listOrganizationWorkspaces' | 'readOrganizationChangeRecords'
	>;
	readonly field: 'limit';
	readonly mutation: PersonLinkNumberMutation;
	readonly value: number | null;
	/** Whether the value is inside the field's range, so central must answer it. */
	readonly inRange: boolean;
	readonly body: Readonly<Record<string, unknown>>;
}

const limitValues: readonly {
	readonly mutation: PersonLinkNumberMutation;
	readonly value: number | null;
	readonly inRange: boolean;
}[] = [
	{ mutation: 'valid', value: 100, inRange: true },
	{ mutation: 'near-valid', value: -1, inRange: false },
	{ mutation: 'boundary', value: 0, inRange: false },
	{ mutation: 'boundary', value: 1, inRange: true },
	{ mutation: 'boundary', value: 101, inRange: false },
	{ mutation: 'wrong-type', value: null, inRange: false },
];

/** Every number-field variant of each call that pages, with a fresh operation ID where one is due. */
export function personLinkNumberFieldVariants(
	nextId: () => string,
): readonly PersonLinkBodyVariant[] {
	return limitValues.flatMap(({ mutation, value, inRange }): readonly PersonLinkBodyVariant[] => [
		{
			call: 'listOrganizationWorkspaces',
			field: 'limit',
			mutation,
			value,
			inRange,
			body: { operationId: nextId(), after: null, limit: value },
		},
		{
			call: 'readOrganizationChangeRecords',
			field: 'limit',
			mutation,
			value,
			inRange,
			body: { after: null, limit: value },
		},
	]);
}

/**
 * One `callCentral` frame carrying `body` exactly, past sign-in's encoder: the frame shape
 * `encodePersonLinkCall` writes, so central alone decides the mutated body.
 */
export function rawPersonLinkCallFrame(props: {
	readonly call: PersonLinkCallName;
	readonly correlationId: string;
	readonly organizationId: string;
	readonly body: Readonly<Record<string, unknown>>;
}): string {
	return JSON.stringify({
		kind: 'callCentral',
		correlationId: props.correlationId,
		request: { call: props.call, envelope: { target: props.organizationId, body: props.body } },
	});
}
