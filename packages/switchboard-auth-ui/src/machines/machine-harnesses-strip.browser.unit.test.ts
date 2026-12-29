import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import { MachineHarnessesStrip } from './machine-harnesses-strip';
import { OnboardHarnessDrawer, type OnboardHarnessDrawerProps } from './onboard-harness-drawer';

it('carries the selected Mac into the drawer, copies a device code and cancels the exact challenge', async (): Promise<void> => {
	await page.viewport(390, 844);
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	const onOpenOnboardHarness = vi.fn();
	const identity = { machineId: 'mac', enrollmentId: 'enrollment', machineLabel: 'Lab Mac' };
	const onCancelCeremony = vi.fn(),
		onCopyCode = vi.fn(),
		onBeginCeremony = vi.fn();
	const drawer = {
		...identity,
		open: true,
		onOpenChange: vi.fn(),
		onCancelCeremony,
		onCheckStatus: vi.fn(),
		onCopyCode,
		onBeginCeremony,
		onSubmitSecret: vi.fn(),
		ceremony: { kind: 'idle' },
	} satisfies OnboardHarnessDrawerProps;
	try {
		flushSync(() =>
			root.render(
				createElement(MachineHarnessesStrip, {
					...identity,
					machineActive: true,
					canManagePolicy: true,
					workspaceNamesById: new Map([['lab', 'Research'.repeat(15)]]),
					onOpenOnboardHarness,
					snapshots: [
						{
							machineId: 'mac',
							enrollmentId: 'enrollment',
							harness: 'grok',
							observedAtMs: 0,
							snapshotRevision: 'r',
							profiles: [
								{
									profileId: 'team',
									principalSlotId: null,
									principalState: 'authenticated',
									label: 'Work',
									harness: 'grok',
									ownerPersonId: 'owner',
									authMethod: 'apiKey',
									extensionDiscoveries: [
										{
											workspaceId: 'lab',
											bundleRevision: 7,
											writtenState: 'projected',
											discoveryStatus: 'partial',
											expectedSkillNames: ['ready', 'missing'.repeat(9)],
											discoveredSkillNames: ['ready'],
											missingSkillNames: ['missing'.repeat(9)],
											observedAtMs: 42,
											errorCode: null,
										},
									],
									adminStatus: 'enabled',
									healthState: 'healthy',
									runtimeState: 'ready',
									creditPolicy: 'allow',
									creditsSummary: { kind: 'none' },
									creditsBlockedByPolicy: false,
									weeklyQuotaFloorBps: 1250,
									windows: [],
									ineligibilityReason: null,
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
								exhaustionEpisodeState: 'available',
								earliestResetAtMs: null,
								usableCount: 1,
								blockedCount: 0,
								blockedWithCreditsCount: 0,
								reasons: [],
							},
						},
					],
				}),
			),
		);
		await expect
			.element(page.getByLabelText('Keep in reserve each week for Work'))
			.toHaveValue('1250');
		await expect.element(page.getByText('Copied to Mac')).toBeVisible();
		await expect.element(page.getByText('Harness found 1 of 2')).toBeVisible();
		await expect.element(page.getByText('Research'.repeat(15))).toBeVisible();
		await expect.element(page.getByText('Missing: ' + 'missing'.repeat(9))).toBeVisible();
		await document.fonts.ready;
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
		await page.getByRole('button', { name: 'Onboard harness' }).click();
		expect(onOpenOnboardHarness).toHaveBeenCalledExactlyOnceWith({
			...identity,
		});
		flushSync(() =>
			root.render(createElement(OnboardHarnessDrawer, { ...drawer, initialHarness: 'grok' })),
		);
		const harness = page.getByRole('combobox', { name: 'Harness', exact: true });
		expect(
			Array.from(harness.element().querySelectorAll('option'), (option) => option.value),
		).toEqual(['claude', 'codex', 'antigravity']);
		await expect.element(harness).toHaveValue('codex');
		await harness.selectOptions('claude');
		await expect.element(page.getByLabelText('Method')).toHaveValue('setupToken');
		await harness.selectOptions('antigravity');
		await expect.element(page.getByLabelText('Method')).toHaveValue('browserCodePaste');
		await harness.selectOptions('codex');
		await page.getByLabelText('Profile label').fill('Build');
		await page.getByRole('button', { name: 'Start onboarding' }).click();
		expect(onBeginCeremony).toHaveBeenCalledExactlyOnceWith({
			machineId: 'mac',
			enrollmentId: 'enrollment',
			label: 'Build',
			harness: 'codex',
			method: 'deviceCode',
		});
		const verificationUri = 'https://example.test/verify';
		flushSync(() =>
			root.render(
				createElement(OnboardHarnessDrawer, {
					...drawer,
					ceremony: {
						kind: 'awaitingDeviceCode',
						check: { kind: 'none' },
						ceremonyId: 'challenge',
						userCode: 'ABCD',
						kid: 'key',
						verificationUri,
						expiresInMs: 120000,
					},
				}),
			),
		);
		const link = page.getByRole('link', { name: verificationUri }).element();
		expect(link.getAttribute('href')).toBe(verificationUri);
		expect(link.getAttribute('rel')).toBe('noopener noreferrer');
		await page.getByRole('button', { name: 'Copy code' }).click();
		expect(onCopyCode).toHaveBeenCalledExactlyOnceWith('ABCD');
		await page.getByRole('button', { name: 'Cancel' }).click();
		expect(onCancelCeremony).toHaveBeenCalledExactlyOnceWith('challenge');
		expect(document.querySelector('input[type="password"]')).toBeNull();
	} finally {
		root.unmount();
		container.remove();
		await page.viewport(1280, 800);
	}
});

it('wraps a long host at 390 px without printing the sign-in address', async (): Promise<void> => {
	await page.viewport(390, 844);
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	const host = ['a'.repeat(60), 'b'.repeat(60), 'c'.repeat(60), 'example.test'].join('.');
	const authorizationUri = `https://${host}/authorize?state=`.padEnd(2000, 'x');
	try {
		root.render(
			createElement(OnboardHarnessDrawer, {
				machineId: 'mac',
				enrollmentId: 'enrollment',
				machineLabel: 'Lab Mac',
				open: true,
				onOpenChange: vi.fn(),
				onCancelCeremony: vi.fn(),
				onCheckStatus: vi.fn(),
				onBeginCeremony: vi.fn(),
				onSubmitSecret: vi.fn(),
				ceremony: {
					kind: 'awaitingSecretInput',
					ceremonyId: 'paste',
					method: 'browserCodePaste',
					authorizationUri,
					kid: 'key',
					algorithm: 'PQ',
					expiresInMs: 60000,
				},
			}),
		);
		const link = page.getByRole('link', { name: 'Open sign-in page' });
		await expect.element(link).toBeVisible();
		expect(link.element().getAttribute('href')).toBe(authorizationUri);
		expect(getComputedStyle(link.element()).borderTopColor).not.toBe('rgba(0, 0, 0, 0)');
		const caption = page.getByText(`Opens ${host}`, { exact: true });
		await expect.element(caption).toBeVisible();
		const drawer = page.getByRole('dialog').element();
		expect(drawer.textContent).not.toContain(authorizationUri);
		expect(drawer.textContent).not.toContain('/authorize?state=');
		for (
			let element: Element | null = caption.element();
			element;
			element = element.parentElement
		) {
			expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
		}
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
	} finally {
		root.unmount();
		container.remove();
		await page.viewport(1280, 800);
	}
});

it('clears the password synchronously before dispatch, even when the host leaves the drawer open', async (): Promise<void> => {
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	const onSubmit = vi.fn();
	try {
		flushSync(() =>
			root.render(
				createElement(OnboardHarnessDrawer, {
					open: true,
					machineId: 'mac',
					enrollmentId: 'enrollment',
					machineLabel: 'Lab Mac',
					onOpenChange: vi.fn(),
					onCancelCeremony: vi.fn(),
					onCheckStatus: vi.fn(),
					onBeginCeremony: vi.fn(),
					onSubmitSecret: (
						value: Parameters<OnboardHarnessDrawerProps['onSubmitSecret']>[0],
					): void => {
						onSubmit(value, readSecret());
					},
					ceremony: {
						kind: 'awaitingSecretInput',
						ceremonyId: 'key-handoff',
						kid: 'mac-key',
						method: 'nativeApiKey',
						algorithm: 'PQ',
						expiresInMs: 60000,
					},
				}),
			),
		);
		function readSecret(): string {
			const input = page.getByLabelText('API key').element();
			if (!(input instanceof HTMLInputElement)) throw Error('Expected password input');
			return input.value;
		}
		await page.getByLabelText('API key').fill('example');
		await page.getByRole('button', { name: 'Seal & send to Mac' }).click();
		expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
			{ ceremonyId: 'key-handoff', secret: 'example' },
			'',
		);
		expect(readSecret()).toBe('');
	} finally {
		root.unmount();
		container.remove();
	}
});
