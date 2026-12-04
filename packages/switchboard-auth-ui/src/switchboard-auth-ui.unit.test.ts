// @vitest-environment jsdom
import {
	buildLocalComposedSpec,
	type LocalComposerIntent,
} from '@agent-collaboration/switchboard-genui';
import type { ActionBinding, Spec } from '@json-render/core';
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
import {
	MachineLoginApprovalCard,
	ProviderApprovalCard,
	UnprovenCallCard,
} from './approvals/index';
import { ProviderQuestionCard } from './approvals/provider-question-card';
import { buildTotpQrDataUri } from './auth/totp-qr';
import {
	ProposalPayloadSchema,
	switchboardCatalog,
	validateSwitchboardSpec,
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

afterEach(() => {
	cleanup();
});

describe('Switchboard auth-ui schemas and catalog', () => {
	it('generates a prompt-cacheable @json-render catalog under Zod v4 jitless', () => {
		const prompt = switchboardCatalog.prompt();
		expect(prompt).toContain('EditableProposalCard');
		expect(prompt).toContain('ClarifyChoices');
		expect(prompt).toContain('DataTable');
		expect(prompt).toContain('ApprovalSummaryList');
		expect(prompt).toContain('proposal.submit');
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

	it('accepts a machine-less Switchboard bot origin and abort decisions, but never a machine session without a machine or omitted originKind', () => {
		const unprovenCall = {
			kind: 'unprovenCall',
			requestId: 'unp-01',
			workspaceId: 'ws-staging',
			workspace: 'staging',
			expiresLabel: 'Expires in 14m',
			status: 'aborted',
			decision: 'abort',
			offer: { operation: { kind: 'endSessionForGood', sessionId: 'ses-1' } },
		};

		expect(
			approvalRequestRecordSchema.safeParse({
				...unprovenCall,
				originKind: 'switchboard_bot',
				machineId: null,
			}).success,
		).toBe(true);
		expect(
			approvalRequestRecordSchema.safeParse({
				...unprovenCall,
				originKind: 'machine_session',
				machineId: 'mac-studio-01',
			}).success,
		).toBe(true);
		expect(
			approvalRequestRecordSchema.safeParse({ ...unprovenCall, machineId: 'mac-studio-01' })
				.success,
		).toBe(false);
		expect(
			approvalRequestRecordSchema.safeParse({ ...unprovenCall, machineId: null }).success,
		).toBe(false);
		expect(
			approvalRequestRecordSchema.safeParse({
				...unprovenCall,
				originKind: 'machine_session',
				machineId: null,
			}).success,
		).toBe(false);
	});
});

describe('E2 validateSwitchboardSpec pre-mount gate', () => {
	it.each<LocalComposerIntent>(['show-approvals', 'propose-workspace', 'clarify-machines'])(
		'accepts the locally composed %s spec',
		(intent) => {
			const spec = buildLocalComposedSpec(intent, {
				organizationName: 'staging',
				pendingApprovalCount: 2,
			});
			expect(validateSwitchboardSpec(spec)).toEqual({ kind: 'valid', spec });
		},
	);

	it.each<readonly [string, unknown]>([
		[
			'an out-of-catalog enum prop',
			{
				root: 'notice',
				elements: {
					notice: {
						type: 'StatusNotice',
						props: { tone: 'invalid', title: 'T', detail: 'D' },
						children: [],
					},
				},
			},
		],
		[
			'an unknown prop key',
			{
				root: 'notice',
				elements: {
					notice: {
						type: 'StatusNotice',
						props: { tone: 'info', title: 'T', detail: 'D', html: '<img onerror>' },
					},
				},
			},
		],
		[
			'an unregistered component',
			{ root: 'raw', elements: { raw: { type: 'RawHtml', props: {} } } },
		],
		[
			'a root that names no element',
			{
				root: 'missing',
				elements: {
					notice: { type: 'StatusNotice', props: { tone: 'info', title: 'T', detail: 'D' } },
				},
			},
		],
		[
			'an unregistered action name',
			{
				root: 'stack',
				elements: {
					stack: {
						type: 'SectionStack',
						props: { title: 'T' },
						on: { close: { action: 'system.deleteEverything' } },
					},
				},
			},
		],
		[
			'catalog action params that fail their schema',
			{
				root: 'stack',
				elements: {
					stack: {
						type: 'SectionStack',
						props: { title: 'T' },
						on: { close: { action: 'navigation.open', params: { destination: 'billing' } } },
					},
				},
			},
		],
		[
			'a watch binding to an unregistered action',
			{
				root: 'stack',
				elements: {
					stack: {
						type: 'SectionStack',
						props: { title: 'T' },
						watch: { '/anything': { action: 'system.exfiltrate' } },
					},
				},
			},
		],
	])('rejects %s', (_label, candidate) => {
		expect(validateSwitchboardSpec(candidate).kind).toBe('rejected');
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

	it('dispatches allow and decline on UnprovenCallCard', () => {
		const onDecide = vi.fn();
		const request: Extract<ApprovalRequestRecord, { readonly kind: 'unprovenCall' }> = {
			kind: 'unprovenCall',
			requestId: 'unp-01',
			workspaceId: 'ws-staging',
			workspace: 'staging',
			originKind: 'machine_session',
			machineId: 'mac-studio-01',
			expiresLabel: 'Expires in 14m',
			status: 'waiting',
			offer: {
				operation: {
					kind: 'startSession',
					agentProgram: 'claude',
					workingFolder: '/Users/dev/switchboard',
					mode: 'default',
					workFolders: ['/Users/dev/switchboard'],
				},
			},
		};

		render(createElement(UnprovenCallCard, { request, onDecide }));
		fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
		expect(onDecide).toHaveBeenCalledWith('unp-01', 'allow');
		fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
		expect(onDecide).toHaveBeenCalledWith('unp-01', 'decline');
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

	it('renders a Switchboard bot request without a machine chip and offers Abort on UnprovenCallCard', () => {
		const onDecide = vi.fn();
		const request: Extract<ApprovalRequestRecord, { readonly kind: 'unprovenCall' }> = {
			kind: 'unprovenCall',
			requestId: 'unp-02',
			workspaceId: 'ws-staging',
			workspace: 'staging',
			originKind: 'switchboard_bot',
			machineId: null,
			expiresLabel: 'Expires in 14m',
			status: 'waiting',
			offer: { operation: { kind: 'endSessionForGood', sessionId: 'ses-9' } },
		};

		const { container, rerender } = render(createElement(UnprovenCallCard, { request, onDecide }));
		expect(screen.getByText('staging')).toBeTruthy();
		expect(container.querySelector('.lucide-cpu')).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'Abort' }));
		expect(onDecide).toHaveBeenCalledWith('unp-02', 'abort');

		rerender(
			createElement(UnprovenCallCard, {
				request: { ...request, originKind: 'machine_session', machineId: 'mac-studio-01' },
				onDecide,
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

		expect(screen.getByText('…000000b1').getAttribute('title')).toBe(
			'019a3dce-2000-7000-8000-0000000000b1',
		);
		expect(screen.getByText('…000000b2').getAttribute('title')).toBe(
			'019a3dce-2000-7000-8000-0000000000b2',
		);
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
		fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
		expect(onRemovePasskey).toHaveBeenCalledWith(passkey);
	});

	it('renders aria-hidden SVG confirm icons on SecurityPanel Regenerate and WorkspacesPanel Revoke machine AlertDialogAction buttons', () => {
		const onRegenerateRecoveryCodes = vi.fn();
		render(
			createElement(SecurityPanel, {
				passkeys: [],
				totpStatus: 'enrolled',
				recoveryCodesRemaining: 6,
				onAddPasskey: vi.fn(),
				onRemovePasskey: vi.fn(),
				onSetupTotp: vi.fn(),
				onRegenerateRecoveryCodes,
			}),
		);

		fireEvent.click(screen.getByRole('button', { name: 'Regenerate codes' }));
		const regenerateConfirm = screen.getByRole('button', { name: 'Regenerate' });
		expect(regenerateConfirm.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
		fireEvent.click(regenerateConfirm);
		expect(onRegenerateRecoveryCodes).toHaveBeenCalledOnce();
		cleanup();

		const onSubmitRevoke = vi.fn();
		render(
			createElement(WorkspacesPanel, {
				workspaces: [],
				audit: [],
				onNewWorkspace: vi.fn(),
				onCopyWorkspaceId: vi.fn(),
				machineRevoke: {
					requireConfirmation: true,
					onSubmit: onSubmitRevoke,
				},
			}),
		);

		fireEvent.change(screen.getByLabelText('Enrollment ID'), {
			target: { value: '019a3dce-2000-7000-8000-0000000000e1' },
		});
		fireEvent.click(screen.getByRole('button', { name: 'Revoke machine' }));

		const dialog = screen.getByRole('alertdialog');
		const revokeConfirm = within(dialog).getByRole('button', { name: 'Revoke machine' });
		expect(revokeConfirm.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
		fireEvent.click(revokeConfirm);
		expect(onSubmitRevoke).toHaveBeenCalledWith('019a3dce-2000-7000-8000-0000000000e1');
	});

	it('filters locally on every keystroke and composes local spec on Enter in SwitchboardRequestBar', () => {
		const onQueryChange = vi.fn();
		const onSpecChange = vi.fn();

		render(
			createElement(SwitchboardRequestBar, {
				organizationName: 'staging',
				pendingApprovalCount: 2,
				activeSpec: null,
				onQueryChange,
				onSpecChange,
				onClarify: vi.fn(),
				onDiscardProposal: vi.fn(),
				onSubmitWorkspace: vi.fn(),
			}),
		);

		const input = screen.getByLabelText('Request Bar');
		fireEvent.change(input, { target: { value: 'pnpm' } });
		expect(onQueryChange).toHaveBeenCalledWith('pnpm');

		fireEvent.keyDown(input, { key: 'Enter' });
		expect(onSpecChange).toHaveBeenCalledTimes(1);

		fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
		expect(onQueryChange).toHaveBeenLastCalledWith('');
	});
});

describe('SwitchboardRequestBar composed-spec mounting (E2)', () => {
	function renderRequestBar(
		activeSpec: Spec,
		overrides: Partial<Pick<SwitchboardRequestBarProps, 'onOpenDestination' | 'onSpecChange'>> = {},
	): ReturnType<typeof render> {
		return render(
			createElement(SwitchboardRequestBar, {
				organizationName: 'staging',
				pendingApprovalCount: 0,
				activeSpec,
				onSpecChange: vi.fn(),
				onClarify: vi.fn(),
				onDiscardProposal: vi.fn(),
				onSubmitWorkspace: vi.fn(),
				...overrides,
			}),
		);
	}

	function buildSectionStackSpec(closeBinding: ActionBinding): Spec {
		return {
			root: 'stack',
			elements: {
				stack: {
					type: 'SectionStack',
					props: { title: 'Security settings' },
					children: [],
					on: { close: closeBinding },
				},
			},
		};
	}

	it('renders the fail-closed alert instead of mounting a spec with malformed component props', () => {
		renderRequestBar({
			root: 'notice',
			elements: {
				notice: {
					type: 'StatusNotice',
					props: { tone: 'invalid', title: 'Injected', detail: 'Should never mount' },
					children: [],
				},
			},
		});

		expect(screen.getByText('Switchboard could not show this response')).toBeTruthy();
		expect(screen.queryByText('Injected')).toBeNull();
	});

	it('renders the fail-closed alert instead of mounting a spec bound to an unregistered action', () => {
		renderRequestBar(buildSectionStackSpec({ action: 'system.deleteEverything' }));

		expect(screen.getByText('Switchboard could not show this response')).toBeTruthy();
		expect(screen.queryByText('Security settings')).toBeNull();
	});

	it('dispatches an on-bound composer.clear action to the latest onSpecChange callback after rerender and rejects non-clear close bindings', async () => {
		renderRequestBar(
			buildSectionStackSpec({
				action: 'navigation.open',
				params: { destination: 'security' },
			}),
		);
		expect(screen.getByText('Switchboard could not show this response')).toBeTruthy();
		cleanup();

		const firstOnSpecChange = vi.fn();
		const latestOnSpecChange = vi.fn();
		const spec = buildSectionStackSpec({
			action: 'composer.clear',
			params: {},
		});
		const { rerender } = renderRequestBar(spec, { onSpecChange: firstOnSpecChange });
		expect(screen.getByText('Security settings')).toBeTruthy();

		rerender(
			createElement(SwitchboardRequestBar, {
				organizationName: 'staging',
				pendingApprovalCount: 0,
				activeSpec: spec,
				onSpecChange: latestOnSpecChange,
				onClarify: vi.fn(),
				onDiscardProposal: vi.fn(),
				onSubmitWorkspace: vi.fn(),
				onOpenDestination: vi.fn(),
			}),
		);
		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Close' }));
		});

		expect(latestOnSpecChange).toHaveBeenCalledWith(null);
		expect(firstOnSpecChange).not.toHaveBeenCalled();
	});
});
