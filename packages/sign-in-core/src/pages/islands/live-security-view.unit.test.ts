// @vitest-environment jsdom

import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { LinkedAccountsPorts } from '#sign-in-core/pages/islands/linked-accounts';
import {
	LiveSecurityView,
	type PasskeyManagementPorts,
} from '#sign-in-core/pages/islands/live-security-view';

import { createStaleBundleRecovery } from './bundle-recovery/stale-bundle-recovery';
import { openDialogAndAdvanceGuard } from './confirmation-test-harness';
import { organizationId } from './organization-admin-test-harness';
import { createSignedInQueryClient } from './person-link-query-factories';
import { SessionContext, createSignedInSession } from './signed-in-session';

let host: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	host = document.createElement('div');
	document.body.append(host);
	root = createRoot(host);
});

afterEach(async () => {
	if (root !== null) {
		await React.act(async () => {
			root?.unmount();
		});
		root = null;
	}
	host?.remove();
	host = null;
	vi.unstubAllGlobals();
});

function buttonByText(label: string): HTMLButtonElement | undefined {
	return Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
		(button) => button.textContent?.trim() === label,
	);
}

/** Matches a button by accessible name: its `aria-label` when present, otherwise its text. */
function buttonByName(name: string): HTMLButtonElement | undefined {
	return Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
		(button) => (button.getAttribute('aria-label') ?? button.textContent?.trim()) === name,
	);
}

async function armDestructiveButton(name: string): Promise<void> {
	vi.useFakeTimers();
	try {
		await React.act(async () => {
			buttonByName(name)?.click();
		});
		await React.act(async () => {
			vi.advanceTimersByTime(180);
		});
	} finally {
		vi.useRealTimers();
	}
}

/**
 * Drives the two-stage destructive confirmation: tap 1 arms, tap 2 opens the repercussions
 * dialog, and only the dialog action confirms. Asserts no request is made before the final tap.
 */
async function confirmTwoStage(input: {
	readonly restingName: string;
	readonly armedName: string;
	readonly dialogConfirm: string;
	readonly requestCount: () => number;
}): Promise<void> {
	const before = input.requestCount();
	await armDestructiveButton(input.restingName);
	expect(buttonByName(input.armedName)).toBeDefined();
	expect(document.querySelector('[role="alertdialog"]')).toBeNull();
	expect(input.requestCount()).toBe(before);
	await openDialogAndAdvanceGuard(async () => {
		await React.act(async () => buttonByName(input.armedName)?.click());
	});
	await vi.waitFor(() => {
		expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
		expect(buttonByText(input.dialogConfirm)).toBeDefined();
	});
	expect(input.requestCount()).toBe(before);
	await React.act(async () => {
		const target = buttonByText(input.dialogConfirm);
		target?.click();
	});
}

function setInputValue(input: HTMLInputElement, value: string): void {
	const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
	descriptor?.set?.call(input, value);
	input.dispatchEvent(new Event('input', { bubbles: true }));
}

function defaultPasskeyPorts(
	overrides: Partial<PasskeyManagementPorts> = {},
): PasskeyManagementPorts {
	return {
		list: async () => [],
		add: async () => true,
		rename: async () => true,
		remove: async () => true,
		...overrides,
	};
}

function defaultLinkedAccountsPorts(
	overrides: Partial<LinkedAccountsPorts> = {},
): LinkedAccountsPorts {
	return {
		fetch: async (input) => {
			if (input === '/api/auth/list-accounts') {
				return new Response(JSON.stringify([{ providerId: 'github' }]), { status: 200 });
			}
			if (input === '/api/auth/get-session') {
				return new Response(JSON.stringify({ user: { twoFactorEnabled: true } }), { status: 200 });
			}
			return new Response(JSON.stringify({}), { status: 200 });
		},
		assign: vi.fn(),
		verifySecondFactor: async () => true,
		...overrides,
	};
}

it('reads real TOTP status from get-session, transitions to Optional on removal, and Enabled after setup verify (S1/F4)', async () => {
	let removeAppCalls = 0;
	const linkedPorts = defaultLinkedAccountsPorts({
		fetch: async (input) => {
			if (input === '/api/auth/list-accounts') {
				return new Response(JSON.stringify([]), { status: 200 });
			}
			if (input === '/api/auth/get-session') {
				return new Response(JSON.stringify({ user: { twoFactorEnabled: true } }), { status: 200 });
			}
			if (input === '/api/auth/two-factor/remove-app') {
				removeAppCalls += 1;
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
			if (input === '/api/auth/two-factor/enable') {
				return new Response(
					JSON.stringify({
						totpURI: 'otpauth://totp/Switchboard:owner@example.invalid?secret=JBSWY3DPEHPK3PXP',
						backupCodes: ['code-one', 'code-two'],
					}),
					{ status: 200 },
				);
			}
			if (input === '/api/auth/two-factor/verify-totp') {
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
			return new Response(JSON.stringify({}), { status: 200 });
		},
	});

	await React.act(async () => {
		root?.render(
			React.createElement(LiveSecurityView, {
				passkeyPorts: defaultPasskeyPorts(),
				linkedAccountsPorts: linkedPorts,
			}),
		);
	});

	await vi.waitFor(() => {
		expect(document.body.textContent).toContain('Enabled');
	});
	expect(buttonByText('Replace app')).toBeDefined();
	expect(buttonByName('Remove')).toBeDefined();

	// Removing app (two-stage confirmation) transitions to "Optional" and shows "Set up app".
	await confirmTwoStage({
		restingName: 'Remove',
		armedName: 'Confirm remove',
		dialogConfirm: 'Remove app',
		requestCount: () => removeAppCalls,
	});
	await vi.waitFor(() => {
		expect(document.body.textContent).toContain('Optional');
	});
	expect(removeAppCalls).toBe(1);
	expect(buttonByText('Replace app')).toBeUndefined();
	expect(buttonByText('Set up app')).toBeDefined();

	// Starting setup + verifying code transitions to "Enabled".
	await React.act(async () => {
		buttonByText('Set up app')?.click();
	});
	await vi.waitFor(() => {
		expect(document.getElementById('sb-totp-code-field')).not.toBeNull();
	});
	const otpInput = document.getElementById('sb-totp-code-field');
	expect(otpInput).toBeInstanceOf(HTMLInputElement);
	if (otpInput instanceof HTMLInputElement) {
		await React.act(async () => {
			setInputValue(otpInput, '123456');
		});
	}
	await vi.waitFor(() => {
		expect(document.body.textContent).toContain('code-one');
	});
	await React.act(async () => {
		buttonByText("I've saved my recovery codes")?.click();
	});
	await vi.waitFor(() => {
		expect(document.body.textContent).toContain('Enabled');
	});
});

it.each([
	{
		name: 'replace-app',
		button: 'Replace app',
		confirmButton: 'Continue to setup',
		path: '/api/auth/two-factor/enable',
		okBody: {
			totpURI: 'otpauth://totp/Switchboard:owner@example.invalid?secret=JBSWY3DPEHPK3PXP',
			backupCodes: ['code-1'],
		},
		settledText: 'JBSWY3DPEHPK3PXP',
	},
	{
		name: 'remove-app',
		button: 'Remove',
		armedButton: 'Confirm remove',
		confirmButton: 'Remove app',
		path: '/api/auth/two-factor/remove-app',
		okBody: { ok: true },
		settledText: 'Optional',
	},
	{
		name: 'regenerate-codes',
		button: 'Regenerate codes',
		armedButton: 'Confirm regenerate',
		confirmButton: 'Regenerate',
		path: '/api/auth/two-factor/generate-backup-codes',
		okBody: { backupCodes: ['fresh-recovery-code'] },
		settledText: 'fresh-recovery-code',
	},
])(
	'opens inline StepUpConfirmation on 403 for $name and retries once after confirming (F5)',
	async ({ button, armedButton, confirmButton, path, okBody, settledText }) => {
		let calls = 0;
		const verified: { readonly factor: string; readonly code: string }[] = [];
		const linkedPorts = defaultLinkedAccountsPorts({
			fetch: async (input) => {
				if (input === '/api/auth/list-accounts') {
					return new Response(JSON.stringify([]), { status: 200 });
				}
				if (input === '/api/auth/get-session') {
					return new Response(JSON.stringify({ user: { twoFactorEnabled: true } }), {
						status: 200,
					});
				}
				if (input === path) {
					calls += 1;
					if (calls === 1) {
						return new Response(JSON.stringify({ code: 'SECOND_FACTOR_REQUIRED' }), {
							status: 403,
						});
					}
					return new Response(JSON.stringify(okBody), { status: 200 });
				}
				return new Response(JSON.stringify({}), { status: 200 });
			},
			verifySecondFactor: async (factor) => {
				verified.push(factor);
				return true;
			},
		});

		await React.act(async () => {
			root?.render(
				React.createElement(LiveSecurityView, {
					passkeyPorts: defaultPasskeyPorts(),
					linkedAccountsPorts: linkedPorts,
				}),
			);
		});

		await vi.waitFor(() => {
			expect(buttonByName(button)).toBeDefined();
		});
		if (armedButton === undefined) {
			await openDialogAndAdvanceGuard(async () => {
				await React.act(async () => buttonByName(button)?.click());
			});
			expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
				'Replace authenticator app?',
			);
			expect(calls).toBe(0);
			await React.act(async () => {
				const target = buttonByText(confirmButton);
				target?.click();
			});
		} else {
			await confirmTwoStage({
				restingName: button,
				armedName: armedButton,
				dialogConfirm: confirmButton,
				requestCount: () => calls,
			});
		}
		await vi.waitFor(() => {
			expect(document.getElementById('step-up')).not.toBeNull();
		});
		expect(calls).toBe(1);

		const appCode = document.getElementById('step-up-app-code');
		expect(appCode).toBeInstanceOf(HTMLInputElement);
		if (appCode instanceof HTMLInputElement) {
			await React.act(async () => {
				setInputValue(appCode, '654321');
			});
		}

		await vi.waitFor(() => {
			expect(calls).toBe(2);
		});
		expect(verified).toEqual([{ factor: 'app', code: '654321' }]);
		expect(document.getElementById('step-up')).toBeNull();
		expect(document.body.textContent).toContain(settledText);
	},
);

it('cancelling inline StepUpConfirmation settles cleanly without retrying (F5)', async () => {
	let calls = 0;
	const linkedPorts = defaultLinkedAccountsPorts({
		fetch: async (input) => {
			if (input === '/api/auth/list-accounts') {
				return new Response(JSON.stringify([]), { status: 200 });
			}
			if (input === '/api/auth/get-session') {
				return new Response(JSON.stringify({ user: { twoFactorEnabled: true } }), { status: 200 });
			}
			if (input === '/api/auth/two-factor/remove-app') {
				calls += 1;
				return new Response(JSON.stringify({ code: 'SECOND_FACTOR_REQUIRED' }), { status: 403 });
			}
			return new Response(JSON.stringify({}), { status: 200 });
		},
	});

	await React.act(async () => {
		root?.render(
			React.createElement(LiveSecurityView, {
				passkeyPorts: defaultPasskeyPorts(),
				linkedAccountsPorts: linkedPorts,
			}),
		);
	});

	await vi.waitFor(() => {
		expect(buttonByName('Remove')).toBeDefined();
	});
	await confirmTwoStage({
		restingName: 'Remove',
		armedName: 'Confirm remove',
		dialogConfirm: 'Remove app',
		requestCount: () => calls,
	});
	await vi.waitFor(() => {
		expect(document.getElementById('step-up-cancel')).not.toBeNull();
	});
	await React.act(async () => {
		document.getElementById('step-up-cancel')?.click();
	});
	await vi.waitFor(() => {
		expect(document.getElementById('step-up')).toBeNull();
	});
	expect(calls).toBe(1);
	expect(document.body.textContent).toContain('The change was refused');
});

it('prompts inline StepUpConfirmation and retries once when adding a passkey requires step-up (F5)', async () => {
	let addCalls = 0;
	const passkeyPorts = defaultPasskeyPorts({
		add: async () => {
			addCalls += 1;
			return addCalls === 1 ? 'step-up-required' : true;
		},
	});
	const linkedPorts = defaultLinkedAccountsPorts();

	await React.act(async () => {
		root?.render(
			React.createElement(LiveSecurityView, {
				passkeyPorts,
				linkedAccountsPorts: linkedPorts,
			}),
		);
	});

	await React.act(async () => {
		buttonByText('Add passkey')?.click();
	});
	await vi.waitFor(() => {
		expect(document.getElementById('step-up')).not.toBeNull();
	});
	expect(addCalls).toBe(1);

	const appCode = document.getElementById('step-up-app-code');
	expect(appCode).toBeInstanceOf(HTMLInputElement);
	if (appCode instanceof HTMLInputElement) {
		await React.act(async () => {
			setInputValue(appCode, '111222');
		});
	}

	await vi.waitFor(() => {
		expect(addCalls).toBe(2);
	});
	expect(document.getElementById('step-up')).toBeNull();
});

it('omits Optional and Enabled while loading get-session, then renders Optional + Set up app when unenrolled', async () => {
	const pendingSession = Promise.withResolvers<Response>();
	const linkedPorts = defaultLinkedAccountsPorts({
		fetch: async (input) => {
			if (input === '/api/auth/list-accounts') {
				return new Response(JSON.stringify([]), { status: 200 });
			}
			if (input === '/api/auth/get-session') {
				return pendingSession.promise;
			}
			return new Response(JSON.stringify({}), { status: 200 });
		},
	});

	await React.act(async () => {
		root?.render(
			React.createElement(LiveSecurityView, {
				passkeyPorts: defaultPasskeyPorts(),
				linkedAccountsPorts: linkedPorts,
			}),
		);
	});

	// While get-session is in flight, neither Optional nor Enabled nor Status unavailable flashes.
	expect(document.body.textContent).not.toContain('Optional');
	expect(document.body.textContent).not.toContain('Enabled');
	expect(document.body.textContent).not.toContain('Status unavailable');
	expect(buttonByText('Replace app')).toBeUndefined();
	expect(buttonByName('Remove')).toBeUndefined();
	expect(buttonByText('Set up app')).toBeUndefined();

	await React.act(async () => {
		pendingSession.resolve(
			new Response(JSON.stringify({ user: { twoFactorEnabled: false } }), { status: 200 }),
		);
		await Promise.resolve();
	});

	await vi.waitFor(() => {
		expect(document.body.textContent).toContain('Optional');
	});
	expect(document.body.textContent).not.toContain('Enabled');
	expect(document.body.textContent).not.toContain('Status unavailable');
	expect(buttonByText('Set up app')).toBeDefined();
	expect(buttonByText('Replace app')).toBeUndefined();
	expect(buttonByName('Remove')).toBeUndefined();
});

it.each([
	{
		name: 'HTTP 503 response',
		respond: async (): Promise<Response> =>
			new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 }),
	},
	{
		name: 'rejected network fetch',
		respond: async (): Promise<Response> => {
			throw new Error('network down');
		},
	},
	{
		name: 'malformed/missing twoFactorEnabled payload',
		respond: async (): Promise<Response> =>
			new Response(JSON.stringify({ user: {} }), { status: 200 }),
	},
])(
	'renders Status unavailable fail-closed (never Enabled or Optional) when get-session has $name',
	async ({ respond }) => {
		const linkedPorts = defaultLinkedAccountsPorts({
			fetch: async (input) => {
				if (input === '/api/auth/list-accounts') {
					return new Response(JSON.stringify([]), { status: 200 });
				}
				if (input === '/api/auth/get-session') {
					return respond();
				}
				return new Response(JSON.stringify({}), { status: 200 });
			},
		});

		await React.act(async () => {
			root?.render(
				React.createElement(LiveSecurityView, {
					passkeyPorts: defaultPasskeyPorts(),
					linkedAccountsPorts: linkedPorts,
				}),
			);
		});

		await vi.waitFor(() => {
			expect(document.body.textContent).toContain('Status unavailable');
		});
		expect(document.body.textContent).toContain(
			'Authenticator status is temporarily unavailable. Refresh to try again.',
		);
		expect(document.body.textContent).not.toContain('Enabled');
		expect(document.body.textContent).not.toContain('Optional');
		expect(buttonByText('Replace app')).toBeUndefined();
		expect(buttonByName('Remove')).toBeUndefined();
		expect(buttonByText('Set up app')).toBeUndefined();
	},
);

it('fails closed to Status unavailable (removing Enabled, Replace app, Remove, and not flashing Optional) when a subsequent get-session recheck returns 503', async () => {
	const initialPorts = defaultLinkedAccountsPorts({
		fetch: async (input) => {
			if (input === '/api/auth/list-accounts') {
				return new Response(JSON.stringify([]), { status: 200 });
			}
			if (input === '/api/auth/get-session') {
				return new Response(JSON.stringify({ user: { twoFactorEnabled: true } }), { status: 200 });
			}
			return new Response(JSON.stringify({}), { status: 200 });
		},
	});

	await React.act(async () => {
		root?.render(
			React.createElement(LiveSecurityView, {
				passkeyPorts: defaultPasskeyPorts(),
				linkedAccountsPorts: initialPorts,
			}),
		);
	});

	await vi.waitFor(() => {
		expect(document.body.textContent).toContain('Enabled');
	});
	expect(buttonByText('Replace app')).toBeDefined();
	expect(buttonByName('Remove')).toBeDefined();

	const failingRecheckPorts = defaultLinkedAccountsPorts({
		fetch: async (input) => {
			if (input === '/api/auth/list-accounts') {
				return new Response(JSON.stringify([]), { status: 200 });
			}
			if (input === '/api/auth/get-session') {
				return new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 });
			}
			return new Response(JSON.stringify({}), { status: 200 });
		},
	});

	await React.act(async () => {
		root?.render(
			React.createElement(LiveSecurityView, {
				passkeyPorts: defaultPasskeyPorts(),
				linkedAccountsPorts: failingRecheckPorts,
			}),
		);
	});

	await vi.waitFor(() => {
		expect(document.body.textContent).toContain('Status unavailable');
	});
	expect(document.body.textContent).toContain(
		'Authenticator status is temporarily unavailable. Refresh to try again.',
	);
	expect(buttonByText('Replace app')).toBeUndefined();
	expect(buttonByName('Remove')).toBeUndefined();
	expect(buttonByText('Set up app')).toBeUndefined();
	expect(document.body.textContent).not.toContain('Enabled');
	expect(document.body.textContent).not.toContain('Optional');
});

it('requires AlertDialog confirmation before regenerating recovery codes: Cancel makes 0 requests, Regenerate proceeds', async () => {
	let regenerateCalls = 0;
	const linkedPorts = defaultLinkedAccountsPorts({
		fetch: async (input) => {
			if (input === '/api/auth/list-accounts') {
				return new Response(JSON.stringify([]), { status: 200 });
			}
			if (input === '/api/auth/get-session') {
				return new Response(JSON.stringify({ user: { twoFactorEnabled: true } }), { status: 200 });
			}
			if (input === '/api/auth/two-factor/generate-backup-codes') {
				regenerateCalls += 1;
				return new Response(JSON.stringify({ backupCodes: ['confirmed-code-1'] }), { status: 200 });
			}
			return new Response(JSON.stringify({}), { status: 200 });
		},
	});

	await React.act(async () => {
		root?.render(
			React.createElement(LiveSecurityView, {
				passkeyPorts: defaultPasskeyPorts(),
				linkedAccountsPorts: linkedPorts,
			}),
		);
	});

	await vi.waitFor(() => {
		expect(buttonByText('Regenerate codes')).toBeDefined();
	});
	expect(buttonByText('Regenerate codes')?.getAttribute('title')).toBeNull();

	// Tap 1 arms only; tap 2 opens the AlertDialog; Cancel -> zero network calls.
	await armDestructiveButton('Regenerate codes');
	expect(document.querySelector('[role="alertdialog"]')).toBeNull();
	expect(buttonByText('Confirm regenerate')).toBeDefined();
	expect(regenerateCalls).toBe(0);
	await React.act(async () => {
		buttonByText('Confirm regenerate')?.click();
	});
	await vi.waitFor(() => {
		expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
	});
	expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
		'Regenerate recovery codes?',
	);
	expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
		'Your current recovery codes will stop working as soon as new codes are generated.',
	);
	await React.act(async () => {
		buttonByText('Cancel')?.click();
	});
	await vi.waitFor(() => {
		expect(document.querySelector('[role="alertdialog"]')).toBeNull();
	});
	expect(regenerateCalls).toBe(0);

	// Re-arm, open the AlertDialog and click Regenerate -> calls generate-backup-codes once.
	await confirmTwoStage({
		restingName: 'Regenerate codes',
		armedName: 'Confirm regenerate',
		dialogConfirm: 'Regenerate',
		requestCount: () => regenerateCalls,
	});
	await vi.waitFor(() => {
		expect(regenerateCalls).toBe(1);
		expect(document.body.textContent).toContain('confirmed-code-1');
	});
});

it.each(['Replace app', 'Regenerate codes'])(
	'does not invalidate factors when the ceremony import fails for %s',
	async (button) => {
		vi.doMock('@agent-collaboration/switchboard-auth-ui/ceremony', () => {
			throw new Error('missing ceremony');
		});
		const choice = { organizationId, organizationName: 'Example', role: 'owner' };
		const bundleRecovery = createStaleBundleRecovery({
			currentVersion: 'old',
			fetchVersion: async () => 'new',
			reload: vi.fn(),
		});
		const session = createSignedInSession({
			bundleRecovery,
			navigation: {
				page: '/me',
				activeOrganization: choice,
				choices: [choice],
				destinations: ['/me'],
				showOrganizationAdmin: true,
			},
			queryClient: createSignedInQueryClient(),
			ports: { nextId: vi.fn(), openPersonLink: vi.fn() },
			replaceDocument: vi.fn(),
			pathname: () => '/me',
		});
		const ports = defaultLinkedAccountsPorts();
		const request = vi.fn(ports.fetch);
		try {
			await React.act(async () => {
				root?.render(
					React.createElement(
						SessionContext.Provider,
						{ value: session },
						React.createElement(LiveSecurityView, {
							passkeyPorts: defaultPasskeyPorts(),
							linkedAccountsPorts: { ...ports, fetch: request },
						}),
					),
				);
			});
			await vi.waitFor(() => expect(buttonByName(button)).toBeDefined());
			if (button === 'Replace app') {
				await openDialogAndAdvanceGuard(async () => {
					await React.act(async () => buttonByName(button)?.click());
				});
				await React.act(async () => buttonByText('Continue to setup')?.click());
			} else
				await confirmTwoStage({
					restingName: button,
					armedName: 'Confirm regenerate',
					dialogConfirm: 'Regenerate',
					requestCount: () => request.mock.calls.length,
				});
			await React.act(async () => {
				await vi.dynamicImportSettled();
			});
			expect(
				request.mock.calls.filter(([path]) => path.startsWith('/api/auth/two-factor/')),
			).toHaveLength(0);
			expect(bundleRecovery.getSnapshot().stale).toBe(true);
			expect(host?.textContent).toContain(
				button === 'Replace app'
					? 'Authenticator setup is unavailable. Reload the page and try again.'
					: 'Recovery codes unavailable. Reload the page and try again.',
			);
		} finally {
			session.store.close();
			vi.doUnmock('@agent-collaboration/switchboard-auth-ui/ceremony');
		}
	},
);
