import { describe, expect, it } from 'vitest';

import { matchAuthFastSearchHit } from './auth-fast-search';
import {
	SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA,
	AgentLocationContextSchema,
	SwitchboardSectionSchema,
	SwitchboardReadOnlySectionSchema,
	SwitchboardTaskStreamFrameSchema,
	ClarifyChoiceSchema,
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
				walkProviderConstraints(value, `${path}.${key}`);
			}
			// Nullable enums must never combine array type with enum.
			if (Array.isArray(record.type) && 'enum' in record) {
				throw new Error(`${path} must represent nullable enum via anyOf, not type[] + enum`);
			}
		};
		walkProviderConstraints(SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA);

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
