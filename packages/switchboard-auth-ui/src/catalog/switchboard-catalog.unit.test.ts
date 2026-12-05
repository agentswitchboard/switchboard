import { describe, expect, it } from 'vitest';

import { buildLocalComposedView } from './auth-fast-search';
import {
	ComposerProxyRequestSchema,
	composeViewToProviderEnvelope,
	createSwitchboardViewStreamAssembler,
	MAX_COMPOSER_KEY_VALUE_LENGTH,
	MAX_COMPOSER_TABLE_ROWS,
	normalizeProviderEnvelopeToComposedView,
	ProposalPayloadSchema,
	serializeSwitchboardViewToFrames,
	SWITCHBOARD_COMPOSED_VIEW_JSON_SCHEMA,
	SWITCHBOARD_PROVIDER_JSON_SCHEMA,
	SwitchboardStreamFrameSchema,
	validateSwitchboardComposedView,
	type SwitchboardComposedView,
} from './switchboard-catalog';
import { matchAuthFastSearchHit } from './switchboard-request-bar-panel';
import { ClarifyChoiceSchema, SwitchboardComposedViewSchema } from './switchboard-view-schemas';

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

	it('keeps the local clarify view valid when it embeds a 110-character organization name', () => {
		const organizationName = `Org-${'x'.repeat(106)}`;
		expect(organizationName).toHaveLength(110);

		const view = buildLocalComposedView('clarify-machines', {
			organizationName,
			pendingApprovalCount: 12,
		});

		expect(SwitchboardComposedViewSchema.safeParse(view).success).toBe(true);
		expect(validateSwitchboardComposedView(view).kind).toBe('valid');
		if (view.mode !== 'clarify') {
			throw new Error('expected a clarify view');
		}
		for (const choice of view.clarify.choices) {
			expect((choice.targetSubtitle ?? '').length).toBeLessThanOrEqual(120);
		}
		expect(view.clarify.choices[0]?.targetSubtitle?.startsWith('12 waiting in Org-')).toBe(true);
	});

	it('requires every clarify choice field in the strict provider grammar', () => {
		const serialized = JSON.stringify(SWITCHBOARD_PROVIDER_JSON_SCHEMA);
		for (const field of [
			'targetKind',
			'targetTitle',
			'targetSubtitle',
			'actionLabel',
			'destructive',
			'refinedPrompt',
		]) {
			expect(serialized).toContain(`"${field}"`);
		}
		expect(serialized).not.toContain('"label","refinedPrompt"');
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

describe('Switchboard constrained Zod v4 catalog, JSON Schema, and stream frames (D1 + D3)', () => {
	it('accepts a valid ComposerProxyRequest and rejects unknown keys or invalid fields fail-closed', () => {
		const validRequest = {
			submissionId: '11111111-1111-4111-8111-111111111111',
			prompt: 'Show workspaces in this org',
			destination: 'approvals',
			organizationName: 'Sunstack',
			viewerRole: 'owner',
			activeProposalKind: null,
			knownWorkspaces: [{ id: 'ws-1', name: 'staging' }],
			knownPasskeys: [{ id: 'pk-1', label: '1Password Passkey' }],
			pendingApprovalCount: 2,
		};
		expect(ComposerProxyRequestSchema.safeParse(validRequest).success).toBe(true);
		expect(
			ComposerProxyRequestSchema.safeParse({ ...validRequest, cookie: 'session=secret' }).success,
		).toBe(false);
		expect(
			ComposerProxyRequestSchema.safeParse({ ...validRequest, destination: 'machines' }).success,
		).toBe(false);
		expect(ComposerProxyRequestSchema.safeParse({ ...validRequest, prompt: '   ' }).success).toBe(
			false,
		);
	});

	it('emits a Draft-07 strict JSON Schema where every object requires all keys and forbids additionalProperties', () => {
		expect(SWITCHBOARD_COMPOSED_VIEW_JSON_SCHEMA.$schema).toBe(
			'http://json-schema.org/draft-07/schema#',
		);
		walkStrictSchemaObjects(SWITCHBOARD_COMPOSED_VIEW_JSON_SCHEMA);
	});

	it('emits an Anthropic/OpenRouter strict-compatible single-root SWITCHBOARD_PROVIDER_JSON_SCHEMA with zero oneOf or unsupported constraint keywords (P1-6)', () => {
		expect(SWITCHBOARD_PROVIDER_JSON_SCHEMA.type).toBe('object');
		walkStrictSchemaObjects(SWITCHBOARD_PROVIDER_JSON_SCHEMA);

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
		walkProviderConstraints(SWITCHBOARD_PROVIDER_JSON_SCHEMA);

		const drawerSizeProp =
			typeof SWITCHBOARD_PROVIDER_JSON_SCHEMA.properties === 'object' &&
			SWITCHBOARD_PROVIDER_JSON_SCHEMA.properties !== null
				? Object.fromEntries(Object.entries(SWITCHBOARD_PROVIDER_JSON_SCHEMA.properties)).drawerSize
				: null;
		expect(drawerSizeProp).toEqual({
			anyOf: [{ type: 'string', enum: ['sm', 'md', 'lg'] }, { type: 'null' }],
		});
	});

	it('normalizes valid provider envelopes and rejects mismatched mode-to-field invariants fail-closed (P1-6)', () => {
		const sampleDrawer: SwitchboardComposedView = {
			mode: 'detail-drawer',
			title: 'Inspect staging',
			subtitle: null,
			size: 'md',
			sections: [
				{
					kind: 'keyValueList',
					title: 'Metadata',
					items: [{ label: 'Workspace ID', value: 'ws-staging', monospace: true }],
				},
			],
			escalateProposal: {
				kind: 'editableProposal',
				payload: { proposalKind: 'removePasskey', passkeyId: 'pk-1' },
				advisoryTitle: 'Remove passkey',
				confirmLabel: 'Remove passkey',
			},
		};
		const envelope = composeViewToProviderEnvelope(sampleDrawer);
		expect(normalizeProviderEnvelopeToComposedView(envelope)).toEqual({
			kind: 'valid',
			view: sampleDrawer,
		});

		const invalidEnvelopes: readonly unknown[] = [
			// show with non-null proposal
			{
				...envelope,
				mode: 'show',
				drawerSize: null,
			},
			// detail-drawer with null drawerSize
			{
				...envelope,
				drawerSize: null,
			},
			// propose with non-empty sections
			{
				...envelope,
				mode: 'propose',
				drawerSize: null,
			},
			// removePasskey with non-null workspaceName
			{
				mode: 'propose',
				title: 'Remove passkey',
				subtitle: null,
				drawerSize: null,
				clarify: null,
				proposal: {
					proposalKind: 'removePasskey',
					advisoryTitle: 'Remove',
					confirmLabel: 'Remove',
					workspaceName: 'leaked',
					workspaceDescription: null,
					passkeyId: 'pk-1',
				},
				sections: [],
			},
			// createWorkspace with non-null passkeyId
			{
				mode: 'propose',
				title: 'Create workspace',
				subtitle: null,
				drawerSize: null,
				clarify: null,
				proposal: {
					proposalKind: 'createWorkspace',
					advisoryTitle: 'Create',
					confirmLabel: 'Create',
					workspaceName: 'qa',
					workspaceDescription: 'desc',
					passkeyId: 'pk-leaked',
				},
				sections: [],
			},
		];
		for (const candidate of invalidEnvelopes) {
			expect(normalizeProviderEnvelopeToComposedView(candidate).kind).toBe('rejected');
		}
	});

	it('enforces strict 2-kind ProposalPayloadSchema and rejects unknown keys or unshipped kinds', () => {
		expect(
			ProposalPayloadSchema.safeParse({
				proposalKind: 'createWorkspace',
				name: 'prod',
				description: 'desc',
				extraKey: true,
			}).success,
		).toBe(false);
		expect(
			ProposalPayloadSchema.safeParse({
				proposalKind: 'revokeMachine',
				enrollmentId: 'enr-1',
			}).success,
		).toBe(false);
	});

	it('round-trips all four SwitchboardComposedView modes through SwitchboardStreamFrameSchema and the assembler', () => {
		const views: readonly SwitchboardComposedView[] = [
			{
				mode: 'show',
				title: 'Workspaces',
				subtitle: null,
				sections: [
					{
						kind: 'dataTable',
						title: 'Known workspaces',
						columns: ['Name', 'ID'],
						rows: [['staging', 'ws-staging']],
						emptyMessage: 'None',
					},
				],
			},
			{
				mode: 'clarify',
				title: 'Pick an action',
				subtitle: 'Clarify your request',
				clarify: {
					kind: 'clarifyChoices',
					question: 'What next?',
					choices: [
						{
							targetKind: 'approval',
							targetTitle: 'Pending approvals',
							targetSubtitle: null,
							actionLabel: 'Show',
							destructive: false,
							refinedPrompt: 'Show pending approvals',
						},
						{
							targetKind: 'workspace',
							targetTitle: 'qa workspace',
							targetSubtitle: 'QA runs',
							actionLabel: 'Create',
							destructive: false,
							refinedPrompt: 'Create workspace qa',
						},
					],
				},
			},
			{
				mode: 'propose',
				title: 'Create workspace',
				subtitle: 'Review before creating',
				proposal: {
					kind: 'editableProposal',
					payload: { proposalKind: 'createWorkspace', name: 'qa', description: 'QA runs' },
					advisoryTitle: 'Create workspace qa',
					confirmLabel: 'Create workspace',
				},
			},
			{
				mode: 'detail-drawer',
				title: 'Passkey YubiKey 5C',
				subtitle: 'Read-only inspection',
				size: 'md',
				sections: [
					{
						kind: 'keyValueList',
						title: 'Passkey metadata',
						items: [{ label: 'Passkey ID', value: 'pk-1', monospace: true }],
					},
					{
						kind: 'timelineList',
						title: 'Activity',
						entries: [
							{
								timestamp: '2m ago',
								label: 'Verified sign-in',
								detail: 'Desktop Chromium',
								tone: 'info',
							},
						],
					},
				],
				escalateProposal: {
					kind: 'editableProposal',
					payload: { proposalKind: 'removePasskey', passkeyId: 'pk-1' },
					advisoryTitle: 'Remove passkey',
					confirmLabel: 'Remove passkey',
				},
			},
		];

		for (const view of views) {
			const frames = serializeSwitchboardViewToFrames(view);
			const assembler = createSwitchboardViewStreamAssembler();
			for (const frame of frames) {
				expect(SwitchboardStreamFrameSchema.safeParse(frame).success).toBe(true);
				const applied = assembler.applyFrame(frame);
				expect(applied.ok).toBe(true);
			}
			expect(assembler.isDone()).toBe(true);
			expect(validateSwitchboardComposedView(assembler.buildFinalCandidate())).toEqual({
				kind: 'valid',
				view,
			});
		}
	});

	it('rejects escalate frames outside detail-drawer mode and invalid section-mode combinations', () => {
		const assembler = createSwitchboardViewStreamAssembler();
		expect(
			assembler.applyFrame({
				type: 'root',
				mode: 'show',
				title: 'Approvals',
				subtitle: null,
				size: null,
			}).ok,
		).toBe(true);
		expect(
			assembler.applyFrame({
				type: 'escalate',
				proposal: {
					kind: 'editableProposal',
					payload: { proposalKind: 'removePasskey', passkeyId: 'pk-1' },
					advisoryTitle: 'Remove',
					confirmLabel: 'Remove',
				},
			}).ok,
		).toBe(false);
		expect(
			assembler.applyFrame({
				type: 'section',
				section: {
					kind: 'editableProposal',
					payload: { proposalKind: 'createWorkspace', name: 'x', description: '' },
					advisoryTitle: 'X',
					confirmLabel: 'Create',
				},
			}).ok,
		).toBe(false);
	});

	it('matches Tier-0 inspect workspace and inspect passkey fast-search hits into detail-drawer views', () => {
		const context = {
			organizationName: 'Sunstack',
			knownWorkspaces: [{ id: 'ws-staging', name: 'staging' }],
			knownPasskeys: [{ id: 'pk-real-x', label: 'YubiKey 5C Primary' }],
			pendingApprovalCount: 1,
		};

		const wsInspect = matchAuthFastSearchHit('inspect staging', context);
		expect(wsInspect?.kind).toBe('detail-drawer');
		if (wsInspect?.kind === 'detail-drawer') {
			expect(validateSwitchboardComposedView(wsInspect.view).kind).toBe('valid');
			expect(wsInspect.view.escalateProposal).toBeNull();
			expect(wsInspect.view.sections[0]?.kind).toBe('keyValueList');
		}

		const pkInspect = matchAuthFastSearchHit('inspect passkey YubiKey 5C Primary', context);
		expect(pkInspect?.kind).toBe('detail-drawer');
		if (pkInspect?.kind === 'detail-drawer') {
			expect(validateSwitchboardComposedView(pkInspect.view).kind).toBe('valid');
			expect(pkInspect.view.escalateProposal?.payload).toEqual({
				proposalKind: 'removePasskey',
				passkeyId: 'pk-real-x',
			});
		}

		// P2-2: 256-char passkey IDs clamp display value to 240 chars while keeping full trusted ID in escalateProposal.
		const longPasskeyId = `pk-${'a'.repeat(253)}`;
		expect(longPasskeyId.length).toBe(256);
		const longPkInspect = matchAuthFastSearchHit('inspect passkey Long Key', {
			...context,
			knownPasskeys: [{ id: longPasskeyId, label: 'Long Key' }],
		});
		expect(longPkInspect?.kind).toBe('detail-drawer');
		if (longPkInspect?.kind === 'detail-drawer') {
			expect(validateSwitchboardComposedView(longPkInspect.view).kind).toBe('valid');
			const kvSection = longPkInspect.view.sections[0];
			expect(kvSection?.kind).toBe('keyValueList');
			if (kvSection?.kind === 'keyValueList') {
				const idItem = kvSection.items.find((item) => item.label === 'Passkey ID');
				expect(idItem?.value.length).toBeLessThanOrEqual(MAX_COMPOSER_KEY_VALUE_LENGTH);
			}
			expect(longPkInspect.view.escalateProposal?.payload).toEqual({
				proposalKind: 'removePasskey',
				passkeyId: longPasskeyId,
			});
		}

		// Oversized lists stay clamped to MAX_COMPOSER_TABLE_ROWS.
		const oversizedWorkspaces = Array.from({ length: 55 }, (_, index) => ({
			id: `ws-${String(index + 1)}`,
			name: `workspace-${String(index + 1)}-${'w'.repeat(150)}`,
		}));
		const wsListHit = matchAuthFastSearchHit('workspaces', {
			...context,
			knownWorkspaces: oversizedWorkspaces,
		});
		expect(wsListHit?.kind).toBe('destination');
		if (wsListHit?.kind === 'destination') {
			expect(validateSwitchboardComposedView(wsListHit.view).kind).toBe('valid');
			const firstSection = wsListHit.view.sections[0];
			expect(firstSection?.kind).toBe('dataTable');
			if (firstSection?.kind === 'dataTable') {
				expect(firstSection.rows.length).toBeLessThanOrEqual(MAX_COMPOSER_TABLE_ROWS);
			}
		}
	});
});
