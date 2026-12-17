import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';

import { matchAuthFastSearchHit } from './auth-fast-search';
import {
	SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA,
	AgentLocationContextSchema,
	SwitchboardSectionSchema,
	SwitchboardReadOnlySectionSchema,
	SwitchboardTaskStreamFrameSchema,
	ClarifyChoiceSchema,
	projectStrictProviderJsonSchema,
	encodeProviderWireEnvelope,
	normalizeProviderWireDrawerSize,
	normalizeProviderWireProposeCard,
	normalizeProviderWireSection,
	normalizeProviderWireViewAction,
	normalizeProviderWireEnvelope,
	type SwitchboardTaskProviderEnvelope,
} from './switchboard-catalog';

describe('ClarifyChoiceSchema structured entity rows', () => {
	const validChoice = {
		targetKind: 'passkey',
		targetTitle: 'YubiKey 5C Primary',
		targetSubtitle: null,
		actionLabel: 'Remove',
		destructive: true,
		refinedPrompt: 'Remove passkey pk-yubikey-01',
	} as const;

	it('accepts a complete entity row with a null subtitle', () => {
		expect(ClarifyChoiceSchema.safeParse(validChoice).success).toBe(true);
	});

	it('rejects the retired { label, refinedPrompt } chip shape', () => {
		expect(
			ClarifyChoiceSchema.safeParse({ label: 'Remove YubiKey', refinedPrompt: 'Remove it' })
				.success,
		).toBe(false);
	});

	it('rejects a missing targetSubtitle (nullable, never optional) and unknown target kinds', () => {
		const { targetSubtitle: _omitted, ...withoutSubtitle } = validChoice;
		expect(ClarifyChoiceSchema.safeParse(withoutSubtitle).success).toBe(false);
		expect(ClarifyChoiceSchema.safeParse({ ...validChoice, targetKind: 'machine' }).success).toBe(
			false,
		);
		expect(ClarifyChoiceSchema.safeParse({ ...validChoice, extra: 'x' }).success).toBe(false);
	});
});

function walkStrictSchemaObjects(node: unknown, path = '$'): void {
	if (typeof node !== 'object' || node === null) {
		return;
	}
	if (Array.isArray(node)) {
		for (let index = 0; index < node.length; index += 1) {
			walkStrictSchemaObjects(node[index], `${path}[${String(index)}]`);
		}
		return;
	}
	const record = Object.fromEntries(Object.entries(node));
	if (
		record.type === 'object' &&
		typeof record.properties === 'object' &&
		record.properties !== null
	) {
		expect(record.additionalProperties, `${path} must set additionalProperties: false`).toBe(false);
		const propertyKeys = Object.keys(record.properties).sort();
		const requiredKeys = Array.isArray(record.required) ? record.required.map(String).sort() : [];
		expect(requiredKeys, `${path} must list every property in required`).toEqual(propertyKeys);
	}
	for (const [key, value] of Object.entries(record)) {
		walkStrictSchemaObjects(value, `${path}.${key}`);
	}
}

function filterBranch(kind: string, filters: readonly string[]): Record<string, unknown> {
	return {
		type: 'object',
		properties: {
			kind: { type: 'string', const: kind },
			filter: { type: 'string', enum: filters },
		},
		required: ['kind', 'filter'],
		additionalProperties: false,
	};
}

describe('projectStrictProviderJsonSchema', () => {
	const nullType = { type: 'null' };
	const stringType = { type: 'string' };
	const firstTag = { type: 'string', const: 'first' };
	const tags = { type: 'string', enum: ['second', 'first'] };

	it.each(['string', 'boolean', 'number', 'integer'])(
		'collapses nullable %s in either order',
		(type: string) => {
			for (const anyOf of [
				[{ type }, nullType],
				[nullType, { type }],
			]) {
				expect(projectStrictProviderJsonSchema({ anyOf })).toEqual({ type: [type, 'null'] });
			}
		},
	);

	it('preserves nullable constraints and siblings of anyOf', () => {
		for (const schema of [
			{ anyOf: [tags, nullType] },
			{ anyOf: [firstTag, nullType] },
			{
				anyOf: [
					{ type: 'object', properties: {}, required: [], additionalProperties: false },
					nullType,
				],
			},
			{ anyOf: [stringType, nullType], title: 'Label' },
			{ anyOf: [stringType, { type: 'null', const: null }] },
		]) {
			expect(projectStrictProviderJsonSchema(schema)).toEqual(schema);
		}
	});

	it('merges projected alternatives in first-seen order across unrelated branches', () => {
		const values = { type: 'array', items: stringType };
		const first = { type: 'object', properties: { tag: firstTag, values } };
		const second = {
			type: 'object',
			properties: { values: { items: stringType, type: 'array' }, tag: tags },
		};
		const third = {
			type: 'object',
			properties: { tag: { type: 'string', const: 'third' }, values },
		};
		const projected = projectStrictProviderJsonSchema({ oneOf: [first, nullType, second, third] });
		expect(projected).toEqual({
			anyOf: [
				{
					type: 'object',
					properties: { tag: { type: 'string', enum: ['first', 'second', 'third'] }, values },
					required: ['tag', 'values'],
					additionalProperties: false,
				},
				nullType,
			],
		});
	});

	it('projects constrained schemas without mixing correlated choices', (): void => {
		const scalars = ['string', 'number', 'integer', 'boolean'];
		const seen = new Set<string>();
		let checked = 0;
		hegel.test(
			(tc: hegel.TestCase): void => {
				const scalar = tc.draw(generators.sampledFrom(scalars));
				const nullable = [{ type: scalar }, nullType];
				if (tc.draw(generators.booleans())) nullable.reverse();
				const limit = tc.draw(generators.integers({ minValue: 1, maxValue: 1000 }));
				const tag = tc.draw(generators.text());
				const value = tc.draw(generators.text());
				// Each pair differs in two fields, so a merged enum would admit crossed choices.
				const branches = [
					filterBranch(tag, [value]),
					filterBranch(`${tag}-other`, [`${value}-other`]),
				];
				const field = `field-${tc.draw(generators.text())}`;
				const projected = projectStrictProviderJsonSchema({
					$schema: 'http://json-schema.org/draft-07/schema#',
					type: 'object',
					properties: {
						[field]: { oneOf: nullable },
						label: {
							type: 'string',
							minLength: 1,
							maxLength: limit,
							pattern: '.+',
							format: 'email',
						},
						amount: {
							type: 'number',
							minimum: 0,
							maximum: limit,
							exclusiveMinimum: -1,
							exclusiveMaximum: limit + 1,
						},
						rows: {
							type: 'array',
							minItems: 0,
							maxItems: limit,
							items: { oneOf: structuredClone(branches) },
						},
					},
				});
				walkStrictSchemaObjects(projected);
				expect(projected).toStrictEqual({
					type: 'object',
					additionalProperties: false,
					required: [field, 'label', 'amount', 'rows'],
					properties: {
						[field]: { type: [scalar, 'null'] },
						label: { type: 'string' },
						amount: { type: 'number' },
						rows: { type: 'array', items: { anyOf: branches } },
					},
				});
				seen.add(scalar);
				checked += 1;
			},
			{ derandomize: true, testCases: 100, database: hegel.Database.disabled },
		);
		expect(seen).toEqual(new Set(scalars));
		expect(checked).toBeGreaterThanOrEqual(100);
	});

	it('keeps correlated kind and filter choices in separate branches', () => {
		const schema = {
			anyOf: [
				filterBranch('approvalSummaryList', ['all', 'machine-login']),
				filterBranch('boardInboxList', ['all', 'needs-you', 'active']),
			],
		};
		expect(projectStrictProviderJsonSchema(schema)).toEqual(schema);
	});

	it('keeps different keys, incompatible values and extra keywords separate', () => {
		const first = {
			type: 'object',
			properties: { tag: firstTag },
			required: ['tag'],
			additionalProperties: false,
		};
		for (const other of [
			{ ...first, properties: { tag: tags, label: stringType }, required: ['tag', 'label'] },
			{ ...first, properties: { label: tags }, required: ['label'] },
			{ ...first, properties: { tag: stringType } },
			{ ...first, properties: { tag: { type: 'string', enum: [] } } },
			{ ...first, properties: { tag: { ...tags, title: 'Restricted' } } },
			{ ...first, properties: { tag: { type: 'string', enum: ['second', null] } } },
			{ ...first, properties: { tag: tags }, title: 'Specific' },
		]) {
			const schema = { anyOf: [first, other] };
			expect(projectStrictProviderJsonSchema(schema)).toEqual(schema);
		}
	});
});

describe('Task provider schema and local navigation', () => {
	it('recognizes exact navigation phrases without interpreting a draft as navigation', () => {
		expect(matchAuthFastSearchHit('  SHOW approvals ')).toEqual({
			kind: 'destination',
			destination: 'approvals',
		});
		expect(matchAuthFastSearchHit('open security')).toEqual({
			kind: 'destination',
			destination: 'security',
		});
		expect(matchAuthFastSearchHit('new workspace staging')).toBeNull();
		for (const query of [
			'machines',
			'show machines',
			'open machines',
			'enrolled machines',
			'hosts',
			'show hosts',
			'open hosts',
		]) {
			expect(matchAuthFastSearchHit(query)).toEqual({
				kind: 'destination',
				destination: 'machines',
			});
		}
		expect(matchAuthFastSearchHit('devices')).toBeNull();
		expect(matchAuthFastSearchHit('constructor')).toBeNull();
	});
	it('emits an Anthropic/OpenRouter strict-compatible single-root SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA with zero oneOf or unsupported constraint keywords (P1-6)', () => {
		expect(SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA.type).toBe('object');
		walkStrictSchemaObjects(SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA);

		const bannedKeywords = new Set([
			'$schema',
			'oneOf',
			'minLength',
			'maxLength',
			'minItems',
			'maxItems',
			'minimum',
			'maximum',
			'pattern',
			'format',
		]);
		const unionPaths: string[] = [];
		const walkProviderConstraints = (node: unknown, path = '$'): void => {
			if (typeof node !== 'object' || node === null) return;
			if (Array.isArray(node)) {
				node.forEach((entry, index) => {
					walkProviderConstraints(entry, `${path}[${String(index)}]`);
				});
				return;
			}
			const record = Object.fromEntries(Object.entries(node));
			for (const [key, value] of Object.entries(record)) {
				expect(bannedKeywords.has(key), `${path} must not contain "${key}"`).toBe(false);
				if (key === 'anyOf') unionPaths.push(path);
				walkProviderConstraints(value, `${path}.${key}`);
			}
			expect(Array.isArray(record.type), path).toBe(false);
		};
		walkProviderConstraints(SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA);
		expect(unionPaths).toEqual([]);
		const bytes = new TextEncoder().encode(
			JSON.stringify(SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA),
		).byteLength;
		expect(bytes).toBe(3262);
		expect(bytes).toBeLessThanOrEqual(3600);
	});

	it('publishes eight section kinds with disjoint filters and flat drawer, card and action fields', () => {
		const stringType = { type: 'string' };
		expect(SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA.properties).toMatchObject({
			drawerSize: { type: 'string', enum: ['', 'sm', 'md', 'lg'] },
			proposeCard: {
				type: 'object',
				properties: {
					cardKind: {
						type: 'string',
						enum: ['', 'createWorkspace', 'removePasskey', 'approvalDecision'],
					},
					targetRef: stringType,
					preparedActionId: stringType,
				},
			},
			sections: {
				items: {
					type: 'object',
					additionalProperties: false,
					required: [
						'kind',
						'title',
						'question',
						'detail',
						'emptyMessage',
						'tone',
						'approvalFilter',
						'boardFilter',
						'liveness',
						'workspaceId',
						'machineId',
						'columns',
						'rows',
						'items',
						'entries',
						'choices',
					],
					properties: {
						kind: {
							enum: [
								'clarifyChoices',
								'dataTable',
								'approvalSummaryList',
								'boardInboxList',
								'liveAgentsList',
								'statusNotice',
								'keyValueList',
								'timelineList',
							],
						},
						tone: { enum: ['', 'info', 'warning', 'destructive'] },
						approvalFilter: { enum: ['', 'all', 'machine-login'] },
						boardFilter: { enum: ['', 'all', 'needs-you', 'active'] },
						liveness: { enum: ['', 'all', 'active', 'idle', 'offline'] },
						workspaceId: stringType,
						machineId: stringType,
						entries: { items: { properties: { detail: stringType } } },
						choices: { items: { properties: { targetSubtitle: stringType } } },
					},
				},
			},
			viewActions: {
				items: {
					type: 'object',
					properties: {
						kind: {
							type: 'string',
							enum: ['go-to-page', 'set-filter', 'select-item', 'open-detail'],
						},
						page: {
							type: 'string',
							enum: ['', 'approvals', 'workspaces', 'machines', 'people', 'security'],
						},
						filterId: stringType,
						value: stringType,
						itemKind: stringType,
						itemId: stringType,
					},
				},
			},
		});
	});
});

describe('provider wire conversion', () => {
	const empty: SwitchboardTaskProviderEnvelope = {
		mode: 'show',
		drawerSize: null,
		reply: '',
		proposeCard: null,
		fills: [],
		sections: [],
		viewActions: [],
	};
	const filter = { kind: 'set-filter', filterId: 'threads', value: 'needs-you' } as const;
	const wireFilter = { ...filter, page: '', itemKind: '', itemId: '' };
	const baseFlatSection = {
		title: '',
		question: '',
		detail: '',
		emptyMessage: '',
		tone: '',
		approvalFilter: '',
		boardFilter: '',
		liveness: '',
		workspaceId: '',
		machineId: '',
		columns: [],
		rows: [],
		items: [],
		entries: [],
		choices: [],
	};
	const choice = ClarifyChoiceSchema.parse({
		targetKind: 'approval',
		targetTitle: 'Session admission',
		targetSubtitle: null,
		actionLabel: 'Review',
		destructive: false,
		refinedPrompt: 'Show waiting approvals',
	});
	const absentCard = { cardKind: '', targetRef: '', preparedActionId: '' };

	it('round-trips all section and action kinds and encodes absence with empty strings', () => {
		const lists: SwitchboardTaskProviderEnvelope = {
			...empty,
			sections: [
				{ kind: 'approvalSummaryList', filter: 'machine-login', workspaceId: null },
				{ kind: 'boardInboxList', filter: 'needs-you', workspaceId: 'ws-1' },
				{ kind: 'liveAgentsList', workspaceId: null, machineId: null, liveness: 'active' },
				{ kind: 'liveAgentsList', workspaceId: 'ws-1', machineId: 'm-1', liveness: 'idle' },
			],
			viewActions: [
				{ kind: 'go-to-page', page: 'people' },
				filter,
				{ kind: 'select-item', itemKind: 'thread', itemId: 't-1' },
				{ kind: 'open-detail', itemKind: 'live-agent', itemId: 'a-1' },
			],
		};
		const details: SwitchboardTaskProviderEnvelope = {
			...empty,
			mode: 'detail-drawer',
			drawerSize: 'md',
			proposeCard: { cardKind: 'removePasskey', targetRef: 'pk-1', preparedActionId: null },
			fills: [{ fieldId: 'passkeyId', value: 'pk-1' }],
			sections: [
				{ kind: 'dataTable', title: 'Keys', columns: ['Name'], rows: [], emptyMessage: 'No keys' },
				{ kind: 'statusNotice', tone: 'info', title: 'Review', detail: 'Check the key' },
				{
					kind: 'keyValueList',
					title: 'Key',
					items: [{ label: 'ID', value: 'pk-1', monospace: true }],
				},
				{
					kind: 'timelineList',
					title: 'Events',
					entries: [
						{ timestamp: '1', label: 'Added', detail: null, tone: 'info' },
						{ timestamp: '2', label: 'Used', detail: 'Today', tone: 'neutral' },
					],
				},
			],
		};
		const wire = encodeProviderWireEnvelope(lists);
		expect(wire.proposeCard).toEqual(absentCard);
		expect(wire.drawerSize).toBe('');
		expect(wire.viewActions[1]).toEqual(wireFilter);
		expect(wire.sections[2]).toEqual({
			...baseFlatSection,
			kind: 'liveAgentsList',
			workspaceId: '',
			machineId: '',
			liveness: 'active',
		});
		const clarify: SwitchboardTaskProviderEnvelope = {
			...empty,
			mode: 'clarify',
			sections: [
				{
					kind: 'clarifyChoices',
					question: 'Which approvals?',
					choices: [
						choice,
						{
							...choice,
							targetTitle: 'Machine logins',
							targetSubtitle: 'Pending',
							refinedPrompt: 'Show machine logins',
						},
					],
				},
			],
		};
		for (const data of [lists, details, clarify]) {
			expect(normalizeProviderWireEnvelope(encodeProviderWireEnvelope(data))).toEqual({
				success: true,
				data,
			});
		}
	});

	it('defaults only a blank table emptyMessage in both streamed and completed answers', () => {
		const table = {
			kind: 'dataTable',
			title: 'Workspaces',
			columns: ['Name'],
			rows: [['Staging']],
			emptyMessage: '',
		};
		const section = { ...baseFlatSection, ...table };
		const wire = { ...encodeProviderWireEnvelope(empty), sections: [section] };
		const expected = { ...table, emptyMessage: 'No items to show.' };
		expect(SwitchboardSectionSchema.safeParse(table).success).toBe(false);
		expect(normalizeProviderWireSection(section)).toEqual({ success: true, data: expected });
		expect(normalizeProviderWireEnvelope(wire)).toEqual({
			success: true,
			data: { ...empty, sections: [expected] },
		});
		for (const invalid of [
			{ ...section, title: '' },
			{ ...section, columns: [] },
		]) {
			expect(normalizeProviderWireSection(invalid).success).toBe(false);
			expect(normalizeProviderWireEnvelope({ ...wire, sections: [invalid] }).success).toBe(false);
		}
	});

	it('discards only inactive fields after checking the strict wire shape', () => {
		const action = { ...wireFilter, page: 'approvals' };
		const card = { ...absentCard, targetRef: 'ws-1' };
		expect(normalizeProviderWireViewAction(action)).toEqual({ success: true, data: filter });
		expect(normalizeProviderWireProposeCard(card)).toEqual({ success: true, data: null });
		expect(
			normalizeProviderWireEnvelope({
				...encodeProviderWireEnvelope(empty),
				proposeCard: card,
				viewActions: [action],
			}),
		).toEqual({ success: true, data: { ...empty, viewActions: [filter] } });
	});

	it('rejects nulls, unknown fields, invalid active fields and cross-kind filters', () => {
		const wire = encodeProviderWireEnvelope(empty);
		expect(normalizeProviderWireDrawerSize(null).success).toBe(false);
		expect(normalizeProviderWireEnvelope({ ...wire, drawerSize: null }).success).toBe(false);
		for (const card of [null, { ...absentCard, targetRef: null }, { ...absentCard, extra: true }]) {
			expect(normalizeProviderWireProposeCard(card).success).toBe(false);
			expect(normalizeProviderWireEnvelope({ ...wire, proposeCard: card }).success).toBe(false);
		}
		const board = { ...baseFlatSection, kind: 'boardInboxList', boardFilter: 'needs-you' };
		expect(normalizeProviderWireSection({ ...board, approvalFilter: 'all' })).toEqual({
			success: true,
			data: { kind: 'boardInboxList', filter: 'needs-you', workspaceId: null },
		});
		const clarify = {
			...baseFlatSection,
			kind: 'clarifyChoices',
			question: 'Which?',
			choices: [{ ...choice, targetSubtitle: '' }],
		};
		for (const section of [
			{ ...board, workspaceId: null },
			{ ...board, extra: true },
			{ ...board, kind: 'approvalSummaryList' },
			{ ...board, boardFilter: '', approvalFilter: 'machine-login' },
			{ ...baseFlatSection, kind: 'liveAgentsList' },
			clarify,
			{ ...clarify, question: '', choices: [...clarify.choices, ...clarify.choices] },
			{ ...baseFlatSection, kind: 'keyValueList', title: 'Keys' },
			{ ...baseFlatSection, kind: 'dataTable', title: 'Keys', emptyMessage: 'None' },
			{ ...baseFlatSection, kind: 'statusNotice', title: 'Keys', detail: 'None' },
			{
				...baseFlatSection,
				kind: 'liveAgentsList',
				workspaceId: '',
				machineId: null,
				liveness: 'all',
			},
		]) {
			expect(normalizeProviderWireSection(section).success).toBe(false);
			expect(normalizeProviderWireEnvelope({ ...wire, sections: [section] }).success).toBe(false);
		}
		expect(
			normalizeProviderWireViewAction({ ...wireFilter, kind: 'go-to-page', page: 'machines' }),
		).toEqual({ success: true, data: { kind: 'go-to-page', page: 'machines' } });
		for (const action of [
			{ ...wireFilter, page: null },
			{ ...wireFilter, page: 'settings' },
			{ ...wireFilter, kind: 'go-to-page', page: '' },
			{ ...wireFilter, page: 'x'.repeat(41) },
			{ ...wireFilter, extra: true },
			{ ...wireFilter, filterId: '' },
			{ ...wireFilter, kind: 'go-to-page', page: 'settings' },
			{ ...wireFilter, kind: 'select-item', itemKind: 'thread' },
			{ ...wireFilter, kind: 'open-detail', itemId: 'a-1' },
		]) {
			expect(normalizeProviderWireViewAction(action).success).toBe(false);
			expect(
				normalizeProviderWireEnvelope({
					...wire,
					viewActions: [action],
				}).success,
			).toBe(false);
		}
		expect(normalizeProviderWireEnvelope({ ...wire, extra: true }).success).toBe(false);
	});
});

describe('Board context and read-only filters', () => {
	const id = 'x'.repeat(128);
	const label = 't'.repeat(120);
	const thread = { threadId: id, workspaceId: id, title: label, state: 'active' };
	const agent = {
		actorId: id,
		workspaceId: id,
		machineId: id,
		displayName: label,
		liveness: 'idle',
	};
	const previous = {
		page: 'workspaces',
		selection: null,
		listFilter: null,
		visibleItems: [],
		availableCardKinds: [],
	};
	const context = { ...previous, knownThreads: [thread], knownLiveAgents: [agent] };
	it.each([
		{ kind: 'approvalSummaryList', valid: 'machine-login', invalid: 'needs-you' },
		{ kind: 'boardInboxList', valid: 'needs-you', invalid: 'machine-login' },
	])('enforces the filter belonging to $kind after projection', ({ kind, valid, invalid }) => {
		const section = { kind, workspaceId: null };
		expect(SwitchboardReadOnlySectionSchema.safeParse({ ...section, filter: valid }).success).toBe(
			true,
		);
		expect(
			SwitchboardReadOnlySectionSchema.safeParse({ ...section, filter: invalid }).success,
		).toBe(false);
	});
	it('preserves board labels verbatim and counts spaces toward the length limit', (): void => {
		for (const value of [' Release ', ' ', ` ${'x'.repeat(118)} `]) {
			const parsed = AgentLocationContextSchema.parse({
				...context,
				knownThreads: [{ ...thread, title: value }],
				knownLiveAgents: [{ ...agent, displayName: value }],
			});
			expect(parsed.knownThreads[0]?.title).toBe(value);
			expect(parsed.knownLiveAgents[0]?.displayName).toBe(value);
		}
		for (const value of ['', ` ${label}`]) {
			const invalidTitle = { ...context, knownThreads: [{ ...thread, title: value }] };
			const invalidName = { ...context, knownLiveAgents: [{ ...agent, displayName: value }] };
			expect(AgentLocationContextSchema.safeParse(invalidTitle).success).toBe(false);
			expect(AgentLocationContextSchema.safeParse(invalidName).success).toBe(false);
		}
	});

	it('requires both collections and accepts exactly fifty of each at the field limits', () => {
		expect(AgentLocationContextSchema.safeParse(previous).success).toBe(false);
		expect(
			AgentLocationContextSchema.safeParse({
				...context,
				knownThreads: Array.from({ length: 50 }, () => thread),
				knownLiveAgents: Array.from({ length: 50 }, () => agent),
			}).success,
		).toBe(true);
		for (const [key, item, fields] of [
			['knownThreads', thread, ['threadId', 'workspaceId', 'title']],
			['knownLiveAgents', agent, ['actorId', 'workspaceId', 'displayName', 'machineId']],
		] as const) {
			const accepts = (items: unknown): boolean =>
				AgentLocationContextSchema.safeParse({ ...context, [key]: items }).success;
			expect(accepts(undefined)).toBe(false);
			expect(accepts(Array.from({ length: 51 }, () => item))).toBe(false);
			for (const field of fields) {
				for (const value of [
					'',
					'x'.repeat(field === 'title' || field === 'displayName' ? 121 : 129),
				]) {
					expect(accepts([{ ...item, [field]: value }])).toBe(false);
				}
			}
			for (const field of [
				'body',
				'markdown',
				'lastPostPreview',
				'posts',
				'sessionId',
				'token',
				'cookie',
				'secret',
				'other',
			]) {
				expect(accepts([{ ...item, [field]: 'private' }])).toBe(false);
			}
		}
	});
	it('projects only read filters into the strict provider grammar and refuses write frames', () => {
		for (const section of [
			{ kind: 'boardInboxList', workspaceId: null, filter: 'needs-you' },
			{ kind: 'liveAgentsList', workspaceId: id, machineId: null, liveness: 'offline' },
		]) {
			expect(JSON.stringify(SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA)).toContain(section.kind);
			for (const schema of [SwitchboardSectionSchema, SwitchboardReadOnlySectionSchema]) {
				expect(schema.parse(section)).toEqual(section);
				for (const invalid of [
					{ workspaceId: undefined },
					{ workspaceId: id + 'x' },
					{ sessionId: 'private' },
					{ body: 'post' },
					...(section.kind === 'boardInboxList'
						? [{ filter: 'closed' }]
						: [{ machineId: '' }, { liveness: 'busy' }]),
				]) {
					expect(schema.safeParse({ ...section, ...invalid }).success).toBe(false);
				}
			}
		}
		for (const type of [
			'commit',
			'postToThread',
			'postToBoard',
			'sendDirectNudge',
			'sendPersonDirectNudge',
		]) {
			expect(SwitchboardTaskStreamFrameSchema.safeParse({ type }).success).toBe(false);
		}
	});
});
