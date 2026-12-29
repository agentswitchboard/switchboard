import * as hegel from '@hegeldev/hegel';
import { describe, expect, it } from 'vitest';

import { fuzzSettingsExact } from '#sign-in-test-support/fuzz/fuzz-settings';
import { createReachTracker } from '#sign-in-test-support/fuzz/reach-assertions';
import { defaultRequestWitnessIndexes } from '#sign-in-test-support/fuzz/request-campaign-witnesses';
import {
	requestFamilies,
	type GeneratedRequest,
	type RequestFamily,
	type VariantStep,
} from '#sign-in-test-support/fuzz/request-families/index';
import { formFamily, variantKey } from '#sign-in-test-support/fuzz/request-families/request-family';
import { syntheticRequestFamilyContext } from '#sign-in-test-support/fuzz/request-families/synthetic-context';

const context = syntheticRequestFamilyContext;

/** Generate one request per call, in a Hegel run closed over `step` (the way the live driver does). */
function generateOnce(family: RequestFamily, step: VariantStep | undefined): GeneratedRequest {
	let generated: GeneratedRequest | undefined;
	hegel.test((testCase): void => {
		generated = family.generate(testCase, context, step);
	}, fuzzSettingsExact(1));
	if (generated === undefined) throw new Error('No request generated');
	return generated;
}

function randomVariantKeys(family: RequestFamily, draws: number): ReadonlySet<string> {
	const seen = new Set<string>();
	hegel.test((testCase): void => {
		seen.add(variantKey(family.generate(testCase, context).variant));
	}, fuzzSettingsExact(draws));
	return seen;
}

/** The named fields a request carries, by how it is encoded; null for a field set to null. */
function fieldsOf(request: GeneratedRequest): Readonly<Record<string, string | null>> | undefined {
	const body = typeof request.init.body === 'string' ? request.init.body : '';
	const contentType = new Headers(request.init.headers).get('content-type') ?? '';
	if (request.init.method === 'GET')
		return Object.fromEntries(new URL(request.pathname, 'http://host.invalid').searchParams);
	if (contentType.startsWith('application/json')) {
		try {
			const parsed: unknown = JSON.parse(body);
			if (typeof parsed !== 'object' || parsed === null) return undefined;
			// Typed: each value is its JSON text, so the string "false" differs from the boolean false.
			return Object.fromEntries(
				Object.entries(parsed).map(([key, value]) => [key, JSON.stringify(value)]),
			);
		} catch {
			return undefined;
		}
	}
	if (contentType.startsWith('application/x-www-form-urlencoded'))
		return Object.fromEntries(new URLSearchParams(body));
	return undefined;
}

/** Every variant family is distinct, and what the pass builds for each step says it is that step. */
function assertPassMatchesWhatIsBuilt(family: RequestFamily): readonly GeneratedRequest[] {
	const steps = family.variantSteps(context);
	const keys = steps.map(variantKey);
	// Distinct (encoding, field and mutation all count): no collapsing.
	expect(new Set(keys).size).toBe(keys.length);
	const built = steps.map((step) => generateOnce(family, step));
	expect(built.map((request) => variantKey(request.variant)).toSorted()).toEqual(keys.toSorted());
	built.forEach((request, index) => {
		expect(request.variant).toEqual(steps[index]);
	});
	return built;
}

function assertChangedFields(
	validFields: Readonly<Record<string, string | null>>,
	fields: Readonly<Record<string, string | null>>,
	step: VariantStep,
): void {
	const changed = Object.keys({ ...validFields, ...fields }).filter(
		(name) => validFields[name] !== fields[name],
	);
	if (step.mutation === 'valid') expect(changed).toEqual([]);
	else if (step.field !== null)
		expect(changed, `${variantKey(step)} changes only its named field`).toEqual([step.field]);
	else expect(changed).toEqual(['unexpected']);
}

/**
 * Each request really is its variant family, read from the request itself, not its label: the wire
 * body of every field-carrying encoding (JSON, form, query) is parsed and exactly the named field
 * (or, for the valid request, none) differs from the valid fields; transports are what they say.
 */
function assertRequestsAreTheirVariants(built: readonly GeneratedRequest[]): void {
	// The valid fields of each encoding (a JSON body is compared with the valid JSON body).
	const validFieldsOf = (step: VariantStep): ReturnType<typeof fieldsOf> => {
		const valid = built.find(
			(request) =>
				request.variant.encoding === step.encoding &&
				request.variant.flow === step.flow &&
				request.variant.mutation === 'valid',
		);
		return valid === undefined ? undefined : fieldsOf(valid);
	};
	for (const request of built) {
		const step = request.variant;
		const fields = fieldsOf(request);
		const contentType = new Headers(request.init.headers).get('content-type') ?? '';
		if (step.encoding === 'wrong-content-type') {
			// Planned: a valid-looking body under a text/plain media type, nothing else.
			expect(contentType).toBe('text/plain');
			expect(request.init.body, `${variantKey(step)} keeps its planned body`).toBeTypeOf('string');
			continue;
		}
		if (step.encoding === 'malformed') {
			// Planned: exactly an unclosed JSON object under application/json, not any unparsable input.
			expect(contentType, 'Malformed JSON keeps the application/json media type').toBe(
				'application/json',
			);
			expect(request.init.body).toBe('{');
			expect(fields).toBeUndefined();
			continue;
		}
		if (step.encoding.startsWith('query-')) {
			// A record would collapse repeated keys. Check both parameters on the wire.
			const url = new URL(request.pathname, context.issuer);
			expect(url.pathname).toBe('/oauth/connectors/callback');
			expect(request.init.method).toBe('GET');
			const field = step.field;
			if (field !== 'code' && field !== 'state') throw new Error('Expected a callback field');
			const other = field === 'code' ? 'state' : 'code';
			expect(url.searchParams.has('error')).toBe(false);
			expect(url.searchParams.getAll(other)).toEqual(['fixture-' + other]);
			const expected: Readonly<Record<string, readonly string[]>> = {
				'query-missing': [],
				'query-blank': [' '],
				'query-duplicate': ['fixture-' + field, 'second'],
				'query-overlong': ['x'.repeat(4097)],
			};
			expect(url.searchParams.getAll(field)).toEqual(expected[step.encoding]);
			expect(url.searchParams.size).toBe(1 + url.searchParams.getAll(field).length);
			continue;
		}
		if (step.encoding === 'json-nested') {
			// A nested change leaves every other body field alone and changes the credential inside `response`.
			expect(contentType).toContain('application/json');
			const validJson = validFieldsOf({
				...step,
				encoding: 'json',
				field: null,
				mutation: 'valid',
			});
			expect(validJson, 'the valid json request to compare with').toBeDefined();
			if (validJson !== undefined && fields !== undefined)
				expect(
					Object.keys({ ...validJson, ...fields }).filter(
						(name) => validJson[name] !== fields[name],
					),
				).toEqual(['response']);
			continue;
		}
		// An encoding is what the wire says it is.
		if (step.encoding === 'json') expect(contentType).toContain('application/json');
		if (step.encoding === 'form')
			expect(contentType).toContain('application/x-www-form-urlencoded');
		if (step.encoding === 'query') expect(request.init.method).toBe('GET');
		expect(fields, `${variantKey(step)} has a body to read`).toBeDefined();
		const validFields = validFieldsOf(step);
		expect(validFields, `${step.encoding} has a valid request to compare with`).toBeDefined();
		if (validFields !== undefined && fields !== undefined)
			assertChangedFields(validFields, fields, step);
	}
}

/**
 * The encoding x field x mutation inventory for the campaign's valid requests. The field lists
 * name the exercised subset of each accepted request contract.
 */
const independentMutations = ['near-valid', 'boundary', 'wrong-type'] as const;
/** Form routes that also accept a JSON body; authorize takes a form only. */
const formAndJsonRoutes = new Set([
	'/api/auth/callback/google',
	'/api/auth/callback/github',
	'/api/auth/device/code',
	'/api/auth/machine-login/deny',
	'/api/auth/oauth2/revoke',
]);
const formOnlyRoutes = new Set(['/api/auth/oauth2/authorize']);
const authorizeFields = [
	'response_type',
	'client_id',
	'redirect_uri',
	'resource',
	'code_challenge',
	'code_challenge_method',
	'state',
] as const;
const providerCallbackFields = ['code', 'state'] as const;
const socialReturnFields = ['provider', 'callbackURL'] as const;
const personTokenFields = [
	'client_id',
	'code',
	'code_verifier',
	'redirect_uri',
	'resource',
] as const;
const deviceTokenFields = ['grant_type', 'client_id', 'device_code'] as const;
const refreshTokenFields = ['grant_type', 'client_id', 'refresh_token'] as const;
const routeFields: Readonly<Record<string, readonly string[]>> = {
	'/': [],
	'/sign-in': [],
	'/owner-ready': [],
	'/consent': [],
	'/approvals': [],
	'/approvals/{request_id}': [],
	'/me': [],
	'/people': [],
	'/organization-admin': [],
	'/api/fleet/signed-in-route-context': ['route'],
	'/.well-known/openid-configuration': [],
	'/.well-known/oauth-authorization-server': [],
	'/.well-known/fleet-login': [],
	'/api/auth/.well-known/openid-configuration': [],
	'/api/auth/.well-known/oauth-authorization-server': [],
	'/api/auth/jwks': [],
	'/api/auth/error': ['error'],
	'/oauth/connectors/callback': ['error'],
	'/api/auth/get-session': ['disableCookieCache'],
	'/api/auth/list-accounts': [],
	'/api/auth/owner/bootstrap': [],
	'/api/auth/callback/google': providerCallbackFields,
	'/api/auth/callback/github': providerCallbackFields,
	'/api/auth/link-social': socialReturnFields,
	'/api/auth/sign-in/social': socialReturnFields,
	'/api/auth/oauth2/authorize': authorizeFields,
	'/api/auth/oauth2/revoke': ['client_id', 'token', 'token_type_hint'],
	'/device': ['user_code'],
	'/api/auth/device': ['user_code'],
	'/api/auth/device/code': ['client_id', 'machine_id', 'machine_label', 'organization_id', 'scope'],
	'/api/auth/cli-device/lookup': ['userCode'],
	'/api/auth/cli-device/approve': ['userCode'],
	'/api/auth/cli-device/deny': ['userCode'],
	'/api/auth/machine-login/approve': ['userCode', 'allowedWorkspaces'],
	'/api/auth/machine-login/deny': ['userCode'],
	'/api/auth/passkey/generate-register-options': ['name'],
	'/api/auth/passkey/list-user-passkeys': [],
	'/api/auth/passkey/verify-registration': ['response', 'name'],
	'/api/auth/passkey/update-passkey': ['id', 'name'],
	'/api/auth/passkey/remove': ['id'],
	'/api/auth/passkey/confirm-options': [],
	'/api/auth/passkey/confirm': ['challengeId', 'response'],
	'/api/auth/two-factor/enable': ['password'],
	'/api/auth/two-factor/generate-backup-codes': ['password'],
	'/api/auth/two-factor/remove-app': ['code'],
	'/api/auth/two-factor/verify-backup-code': ['code'],
	'/api/auth/two-factor/verify-totp': ['code', 'trustDevice'],
	'/api/auth/organization/create': ['name', 'slug'],
	'/api/auth/organization/invite-member': ['organizationId', 'email', 'role'],
	'/api/auth/organization/cancel-invitation': ['invitationId'],
	'/api/auth/organization/accept-invitation': ['invitationId'],
	'/api/auth/organization/remove-member': ['organizationId', 'memberIdOrEmail'],
	'/api/auth/organization/set-active': ['organizationId'],
	'/api/auth/organization/retry-provisioning': ['organizationId'],
	'/api/auth/organization/self-context': [],
	'/api/auth/organization/people-list': ['organizationId', 'offset'],
	'/api/auth/organization/people': ['organizationId'],
	'/api/auth/organization/person-membership': ['organizationId', 'email'],
	'/api/auth/organization/workspace-member-candidate': ['organizationId', 'email'],
	'/machines': [],
	'/api/auth/switchboard/sign-out': [],
	'/api/auth/switchboard/end-session': ['end_session_proof', 'post_logout_redirect_uri'],
	'/api/ui/compose': [
		'submissionId',
		'prompt',
		'destination',
		'organizationName',
		'viewerRole',
		'activeProposalKind',
		'knownWorkspaces',
		'knownPasskeys',
		'pendingApprovalCount',
	],
};

function expectedWireFields(path: string, flow?: VariantStep['flow']): readonly string[] {
	if (path === '/api/auth/oauth2/token') {
		if (flow === 'machine-device') return deviceTokenFields;
		if (flow === 'machine-refresh') return refreshTokenFields;
		return ['grant_type', ...personTokenFields];
	}
	if (path === '/api/auth/oauth2/introspect') return ['client_id', 'token'];
	const fields = routeFields[path];
	if (fields === undefined) throw new Error(`No independent request field list for ${path}`);
	return fields;
}

function machineTokenInventory(flow: string, fields: readonly string[]): readonly string[] {
	return [
		...['form', 'json'].flatMap((encoding) => [
			`${encoding}|-|valid|${flow}`,
			...fields.flatMap((field) =>
				independentMutations.map((mutation) => `${encoding}|${field}|${mutation}|${flow}`),
			),
		]),
		`malformed|-|valid|${flow}`,
		`wrong-content-type|-|valid|${flow}`,
	];
}

/** The nested members of a real registration credential, changed one at a time (written out, not derived). */
const nestedRegistrationInventory: readonly string[] = [
	'json-nested|clientDataJSON.challenge|near-valid',
	'json-nested|clientDataJSON.origin|near-valid',
	'json-nested|clientDataJSON.type|wrong-type',
	'json-nested|attestationObject.fmt|near-valid',
	'json-nested|attestationObject.fmt|wrong-type',
	'json-nested|attestationObject.attStmt|near-valid',
	'json-nested|attestationObject.attStmt|boundary',
	'json-nested|attestationObject.authData|boundary',
	'json-nested|attestationObject.authData.flags|near-valid',
	'json-nested|attestationObject.authData.flags|boundary',
	'json-nested|attestationObject.authData.rpIdHash|near-valid',
	'json-nested|attestationObject.authData.credentialPublicKey|wrong-type',
	'json-nested|attestationObject.authData.credentialPublicKey|near-valid',
];

function independentInventory(family: RequestFamily): readonly string[] {
	const path = family.route.path;
	const method = family.route.method;
	const primary: string =
		method === 'GET'
			? 'query'
			: formAndJsonRoutes.has(path) || formOnlyRoutes.has(path)
				? 'form'
				: 'json';
	const acceptsJsonToo = method === 'POST' && formAndJsonRoutes.has(path);
	if (path === '/api/auth/oauth2/token')
		return [
			'form|-|valid',
			'form|grant_type|unsupported-grant',
			'wrong-content-type|-|valid',
			...personTokenFields.flatMap((field) => [
				`form|${field}|near-valid`,
				`form|${field}|boundary`,
			]),
			...machineTokenInventory('machine-device', deviceTokenFields),
			...machineTokenInventory('machine-refresh', refreshTokenFields),
		].toSorted();
	if (path === '/api/auth/oauth2/introspect')
		return [
			'form|-|valid',
			'form|token|near-valid',
			'form|token|boundary',
			'wrong-content-type|-|valid',
		].toSorted();
	const names = expectedWireFields(path);
	const fieldCases = (encoding: string): string[] => [
		`${encoding}|-|valid`,
		...(names.length === 0
			? independentMutations.map((mutation) => `${encoding}|-|${mutation}`)
			: names.flatMap((field) =>
					independentMutations.map((mutation) => `${encoding}|${field}|${mutation}`),
				)),
	];
	return [
		...(path === '/api/auth/passkey/verify-registration' ? nestedRegistrationInventory : []),
		...(path === '/oauth/connectors/callback'
			? ['code', 'state'].flatMap((field) => [
					'query-missing|' + field + '|wrong-type',
					'query-blank|' + field + '|boundary',
					'query-duplicate|' + field + '|near-valid',
					'query-overlong|' + field + '|boundary',
				])
			: []),
		...fieldCases(primary),
		...(acceptsJsonToo ? [...fieldCases('json'), 'malformed|-|valid'] : []),
		...(primary === 'json' ? ['malformed|-|valid'] : []),
		...(method === 'POST' ? ['wrong-content-type|-|valid'] : []),
	].toSorted();
}

/** Both schedules, the coverage plan and what random draws produce, equal the independent inventory. */
function assertSchedulesEqualInventory(family: RequestFamily): void {
	const inventory = independentInventory(family);
	expect(
		family.variantSteps(context).map(variantKey).toSorted(),
		'Coverage plan equals independent contract inventory',
	).toEqual(inventory);
	expect([...randomVariantKeys(family, 4000)].toSorted(), 'random generator').toEqual(inventory);
}

/** Nothing random draws can produce is missing from the pass. */
function assertRandomDrawsStayInsidePass(family: RequestFamily): void {
	const keys = family.variantSteps(context).map(variantKey);
	const reachable = randomVariantKeys(family, 3000);
	expect(
		[...reachable].filter((key) => !keys.includes(key)),
		'Random variants missing from the coverage pass',
	).toEqual([]);
}

const comparableWireEncodings = new Set(['json', 'form', 'query']);

function assertDefaultWitnessesKeepDistinctWireCases(
	family: RequestFamily,
	built: readonly GeneratedRequest[],
): void {
	const inventory = independentInventory(family);
	const equivalentLabels = ['query', 'form', 'json'].flatMap((encoding) =>
		inventory.includes(`${encoding}|-|near-valid`) ? [`${encoding}|-|boundary`] : [],
	);
	const reached = createReachTracker(equivalentLabels);
	const liveIndexes = new Set(defaultRequestWitnessIndexes(family.variantSteps(context)));
	const retained = new Map(
		built.flatMap((request, index) =>
			liveIndexes.has(index) ? [[variantKey(request.variant), request] as const] : [],
		),
	);
	expect([...retained.keys()].toSorted()).toEqual(
		inventory.filter((label) => !equivalentLabels.includes(label)),
	);
	built.forEach((request, index) => {
		if (liveIndexes.has(index)) return;
		const key = variantKey(request.variant);
		const witness = retained.get(`${request.variant.encoding}|-|near-valid`);
		if (witness === undefined) throw new Error(`Missing real wire witness for ${key}`);
		expect({ url: request.pathname, init: request.init }, `wire equality for ${key}`).toEqual({
			url: witness.pathname,
			init: witness.init,
		});
		reached.mark(key);
	});
	reached.assertAllReached(`${family.route.method} ${family.route.path} equivalent encodings`);
}

function assertFamilyIsProved(family: RequestFamily): void {
	assertSchedulesEqualInventory(family);
	const built = assertPassMatchesWhatIsBuilt(family);
	for (const request of built) {
		const step = request.variant;
		if (step.mutation !== 'valid' || !comparableWireEncodings.has(step.encoding)) continue;
		const fields = fieldsOf(request);
		const route = family.route.path;
		expect(
			fields === undefined ? undefined : Object.keys(fields).toSorted(),
			`${route} valid ${variantKey(step)} wire fields`,
		).toEqual(expectedWireFields(route, step.flow).toSorted());
	}
	assertRequestsAreTheirVariants(built);
	assertDefaultWitnessesKeepDistinctWireCases(family, built);
	assertRandomDrawsStayInsidePass(family);
}

for (const family of requestFamilies) {
	it(`${family.route.method} ${family.route.path}: the coverage pass is exactly its variant families, each built as it says`, (): void => {
		assertFamilyIsProved(family);
	});
}

const callbackFamily = ((): RequestFamily => {
	const found = requestFamilies.find(
		(candidate) =>
			candidate.route.path === '/api/auth/callback/google' && candidate.route.method === 'POST',
	);
	if (found === undefined) throw new Error('callback family missing');
	return found;
})();

it('a dual-encoding form family plans field mutations under JSON as well as under the form (the reach random generation had)', (): void => {
	const keys = callbackFamily.variantSteps(context).map(variantKey);
	for (const encoding of ['form', 'json'])
		for (const mutation of ['near-valid', 'boundary', 'wrong-type'])
			expect(
				keys.some((key) => key.startsWith(`${encoding}|`) && key.endsWith(`|${mutation}`)),
			).toBe(true);
});

it('wrong builds are caught: unchanged valid JSON labelled as a field mutation, and a pass that drops a variant family', (): void => {
	const mutationStep = callbackFamily
		.variantSteps(context)
		.find((step) => step.encoding === 'json' && step.mutation === 'near-valid');
	if (mutationStep === undefined) throw new Error('no JSON mutation step in the callback plan');
	const validStep = callbackFamily
		.variantSteps(context)
		.find((step) => step.encoding === 'json' && step.mutation === 'valid');
	if (validStep === undefined) throw new Error('no JSON valid step in the callback plan');
	// Wrong build 1: the JSON field mutation returns the valid JSON body unchanged, still labelled.
	const labelsValidAsMutation: RequestFamily = {
		...callbackFamily,
		generate: (testCase, ctx, step): GeneratedRequest => {
			const request = callbackFamily.generate(
				testCase,
				ctx,
				step !== undefined && variantKey(step) === variantKey(mutationStep) ? validStep : step,
			);
			return step === undefined ? request : { ...request, variant: step };
		},
	};
	expect(() =>
		assertRequestsAreTheirVariants(assertPassMatchesWhatIsBuilt(labelsValidAsMutation)),
	).toThrow(`${variantKey(mutationStep)} changes only its named field`);
	// Wrong build 2: the pass drops one variant family that random draws still reach.
	const dropsOne: RequestFamily = {
		...callbackFamily,
		variantSteps: (ctx) => callbackFamily.variantSteps(ctx).slice(1),
	};
	expect(() => assertRandomDrawsStayInsidePass(dropsOne)).toThrow(
		'Random variants missing from the coverage pass',
	);
	// The real family passes the same checks.
	expect(() => assertFamilyIsProved(callbackFamily)).not.toThrow();
});

it('detects a callback field omitted from the valid wire request and both schedules', (): void => {
	const callbackWithoutState = formFamily(
		'/api/auth/callback/google',
		() => ({ code: 'provider-code' }),
		true,
	);
	expect(() => assertFamilyIsProved(callbackWithoutState)).toThrow(
		'Coverage plan equals independent contract inventory',
	);
});

describe('B4 closure: independent inventory, token fields, and the planned malformed input', (): void => {
	const tokenFamily = ((): RequestFamily => {
		const found = requestFamilies.find(
			(candidate) => candidate.route.path === '/api/auth/oauth2/token',
		);
		if (found === undefined) throw new Error('token family missing');
		return found;
	})();

	/** The same case removed from the coverage plan AND from what random draws produce. */
	function dropsFromBoth(family: RequestFamily, dropped: string): RequestFamily {
		const fallback = family.variantSteps(context)[0];
		if (fallback === undefined) throw new Error('empty plan');
		return {
			...family,
			variantSteps: (ctx) =>
				family.variantSteps(ctx).filter((step) => variantKey(step) !== dropped),
			generate: (testCase, ctx, step) => {
				const request = family.generate(testCase, ctx, step);
				return variantKey(request.variant) === dropped && step === undefined
					? family.generate(testCase, ctx, fallback)
					: request;
			},
		};
	}

	it('fails when the same case is missing from both the plan and the random generator', (): void => {
		const dropped = 'form|code_verifier|boundary';
		expect(tokenFamily.variantSteps(context).map(variantKey)).toContain(dropped);
		expect(() => assertFamilyIsProved(dropsFromBoth(tokenFamily, dropped))).toThrow(
			'Coverage plan equals independent contract inventory',
		);
	});

	it('accepts only the malformed input it planned, not any unparsable wire input', (): void => {
		const planned = callbackFamily
			.variantSteps(context)
			.find((step) => step.encoding === 'malformed');
		if (planned === undefined) throw new Error('no malformed step');
		// A wrong build: the "malformed" step sends no body under another media type, which is also
		// unparsable but is not the malformed JSON it planned.
		const sendsAnotherUnparsableInput: RequestFamily = {
			...callbackFamily,
			generate: (testCase, ctx, step) => {
				const request = callbackFamily.generate(testCase, ctx, step);
				return request.variant.encoding === 'malformed'
					? {
							...request,
							init: { method: 'POST', headers: { 'content-type': 'application/octet-stream' } },
						}
					: request;
			},
		};
		expect(() =>
			assertRequestsAreTheirVariants(assertPassMatchesWhatIsBuilt(sendsAnotherUnparsableInput)),
		).toThrow('Malformed JSON keeps the application/json media type');
	});
});

it('the token request has five near-valid and five boundary field mutations, one family each (independent of the plan builder)', (): void => {
	const family = requestFamilies.find(
		(candidate) => candidate.route.path === '/api/auth/oauth2/token',
	);
	if (family === undefined) throw new Error('token family missing');
	const keys = family.variantSteps(context).map(variantKey);
	for (const field of ['client_id', 'code', 'code_verifier', 'redirect_uri', 'resource'])
		for (const mutation of ['near-valid', 'boundary'])
			expect(keys.filter((key) => key === `form|${field}|${mutation}`)).toHaveLength(1);
	expect(keys.filter((key) => key.endsWith('|near-valid'))).toHaveLength(5);
	expect(keys.filter((key) => key.endsWith('|boundary'))).toHaveLength(5);
});
