// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SecurityPanel } from './admin/security-panel';
import { WorkspacesPanel } from './admin/workspaces-panel';
import {
	MachineLoginApprovalCard,
	ProviderApprovalCard,
	ProviderQuestionCard,
	UnprovenCallCard,
} from './approvals/approval-cards';
import type { ApprovalRequestRecord } from './approvals/approval-schema';
import { CliContinuationView } from './ceremony/cli-continuation-view';
import {
	CreateOrganizationView,
	deriveOrganizationSlug,
} from './ceremony/create-organization-view';
import { SignInCardView } from './ceremony/sign-in-card-view';
import { FactorSetupView } from './ceremony/totp-enrollment-card';
import { RequestBar } from './composer/request-bar';
import { SwitchboardShell } from './shell/switchboard-shell';

afterEach(() => {
	cleanup();
});

describe('Switchboard UI approval cards', () => {
	it('dispatches primary allow, dropdown extra allow scope, decline, and abort on ProviderApprovalCard', () => {
		const onSelectOption = vi.fn();
		const request: Extract<ApprovalRequestRecord, { readonly kind: 'providerApproval' }> = {
			kind: 'providerApproval',
			requestId: 'apr-01',
			workspace: 'staging',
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
			workspace: 'staging',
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
			workspace: 'staging',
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
		fireEvent.change(screen.getByPlaceholderText('Reason'), { target: { value: 'Dry run' } });
		fireEvent.click(screen.getByRole('button', { name: 'Submit answer' }));
		expect(onSubmit).toHaveBeenCalledWith('qst-01', { 1: '10', 2: 'Dry run' });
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

describe('Switchboard UI ceremony views', () => {
	it('renders error alert and disables actions while pending on SignInCardView', () => {
		const onPasskeySignIn = vi.fn();
		const onGitHubSignIn = vi.fn();
		const onGoogleSignIn = vi.fn();

		const { rerender } = render(
			createElement(SignInCardView, {
				error: { title: 'Sign-in interrupted', detail: 'Passkey prompt cancelled.' },
				onPasskeySignIn,
				onGitHubSignIn,
				onGoogleSignIn,
			}),
		);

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
});

describe('Switchboard UI admin panels, shell, and request bar', () => {
	it('copies workspace IDs and triggers workspace creation on WorkspacesPanel', () => {
		const onNewWorkspace = vi.fn();
		const onCopyWorkspaceId = vi.fn();

		render(
			createElement(WorkspacesPanel, {
				workspaces: [
					{
						id: '01a22c-default',
						name: 'default-test',
						description: 'Primary staging workspace',
						status: 'Active',
					},
				],
				audit: [
					{
						id: 'aud-01',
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

		fireEvent.click(screen.getByTitle('Copy workspace ID'));
		expect(onCopyWorkspaceId).toHaveBeenCalledWith('01a22c-default');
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
		expect(screen.getByText(/No passkeys added yet/)).toBeTruthy();

		const passkey = {
			id: 'pk-1',
			name: '1Password Passkey',
			created: 'Added today',
			lastUsed: 'Used 2m ago',
		};
		rerender(
			createElement(SecurityPanel, {
				passkeys: [passkey],
				totpEnabled: true,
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

	it('supports navigation and account menu sign-out in SwitchboardShell', () => {
		const onSelectRoute = vi.fn();
		const onSignOut = vi.fn();

		render(
			createElement(
				SwitchboardShell,
				{
					organizationName: 'staging',
					activeRoute: 'approvals',
					pendingApprovalCount: 3,
					account: { name: 'Operator', email: 'operator@example.test', roleLabel: 'Owner' },
					onSelectRoute,
					onSignOut,
				},
				createElement('div', null, 'Main canvas'),
			),
		);

		fireEvent.click(screen.getByRole('button', { name: 'Workspaces' }));
		expect(onSelectRoute).toHaveBeenCalledWith('workspaces');

		fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
		fireEvent.click(screen.getByText('Sign out'));
		expect(onSignOut).toHaveBeenCalledOnce();
	});

	it('filters locally on every keystroke and composes local spec on Enter in RequestBar', () => {
		const onQueryChange = vi.fn();
		const onSpecChange = vi.fn();

		render(
			createElement(RequestBar, {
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
