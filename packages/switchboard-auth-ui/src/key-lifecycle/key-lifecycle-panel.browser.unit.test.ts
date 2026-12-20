import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import {
	KeyLifecyclePanel,
	type SigningKeyLifecyclePanelProps,
	type SigningKeySummary,
	type EncryptionKeyLifecyclePanelProps,
	type KeyGenerationSummary,
	type KeyLifecycleSummary,
} from './index';

const scope = { label: 'Research', identifier: 'team-research' };
const ready: KeyGenerationSummary = {
	generationId: 'previous',
	generationNumber: 2,
	status: 'ready_to_retire',
	custodyLabel: 'Managed root',
	rootKeyRef: 'ring-1',
	wrappedRecords: 0,
	rewrappedRecords: 9,
	createdAtLabel: 'Tuesday',
	retiredAtLabel: null,
	retirementBlocker: null,
};
const draining: KeyGenerationSummary = {
	...ready,
	generationId: 'draining',
	generationNumber: 3,
	status: 'draining',
	wrappedRecords: 3,
};
const active: KeyGenerationSummary = {
	...ready,
	generationId: 'current',
	generationNumber: 4,
	status: 'active',
	wrappedRecords: 1,
	rewrappedRecords: 0,
};
const retired: KeyGenerationSummary = {
	...ready,
	generationId: 'archived',
	generationNumber: 1,
	status: 'retired',
	retiredAtLabel: 'Friday',
};
const summary: KeyLifecycleSummary = {
	scope,
	custodySummary: 'Managed root',
	activeGenerationId: 'current',
	lastUpdatedLabel: 'Today',
	generations: [ready, retired, active, draining],
};
const setup = {
	kind: 'uninitialized',
	scope,
	custodySummary: 'Managed root',
} satisfies EncryptionKeyLifecyclePanelProps['view'];

let root: Root | undefined;

function mount(
	overrides: Partial<EncryptionKeyLifecyclePanelProps> = {},
): (next: Partial<EncryptionKeyLifecyclePanelProps>) => void {
	const container = document.createElement('div');
	container.className = 'mx-auto w-full max-w-5xl p-4';
	document.body.append(container);
	const mounted = createRoot(container);
	root = mounted;
	const props: EncryptionKeyLifecyclePanelProps = {
		view: { kind: 'ready', summary },
		authority: { kind: 'can_manage' },
		armDelayMs: 0,
		...overrides,
	};
	const render = (next: Partial<EncryptionKeyLifecyclePanelProps>): void =>
		flushSync((): void => mounted.render(createElement(KeyLifecyclePanel, { ...props, ...next })));
	render({});
	return render;
}

afterEach(async (): Promise<void> => {
	root?.unmount();
	root = undefined;
	document.body.replaceChildren();
	await page.viewport(1280, 800);
});

function checkControls(): void {
	expect(
		document.querySelector(
			'input, textarea, select, [contenteditable], [role="switch"], [role="combobox"], [role="checkbox"]',
		),
	).toBeNull();
	expect(document.body.innerText).not.toMatch(/auto[- ]?rotat|schedule|interval|cron|alarm/iu);
}

it.each([
	{ width: 1280, height: 800 },
	{ width: 390, height: 844 },
])(
	'keeps on-demand actions and ordered metadata within the viewport at $width px',
	async ({ width, height }: { width: number; height: number }): Promise<void> => {
		await page.viewport(width, height);
		const longLabel = 'reference-'.repeat(12);
		mount({
			view: {
				kind: 'ready',
				summary: {
					...summary,
					scope: { ...scope, identifier: longLabel },
					generations: [ready, retired, { ...active, rootKeyRef: longLabel }, draining],
				},
			},
			onRotate: vi.fn(),
			onRetire: vi.fn(),
			onRewrap: vi.fn(),
			onRefresh: vi.fn(),
		});
		await expect.element(page.getByText('Rotations run on demand.')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Retire v2' })).toBeVisible();
		const rows = [...document.querySelectorAll('li')];
		expect(rows.map((row) => row.querySelector('h4')?.textContent)).toEqual([
			'v4',
			'v3',
			'v2',
			'v1',
		]);
		expect(document.body.innerText).toContain('Retired Friday');
		expect(document.body.innerText).toContain('1 record wrapped');
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
		for (const item of document.querySelectorAll('[data-slot="card"],li,button')) {
			expect(item.scrollWidth).toBeLessThanOrEqual(item.clientWidth);
		}
		checkControls();
	},
);

it('keeps setup gated until verification and a second deliberate press', async (): Promise<void> => {
	const onInitialize = vi.fn();
	const onRequestStepUp = vi.fn();
	const render = mount({
		view: setup,
		onInitialize,
		onRequestStepUp,
		authority: { kind: 'step_up_required', reason: 'Verify to continue' },
		stepUpSlot: createElement('p', null, 'Passkey prompt'),
	});
	await expect.element(page.getByText('Passkey prompt')).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Initialize key' })).toBeDisabled();
	await userEvent.click(page.getByRole('button', { name: 'Verify with passkey' }));
	expect(onRequestStepUp).toHaveBeenCalledOnce();
	checkControls();
	render({ authority: { kind: 'can_manage' } });
	await userEvent.click(page.getByRole('button', { name: 'Initialize key' }));
	expect(onInitialize).not.toHaveBeenCalled();
	await userEvent.click(page.getByRole('button', { name: 'Confirm initialize' }));
	expect(onInitialize).toHaveBeenCalledExactlyOnceWith();
	render({ authority: { kind: 'can_manage' }, operation: { kind: 'initializing' } });
	await expect.element(page.getByRole('button', { name: 'Initializing…' })).toBeDisabled();
});

it('arms rotation, targets the draining generation and locks mutations during a batch', async (): Promise<void> => {
	const onRotate = vi.fn();
	const onRewrap = vi.fn();
	const render = mount({ onRotate, onRewrap, onRetire: vi.fn() });
	await userEvent.click(page.getByRole('button', { name: 'Rotate key' }));
	expect(onRotate).not.toHaveBeenCalled();
	await userEvent.click(page.getByRole('button', { name: 'Confirm rotate' }));
	expect(onRotate).not.toHaveBeenCalled();
	await userEvent.click(page.getByRole('alertdialog').getByRole('button', { name: 'Rotate key' }));
	expect(onRotate).toHaveBeenCalledExactlyOnceWith();
	render({ operation: { kind: 'rotating' } });
	await expect.element(page.getByRole('button', { name: 'Rotating…' })).toBeDisabled();
	render({ operation: { kind: 'succeeded', summary: 'Rotation complete' } });
	await expect.element(page.getByRole('status')).toHaveTextContent('Rotation complete');
	await expect
		.element(page.getByRole('progressbar', { name: 'Re-wrap progress for v3' }))
		.toHaveAttribute('aria-valuenow', '75');
	await expect.element(page.getByText('9 of 12 records re-wrapped · 3 remaining')).toBeVisible();
	await userEvent.click(page.getByRole('button', { name: 'Continue re-wrap' }));
	expect(onRewrap).toHaveBeenCalledExactlyOnceWith('draining');
	render({ operation: { kind: 'rewrapping', generationId: 'draining', batchNote: 'Batch two' } });
	await expect.element(page.getByText('Batch two')).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Re-wrapping…' })).toBeDisabled();
	await expect.element(page.getByRole('button', { name: 'Rotate key' })).toBeDisabled();
	await expect.element(page.getByRole('button', { name: 'Retire v2' })).not.toBeInTheDocument();
});

it('disarms rotation when a refresh replaces the active generation', async (): Promise<void> => {
	const onRotate = vi.fn();
	const render = mount({ onRotate });
	await userEvent.click(page.getByRole('button', { name: 'Rotate key' }));
	await expect.element(page.getByRole('button', { name: 'Confirm rotate' })).toBeVisible();
	const replacement = { ...active, generationId: 'replacement', generationNumber: 5 };
	render({
		view: {
			kind: 'ready',
			summary: {
				...summary,
				activeGenerationId: replacement.generationId,
				generations: [replacement],
			},
		},
	});
	await userEvent.click(page.getByRole('button', { name: 'Rotate key' }));
	expect(onRotate).not.toHaveBeenCalled();
	await expect.element(page.getByRole('button', { name: 'Confirm rotate' })).toBeVisible();
});

const retryActions: ('initialize' | 'rotate')[] = ['initialize', 'rotate'];
it.each(retryActions)(
	'preserves the second press when retrying %s',
	async (action: 'initialize' | 'rotate'): Promise<void> => {
		const onInitialize = vi.fn();
		const onRotate = vi.fn();
		mount({
			view: action === 'initialize' ? setup : { kind: 'ready', summary },
			operation: { kind: 'failed', message: 'Interrupted', retryAction: action },
			onInitialize,
			onRotate,
		});
		await userEvent.click(page.getByRole('button', { name: 'Retry' }));
		expect(onInitialize).not.toHaveBeenCalled();
		expect(onRotate).not.toHaveBeenCalled();
		await userEvent.click(page.getByRole('button', { name: `Confirm ${action}` }));
		if (action === 'rotate') {
			expect(onRotate).not.toHaveBeenCalled();
			await userEvent.click(
				page.getByRole('alertdialog').getByRole('button', { name: 'Rotate key' }),
			);
		}
		expect(onInitialize).toHaveBeenCalledTimes(action === 'initialize' ? 1 : 0);
		expect(onRotate).toHaveBeenCalledTimes(action === 'rotate' ? 1 : 0);
	},
);

it('withdraws the open retry dialog when retirement becomes blocked', async (): Promise<void> => {
	const onRetire = vi.fn();
	const render = mount({
		onRetire,
		operation: {
			kind: 'failed',
			message: 'Interrupted',
			retryAction: 'retire',
			generationId: ready.generationId,
		},
	});
	await userEvent.click(page.getByRole('button', { name: 'Retry' }));
	await userEvent.click(page.getByRole('button', { name: 'Confirm retire' }));
	await expect
		.element(page.getByRole('alertdialog', { name: 'Retire key generation v2?' }))
		.toBeVisible();
	render({
		view: {
			kind: 'ready',
			summary: { ...summary, generations: [active, { ...ready, wrappedRecords: 1 }] },
		},
	});
	await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
	await expect
		.element(page.getByText('1 record still uses this generation. Run on-demand re-wrap first.'))
		.toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
	expect(onRetire).not.toHaveBeenCalled();
});

it('requires arming and final dialog consent to retire the selected generation', async (): Promise<void> => {
	const onRetire = vi.fn();
	const render = mount({ onRetire });
	await userEvent.click(page.getByRole('button', { name: 'Retire v2' }));
	await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
	await userEvent.click(page.getByRole('button', { name: 'Confirm retire' }));
	const dialog = page.getByRole('alertdialog', { name: 'Retire key generation v2?' });
	await expect.element(dialog).toBeVisible();
	expect(onRetire).not.toHaveBeenCalled();
	await userEvent.click(dialog.getByRole('button', { name: 'Retire permanently' }));
	expect(onRetire).toHaveBeenCalledExactlyOnceWith('previous');
	render({ operation: { kind: 'retiring', generationId: 'previous' } });
	await expect.element(page.getByText('Retiring…')).toBeVisible();
});

it('explains blocked retirement and refuses stale retries or insufficient authority', async (): Promise<void> => {
	const render = mount({
		onRetire: vi.fn(),
		onRotate: vi.fn(),
		onRewrap: vi.fn(),
		operation: {
			kind: 'failed',
			message: 'Try later',
			retryAction: 'retire',
			generationId: 'previous',
		},
		view: {
			kind: 'ready',
			summary: {
				...summary,
				generations: [active, draining, { ...ready, retirementBlocker: 'Retention hold' }],
			},
		},
	});
	await expect.element(page.getByText('Retention hold')).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Retire v2' })).not.toBeInTheDocument();
	await expect.element(page.getByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
	render({
		view: { kind: 'ready', summary },
		authority: { kind: 'read_only', reason: 'Observer' },
	});
	await expect.element(page.getByText('Read-only access')).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Rotate key' })).toBeDisabled();
	await expect.element(page.getByRole('button', { name: 'Continue re-wrap' })).toBeDisabled();
	await expect.element(page.getByRole('button', { name: 'Retire v2' })).not.toBeInTheDocument();
	await expect.element(page.getByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
});

it('retries the failed batch only for its eligible target', async (): Promise<void> => {
	const onRewrap = vi.fn();
	const render = mount({
		onRewrap,
		operation: {
			kind: 'failed',
			message: 'Batch interrupted',
			retryAction: 'rewrap',
			generationId: 'draining',
		},
	});
	await expect.element(page.getByRole('alert')).toHaveTextContent('Batch interrupted');
	await userEvent.click(page.getByRole('button', { name: 'Retry' }));
	expect(onRewrap).toHaveBeenCalledExactlyOnceWith('draining');
	render({
		operation: {
			kind: 'failed',
			message: 'Batch interrupted',
			retryAction: 'rewrap',
			generationId: 'gone',
		},
	});
	await expect.element(page.getByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
});

it('distinguishes loading, a failed read with retry, and a genuinely empty list', async (): Promise<void> => {
	const onRefresh = vi.fn();
	const render = mount({ view: { kind: 'loading' }, onRefresh, onRotate: vi.fn() });
	await expect
		.element(page.getByRole('status', { name: 'Loading encryption key status' }))
		.toBeVisible();
	render({ view: { kind: 'unavailable', message: 'Status unavailable' } });
	await expect.element(page.getByRole('alert')).toHaveTextContent('Status unavailable');
	await userEvent.click(page.getByRole('button', { name: 'Retry' }));
	expect(onRefresh).toHaveBeenCalledOnce();
	render({ view: { kind: 'ready', summary: { ...summary, generations: [] } } });
	await expect.element(page.getByText('No key generations recorded yet.')).toBeVisible();
	await expect.element(page.getByText('No active generation')).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Rotate key' })).toBeDisabled();
});

const staged: SigningKeySummary = {
	kid: 'signing-id-'.repeat(12),
	shortKid: 'signing-',
	algorithm: 'ML-DSA-65',
	status: 'staged',
	lifecycleGeneration: 0,
	stagedAtLabel: 'Monday',
	stageReady: false,
	stageReadyAtLabel: 'Tuesday',
	stageRemainingLabel: '1m 2s',
	activatedAtLabel: null,
	gracedAtLabel: null,
	graceEndsAtLabel: null,
	graceRemainingLabel: null,
	retireReady: false,
	retiredAtLabel: null,
	revokedAtLabel: null,
};
const propagated = { ...staged, stageReady: true, stageRemainingLabel: null, retireReady: true };
const currentKey: SigningKeySummary = {
	...propagated,
	kid: 'active-key',
	shortKid: 'active-k',
	status: 'active',
	activatedAtLabel: 'Tuesday',
};
const previousKey: SigningKeySummary = {
	...staged,
	kid: 'previous-key',
	shortKid: 'previous',
	status: 'grace',
	gracedAtLabel: 'Tuesday',
	graceEndsAtLabel: 'Wednesday',
	graceRemainingLabel: '43s',
};
const oldKey: SigningKeySummary = {
	...previousKey,
	kid: 'revoked-key',
	status: 'revoked',
	revokedAtLabel: 'Friday',
};
const signingStates: readonly {
	readonly name: string;
	readonly keys: SigningKeySummary[];
	readonly text: string;
	readonly blocked?: boolean;
}[] = [
	{ name: 'empty', keys: [], text: 'Create first key' },
	{
		name: 'propagating',
		keys: [{ ...staged, retireReady: true }],
		text: 'Sync to connected machines and services (1m 2s left)',
	},
	{ name: 'ready', keys: [propagated], text: 'Setup ready · Step 3 of 3' },
	{ name: 'active', keys: [currentKey], text: 'Active and healthy' },
	{ name: 'rotation', keys: [currentKey, staged], text: 'Rotation in progress · Step 2 of 3' },
	{
		name: 'rotation ready',
		keys: [currentKey, propagated],
		text: 'Rotation in progress · Step 3 of 3',
	},
	{ name: 'grace', keys: [currentKey, previousKey], text: 'Retirable in 43s' },
	{
		name: 'drained',
		keys: [currentKey, { ...previousKey, retireReady: true, graceRemainingLabel: null }],
		text: 'Safe to retire now.',
	},
	{ name: 'staged and grace', keys: [staged, previousKey], text: 'Previous key (phasing out)' },
	{
		name: 'rotation and grace',
		keys: [currentKey, staged, previousKey],
		text: 'Your current active key keeps serving Research until you activate the new key.',
	},
	{
		name: 'only grace',
		keys: [previousKey, oldKey],
		text: 'No active signing key — previous key phasing out',
	},
	{ name: 'revoked', keys: [oldKey], text: 'No active signing key — workspace access is paused' },
	{ name: 'retired', keys: [{ ...oldKey, status: 'retired' }], text: 'Create new key' },
	{ name: 'no passkey', keys: [propagated], blocked: true, text: 'Open Personal tab' },
];

function mountSigning(state: (typeof signingStates)[number]): ReturnType<typeof vi.fn> {
	const container = document.createElement('div');
	container.className = 'mx-auto w-full max-w-5xl p-4';
	document.body.append(container);
	const mounted = createRoot(container);
	root = mounted;
	const onAction = vi.fn();
	const props: SigningKeyLifecyclePanelProps = {
		mode: 'signing',
		syncExplanation: 'Waiting for connected machines to sync.',
		onCopyId: vi.fn(async () => {}),
		operation: { kind: 'idle' },
		onAction,
		onRefresh: vi.fn(),
		armDelayMs: 0,
		onOpenPasskeySetup: vi.fn(),
		authority: state.blocked
			? { kind: 'read_only', reason: 'Enroll a passkey.' }
			: { kind: 'can_manage' },
		view: {
			kind: state.keys.length ? 'ready' : 'uninitialized',
			summary: {
				scope,
				custodySummary: 'Managed',
				lastUpdatedLabel: 'Today',
				keys: state.keys,
				activeKid: state.keys.find((item) => item.status === 'active')?.kid ?? null,
			},
		},
	};
	flushSync(() => mounted.render(createElement(KeyLifecyclePanel, props)));
	return onAction;
}
for (const [width, height] of [
	[1280, 800],
	[390, 844],
] as const) {
	it.each(signingStates)(
		'keeps signing state $name within ' + String(width) + 'px',
		async (state) => {
			await page.viewport(width, height);
			const onAction = mountSigning(state);
			expect(document.body.innerText).toContain(state.text);
			expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
			for (const element of document.querySelectorAll('[data-slot="card"],li,button'))
				expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
			expect(document.body.innerText).not.toContain(scope.identifier);
			expect(document.body.innerText).not.toContain(staged.kid);
			expect(document.body.innerText).not.toMatch(/auto[- ]?rotat|interval|cron|alarm/iu);
			expect(
				document.querySelector(
					'input, textarea, select, [contenteditable], [role="switch"], [role="checkbox"]',
				),
			).toBeNull();
			if (state.name === 'propagating') {
				await expect.element(page.getByRole('button', { name: 'Ready in 1m 2s' })).toBeDisabled();
				await expect.element(page.getByRole('button', { name: 'Cancel staged key' })).toBeEnabled();
				expect(document.body.innerText).not.toContain('Revoke');
			}
			if (state.blocked) {
				await expect.element(page.getByRole('button', { name: 'Activate key' })).toBeDisabled();
				await expect
					.element(page.getByRole('button', { name: 'Cancel staged key' }))
					.toBeDisabled();
			}
			if (state.name === 'revoked') {
				expect(document.body.innerText).not.toContain('Revoked');
				await userEvent.click(page.getByText('Past keys (1)'));
				await userEvent.click(page.getByText('Technical details'));
				expect(document.body.innerText).toContain('Revoked Friday');
				expect(document.body.innerText).toContain(oldKey.kid);
				expect(document.body.innerText).toContain(scope.identifier);
				await expect.element(page.getByRole('button', { name: 'Copy Key ID' })).toBeVisible();
			}
			if (state.name === 'empty' || state.name === 'active' || state.name === 'retired') {
				const name =
					state.name === 'empty'
						? 'Create first key'
						: state.name === 'active'
							? 'Rotate key'
							: 'Create new key';
				await userEvent.click(page.getByRole('button', { name }));
				expect(onAction).toHaveBeenCalledExactlyOnceWith({ operation: 'stage' });
			}
		},
	);

	it.each([
		{ label: 'Activate key', operation: 'activate', item: propagated },
		{ label: 'Cancel staged key', operation: 'retire', item: { ...staged, retireReady: true } },
		{
			label: 'Retire previous key',
			operation: 'retire',
			item: { ...previousKey, retireReady: true, graceRemainingLabel: null },
		},
		{ label: 'Revoke active key', operation: 'revoke', item: currentKey },
		{ label: 'Revoke immediately', operation: 'revoke', item: previousKey },
	])(
		'requires arming and dialog consent for $label at ' + String(width) + 'px',
		async ({ label, operation, item }) => {
			await page.viewport(width, height);
			const onAction = mountSigning({ name: 'confirm', keys: [item], text: '' });
			await userEvent.click(page.getByRole('button', { name: label, exact: true }));
			await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
			await userEvent.click(page.getByRole('button', { name: 'Confirm ' + label.toLowerCase() }));
			const dialog = page.getByRole('alertdialog');
			await expect.element(dialog).toHaveTextContent(item.kid);
			if (label === 'Revoke active key')
				await expect
					.element(dialog)
					.toHaveTextContent('at least 10 minutes unless a staged key is already ready');
			if (label === 'Cancel staged key')
				await expect.element(dialog).toHaveTextContent('without issuing a revocation alert');
			expect(onAction).not.toHaveBeenCalled();
			expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
			await userEvent.click(dialog.getByRole('button', { name: label }));
			expect(onAction).toHaveBeenCalledExactlyOnceWith({ operation, kid: item.kid });
		},
	);
}
