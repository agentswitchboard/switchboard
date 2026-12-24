// @vitest-environment jsdom
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, it, expect, vi } from 'vitest';

import {
	formatCountdownMs,
	formatWeeklyQuotaFloor,
	formatCreditsSummary,
	type OnboardingCeremonyState,
	type MachineHarnessSnapshotView,
	type ProfilePoolStatusEntryView,
} from './machine-harnesses-schema';
import { MachineHarnessesStrip } from './machine-harnesses-strip';
import { MachinesPanel } from './machines-panel';
import { OnboardHarnessDrawer, type OnboardHarnessDrawerProps } from './onboard-harness-drawer';

afterEach(cleanup);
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
			weeklyQuotaFloorBps: 500,
			windows: [
				{
					kind: 'weekly',
					windowMinutes: 10080,
					remainingPercent: 12,
					remainingBps: 1200,
					resetsAtMs: 187200042,
					timeUntilResetMs: 187200000,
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
		timeUntilEarliestResetMs: 60000,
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
				errorCode: 'probeFailed',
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
		'Written · Syncing',
		'Discovered · Unchecked',
		'Discovered · Partial (1/2)',

		'Discovered · Matched (2/2)',
		'Discovered · Failed',
		'probeFailed',
	])
		expect(screen.getAllByText(label).length).toBeGreaterThan(0);
	expect(screen.getAllByText(/^Missing:/u).map((line) => line.textContent)).toEqual([
		'Missing: two',
		'Missing: absent',
	]);
	expect(screen.getAllByText('Written · Projected')).toHaveLength(3);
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
			harnessSnapshotsByMachineId: { mac: [cursor, snapshot] },
			onSetProfilePolicy,
			onOpenOnboardHarness,
			onboardDrawerSlot: 'Drawer slot',
		}),
	);
	expect(screen.getByText('Drawer slot')).toBeTruthy();
	expect(screen.getByText('Principal · Authenticated')).toBeTruthy();
	expect(screen.getByText('Slot …1234')).toBeTruthy();
	expect(screen.getByText('OAuth')).toBeTruthy();
	expect(screen.queryByText('Workspace skills')).toBeNull();
	expect(
		screen
			.getByRole('progressbar', { name: 'Weekly quota remaining for Team' })
			.getAttribute('aria-valuenow'),
	).toBe('12');
	expect(screen.getByText(/^Updated /u).getAttribute('datetime')).toBe('1970-01-01T00:00:00.042Z');
	expect(screen.getByTitle('Account health').textContent).toContain('Healthy');
	expect(screen.getByTitle('Profile runtime').textContent).toContain('Ready');
	expect(screen.getAllByRole('option').map((option) => option.getAttribute('value'))).toEqual(
		Array.from({ length: 16 }, (_, index) => String(index * 100)),
	);
	for (const text of [
		'No Claude Code accounts currently usable',
		'Earliest reset: Reset time unavailable',
		'Weekly · 12% left · 2d 4h',
		'32 credits available — blocked by credit policy',
		'Reserved by weekly quota floor',
	])
		expect(screen.getByText(text)).toBeTruthy();
	expect(screen.getByText(/credits blocked by policy — allow credits below/u)).toBeTruthy();
	fireEvent.click(screen.getByRole('button', { name: 'Onboard harness' }));
	expect(onOpenOnboardHarness).toHaveBeenCalledExactlyOnceWith({
		...identity,
		machineLabel: 'Studio',
		initialHarness: 'claude',
	});
	fireEvent.click(screen.getByRole('button', { name: 'Allow credits' }));
	fireEvent.change(screen.getByLabelText('Weekly quota floor for Team'), {
		target: { value: '1500' },
	});
	fireEvent.click(screen.getByRole('button', { name: /Cursor/u }));
	expect(screen.queryByText('No Claude Code accounts currently usable')).toBeNull();
	expect(screen.getByLabelText('Weekly quota floor for Team').matches(':disabled')).toBe(true);
	expect(screen.getByText('Not supported on Cursor')).toBeTruthy();
	fireEvent.click(screen.getByRole('button', { name: 'Credits allowed' }));
	expect(onSetProfilePolicy.mock.calls).toEqual([
		[{ ...identity, harness: 'claude', profileId: 'work', creditPolicy: 'allow' }],
		[{ ...identity, harness: 'claude', profileId: 'work', weeklyQuotaFloorBps: 1500 }],
		[{ ...identity, harness: 'cursor', profileId: 'work', creditPolicy: 'disallow' }],
	]);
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
	expect(screen.queryByText(/No harnesses configured/u)).toBeNull();
	rerender(createElement(MachineHarnessesStrip, { ...props, snapshots: [] }));
	expect(screen.getByText('No harnesses configured on this Mac yet.')).toBeTruthy();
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
	rerender(
		createElement(MachineHarnessesStrip, {
			...props,
			snapshots: [
				{ ...snapshot, exhaustion: { ...snapshot.exhaustion, earliestResetAtMs: 60042 } },
			],
		}),
	);
	expect(screen.getByText('Earliest reset: 1m')).toBeTruthy();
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
		verificationUri,
		userCode: 'ABCD',
		kid: 'studio-key',
		ceremonyId: 'device',
		expiresInMs: 120000,
	};
	render(
		createElement(OnboardHarnessDrawer, { ...drawer, onCopyCode, onCancelCeremony, ceremony }),
	);
	expect(screen.getByRole('status').textContent).toBe('Verified signing key for Studio.');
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
	const floor = (): HTMLElement => getByLabelText('Weekly quota floor for Team');
	expect(onboard().matches(':disabled')).toBe(true);
	expect(floor().matches(':disabled')).toBe(true);
	rerender(createElement(MachinesPanel, { ...options, view, canManageHarnesses: true }));
	expect(screen.getByText('Confirm harness change')).toBeTruthy();
	expect(onboard().matches(':disabled')).toBe(false);
	fireEvent.click(onboard());
	fireEvent.change(floor(), { target: { value: '700' } });
	expect(onOpenOnboardHarness).toHaveBeenCalledExactlyOnceWith({
		...identity,
		machineLabel: 'Studio',
		initialHarness: 'claude',
	});
	expect(onSetProfilePolicy).toHaveBeenCalledExactlyOnceWith({
		...identity,
		harness: 'claude',
		profileId: 'work',
		weeklyQuotaFloorBps: 700,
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
	expect(screen.getByText('All Claude Code accounts exhausted')).toBeTruthy();
});
