// @vitest-environment jsdom
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { LinkedAccountsPorts } from '#sign-in-core/pages/islands/linked-accounts';
import {
	LiveSecurityView,
	type PasskeyManagementPorts,
} from '#sign-in-core/pages/islands/live-security-view';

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
			return new Response(JSON.stringify({}), { status: 200 });
		},
		assign: vi.fn(),
		verifySecondFactor: async () => true,
		...overrides,
	};
}

it('does not fabricate Authenticator Enabled initially, transitions to Optional on removal, and Enabled after replacement verify (F4)', async () => {
	const linkedPorts = defaultLinkedAccountsPorts({
		fetch: async (input) => {
			if (input === '/api/auth/list-accounts') {
				return new Response(JSON.stringify([]), { status: 200 });
			}
			if (input === '/api/auth/two-factor/remove-app') {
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

	// Initial render must not claim "Enabled".
	expect(document.body.textContent).not.toContain('Enabled');
	expect(buttonByText('Remove app before replacing it')).toBeDefined();

	// Removing app transitions to "Optional" and replaces remove button with "Set up app".
	await React.act(async () => {
		buttonByText('Remove app before replacing it')?.click();
	});
	await vi.waitFor(() => {
		expect(document.body.textContent).toContain('Optional');
	});
	expect(buttonByText('Remove app before replacing it')).toBeUndefined();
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
		button: 'Set up replacement app',
		path: '/api/auth/two-factor/enable',
		okBody: {
			totpURI: 'otpauth://totp/Switchboard:owner@example.invalid?secret=JBSWY3DPEHPK3PXP',
			backupCodes: ['code-1'],
		},
		settledText: 'JBSWY3DPEHPK3PXP',
	},
	{
		name: 'remove-app',
		button: 'Remove app before replacing it',
		path: '/api/auth/two-factor/remove-app',
		okBody: { ok: true },
		settledText: 'Optional',
	},
	{
		name: 'regenerate-codes',
		button: 'Replace recovery codes',
		path: '/api/auth/two-factor/generate-backup-codes',
		okBody: { backupCodes: ['fresh-recovery-code'] },
		settledText: 'fresh-recovery-code',
	},
])(
	'opens inline StepUpConfirmation on 403 for $name and retries once after confirming (F5)',
	async ({ button, path, okBody, settledText }) => {
		let calls = 0;
		const verified: { readonly factor: string; readonly code: string }[] = [];
		const linkedPorts = defaultLinkedAccountsPorts({
			fetch: async (input) => {
				if (input === '/api/auth/list-accounts') {
					return new Response(JSON.stringify([]), { status: 200 });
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

		await React.act(async () => {
			buttonByText(button)?.click();
		});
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

	await React.act(async () => {
		buttonByText('Remove app before replacing it')?.click();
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
