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

	it('keeps different keys, incompatible values and extra keywords separate', () => {
		const first = {
			type: 'object',
			properties: { tag: firstTag },
			required: ['tag'],
			additionalProperties: false,
		};
		for (const other of [
			{ ...first, properties: { label: tags }, required: ['label'] },
			{ ...first, properties: { tag: stringType } },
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
			// Nullable enums must never combine array type with enum.
			if (Array.isArray(record.type) && 'enum' in record) {
				throw new Error(`${path} must represent nullable enum via anyOf, not type[] + enum`);
			}
		};
		walkProviderConstraints(SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA);
		expect(unionPaths.toSorted()).toEqual([
			'$.properties.drawerSize',
			'$.properties.proposeCard',
			'$.properties.sections.items',
			'$.properties.viewActions.items',
		]);
		expect(
			new TextEncoder().encode(JSON.stringify(SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA)).byteLength,
		).toBeLessThanOrEqual(3800);

		const drawerSizeProp =
			typeof SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA.properties === 'object' &&
			SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA.properties !== null
				? Object.fromEntries(Object.entries(SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA.properties))
						.drawerSize
				: null;
		expect(drawerSizeProp).toEqual({
			anyOf: [{ type: 'string', enum: ['sm', 'md', 'lg'] }, { type: 'null' }],
		});
	});

	it('keeps every section and action kind in six section and three action branches', () => {
		const nullableString = { type: ['string', 'null'] };
		expect(SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA.properties).toMatchObject({
			proposeCard: {
				anyOf: [
					{
						type: 'object',
						properties: { targetRef: nullableString, preparedActionId: nullableString },
					},
					{ type: 'null' },
				],
			},
			sections: {
				items: {
					anyOf: [
						{ properties: { kind: { const: 'dataTable' } } },
						{
							properties: {
								kind: { type: 'string', enum: ['approvalSummaryList', 'boardInboxList'] },
								filter: { type: 'string', enum: ['all', 'machine-login', 'needs-you', 'active'] },
								workspaceId: nullableString,
							},
						},
						{
							properties: {
								kind: { const: 'liveAgentsList' },
								workspaceId: nullableString,
								machineId: nullableString,
							},
						},
						{ properties: { kind: { const: 'statusNotice' } } },
						{ properties: { kind: { const: 'keyValueList' } } },
						{
							properties: {
								kind: { const: 'timelineList' },
								entries: { items: { properties: { detail: nullableString } } },
							},
						},
					],
				},
			},
			viewActions: {
				items: {
					anyOf: [
						{ properties: { kind: { const: 'go-to-page' } } },
						{ properties: { kind: { const: 'set-filter' } } },
						{
							properties: {
								kind: { type: 'string', enum: ['select-item', 'open-detail'] },
								itemKind: { type: 'string' },
								itemId: { type: 'string' },
							},
						},
					],
				},
			},
		});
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
