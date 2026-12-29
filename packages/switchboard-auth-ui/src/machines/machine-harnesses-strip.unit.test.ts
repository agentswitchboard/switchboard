// @vitest-environment jsdom
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, it, expect, vi } from 'vitest';

import { describeReset } from '../shared/harness-countdown';
import {
	describeHarnessErrorCode,
	formatCountdownMs,
	formatWeeklyQuotaFloor,
	formatCreditsSummary,
	type OnboardingCeremonyState,
	type OnboardingCheck,
	type MachineHarnessSnapshotView,
	type ProfilePoolStatusEntryView,
} from './machine-harnesses-schema';
import { MachineHarnessesStrip } from './machine-harnesses-strip';
import { MachinesPanel } from './machines-panel';
import { OnboardHarnessDrawer, type OnboardHarnessDrawerProps } from './onboard-harness-drawer';

afterEach(cleanup);

it.each([
	['harness_not_supported', 'This Mac does not support this harness yet.'],
	['method_not_supported', 'This Mac does not support this way of signing in.'],
	['profile_not_found', 'This account is no longer on the Mac.'],
	['profile_method_mismatch', 'This account was set up with a different way of signing in.'],
	['profile_retired', 'This account has been retired.'],
	['profile_busy', 'This account was busy. Try again in a moment.'],
	[
		'label_in_use',
		'Another account on this Mac already has this label. Start again with a different one.',
	],
	['sign_in_start_failed', 'The Mac could not start the sign-in. Try again.'],
	['sign_in_rejected', 'The sign-in did not go through. Start again and check what you enter.'],
	['sign_in_not_confirmed', 'The Mac could not confirm the sign-in. Start again.'],
	['principal_mismatch', 'You signed in to a different account than the one saved on this Mac.'],
	[
		'credential_store_unavailable',
		'The Mac could not use its secure storage. Check the Mac, then try again.',
	],
	['profile_save_failed', 'The Mac could not save this account. Try again.'],
	['profile_sync_failed', 'The skills could not be copied to this Mac. Try syncing again.'],
	['dispatch_failed', 'Switchboard could not reach this Mac. Sync again when it is online.'],
	['begin_refused', 'The Mac did not accept the request to sign in. Try again.'],
	['envelope_refused', 'The Mac did not accept what you sent. Start again.'],
	['constructor', null],
	['future_failure', null],
] as const)('describes harness error %s', (code, sentence): void => {
	expect(describeHarnessErrorCode(code)).toBe(sentence);
});
const identity = { machineId: 'mac', enrollmentId: 'enrolled' };
const props = { ...identity, machineLabel: 'Studio', machineActive: true, canManagePolicy: true };
const snapshot: MachineHarnessSnapshotView = {
	...identity,
	harness: 'claude',
	observedAtMs: 42,
	snapshotRevision: 'one',
	profiles: [
		{
			profileId: 'work',
			principalSlotId: 'abcd1234',
			principalState: 'authenticated',
			label: 'Team',
			harness: 'claude',
			ownerPersonId: 'owner',
			authMethod: 'oauth',
			extensionDiscoveries: [],
			adminStatus: 'enabled',
			healthState: 'healthy',
			runtimeState: 'ready',
			creditPolicy: 'disallow',
			creditsSummary: { kind: 'limited', balance: '32' },
			creditsBlockedByPolicy: true,
			weeklyQuotaFloorBps: 1251,
			windows: [
				{
					kind: 'weekly',
					windowMinutes: 10080,
					remainingPercent: 12,
					remainingBps: 1200,
					resetsAtMs: 187200042,
				},
			],
			ineligibilityReason: 'belowWeeklyQuotaFloor',
			load: {
				activeSessions: 0,
				inFlightReservations: 0,
				fiveMinLoadUnits: 0,
				runRateBpsPerHour: null,
				confidence: 'unknown',
			},
		},
	],
	exhaustion: {
		exhaustionEpisodeState: 'opening',
		earliestResetAtMs: null,
		usableCount: 0,
		blockedCount: 1,
		blockedWithCreditsCount: 1,
		reasons: [],
	},
};
const cursor: MachineHarnessSnapshotView = {
	...snapshot,
	harness: 'cursor',
	profiles: snapshot.profiles.map(
		(profile: ProfilePoolStatusEntryView): ProfilePoolStatusEntryView => ({
			...profile,
			harness: 'cursor',
			creditPolicy: 'allow',
			weeklyQuotaFloorBps: null,
			creditsBlockedByPolicy: false,
			ineligibilityReason: null,
			windows: [],
		}),
	),
	exhaustion: {
		...snapshot.exhaustion,
		usableCount: 1,
		blockedCount: 0,
		blockedWithCreditsCount: 0,
	},
};
it('separates written state from live discovery and identifies the owner mismatch', () => {
	const entry = {
		workspaceId: 'lab',
		bundleRevision: 3,
		writtenState: 'projected',
		discoveryStatus: 'partial',
		expectedSkillNames: ['one', 'two'],
		discoveredSkillNames: ['one'],
		missingSkillNames: ['two'],
		observedAtMs: 42,
		errorCode: null,
	} as const;
	const profiles = snapshot.profiles.map((profile): ProfilePoolStatusEntryView => ({
		...profile,
		authMethod: 'setupToken',
		ineligibilityReason: 'ownerMismatch',
		extensionDiscoveries: [
			entry,
			{
				...entry,
				workspaceId: 'other',
				discoveryStatus: 'matched',
				discoveredSkillNames: ['one', 'two'],
				missingSkillNames: [],
			},
			{
				...entry,
				workspaceId: 'third',
				writtenState: 'syncing',
				discoveryStatus: 'unchecked',
				expectedSkillNames: ['unprobed'],
				discoveredSkillNames: [],
				missingSkillNames: ['unprobed'],
				observedAtMs: null,
			},
			{
				...entry,
				workspaceId: 'fourth',
				discoveryStatus: 'failed',
				expectedSkillNames: ['absent'],
				discoveredSkillNames: [],
				missingSkillNames: ['absent'],
				errorCode: 'future_failure',
			},
			{
				...entry,
				workspaceId: 'fifth',
				writtenState: 'failed',
				discoveryStatus: 'failed',
				discoveredSkillNames: [],
				missingSkillNames: [],
				errorCode: 'profile_sync_failed',
			},
			{
				...entry,
				workspaceId: 'sixth',
				writtenState: 'unprojected',
				discoveryStatus: 'failed',
				discoveredSkillNames: [],
				missingSkillNames: [],
			},
		],
	}));
	render(
		createElement(MachineHarnessesStrip, {
			...props,
			snapshots: [{ ...snapshot, profiles }],
			workspaceNamesById: new Map([['lab', 'Research']]),
		}),
	);
	expect(screen.getByTitle('lab').textContent).toBe('Research');
	for (const label of [
		'Workspace skills',
		'Setup token',
		'Account belongs to another user',
		'Copying',
		'Copy failed',
		'Not copied yet',
		'Version 3',
		'The skills could not be copied to this Mac. Try syncing again.',
		'Something went wrong with this copy. Try syncing again.',
	])
		expect(screen.getAllByText(label).length).toBeGreaterThan(0);
	expect(screen.getAllByText(/^Missing:/u).map((line) => line.textContent)).toEqual([
		'Missing: two',
		'Missing: absent',
	]);
	expect(screen.getAllByText('Copied to Mac')).toHaveLength(3);
	for (const [workspaceId, label] of [
		['lab', 'Harness found 1 of 2'],
		['other', 'Harness found 2 of 2'],
		['third', 'Not checked yet'],
		['fourth', 'Check failed'],
		['fifth', 'Not checked: copy failed'],
		['sixth', 'No skills found'],
	] as const)
		expect(screen.getByTitle(workspaceId).parentElement?.textContent).toContain(label);
	for (const code of ['profile_sync_failed', 'future_failure']) {
		const details = screen.getByText(code).closest('details');
		expect(details?.open).toBe(false);
		expect(details?.querySelector('summary')?.textContent).toBe('Technical details');
	}
});
it('describes only future resets when the page time is known', (): void => {
	expect(describeReset(120042, 42)).toBe('2m');
	expect(describeReset(42, 42)).toBeNull();
	expect(describeReset(41, 42)).toBeNull();
	expect(describeReset(null, 42)).toBe('Reset time unavailable');
	expect(describeReset(null, undefined)).toBe('Reset time unavailable');
	expect(describeReset(120042, undefined)).toBeNull();
});

it('formats supplied durations, balances and basis points without a clock', (): void => {
	expect(
		[null, -1, 0, 59000, 60000, 60001, 3600000, 3660000, 86400000, 187200000].map(
			formatCountdownMs,
		),
	).toEqual([
		'Reset time unavailable',
		'Resetting now',
		'Resetting now',
		'<1m',
		'1m',
		'2m',
		'1h',
		'1h 1m',
		'1d',
		'2d 4h',
	]);
	expect([null, 0, 500, 750, 1000, 1500].map(formatWeeklyQuotaFloor)).toEqual([
		'Off (0%)',
		'Off (0%)',
		'5%',
		'7.5%',
		'10%',
		'15%',
	]);
	expect(formatCreditsSummary({ kind: 'availableUnknownBalance' })).toBe('Credits available');
	expect(formatCreditsSummary({ kind: 'unlimited' })).toBe('Unlimited credits');
	expect(formatCreditsSummary({ kind: 'none' })).toBe('None');
});
it('selects exhaustion first, scopes policy callbacks to the selected profile, and disables Cursor floors', (): void => {
	const onSetProfilePolicy = vi.fn();
	const onOpenOnboardHarness = vi.fn();
	render(
		createElement(MachinesPanel, {
			authority: { kind: 'can_manage' },
			view: {
				kind: 'ready',
				machines: [
					{
						...identity,
						state: 'active',
						presence: { kind: 'connected', connectedSinceMillis: 1 },
						enrollmentGeneration: 1,
						label: 'Studio',
						allowedWorkspaces: [],
						createdAtMillis: 1,
						updatedAtMillis: 1,
					},
				],
			},
			nowMs: 42,
			harnessSnapshotsByMachineId: { mac: [cursor, snapshot] },
			onSetProfilePolicy,
			onOpenOnboardHarness,
			onboardDrawerSlot: 'Drawer slot',
		}),
	);
	expect(screen.getByText('Drawer slot')).toBeTruthy();
	expect(screen.getByText('Signed in')).toBeTruthy();
	expect(screen.queryByTitle('abcd1234')).toBeNull();
	expect(screen.queryByText(/^Slot /u)).toBeNull();
	expect(screen.getByText('OAuth')).toBeTruthy();
	expect(screen.queryByText('Workspace skills')).toBeNull();
	expect(
		screen
			.getByRole('progressbar', { name: 'Weekly quota remaining for Team' })
			.getAttribute('aria-valuenow'),
	).toBe('12');
	expect(screen.getByText('Last changed 1970-01-01 00:00:00 UTC').getAttribute('datetime')).toBe(
		'1970-01-01T00:00:00.042Z',
	);
	expect(screen.getByTitle('Account health').textContent).toContain('Healthy');
	expect(screen.getByTitle('Harness program on this Mac').textContent).toBe('Harness · Ready');
	expect(screen.getByRole('option', { name: '12.51%', selected: true }).matches(':disabled')).toBe(
		false,
	);
	expect(screen.getAllByRole('option').map((option) => option.getAttribute('value'))).toEqual(
		[
			0, 100, 200, 300, 500, 1000, 1251, 1500, 2000, 2500, 3000, 4000, 5000, 6000, 7000, 8000, 9000,
			10000,
		].map(String),
	);
	for (const text of [
		'No Claude Code accounts can be used right now',
		'Reset time unavailable',
		'Weekly · 12% left · 2d 4h',
		'32 credits available, but turned off',
		'Kept in reserve this week',
	])
		expect(screen.getByText(text)).toBeTruthy();
	expect(
		screen.getByText('1 account has credits turned off. Allow credits below to use it now.'),
	).toBeTruthy();
	fireEvent.click(screen.getByRole('button', { name: 'Onboard harness' }));
	expect(onOpenOnboardHarness).toHaveBeenCalledExactlyOnceWith({
		...identity,
		machineLabel: 'Studio',
		initialHarness: 'claude',
	});
	fireEvent.click(screen.getByRole('button', { name: 'Allow credits' }));
	fireEvent.change(screen.getByLabelText('Keep in reserve each week for Team'), {
		target: { value: '10000' },
	});
	fireEvent.click(screen.getByRole('button', { name: /Cursor/u }));
	expect(screen.queryByText('No Claude Code accounts can be used right now')).toBeNull();
	expect(screen.getByLabelText('Keep in reserve each week for Team').matches(':disabled')).toBe(
		true,
	);
	expect(screen.getByText('Not supported on Cursor')).toBeTruthy();
	fireEvent.click(screen.getByRole('button', { name: 'Credits allowed' }));
	expect(onSetProfilePolicy.mock.calls).toEqual([
		[{ ...identity, harness: 'claude', profileId: 'work', creditPolicy: 'allow' }],
		[{ ...identity, harness: 'claude', profileId: 'work', weeklyQuotaFloorBps: 10000 }],
		[{ ...identity, harness: 'cursor', profileId: 'work', creditPolicy: 'disallow' }],
	]);
});
it('describes multiple accounts with credits turned off even without a balance', (): void => {
	const profiles = snapshot.profiles.flatMap((profile) =>
		['work', 'other'].map((profileId): ProfilePoolStatusEntryView => ({
			...profile,
			profileId,
			creditsSummary: { kind: 'availableUnknownBalance' },
		})),
	);
	render(
		createElement(MachineHarnessesStrip, {
			...props,
			snapshots: [
				{
					...snapshot,
					profiles,
					exhaustion: { ...snapshot.exhaustion, blockedCount: 2, blockedWithCreditsCount: 2 },
				},
			],
		}),
	);
	expect(screen.getAllByText('Credits available, but turned off')).toHaveLength(2);
	expect(
		screen.getByText('2 accounts have credits turned off. Allow credits below to use them now.'),
	).toBeTruthy();
});

it('never equates an unavailable inventory with an empty inventory', (): void => {
	const { rerender } = render(
		createElement(MachineHarnessesStrip, { ...props, snapshots: [], loading: true }),
	);
	expect(screen.getByRole('status').getAttribute('aria-busy')).toBe('true');
	rerender(
		createElement(MachineHarnessesStrip, {
			...props,
			snapshots: [],
			unavailableMessage: 'Disconnected',
		}),
	);
	expect(screen.getByRole('alert').textContent).toBe('Disconnected');
	expect(screen.queryByText(/No harness accounts of yours/u)).toBeNull();
	rerender(createElement(MachineHarnessesStrip, { ...props, snapshots: [] }));
	expect(screen.getByText('No harness accounts of yours on this Mac.')).toBeTruthy();
	rerender(
		createElement(MachineHarnessesStrip, {
			...props,
			snapshots: [
				{ ...cursor, profiles: [], exhaustion: { ...cursor.exhaustion, usableCount: 0 } },
			],
		}),
	);
	expect(screen.getByText('No Cursor accounts on this Mac yet.')).toBeTruthy();
});
it.each([
	{ machineActive: false },
	{ canManagePolicy: false },
	{ busyProfileIds: new Set(['work']) },
	{},
])('disables unavailable controls for %o', (overrides): void => {
	const onSetProfilePolicy = vi.fn();
	render(
		createElement(MachineHarnessesStrip, {
			...props,
			snapshots: [snapshot],
			onSetProfilePolicy: Object.keys(overrides).length ? onSetProfilePolicy : undefined,
			...overrides,
		}),
	);
	const toggle = screen.getByRole('button', { name: 'Allow credits' });
	expect(toggle.matches(':disabled')).toBe(true);
	fireEvent.click(toggle);
	expect(screen.getByRole('combobox').matches(':disabled')).toBe(true);
	expect(onSetProfilePolicy).not.toHaveBeenCalled();
});
const drawer = {
	...identity,
	machineLabel: 'Studio',
	open: true,
	onOpenChange: vi.fn(),
	onCancelCeremony: vi.fn(),
	onCheckStatus: vi.fn(),
	onBeginCeremony: vi.fn(),
	onSubmitSecret: vi.fn(),
	ceremony: { kind: 'idle' },
} satisfies OnboardHarnessDrawerProps;
it('begins a Mac handoff and clears plaintext before the host callback', (): void => {
	const { rerender } = render(
		createElement(OnboardHarnessDrawer, {
			...drawer,
			initialHarness: 'grok',
			stepUpSlot: 'Passkey',
		}),
	);
	expect(screen.getByText('Passkey')).toBeTruthy();
	fireEvent.change(screen.getByLabelText('Profile label'), { target: { value: 'Build' } });
	fireEvent.change(screen.getByLabelText('Harness'), { target: { value: 'claude' } });
	fireEvent.change(screen.getByLabelText('Method'), { target: { value: 'setupToken' } });
	fireEvent.click(screen.getByRole('button', { name: 'Start onboarding' }));
	expect(drawer.onBeginCeremony).toHaveBeenCalledExactlyOnceWith({
		...identity,
		harness: 'claude',
		label: 'Build',
		method: 'setupToken',
	});
	function inputValue(): string {
		const field = screen.getByLabelText('Setup token');
		if (!(field instanceof HTMLInputElement)) throw new Error('Missing field');
		return field.value;
	}
	const submitted = vi.fn();
	rerender(
		createElement(OnboardHarnessDrawer, {
			...drawer,
			ceremony: {
				kind: 'awaitingSecretInput',
				ceremonyId: 'c',
				kid: 'Mac-key',
				algorithm: 'PQ',
				method: 'setupToken',
				expiresInMs: 90000,
			},
			onSubmitSecret: (input: Parameters<OnboardHarnessDrawerProps['onSubmitSecret']>[0]): void => {
				submitted(input, inputValue());
			},
		}),
	);
	const input = screen.getByLabelText('Setup token');
	if (!(input instanceof HTMLInputElement)) throw new Error('Secret input missing');
	expect(input.type).toBe('password');
	const command = screen.getByText('claude setup-token', { selector: 'code' });
	expect(command.classList.contains('whitespace-nowrap')).toBe(true);
	expect(command.closest('p')?.textContent).toBe(
		'On a computer with Claude Code, run claude setup-token, then paste the token it prints. This needs a Claude subscription.',
	);
	expect(screen.getByRole('alert').textContent).toBe(
		'Sealed end-to-end in your browser for Studio. Switchboard Central never sees this secret.',
	);
	fireEvent.change(input, { target: { value: 'example' } });
	fireEvent.click(screen.getByRole('button', { name: 'Seal & send to Mac' }));
	expect(submitted).toHaveBeenCalledExactlyOnceWith({ ceremonyId: 'c', secret: 'example' }, '');
	expect(input.value).toBe('');
});

it('withholds stale profiles across re-enrollment and updates a known reset', (): void => {
	const { rerender } = render(
		createElement(MachineHarnessesStrip, {
			...props,
			snapshots: [{ ...snapshot, enrollmentId: 'previous' }],
			onSetProfilePolicy: vi.fn(),
		}),
	);
	expect(screen.getByRole('alert').textContent).toContain('unavailable for this enrollment');
	expect(screen.queryByText('Team')).toBeNull();
	const snapshots = [
		{ ...snapshot, exhaustion: { ...snapshot.exhaustion, earliestResetAtMs: 60042 } },
	];
	rerender(createElement(MachineHarnessesStrip, { ...props, snapshots, nowMs: 42 }));
	expect(screen.getByText('Earliest reset: 1m')).toBeTruthy();
	expect(screen.getByText('Weekly · 12% left · 2d 4h')).toBeTruthy();
	rerender(createElement(MachineHarnessesStrip, { ...props, snapshots, nowMs: 3600042 }));
	expect(screen.queryByText(/reset/iu)).toBeNull();
	expect(screen.getByText('Weekly · 12% left · 2d 3h')).toBeTruthy();
	rerender(createElement(MachineHarnessesStrip, { ...props, snapshots, nowMs: 187200043 }));
	expect(screen.getByText('Weekly · 12% left')).toBeTruthy();
	expect(screen.queryByText(/reset/iu)).toBeNull();
	expect(screen.getByText('Last changed 1970-01-01 00:00:00 UTC')).toBeTruthy();
});

it('omits the reset for a full window and handles an unknown change time', (): void => {
	const profiles = snapshot.profiles.map((profile) => ({
		...profile,
		windows: profile.windows.map((window) => ({
			...window,
			remainingPercent: 100,
			remainingBps: 10000,
		})),
	}));
	render(
		createElement(MachineHarnessesStrip, {
			...props,
			nowMs: 42,
			snapshots: [{ ...snapshot, profiles, observedAtMs: NaN }],
		}),
	);
	expect(screen.getByText('Weekly · 100% left')).toBeTruthy();
	expect(screen.getByText('Last change unknown')).toBeTruthy();
});

it('keeps pending stages read-only and returns to a clean form after expiry', (): void => {
	const { rerender } = render(
		createElement(OnboardHarnessDrawer, { ...drawer, ceremony: { kind: 'requestingChallenge' } }),
	);
	expect(screen.getByText('Requesting signed Mac handoff challenge…')).toBeTruthy();
	for (const kind of ['sealing', 'submitting'] as const) {
		rerender(createElement(OnboardHarnessDrawer, { ...drawer, ceremony: { kind } }));
		expect(document.querySelector('input[type="password"]')).toBeNull();
		expect(screen.getByText(/Central never sees this secret/u)).toBeTruthy();
	}
	for (const kind of ['failed', 'expired'] as const) {
		rerender(
			createElement(OnboardHarnessDrawer, {
				...drawer,
				ceremony: { kind, message: 'Retry onboarding' },
			}),
		);
		expect(screen.getByRole('alert').textContent).toBe('Retry onboarding');
		expect(screen.getByRole('button', { name: 'Start onboarding' })).toBeTruthy();
	}
	rerender(createElement(OnboardHarnessDrawer, { ...drawer, ceremony: { kind: 'cancelled' } }));
	expect(screen.queryByRole('alert')).toBeNull();
	expect(screen.getByLabelText('Profile label')).toBeTruthy();
	rerender(
		createElement(OnboardHarnessDrawer, {
			...drawer,
			ceremony: { kind: 'completed', profileLabel: 'Build', harness: 'grok' },
		}),
	);
	expect(screen.getByText('"Build" (Grok Build) is ready on Studio.')).toBeTruthy();
	fireEvent.click(screen.getByRole('button', { name: 'Done' }));
	expect(drawer.onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
});
it('exposes the verified device challenge, expiry and the cancellation handle', (): void => {
	const onCopyCode = vi.fn(),
		onCancelCeremony = vi.fn();
	const verificationUri = 'https://example.test/verify';
	const ceremony: OnboardingCeremonyState = {
		kind: 'awaitingDeviceCode',
		check: { kind: 'none' },
		verificationUri,
		userCode: 'ABCD',
		kid: 'studio-key',
		ceremonyId: 'device',
		expiresInMs: 120000,
	};
	render(
		createElement(OnboardHarnessDrawer, { ...drawer, onCopyCode, onCancelCeremony, ceremony }),
	);
	expect(
		screen.getByText('Verified signing key for Studio.').closest('[role]')?.getAttribute('role'),
	).toBe('none');
	expect(
		screen.getByText('Open the link below and enter this code to complete sign-in on your Mac.'),
	).toBeTruthy();
	expect(screen.getByText('Expires in 2m')).toBeTruthy();
	expect(screen.getByRole('link', { name: verificationUri }).getAttribute('href')).toBe(
		verificationUri,
	);
	fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
	fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
	expect(onCopyCode).toHaveBeenCalledExactlyOnceWith('ABCD');
	expect(onCancelCeremony).toHaveBeenCalledExactlyOnceWith('device');
});

it('keeps the same step announcer mounted throughout onboarding', (): void => {
	const { rerender } = render(createElement(OnboardHarnessDrawer, drawer));
	const announcer = (): HTMLElement => {
		const node = screen.getAllByRole('status').find((item) => item.classList.contains('sr-only'));
		if (!node) throw new Error('Missing onboarding step announcer');
		return node;
	};
	const initial = announcer();
	expect(initial.textContent).toBe('');
	const step = (ceremony: OnboardingCeremonyState, expected: string): void => {
		rerender(createElement(OnboardHarnessDrawer, { ...drawer, ceremony }));
		expect(announcer()).toBe(initial);
		expect(initial.textContent).toBe(expected);
	};
	const challenge = { ceremonyId: 'active', expiresInMs: 60000, kid: 'key' };
	const check = { kind: 'none' } as const;
	const secret = { ...challenge, kind: 'awaitingSecretInput', algorithm: 'PQ' } as const;
	step({ kind: 'requestingChallenge' }, '');
	step(
		{ kind: 'preparingPrompt', ceremonyId: 'active', expiresInMs: 60000, check },
		'Your Mac is preparing the sign-in.',
	);
	step(
		{
			...challenge,
			kind: 'awaitingDeviceCode',
			userCode: 'ABCD',
			verificationUri: 'https://example.test/device',
			check,
		},
		'Verified signing key for Studio. Open the link and enter the code ABCD. When you have signed in, come back to this page.',
	);
	step({ kind: 'cancelled' }, '');
	step(
		{ ...secret, method: 'browserCodePaste', authorizationUri: 'https://example.test/auth' },
		'Open the sign-in page, then paste the code it gives you.',
	);
	step({ kind: 'expired', message: 'Expired' }, '');
	step({ ...secret, method: 'nativeApiKey' }, 'Enter the API key.');
	step({ kind: 'failed', message: 'Failed' }, '');
	step({ ...secret, method: 'setupToken' }, 'Enter the setup token.');
	step({ kind: 'sealing' }, '');
	step({ kind: 'submitting' }, '');
	step(
		{ kind: 'awaitingResult', ceremonyId: 'active', check },
		'Sent to your Mac. It is checking the sign-in.',
	);
	step({ kind: 'completed', profileLabel: 'Build', harness: 'claude' }, '');
});

it.each([
	['preparingPrompt', 'Your Mac is preparing the sign-in.', 'Check now'],
	['awaitingDeviceCode', 'When you have signed in, come back to this page.', 'I’ve signed in'],
	[
		'awaitingResult',
		'Sent to your Mac. It is checking the sign-in. You can close this panel; the sign-in continues on the Mac.',
		'Check result',
	],
] as const)(
	'keeps the check result mounted and the correct actions while %s',
	(kind, message, button): void => {
		const onCheckStatus = vi.fn();
		const ceremonyId = 'active';
		const waiting =
			kind === 'awaitingDeviceCode'
				? {
						kind,
						ceremonyId,
						kid: 'key',
						userCode: 'ABCD',
						verificationUri: 'https://example.test',
						expiresInMs: 0,
					}
				: kind === 'preparingPrompt'
					? { kind, ceremonyId, expiresInMs: 120000 }
					: { kind, ceremonyId };
		const view = (check: OnboardingCheck): ReactElement =>
			createElement(OnboardHarnessDrawer, {
				...drawer,
				onCheckStatus,
				ceremony: { ...waiting, check },
			});
		const { rerender } = render(view({ kind: 'none' }));
		const resultLine = (): HTMLElement => {
			const lines = screen
				.getAllByRole('status')
				.filter((item) => !item.classList.contains('sr-only'));
			if (lines.length !== 1 || !lines[0]) throw new Error('Expected one visible check result');
			return lines[0];
		};
		const status = resultLine();
		expect(status.classList.contains('min-h-5')).toBe(true);
		expect(status.textContent).toBe('');
		expect(screen.getByText(message, { selector: 'p:not(.sr-only)' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Cancel' }) !== null).toBe(
			kind !== 'awaitingResult',
		);
		if (kind === 'preparingPrompt') expect(screen.getByText('Expires in 2m')).toBeTruthy();
		if (kind === 'awaitingDeviceCode') expect(screen.getByText('Challenge expired')).toBeTruthy();
		if (kind === 'awaitingResult')
			expect(screen.queryByText(/Expires in|Challenge expired/u)).toBeNull();
		const action = (): HTMLElement => screen.getByRole('button', { name: button });
		const buttonNode = action();
		buttonNode.focus();
		fireEvent.click(buttonNode);
		expect(onCheckStatus).toHaveBeenCalledExactlyOnceWith(ceremonyId);
		rerender(view({ kind: 'checking' }));
		expect(resultLine()).toBe(status);
		expect(status.textContent).toBe('Checking…');
		expect(action()).toBe(buttonNode);
		expect(document.activeElement).toBe(buttonNode);
		expect(buttonNode.getAttribute('aria-disabled')).toBe('true');
		expect(buttonNode.matches(':disabled')).toBe(false);
		fireEvent.click(buttonNode);
		expect(onCheckStatus).toHaveBeenCalledTimes(1);
		const checkedAtMs = 1_900_000_000_000;
		rerender(view({ kind: 'notReady', checkedAtMs }));
		expect(status.textContent).toBe(
			'Not ready yet. Checked at ' +
				new Date(checkedAtMs).toLocaleTimeString(undefined, { timeStyle: 'medium' }) +
				'.',
		);
		expect(action().getAttribute('aria-disabled')).not.toBe('true');
		expect(action().matches(':disabled')).toBe(false);
		expect(document.activeElement).toBe(buttonNode);
		rerender(view({ kind: 'failed' }));
		expect(resultLine()).toBe(status);
		expect(status.textContent).toBe('Could not check. Try again.');
		expect(action().getAttribute('aria-disabled')).not.toBe('true');
		expect(action().matches(':disabled')).toBe(false);
		expect(document.activeElement).toBe(buttonNode);
	},
);

const choices = (select: HTMLElement): string[] =>
	Array.from(select.querySelectorAll('option'), (option) => option.value);
it('limits onboarding to supported harnesses and keeps only compatible methods', () => {
	render(createElement(OnboardHarnessDrawer, { ...drawer, initialHarness: 'cursor' }));
	const harness = screen.getByLabelText('Harness');
	const method = screen.getByLabelText('Method');

	expect(choices(harness)).toEqual(['claude', 'codex', 'antigravity']);
	expect(choices(method)).toEqual(['deviceCode', 'nativeApiKey']);
	fireEvent.change(harness, { target: { value: 'claude' } });
	expect(choices(method)).toEqual(['setupToken', 'browserCodePaste', 'nativeApiKey']);
	expect(method.querySelector('option:checked')?.textContent).toBe('Setup token');
	fireEvent.change(harness, { target: { value: 'antigravity' } });
	expect(choices(method)).toEqual(['browserCodePaste', 'nativeApiKey']);
	expect(method.querySelector('option:checked')?.textContent).toBe('OAuth (browser code paste)');
	fireEvent.change(method, { target: { value: 'nativeApiKey' } });
	fireEvent.change(harness, { target: { value: 'codex' } });
	expect(method.querySelector('option:checked')?.textContent).toBe('API key');
});
it('allows harness changes independently of organization administration only on active enrollments', (): void => {
	const onSetProfilePolicy = vi.fn();
	const onOpenOnboardHarness = vi.fn();
	const options = {
		authority: { kind: 'read_only', reason: 'Member' } as const,
		onSetProfilePolicy,
		onOpenOnboardHarness,
		stepUpSlot: 'Confirm harness change',
		harnessSnapshotsByMachineId: { mac: [snapshot] },
		stateFilter: 'all' as const,
	};
	const machine = {
		...identity,
		state: 'active' as const,
		presence: { kind: 'unknown' as const },
		enrollmentGeneration: 1,
		label: 'Studio',
		allowedWorkspaces: [],
		createdAtMillis: 1,
		updatedAtMillis: 1,
	};
	const view = { kind: 'ready' as const, machines: [machine] };
	const { rerender, getByRole, getByLabelText } = render(
		createElement(MachinesPanel, { ...options, view }),
	);
	const onboard = (): HTMLElement => getByRole('button', { name: 'Onboard harness' });
	const floor = (): HTMLElement => getByLabelText('Keep in reserve each week for Team');
	expect(onboard().matches(':disabled')).toBe(true);
	expect(floor().matches(':disabled')).toBe(true);
	rerender(createElement(MachinesPanel, { ...options, view, canManageHarnesses: true }));
	expect(screen.getByText('Confirm harness change')).toBeTruthy();
	expect(onboard().matches(':disabled')).toBe(false);
	fireEvent.click(onboard());
	fireEvent.change(floor(), { target: { value: '10001' } });
	fireEvent.change(floor(), { target: { value: '5000' } });
	expect(onOpenOnboardHarness).toHaveBeenCalledExactlyOnceWith({
		...identity,
		machineLabel: 'Studio',
		initialHarness: 'claude',
	});
	expect(onSetProfilePolicy).toHaveBeenCalledExactlyOnceWith({
		...identity,
		harness: 'claude',
		profileId: 'work',
		weeklyQuotaFloorBps: 5000,
	});
	rerender(
		createElement(MachinesPanel, {
			...options,
			view: { kind: 'ready', machines: [{ ...machine, state: 'revoked' }] },
			canManageHarnesses: true,
		}),
	);
	expect(onboard().matches(':disabled')).toBe(true);
	expect(floor().matches(':disabled')).toBe(true);
});
it.each([
	['setupToken', 'Setup token'],
	['nativeApiKey', 'API key'],
] as const)('names the credential needed for %s', (method, label): void => {
	render(
		createElement(OnboardHarnessDrawer, {
			...drawer,
			ceremony: {
				kind: 'awaitingSecretInput',
				ceremonyId: 'handoff',
				method,
				kid: 'key',
				algorithm: 'PQ',
				expiresInMs: 60000,
			},
		}),
	);
	expect(screen.getByLabelText(label).getAttribute('type')).toBe('password');
	expect(screen.queryByRole('link')).toBeNull();
});

it('hides the setup instructions after expiry', (): void => {
	render(
		createElement(OnboardHarnessDrawer, {
			...drawer,
			ceremony: {
				kind: 'awaitingSecretInput',
				method: 'setupToken',
				ceremonyId: 'expired',
				kid: 'key',
				algorithm: 'PQ',
				expiresInMs: 0,
			},
		}),
	);
	expect(screen.getByText('Challenge expired')).toBeTruthy();
	expect(screen.queryByText('claude setup-token')).toBeNull();
});

it('shows the signed link and its host only while the browser code is current', (): void => {
	const authorizationUri = 'https://Sign-In.example:443/auth?state=%2f';
	const ceremony = {
		kind: 'awaitingSecretInput',
		method: 'browserCodePaste',
		authorizationUri,
		ceremonyId: 'handoff',
		kid: 'key',
		algorithm: 'PQ',
		expiresInMs: 60000,
	} satisfies OnboardingCeremonyState;
	const { rerender } = render(createElement(OnboardHarnessDrawer, { ...drawer, ceremony }));
	const instruction = 'Sign in on the page below, then paste the code it gives you.';
	expect(screen.getByText(instruction)).toBeTruthy();
	const link = screen.getByRole('link', { name: 'Open sign-in page' });
	expect(link.getAttribute('href')).toBe(authorizationUri);
	expect(link.getAttribute('target')).toBe('_blank');
	expect(link.getAttribute('rel')).toBe('noopener noreferrer');
	expect(screen.getByText('Opens sign-in.example')).toBeTruthy();
	expect(screen.getByLabelText('Browser authorization code').getAttribute('type')).toBe('password');
	rerender(
		createElement(OnboardHarnessDrawer, { ...drawer, ceremony: { ...ceremony, expiresInMs: 0 } }),
	);
	expect(screen.getByText('Challenge expired')).toBeTruthy();
	expect(screen.queryByRole('link')).toBeNull();
	expect(screen.queryByText(instruction)).toBeNull();
	expect(screen.queryByText('Opens sign-in.example')).toBeNull();
	expect(screen.getByLabelText('Browser authorization code').matches(':disabled')).toBe(true);
	expect(screen.getByRole('button', { name: 'Seal & send to Mac' }).matches(':disabled')).toBe(
		true,
	);
});

it('calls the pool exhausted only during an explicit exhaustion episode', (): void => {
	render(
		createElement(MachineHarnessesStrip, {
			...props,
			snapshots: [
				{
					...snapshot,
					exhaustion: { ...snapshot.exhaustion, exhaustionEpisodeState: 'exhausted' },
				},
			],
		}),
	);
	expect(screen.getByText('All Claude Code accounts are used up')).toBeTruthy();
});
