// @vitest-environment jsdom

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
import { CliContinuationView } from './ceremony/cli-continuation-view';
import {
	CreateOrganizationView,
	deriveOrganizationSlug,
} from './ceremony/create-organization-view';
import { FactorSetupView } from './ceremony/factor-setup-view';
import { SignInCardView } from './ceremony/sign-in-card-view';
import { armWithRapidPresses, pressAfterDialogEntrance } from './confirmation-test-harness';
import {
	SwitchboardSectionRenderer,
	type SwitchboardComposerCallbacks,
} from './registry/switchboard-registry';

afterEach(() => {
	cleanup();
});

describe('Switchboard auth-ui schemas and catalog', () => {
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

describe('Switchboard auth-ui approval cards', () => {
	it('dispatches primary allow, dropdown extra allow scope, decline, and abort on ProviderApprovalCard', async (): Promise<void> => {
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

		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'More allow scopes' }));
			await vi.dynamicImportSettled();
		});
		fireEvent.click(await screen.findByText('Always allow pnpm'));
		expect(onSelectOption).not.toHaveBeenCalledWith('apr-01', 3, 'allow');
		const persistentDialog = screen.getByRole('alertdialog');
		expect(persistentDialog.textContent).toContain('Rules file');
		await pressAfterDialogEntrance(
			within(persistentDialog).getByRole('button', { name: 'Allow persistently' }),
		);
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

	it.each([{ passkeyPending: false }, { passkeyPending: true }])(
		'gives every SignInCardView action the phone hitbox (passkey pending: $passkeyPending)',
		({ passkeyPending }) => {
			render(
				createElement(SignInCardView, {
					passkeyPending,
					onPasskeySignIn: vi.fn(),
					onGitHubSignIn: vi.fn(),
					onGoogleSignIn: vi.fn(),
				}),
			);

			const actions = [
				passkeyPending ? 'Waiting for passkey…' : 'Continue with Passkey',
				'Continue with GitHub',
				'Continue with Google',
			].map((name) => screen.getByText(name).closest('button'));
			for (const action of actions) {
				expect(action?.classList).toContain('sb-phone-hitbox');
				expect(action?.disabled).toBe(passkeyPending);
			}
		},
	);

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

describe('Switchboard auth-ui admin panels and agent sections', () => {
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

	it('renders empty and populated passkey lists on SecurityPanel', async (): Promise<void> => {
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
		armWithRapidPresses(within(passkeyList).getByRole('button', { name: 'Remove' }));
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
		expect(
			dialog.querySelector('[data-slot="confirm-consequences"]')?.children.length,
		).toBeGreaterThan(0);
		expect(dialog.querySelector('[data-slot="confirm-reversibility"]')?.textContent).toContain(
			'Register',
		);
		await pressAfterDialogEntrance(within(dialog).getByRole('button', { name: 'Remove passkey' }));
		expect(onRemovePasskey).toHaveBeenCalledOnce();
		expect(onRemovePasskey).toHaveBeenCalledWith(passkey);
	});

	it('requires the two-stage confirmation before removing the authenticator app', async (): Promise<void> => {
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

		armWithRapidPresses(screen.getByRole('button', { name: 'Remove' }));
		expect(onRemoveApp).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }));
		expect(onRemoveApp).not.toHaveBeenCalled();
		const dialog = screen.getByRole('alertdialog');
		expect(dialog.textContent).toContain('Two-factor codes from your authenticator app');
		expect(dialog.textContent).toContain('You currently have no passkeys registered');
		await pressAfterDialogEntrance(within(dialog).getByRole('button', { name: 'Remove app' }));
		expect(onRemoveApp).toHaveBeenCalledOnce();
	});

	it('renders clarify choices and approval summaries as structured entity rows with no arrow icons', () => {
		const onClarify = vi.fn();
		const callbacks = {
			onClarify,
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
			createElement(SwitchboardSectionRenderer, {
				section: {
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
				callbacks,
			}),
		);

		const removeAction = screen.getByRole('button', { name: 'Remove YubiKey 5C' });
		expect(removeAction.textContent).toBe('Remove');
		expect(removeAction.className).toContain('bg-destructive-surface');
		expect(removeAction.className).toContain('text-destructive-foreground');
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
			createElement(SwitchboardSectionRenderer, {
				section: { kind: 'approvalSummaryList', filter: 'all', workspaceId: null },
				callbacks: { ...callbacks, pendingApprovalsState: 'loaded' },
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
			createElement(SwitchboardSectionRenderer, {
				section: {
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
				callbacks: {
					onClarify,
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
});

function renderApprovalSummary(
	callbacks: SwitchboardComposerCallbacks,
	workspaceId: string | null = null,
): ReturnType<typeof createElement> {
	return createElement(SwitchboardSectionRenderer, {
		section: { kind: 'approvalSummaryList', filter: 'all', workspaceId },
		callbacks,
	});
}
describe('approval summaries', () => {
	it('waits for approvals to load before judging a workspace missing', () => {
		render(
			renderApprovalSummary(
				{ onClarify: vi.fn(), knownWorkspaces: [], pendingApprovalsState: 'loading' },
				'missing',
			),
		);
		expect(screen.getByText('Loading pending approvals…')).toBeDefined();
		expect(screen.queryByText('Unknown workspace')).toBeNull();
	});

	it('recognizes a workspace published by a board thread even with no waiting approvals', () => {
		render(
			renderApprovalSummary(
				{
					onClarify: vi.fn(),
					knownWorkspaces: [],
					pendingApprovalsState: 'loaded',
					boardThreads: [
						{
							workspaceId: 'ws-thread',
							workspaceName: 'Release',
							threadId: 'thread-1',
							title: 'Launch',
							state: 'active',
							postCount: 0,
							lastPostAtMs: null,
							lastPostPreview: null,
							seatedActors: [],
						},
					],
				},
				'ws-thread',
			),
		);
		expect(screen.queryByText('Unknown workspace')).toBeNull();
		expect(screen.getByText('0 pending')).toBeDefined();
	});

	it('distinguishes unmounted, loading, unavailable, incomplete and unknown from an empty list', () => {
		const onNavigate = vi.fn();
		const callbacks = { onClarify: vi.fn(), onNavigate, knownWorkspaces: [] };
		const { rerender } = render(renderApprovalSummary(callbacks));
		expect(screen.getByText('Approvals page')).toBeDefined();
		fireEvent.click(screen.getByRole('button', { name: 'Open Approvals' }));
		expect(onNavigate).toHaveBeenCalledWith('/approvals');
		rerender(renderApprovalSummary({ ...callbacks, pendingApprovalsState: 'loading' }));
		expect(screen.getByText('Loading pending approvals…')).toBeDefined();
		rerender(renderApprovalSummary({ ...callbacks, pendingApprovalsState: 'unavailable' }));
		expect(screen.getByText("Approvals couldn't be loaded right now.")).toBeDefined();
		expect(screen.getByRole('button', { name: 'Open Approvals' })).toBeDefined();
		rerender(renderApprovalSummary({ ...callbacks, pendingApprovalsState: 'partial' }));
		expect(screen.getByText('0+ pending')).toBeDefined();
		expect(screen.getByText(/Showing loaded pending approvals/u)).toBeDefined();
		expect(screen.queryByText('No matching pending approvals.')).toBeNull();
		rerender(renderApprovalSummary({ ...callbacks, pendingApprovalsState: 'loaded' }, 'missing'));
		expect(screen.getByText('Unknown workspace')).toBeDefined();
		expect(screen.queryByText('0 pending')).toBeNull();
		rerender(renderApprovalSummary({ ...callbacks, pendingApprovalsState: 'loaded' }));
		expect(screen.getByText('0 pending')).toBeDefined();
		expect(screen.getByText('No matching pending approvals.')).toBeDefined();
	});
	it('matches secondary workspaces, renders each origin and opens the trusted review target', () => {
		const onOpenApproval = vi.fn(),
			onNavigate = vi.fn();
		const pendingApprovals: SwitchboardComposerCallbacks['pendingApprovals'] = [
			{
				id: 'login',
				kind: 'machine-login',
				title: 'Build host A',
				href: '/device?user_code=WDJB-MJHT',
			},
			{
				id: 'admit',
				kind: 'session-action',
				title: 'Admit?',
				badgeLabel: 'Session admission',
				workspaceIds: ['first', 'second'],
			},
			{ id: 'join', kind: 'session-join', title: 'Join?' },
			{ id: 'tool', kind: 'provider-approval', title: 'Allow?' },
			{ id: 'question', kind: 'provider-question', title: 'Ready?' },
			{ id: 'external', kind: 'external', title: 'External request' },
		];
		const callbacks = {
			onOpenApproval,
			onNavigate,
			onClarify: vi.fn(),
			knownWorkspaces: [],
			pendingApprovals,
		};
		const { rerender } = render(
			renderApprovalSummary({ ...callbacks, pendingApprovalsState: 'partial' }, ' second '),
		);
		expect(screen.getByText('1+ pending')).toBeDefined();
		fireEvent.click(screen.getByRole('button', { name: 'Open Admit?' }));
		expect(onOpenApproval).toHaveBeenCalledWith('admit');
		rerender(renderApprovalSummary({ ...callbacks, pendingApprovalsState: 'loaded' }));
		expect(screen.getByText('6 pending')).toBeDefined();
		for (const [title, label, icon] of [
			['Build host A', 'Machine login', 'laptop'],
			['Admit?', 'Session admission', 'terminal'],
			['Join?', 'CLI session', 'terminal'],
			['Allow?', 'Tool approval', 'shield-check'],
			['Ready?', 'Question', 'message-square'],
			['External request', 'External', 'shield-check'],
		] as const) {
			const row = screen.getByText(title).closest('li');
			expect(row?.textContent).toContain(label);
			expect(row?.querySelector(`.lucide-${icon}`)).toBeTruthy();
		}
		fireEvent.click(screen.getByRole('button', { name: 'Open Build host A' }));
		expect(onNavigate).toHaveBeenCalledWith('/device?user_code=WDJB-MJHT');
		expect(onOpenApproval).toHaveBeenCalledTimes(1);
	});
});
