// @vitest-environment jsdom
import { RequestBar, type LocalComposerIntent } from '@agent-collaboration/switchboard-genui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SecurityPanel } from './admin/security-panel';
import { WorkspacesPanel } from './admin/workspaces-panel';
import {
	approvalRequestRecordSchema,
	formatOptionLifetime,
	type ApprovalRequestRecord,
} from './approvals/approval-schema';
import { MachineLoginApprovalCard, ProviderApprovalCard } from './approvals/index';
import { ProviderQuestionCard } from './approvals/provider-question-card';
import { buildTotpQrDataUri } from './auth/totp-qr';
import { buildLocalComposedView } from './catalog/auth-fast-search';
import {
	ProposalPayloadSchema,
	SWITCHBOARD_COMPOSED_VIEW_JSON_SCHEMA,
	validateSwitchboardComposedView,
	type SwitchboardComposedView,
} from './catalog/switchboard-catalog';
import { CliContinuationView } from './ceremony/cli-continuation-view';
import {
	CreateOrganizationView,
	deriveOrganizationSlug,
} from './ceremony/create-organization-view';
import { FactorSetupView } from './ceremony/factor-setup-view';
import { SignInCardView } from './ceremony/sign-in-card-view';
import {
	SwitchboardRequestBar,
	type SwitchboardRequestBarProps,
} from './composer/switchboard-request-bar';
import { SwitchboardComposedViewRenderer } from './registry/switchboard-registry';

function armDestructiveButton(button: HTMLElement): void {
	vi.useFakeTimers();
	try {
		fireEvent.click(button);
		act(() => {
			vi.advanceTimersByTime(500);
		});
	} finally {
		vi.useRealTimers();
	}
}

afterEach(() => {
	cleanup();
});

function assertStrictJsonSchemaObjects(node: unknown, path = '$'): void {
	if (typeof node !== 'object' || node === null) {
		return;
	}
	if (Array.isArray(node)) {
		for (let i = 0; i < node.length; i += 1) {
			assertStrictJsonSchemaObjects(node[i], `${path}[${String(i)}]`);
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
		const propKeys = Object.keys(record.properties).sort();
		const requiredKeys = Array.isArray(record.required) ? record.required.map(String).sort() : [];
		expect(requiredKeys, `${path} must require every property for strict decoding`).toEqual(
			propKeys,
		);
	}
	for (const [key, value] of Object.entries(record)) {
		assertStrictJsonSchemaObjects(value, `${path}.${key}`);
	}
}

describe('Switchboard auth-ui schemas and catalog', () => {
	it('emits a strict Draft-07 JSON Schema under Zod v4 jitless with additionalProperties: false and all keys required', () => {
		expect(SWITCHBOARD_COMPOSED_VIEW_JSON_SCHEMA.$schema).toBe(
			'http://json-schema.org/draft-07/schema#',
		);
		assertStrictJsonSchemaObjects(SWITCHBOARD_COMPOSED_VIEW_JSON_SCHEMA);
		const serialized = JSON.stringify(SWITCHBOARD_COMPOSED_VIEW_JSON_SCHEMA);
		expect(serialized).toContain('detail-drawer');
		expect(serialized).toContain('keyValueList');
		expect(serialized).toContain('timelineList');
		expect(serialized).toContain('editableProposal');
	});

	it('validates only the closed DEL-UI-3 2-kind EditableProposal union', () => {
		expect(
			ProposalPayloadSchema.safeParse({
				proposalKind: 'createWorkspace',
				name: 'staging',
				description: 'Staging runs',
			}).success,
		).toBe(true);
		expect(
			ProposalPayloadSchema.safeParse({
				proposalKind: 'removePasskey',
				passkeyId: 'pk-1',
			}).success,
		).toBe(true);
		expect(
			ProposalPayloadSchema.safeParse({
				proposalKind: 'deleteAllData',
			}).success,
		).toBe(false);
	});

	it('encodes 1Password-compatible TOTP QR SVG into a data:image/svg+xml URI', () => {
		const uri = buildTotpQrDataUri(
			'otpauth://totp/Switchboard:shravan?secret=JBSWY3DPEHPK3PXP&issuer=Switchboard',
		);
		expect(uri.startsWith('data:image/svg+xml;utf8,')).toBe(true);
		expect(decodeURIComponent(uri)).toContain('<svg');
	});

	it('validates discriminated approval protocol records via Zod schemas', () => {
		const parsed = approvalRequestRecordSchema.safeParse({
			kind: 'providerApproval',
			requestId: 'apr-01a22c',
			workspaceId: 'ws-staging',
			workspace: 'staging',
			originKind: 'machine_session',
			machineId: 'mac-studio-01',
			expiresLabel: 'Expires in 58m',
			status: 'waiting',
			offer: {
				title: 'Run pnpm build',
				options: [
					{
						id: 1,
						label: 'Allow once',
						effect: 'allow',
						lasts: { kind: 'thisRequest' },
					},
					{
						id: 2,
						label: 'Decline',
						effect: 'decline',
						lasts: { kind: 'thisRequest' },
					},
				],
			},
		});
		expect(parsed.success).toBe(true);
		expect(
			formatOptionLifetime({ kind: 'keptUntilChanged', kept: 'agentRulesFile' }).persistent,
		).toBe(true);
	});

	it('accepts a machine-less Switchboard bot origin and aborted approvals, but never a machine session without a machine or omitted originKind', () => {
		const abortedApproval = {
			kind: 'providerApproval',
			requestId: 'apr-aborted-01',
			workspaceId: 'ws-staging',
			workspace: 'staging',
			expiresLabel: 'Ended',
			status: 'aborted',
			chosenOptionId: 2,
			offer: {
				title: 'End the session for good',
				options: [
					{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } },
					{ id: 2, label: 'Abort turn', effect: 'abort', lasts: { kind: 'thisRequest' } },
				],
			},
		};

		expect(
			approvalRequestRecordSchema.safeParse({
				...abortedApproval,
				originKind: 'switchboard_bot',
				machineId: null,
			}).success,
		).toBe(true);
		expect(
			approvalRequestRecordSchema.safeParse({
				...abortedApproval,
				originKind: 'machine_session',
				machineId: 'mac-studio-01',
			}).success,
		).toBe(true);
		expect(
			approvalRequestRecordSchema.safeParse({ ...abortedApproval, machineId: 'mac-studio-01' })
				.success,
		).toBe(false);
		expect(
			approvalRequestRecordSchema.safeParse({ ...abortedApproval, machineId: null }).success,
		).toBe(false);
		expect(
			approvalRequestRecordSchema.safeParse({
				...abortedApproval,
				originKind: 'machine_session',
				machineId: null,
			}).success,
		).toBe(false);
	});
});

describe('D3 validateSwitchboardComposedView pre-mount gate', () => {
	it.each<LocalComposerIntent>(['show-approvals', 'propose-workspace', 'clarify-machines'])(
		'accepts the locally composed %s view',
		(intent) => {
			const view = buildLocalComposedView(intent, {
				organizationName: 'staging',
				pendingApprovalCount: 2,
			});
			expect(validateSwitchboardComposedView(view)).toEqual({ kind: 'valid', view });
		},
	);

	it('accepts a detail-drawer view with keyValueList, timelineList, and optional escalateProposal', () => {
		const drawerView: SwitchboardComposedView = {
			mode: 'detail-drawer',
			title: 'Workspace staging',
			subtitle: 'Inspection details',
			size: 'md',
			sections: [
				{
					kind: 'keyValueList',
					title: 'Metadata',
					items: [{ label: 'Workspace ID', value: 'ws-staging', monospace: true }],
				},
				{
					kind: 'timelineList',
					title: 'Recent events',
					entries: [
						{
							timestamp: '2m ago',
							label: 'Workspace created',
							detail: 'Created by owner',
							tone: 'info',
						},
					],
				},
			],
			escalateProposal: null,
		};
		expect(validateSwitchboardComposedView(drawerView)).toEqual({
			kind: 'valid',
			view: drawerView,
		});
	});

	it.each<readonly [string, unknown]>([
		[
			'an out-of-catalog enum tone',
			{
				mode: 'show',
				title: 'T',
				subtitle: null,
				sections: [{ kind: 'statusNotice', tone: 'invalid', title: 'T', detail: 'D' }],
			},
		],
		[
			'an unknown property on a section',
			{
				mode: 'show',
				title: 'T',
				subtitle: null,
				sections: [
					{ kind: 'statusNotice', tone: 'info', title: 'T', detail: 'D', html: '<img onerror>' },
				],
			},
		],
		[
			'an unregistered section kind',
			{
				mode: 'show',
				title: 'T',
				subtitle: null,
				sections: [{ kind: 'rawHtml', html: '<script>' }],
			},
		],
		[
			'a legacy graph envelope',
			{
				root: 'stack',
				elements: {
					stack: { type: 'SectionStack', props: { title: 'T' }, children: [] },
				},
			},
		],
		[
			'an editableProposal embedded inside show sections',
			{
				mode: 'show',
				title: 'T',
				subtitle: null,
				sections: [
					{
						kind: 'editableProposal',
						payload: { proposalKind: 'createWorkspace', name: 'x', description: '' },
						advisoryTitle: 'X',
						confirmLabel: 'Create',
					},
				],
			},
		],
		[
			'a detail-drawer missing size',
			{
				mode: 'detail-drawer',
				title: 'T',
				subtitle: null,
				sections: [{ kind: 'statusNotice', tone: 'info', title: 'T', detail: 'D' }],
				escalateProposal: null,
			},
		],
	])('rejects %s', (_label, candidate) => {
		expect(validateSwitchboardComposedView(candidate).kind).toBe('rejected');
	});
});

describe('Switchboard auth-ui approval cards', () => {
	it('dispatches primary allow, dropdown extra allow scope, decline, and abort on ProviderApprovalCard', () => {
		const onSelectOption = vi.fn();
		const request: Extract<ApprovalRequestRecord, { readonly kind: 'providerApproval' }> = {
			kind: 'providerApproval',
			requestId: 'apr-01',
			workspaceId: 'ws-staging',
			workspace: 'staging',
			originKind: 'machine_session',
			machineId: 'mac-studio-01',
			expiresLabel: 'Expires in 58m',
			status: 'waiting',
			offer: {
				title: 'Run pnpm build',
				description: 'Builds workspace packages.',
				subject: 'pnpm build',
				options: [
					{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } },
					{
						id: 6,
						label: 'Allow for 10 min',
						effect: 'allow',
						lasts: { kind: 'forDuration', durationMinutes: 10, kept: 'agentMemory' },
					},
					{
						id: 2,
						label: 'Allow for session',
						effect: 'allow',
						lasts: { kind: 'thisSession', kept: 'agentMemory' },
					},
					{
						id: 3,
						label: 'Always allow pnpm',
						effect: 'allow',
						lasts: { kind: 'keptUntilChanged', kept: 'agentRulesFile' },
					},
					{ id: 4, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
					{ id: 5, label: 'Abort turn', effect: 'abort', lasts: { kind: 'thisRequest' } },
				],
			},
		};

		render(createElement(ProviderApprovalCard, { request, onSelectOption }));

		fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
		expect(onSelectOption).toHaveBeenCalledWith('apr-01', 1, 'allow');

		fireEvent.click(screen.getByRole('button', { name: 'Allow for 10 min' }));
		expect(onSelectOption).toHaveBeenCalledWith('apr-01', 6, 'allow');

		fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
		expect(onSelectOption).toHaveBeenCalledWith('apr-01', 4, 'decline');

		fireEvent.click(screen.getByRole('button', { name: 'Abort turn' }));
		expect(onSelectOption).toHaveBeenCalledWith('apr-01', 5, 'abort');

		fireEvent.click(screen.getByRole('button', { name: 'More allow scopes' }));
		fireEvent.click(screen.getByText('Always allow pnpm'));
		expect(onSelectOption).toHaveBeenCalledWith('apr-01', 3, 'allow');
	});

	it('collects choice and text answers on ProviderQuestionCard', () => {
		const onSubmit = vi.fn();
		const onDecline = vi.fn();
		const request: Extract<ApprovalRequestRecord, { readonly kind: 'providerQuestion' }> = {
			kind: 'providerQuestion',
			requestId: 'qst-01',
			workspaceId: 'ws-staging',
			workspace: 'staging',
			originKind: 'machine_session',
			machineId: 'mbp-m4-work',
			expiresLabel: 'Expires in 29m',
			status: 'waiting',
			offer: {
				prompt: 'Select target environment',
				fields: [
					{
						kind: 'singleChoice',
						fieldId: 1,
						label: 'Environment',
						required: true,
						options: [
							{ optionId: 10, label: 'Staging' },
							{ optionId: 20, label: 'Production' },
						],
					},
					{
						kind: 'text',
						fieldId: 2,
						label: 'Note',
						description: 'Reason',
						required: false,
					},
				],
			},
		};

		render(createElement(ProviderQuestionCard, { request, onSubmit, onDecline }));
		fireEvent.click(screen.getByRole('button', { name: 'Staging' }));
		fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Dry run' } });
		fireEvent.click(screen.getByRole('button', { name: 'Submit answer' }));
		expect(onSubmit).toHaveBeenCalledWith('qst-01', { 1: '10', 2: 'Dry run' });
	});

	it('answers boolean fields with Yes/No buttons and holds Submit until every required field is answered', () => {
		const onSubmit = vi.fn();
		const request: Extract<ApprovalRequestRecord, { readonly kind: 'providerQuestion' }> = {
			kind: 'providerQuestion',
			requestId: 'qst-02',
			workspaceId: 'ws-staging',
			workspace: 'staging',
			originKind: 'machine_session',
			machineId: 'mbp-m4-work',
			expiresLabel: 'Expires in 29m',
			status: 'waiting',
			offer: {
				prompt: 'Deploy after build?',
				fields: [
					{ kind: 'boolean', fieldId: 1, label: 'Deploy', required: true },
					{ kind: 'text', fieldId: 2, label: 'Ticket', required: true },
				],
			},
		};

		render(createElement(ProviderQuestionCard, { request, onSubmit, onDecline: vi.fn() }));

		const deployGroup = screen.getByRole('group', { name: 'Deploy' });
		expect(within(deployGroup).queryByRole('textbox')).toBeNull();
		const submit = screen.getByRole('button', { name: 'Submit answer' });
		expect(submit.hasAttribute('disabled')).toBe(true);

		fireEvent.click(within(deployGroup).getByRole('button', { name: 'Yes' }));
		expect(
			within(deployGroup).getByRole('button', { name: 'Yes' }).getAttribute('aria-pressed'),
		).toBe('true');
		fireEvent.change(screen.getByLabelText('Ticket'), { target: { value: '   ' } });
		expect(submit.hasAttribute('disabled')).toBe(true);

		fireEvent.change(screen.getByLabelText('Ticket'), { target: { value: 'OPS-12' } });
		expect(submit.hasAttribute('disabled')).toBe(false);
		fireEvent.click(submit);
		expect(onSubmit).toHaveBeenCalledWith('qst-02', { 1: 'true', 2: 'OPS-12' });
	});

	it('labels terminal ProviderQuestionCard states in words instead of raw status enums', () => {
		const baseRequest: Extract<ApprovalRequestRecord, { readonly kind: 'providerQuestion' }> = {
			kind: 'providerQuestion',
			requestId: 'qst-03',
			workspaceId: 'ws-staging',
			workspace: 'staging',
			originKind: 'machine_session',
			machineId: 'mbp-m4-work',
			expiresLabel: 'Expired',
			status: 'decided',
			offer: {
				prompt: 'Pick one',
				fields: [{ kind: 'text', fieldId: 1, label: 'Answer', required: false }],
			},
		};
		const { rerender } = render(
			createElement(ProviderQuestionCard, {
				request: baseRequest,
				onSubmit: vi.fn(),
				onDecline: vi.fn(),
			}),
		);
		expect(screen.getByText('Answered')).toBeTruthy();

		rerender(
			createElement(ProviderQuestionCard, {
				request: { ...baseRequest, status: 'timedOut' },
				onSubmit: vi.fn(),
				onDecline: vi.fn(),
			}),
		);
		expect(screen.getByText('Timed out')).toBeTruthy();
		expect(screen.queryByText('timedOut')).toBeNull();
	});

	it('warns Not verified or Persistent on the primary allow button when no this-request option exists', () => {
		const request: Extract<ApprovalRequestRecord, { readonly kind: 'providerApproval' }> = {
			kind: 'providerApproval',
			requestId: 'apr-02',
			workspaceId: 'ws-staging',
			workspace: 'staging',
			originKind: 'machine_session',
			machineId: 'mac-studio-01',
			expiresLabel: 'Expires in 58m',
			status: 'waiting',
			offer: {
				title: 'Edit settings.json',
				options: [
					{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'notVerified' } },
					{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
				],
			},
		};
		const { rerender } = render(
			createElement(ProviderApprovalCard, { request, onSelectOption: vi.fn() }),
		);
		const primaryAllow = screen.getByRole('button', { name: /^Allow/ });
		expect(within(primaryAllow).getByText('Not verified')).toBeTruthy();

		rerender(
			createElement(ProviderApprovalCard, {
				request: {
					...request,
					offer: {
						...request.offer,
						options: [
							{
								id: 1,
								label: 'Always allow',
								effect: 'allow',
								lasts: { kind: 'keptUntilChanged', kept: 'agentSettingsFile' },
							},
						],
					},
				},
				onSelectOption: vi.fn(),
			}),
		);
		expect(
			within(screen.getByRole('button', { name: /^Always allow/ })).getByText('Persistent'),
		).toBeTruthy();
	});

	it('renders a Switchboard bot request without a machine chip and offers its abort option on ProviderApprovalCard', () => {
		const onSelectOption = vi.fn();
		const request: Extract<ApprovalRequestRecord, { readonly kind: 'providerApproval' }> = {
			kind: 'providerApproval',
			requestId: 'apr-03',
			workspaceId: 'ws-staging',
			workspace: 'staging',
			originKind: 'switchboard_bot',
			machineId: null,
			expiresLabel: 'Expires in 14m',
			status: 'waiting',
			offer: {
				title: 'End the session for good',
				options: [
					{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } },
					{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
					{ id: 3, label: 'Abort turn', effect: 'abort', lasts: { kind: 'thisRequest' } },
				],
			},
		};

		const { container, rerender } = render(
			createElement(ProviderApprovalCard, { request, onSelectOption }),
		);
		expect(screen.getByText('staging')).toBeTruthy();
		expect(container.querySelector('.lucide-cpu')).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'Abort turn' }));
		expect(onSelectOption).toHaveBeenCalledWith('apr-03', 3, 'abort');

		rerender(
			createElement(ProviderApprovalCard, {
				request: { ...request, originKind: 'machine_session', machineId: 'mac-studio-01' },
				onSelectOption,
			}),
		);
		expect(container.querySelector('.lucide-cpu')).not.toBeNull();
		expect(screen.getByText('mac-studio-01')).toBeTruthy();
	});

	it('switches workspaces and approves or denies on MachineLoginApprovalCard', () => {
		const onSelectWorkspace = vi.fn();
		const onApprove = vi.fn();
		const onDeny = vi.fn();

		render(
			createElement(MachineLoginApprovalCard, {
				userCode: 'WXYZ-4821',
				machineLabel: 'mac-studio-01',
				status: 'waiting',
				workspaces: [
					{ id: 'ws-1', name: 'default-test', description: 'Staging workspace' },
					{ id: 'ws-2', name: 'production-ops', description: 'Prod workspace' },
				],
				selectedWorkspaceId: 'ws-1',
				factorNote: 'Passkey check required',
				onSelectWorkspace,
				onApprove,
				onDeny,
			}),
		);

		fireEvent.click(screen.getByText('production-ops'));
		expect(onSelectWorkspace).toHaveBeenCalledWith('ws-2');
		fireEvent.click(screen.getByRole('button', { name: 'Approve login' }));
		expect(onApprove).toHaveBeenCalledOnce();
		fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
		expect(onDeny).toHaveBeenCalledOnce();
	});
});

describe('Switchboard auth-ui ceremony views', () => {
	it('renders error alert and disables actions while pending on SignInCardView', () => {
		const onPasskeySignIn = vi.fn();
		const onGitHubSignIn = vi.fn();
		const onGoogleSignIn = vi.fn();

		const { container, rerender } = render(
			createElement(SignInCardView, {
				error: { title: 'Sign-in interrupted', detail: 'Passkey prompt cancelled.' },
				onPasskeySignIn,
				onGitHubSignIn,
				onGoogleSignIn,
			}),
		);

		expect(container.querySelector('[data-sb-frame="ceremony-frame"]')).not.toBeNull();
		expect(container.querySelector('[data-sb-view="sign-in-card"]')).not.toBeNull();
		expect(screen.getByText('Sign-in interrupted')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Continue with Passkey' }));
		expect(onPasskeySignIn).toHaveBeenCalledOnce();

		rerender(
			createElement(SignInCardView, {
				passkeyPending: true,
				onPasskeySignIn,
				onGitHubSignIn,
				onGoogleSignIn,
			}),
		);
		expect(
			screen.getByRole('button', { name: 'Continue with GitHub' }).hasAttribute('disabled'),
		).toBe(true);
	});

	it('auto-derives URL handle and trims whitespace on CreateOrganizationView submit', () => {
		expect(deriveOrganizationSlug('  Acme Engineering!  ')).toBe('acme-engineering');

		const onSubmit = vi.fn();
		render(createElement(CreateOrganizationView, { onSubmit }));

		fireEvent.change(screen.getByLabelText('Organization name'), {
			target: { value: '  Staging Lab  ' },
		});
		expect(screen.getByText('switchboard.app/staging-lab')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Create organization' }));
		expect(onSubmit).toHaveBeenCalledWith({ name: 'Staging Lab', slug: 'staging-lab' });
	});

	it('triggers CLI handoff callbacks on CliContinuationView', () => {
		const onContinueToCli = vi.fn();
		const onOpenInBrowser = vi.fn();

		render(
			createElement(CliContinuationView, {
				cliLabel: 'Agent Collaboration CLI',
				accountEmail: 'operator@example.test',
				organizationName: 'staging',
				onContinueToCli,
				onOpenInBrowser,
			}),
		);

		expect(screen.getByText('operator@example.test')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Continue to CLI' }));
		expect(onContinueToCli).toHaveBeenCalledOnce();
		fireEvent.click(screen.getByRole('button', { name: 'Open in browser' }));
		expect(onOpenInBrowser).toHaveBeenCalledOnce();
	});

	it('renders 1Password-compatible TOTP QR img, otpauth link, and numeric OTP input on FactorSetupView', () => {
		const onVerifyTotp = vi.fn();
		const onCopySetupKey = vi.fn();
		const totpUri =
			'otpauth://totp/Switchboard:operator@example.test?secret=JBSWY3DPEHPK3PXP&issuer=Switchboard';

		render(
			createElement(FactorSetupView, {
				activeTab: 'totp',
				onTabChange: vi.fn(),
				totpUri,
				setupKey: 'JBSW Y3DP EHPK 3PXP',
				onAddPasskey: vi.fn(),
				onVerifyTotp,
				onCopySetupKey,
			}),
		);

		const qrImg = screen.getByAltText('Authenticator QR code');
		expect(qrImg.tagName).toBe('IMG');
		expect(qrImg.getAttribute('src')?.startsWith('data:image/svg+xml;utf8,')).toBe(true);

		const otpLink = screen.getByRole('link', { name: /Open in authenticator app/ });
		expect(otpLink.getAttribute('href')).toBe(totpUri);

		const codeInput = screen.getByLabelText('6-digit code');
		expect(codeInput.getAttribute('inputmode')).toBe('numeric');
		expect(codeInput.getAttribute('autocomplete')).toBe('one-time-code');

		fireEvent.change(codeInput, { target: { value: '12ab3456' } });
		fireEvent.click(screen.getByRole('button', { name: 'Verify and continue' }));
		expect(onVerifyTotp).toHaveBeenCalledWith('123456');

		fireEvent.click(screen.getByRole('button', { name: 'Copy setup key' }));
		expect(onCopySetupKey).toHaveBeenCalledWith('JBSW Y3DP EHPK 3PXP');
	});

	it('withholds the authenticator link for non-otpauth URIs and Verify until six digits on FactorSetupView', () => {
		const onVerifyTotp = vi.fn();
		render(
			createElement(FactorSetupView, {
				activeTab: 'totp',
				onTabChange: vi.fn(),
				totpUri: '',
				setupKey: 'JBSW Y3DP EHPK 3PXP',
				onAddPasskey: vi.fn(),
				onVerifyTotp,
			}),
		);

		expect(screen.queryByRole('link', { name: /Open in authenticator app/ })).toBeNull();

		const verify = screen.getByRole('button', { name: 'Verify and continue' });
		expect(verify.hasAttribute('disabled')).toBe(true);
		fireEvent.change(screen.getByLabelText('6-digit code'), { target: { value: '12345' } });
		expect(verify.hasAttribute('disabled')).toBe(true);
		fireEvent.click(verify);
		expect(onVerifyTotp).not.toHaveBeenCalled();

		fireEvent.change(screen.getByLabelText('6-digit code'), { target: { value: '123456' } });
		expect(verify.hasAttribute('disabled')).toBe(false);
	});
});

describe('Switchboard auth-ui admin panels and SwitchboardRequestBar', () => {
	it('copies workspace IDs and triggers workspace creation on WorkspacesPanel', () => {
		const onNewWorkspace = vi.fn();
		const onCopyWorkspaceId = vi.fn();

		render(
			createElement(WorkspacesPanel, {
				workspaces: [
					{
						id: '019a3dce-2000-7000-8000-0000000000b1',
						name: 'default-test',
						description: 'Primary staging workspace',
						status: 'Active',
					},
					{
						id: '019a3dce-2000-7000-8000-0000000000b2',
						name: 'canary-test',
						description: 'Canary staging workspace',
						status: 'Active',
					},
				],
				audit: [
					{
						id: '019a3dce-2000-7000-8000-0000000000d1',
						when: '2m ago',
						actor: 'operator@example.test',
						change: 'Created workspace',
						target: 'default-test',
					},
				],
				onNewWorkspace,
				onCopyWorkspaceId,
			}),
		);

		// Rule 4: the short workspace ID has no native `title`; the full ID is in its copy button's
		// accessible name (and the designed tooltip).
		expect(screen.getByText('…000000b1').getAttribute('title')).toBeNull();
		expect(screen.getByText('…000000b2').getAttribute('title')).toBeNull();
		expect(
			screen
				.getByRole('button', { name: 'Copy workspace ID 019a3dce-2000-7000-8000-0000000000b1' })
				.contains(screen.getByText('…000000b1')),
		).toBe(true);
		expect(
			screen
				.getByRole('button', { name: 'Copy workspace ID 019a3dce-2000-7000-8000-0000000000b2' })
				.contains(screen.getByText('…000000b2')),
		).toBe(true);
		expect(screen.getByText('…000000d1').getAttribute('title')).toBe(
			'019a3dce-2000-7000-8000-0000000000d1',
		);
		fireEvent.click(
			screen.getByRole('button', {
				name: 'Copy workspace ID 019a3dce-2000-7000-8000-0000000000b1',
			}),
		);
		expect(onCopyWorkspaceId).toHaveBeenCalledWith('019a3dce-2000-7000-8000-0000000000b1');
		fireEvent.click(screen.getByRole('button', { name: 'New workspace' }));
		expect(onNewWorkspace).toHaveBeenCalledOnce();
	});

	it('renders empty and populated passkey lists on SecurityPanel', () => {
		const onRemovePasskey = vi.fn();
		const { rerender } = render(
			createElement(SecurityPanel, {
				passkeys: [],
				onAddPasskey: vi.fn(),
				onRemovePasskey,
				onSetupTotp: vi.fn(),
				onRegenerateRecoveryCodes: vi.fn(),
			}),
		);
		expect(screen.getByText(/No passkeys yet/)).toBeTruthy();

		const passkey = {
			id: 'pk-1',
			name: '1Password Passkey',
			created: 'Added today',
			lastUsed: 'Used 2m ago',
		};
		rerender(
			createElement(SecurityPanel, {
				passkeys: [passkey],
				totpStatus: 'enrolled',
				recoveryCodesRemaining: 8,
				onAddPasskey: vi.fn(),
				onRemovePasskey,
				onSetupTotp: vi.fn(),
				onRegenerateRecoveryCodes: vi.fn(),
			}),
		);
		expect(screen.getByText('1Password Passkey')).toBeTruthy();
		expect(screen.getByText('8 remaining')).toBeTruthy();
		const passkeyList = screen.getByRole('region', { name: 'Passkey list' });
		armDestructiveButton(within(passkeyList).getByRole('button', { name: 'Remove' }));
		expect(onRemovePasskey).not.toHaveBeenCalled();
		expect(screen.queryByRole('alertdialog')).toBeNull();
		fireEvent.click(within(passkeyList).getByRole('button', { name: 'Confirm remove' }));
		expect(onRemovePasskey).not.toHaveBeenCalled();
		const dialog = screen.getByRole('alertdialog');
		expect(dialog.textContent).toContain('Remove passkey "1Password Passkey"?');
		expect(dialog.textContent).toContain(
			'You will no longer be able to sign in or confirm owner actions with this passkey.',
		);
		expect(dialog.textContent).toContain('This is your only passkey.');
		fireEvent.click(within(dialog).getByRole('button', { name: 'Remove passkey' }));
		expect(onRemovePasskey).toHaveBeenCalledOnce();
		expect(onRemovePasskey).toHaveBeenCalledWith(passkey);
	});

	it('requires the two-stage confirmation before removing the authenticator app', () => {
		const onRemoveApp = vi.fn();
		render(
			createElement(SecurityPanel, {
				isPhone: true,
				passkeys: [],
				totpStatus: 'enrolled',
				onAddPasskey: vi.fn(),
				onRemovePasskey: vi.fn(),
				onSetupTotp: vi.fn(),
				onRemoveApp,
			}),
		);

		expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
		expect(screen.getByRole('heading', { level: 1 }).className).toContain('sr-only');

		armDestructiveButton(screen.getByRole('button', { name: 'Remove' }));
		expect(onRemoveApp).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }));
		expect(onRemoveApp).not.toHaveBeenCalled();
		const dialog = screen.getByRole('alertdialog');
		expect(dialog.textContent).toContain('Two-factor codes from your authenticator app');
		expect(dialog.textContent).toContain('You currently have no passkeys registered');
		fireEvent.click(within(dialog).getByRole('button', { name: 'Remove app' }));
		expect(onRemoveApp).toHaveBeenCalledOnce();
	});

	it('renders clarify choices and approval summaries as structured entity rows with no arrow icons', () => {
		const onClarify = vi.fn();
		const callbacks = {
			onClear: vi.fn(),
			onClarify,
			onDiscardProposal: vi.fn(),
			onSubmitProposal: vi.fn(),
			knownWorkspaces: [{ id: 'ws-staging', name: 'staging' }],
			pendingApprovals: [
				{
					id: 'apr-1',
					kind: 'machine-login' as const,
					title: 'mac-studio-01',
					workspaceId: 'ws-staging',
				},
			],
		};
		const { container, rerender } = render(
			createElement(SwitchboardComposedViewRenderer, {
				view: {
					mode: 'clarify',
					title: 'Which passkey?',
					subtitle: null,
					clarify: {
						kind: 'clarifyChoices',
						question: 'Pick one:',
						choices: [
							{
								targetKind: 'passkey',
								targetTitle: 'YubiKey 5C',
								targetSubtitle: 'pk-yubikey-01',
								actionLabel: 'Remove',
								destructive: true,
								refinedPrompt: 'Remove passkey pk-yubikey-01',
							},
							{
								targetKind: 'passkey',
								targetTitle: 'MacBook Touch ID',
								targetSubtitle: null,
								actionLabel: 'Inspect',
								destructive: false,
								refinedPrompt: 'Inspect passkey pk-laptop-02',
							},
						],
					},
				},
				callbacks,
			}),
		);

		const removeAction = screen.getByRole('button', { name: 'Remove YubiKey 5C' });
		expect(removeAction.textContent).toBe('Remove');
		expect(removeAction.className).toContain('text-destructive');
		expect(removeAction.querySelector('svg.lucide-trash-2')).not.toBeNull();
		const inspectAction = screen.getByRole('button', { name: 'Inspect MacBook Touch ID' });
		expect(inspectAction.textContent).toBe('Inspect');
		expect(inspectAction.className).not.toContain('text-destructive');
		expect(inspectAction.querySelector('svg.lucide-trash-2')).toBeNull();
		expect(
			container.querySelectorAll('[data-sb-clarify-target="passkey"] .lucide-key-round'),
		).toHaveLength(2);
		expect(container.querySelector('.lucide-arrow-up-right')).toBeNull();
		fireEvent.click(inspectAction);
		expect(onClarify).toHaveBeenCalledWith('Inspect passkey pk-laptop-02');

		rerender(
			createElement(SwitchboardComposedViewRenderer, {
				view: {
					mode: 'show',
					title: 'Pending approvals',
					subtitle: null,
					sections: [{ kind: 'approvalSummaryList', filter: 'all', workspaceId: null }],
				},
				callbacks,
			}),
		);
		const approvalRow = screen.getByText('mac-studio-01').closest('li');
		expect(approvalRow?.textContent).toContain('Workspace staging');
		expect(approvalRow?.textContent).not.toContain('ws-staging');
		expect(approvalRow?.querySelector('.lucide-laptop')).not.toBeNull();
		expect(container.querySelector('.lucide-arrow-up-right')).toBeNull();
	});

	it('gives same-verb clarify actions distinct accessible names that carry their target', () => {
		const onClarify = vi.fn();
		render(
			createElement(SwitchboardComposedViewRenderer, {
				view: {
					mode: 'clarify',
					title: 'Which passkey should be removed?',
					subtitle: null,
					clarify: {
						kind: 'clarifyChoices',
						question: 'Select a passkey to draft removal:',
						choices: [
							{
								targetKind: 'passkey',
								targetTitle: 'YubiKey 5C Primary',
								targetSubtitle: 'pk-yubikey-01',
								actionLabel: 'Remove',
								destructive: true,
								refinedPrompt: 'Remove passkey pk-yubikey-01',
							},
							{
								targetKind: 'passkey',
								targetTitle: 'MacBook Touch ID',
								targetSubtitle: 'pk-laptop-02',
								actionLabel: 'Remove',
								destructive: true,
								refinedPrompt: 'Remove passkey pk-laptop-02',
							},
						],
					},
				},
				callbacks: {
					onClear: vi.fn(),
					onClarify,
					onDiscardProposal: vi.fn(),
					onSubmitProposal: vi.fn(),
				},
			}),
		);

		expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Remove MacBook Touch ID' }));
		expect(onClarify).toHaveBeenCalledWith('Remove passkey pk-laptop-02');
		fireEvent.click(screen.getByRole('button', { name: 'Remove YubiKey 5C Primary' }));
		expect(onClarify).toHaveBeenLastCalledWith('Remove passkey pk-yubikey-01');
	});

	it('renders compact phone passkey actions named by passkey and keeps sign out one press', () => {
		const onSignOut = vi.fn();
		render(
			createElement(SecurityPanel, {
				isPhone: true,
				passkeys: [
					{ id: 'pk-1', name: 'Laptop', created: 'Added today', lastUsed: '' },
					{ id: 'pk-2', name: 'Phone', created: 'Added today', lastUsed: '' },
				],
				onAddPasskey: vi.fn(),
				onRenamePasskey: vi.fn(),
				onRemovePasskey: vi.fn(),
				onSignOut,
			}),
		);

		const renameLaptop = screen.getByRole('button', { name: 'Rename Laptop' });
		expect(renameLaptop.textContent).toBe('');
		expect(renameLaptop.className).toContain('sb-phone-hitbox');
		const removeButtons = within(screen.getByRole('region', { name: 'Passkey list' })).getAllByRole(
			'button',
			{ name: 'Remove' },
		);
		expect(removeButtons).toHaveLength(2);
		expect(removeButtons[0]?.textContent).toBe('');

		fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
		expect(onSignOut).toHaveBeenCalledOnce();
	});

	it('filters locally on every keystroke and composes local view on Enter in SwitchboardRequestBar', () => {
		const onQueryChange = vi.fn();
		const onViewChange = vi.fn();

		render(
			createElement(SwitchboardRequestBar, {
				organizationName: 'staging',
				pendingApprovalCount: 2,
				activeView: null,
				onQueryChange,
				onViewChange,
				onClarify: vi.fn(),
				onDiscardProposal: vi.fn(),
				onSubmitWorkspace: vi.fn(),
			}),
		);

		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'pnpm' } });
		expect(onQueryChange).toHaveBeenCalledWith('pnpm');

		fireEvent.keyDown(input, { key: 'Enter' });
		expect(onViewChange).toHaveBeenCalledTimes(1);

		fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
		expect(onQueryChange).toHaveBeenLastCalledWith('');
	});
});

describe('SwitchboardRequestBar composed-view mounting (D1 + D3)', () => {
	function renderRequestBar(
		activeView: SwitchboardComposedView,
		overrides: Partial<Pick<SwitchboardRequestBarProps, 'onOpenDestination' | 'onViewChange'>> = {},
	): ReturnType<typeof render> {
		return render(
			createElement(SwitchboardRequestBar, {
				organizationName: 'staging',
				pendingApprovalCount: 0,
				activeView,
				onViewChange: vi.fn(),
				onClarify: vi.fn(),
				onDiscardProposal: vi.fn(),
				onSubmitWorkspace: vi.fn(),
				...overrides,
			}),
		);
	}

	it('renders the fail-closed alert instead of mounting a malformed composed view', () => {
		const malformed: unknown = {
			mode: 'show',
			title: 'Injected',
			subtitle: null,
			sections: [{ kind: 'statusNotice', tone: 'invalid', title: 'Injected', detail: 'Bad' }],
		};
		render(
			createElement(RequestBar<unknown>, {
				activeView: malformed,
				validateView: validateSwitchboardComposedView,
				renderView: () => createElement('div', null, 'Injected'),
				onSubmitPrompt: vi.fn(),
			}),
		);

		expect(screen.getByText('Switchboard could not show this response')).toBeTruthy();
		expect(screen.queryByText('Injected')).toBeNull();
	});

	it('dispatches Close to the latest onViewChange callback after rerender and mounts detail-drawer views inside DetailDrawerHost', async () => {
		const firstOnViewChange = vi.fn();
		const latestOnViewChange = vi.fn();
		const showView: SwitchboardComposedView = {
			mode: 'show',
			title: 'Security settings',
			subtitle: null,
			sections: [
				{
					kind: 'statusNotice',
					tone: 'info',
					title: 'All clear',
					detail: 'Your security factors are healthy.',
				},
			],
		};
		const { rerender } = renderRequestBar(showView, { onViewChange: firstOnViewChange });
		expect(screen.getByText('Security settings')).toBeTruthy();

		rerender(
			createElement(SwitchboardRequestBar, {
				organizationName: 'staging',
				pendingApprovalCount: 0,
				activeView: showView,
				onViewChange: latestOnViewChange,
				onClarify: vi.fn(),
				onDiscardProposal: vi.fn(),
				onSubmitWorkspace: vi.fn(),
				onOpenDestination: vi.fn(),
			}),
		);
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Close' }));
		});

		expect(latestOnViewChange).toHaveBeenCalledWith(null);
		expect(firstOnViewChange).not.toHaveBeenCalled();

		const drawerView: SwitchboardComposedView = {
			mode: 'detail-drawer',
			title: 'Inspect staging',
			subtitle: 'Read-only metadata',
			size: 'md',
			sections: [
				{
					kind: 'keyValueList',
					title: 'Metadata',
					items: [{ label: 'ID', value: 'ws-staging', monospace: true }],
				},
			],
			escalateProposal: null,
		};
		rerender(
			createElement(SwitchboardRequestBar, {
				organizationName: 'staging',
				pendingApprovalCount: 0,
				activeView: drawerView,
				onViewChange: latestOnViewChange,
				onClarify: vi.fn(),
				onDiscardProposal: vi.fn(),
				onSubmitWorkspace: vi.fn(),
			}),
		);
		expect(document.querySelectorAll('[data-sb-view="detail-drawer"]')).toHaveLength(1);
		expect(screen.getByText('Inspect staging')).toBeTruthy();
		expect(screen.getByText('ws-staging')).toBeTruthy();
	});
});
