import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import { MachineHarnessesStrip } from './machine-harnesses-strip';
import { OnboardHarnessDrawer, type OnboardHarnessDrawerProps } from './onboard-harness-drawer';

it('carries the selected Mac into the drawer, copies a device code and cancels the exact challenge', async (): Promise<void> => {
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
					onOpenOnboardHarness,
					snapshots: [
						{
							machineId: 'mac',
							enrollmentId: 'enrollment',
							harness: 'grok',
							observedAtMs: 0,
							snapshotRevision: 'r',
							profiles: [],
							exhaustion: {
								exhaustionEpisodeState: 'available',
								earliestResetAtMs: null,
								timeUntilEarliestResetMs: null,
								usableCount: 0,
								blockedCount: 0,
								blockedWithCreditsCount: 0,
								reasons: [],
							},
						},
					],
				}),
			),
		);
		await page.getByRole('button', { name: 'Onboard harness' }).click();
		expect(onOpenOnboardHarness).toHaveBeenCalledExactlyOnceWith({
			...identity,
			initialHarness: 'grok',
		});
		flushSync(() =>
			root.render(createElement(OnboardHarnessDrawer, { ...drawer, initialHarness: 'grok' })),
		);
		expect(container.ownerDocument.querySelector('select[name="credentialClass"]')).toBeNull();
		await page.getByLabelText('Profile label').fill('Build');
		await page.getByRole('button', { name: 'Start onboarding' }).click();
		expect(onBeginCeremony).toHaveBeenCalledExactlyOnceWith({
			machineId: 'mac',
			enrollmentId: 'enrollment',
			label: 'Build',
			harness: 'grok',
			method: 'deviceCode',
		});
		const verificationUri = 'https://example.test/verify';
		flushSync(() =>
			root.render(
				createElement(OnboardHarnessDrawer, {
					...drawer,
					ceremony: {
						kind: 'awaitingDeviceCode',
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
		flushSync(() =>
			root.render(
				createElement(OnboardHarnessDrawer, {
					...drawer,
					ceremony: {
						kind: 'awaitingLocalCli',
						ceremonyId: 'local',
						commandHint: 'example login',
						expiresInMs: 10000,
					},
				}),
			),
		);
		await page.getByRole('button', { name: 'Copy command' }).click();
		expect(onCopyCode).toHaveBeenLastCalledWith('example login');
		flushSync(() =>
			root.render(
				createElement(OnboardHarnessDrawer, {
					...drawer,
					ceremony: {
						kind: 'awaitingCloudVaultBind',
						ceremonyId: 'vault',
						vaultAccountId: 'demo-vault',
						expiresInMs: 10000,
					},
				}),
			),
		);
		await expect.element(page.getByText('demo-vault')).toBeVisible();
		expect(document.querySelector('input[type="password"]')).toBeNull();
	} finally {
		root.unmount();
		container.remove();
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
