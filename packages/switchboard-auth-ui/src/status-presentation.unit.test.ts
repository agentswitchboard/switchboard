import { expect, it } from 'vitest';

import { TOTP_STATUS_PRESENTATION } from './admin/security-panel';
import { WORKSPACE_JOIN_REQUEST_PRESENTATION } from './admin/workspace-join-requests-section';
import {
	APPROVAL_REQUEST_STATUS_PRESENTATION,
	SESSION_ACTION_STATUS_PRESENTATION,
	SESSION_JOIN_STATUS_PRESENTATION,
	SESSION_ACTION_ARMED_STEP_UP_PRESENTATION,
} from './approvals/approval-status-presentation';
import {
	STEP_UP_METHOD_PRESENTATION,
	STEP_UP_NOTICE_PRESENTATION,
} from './ceremony/step-up-confirmation';
import { KEY_GENERATION_STATUS_PRESENTATION } from './key-lifecycle/key-generation-row';
import {
	SIGNING_KEY_STATUS_PRESENTATION,
	SIGNING_KEY_ACTION_PRESENTATION,
} from './key-lifecycle/signing-key-row';
import { SIGNING_KEY_HEADLINE_PRESENTATION } from './key-lifecycle/signing-key-status-card';
import { MACHINE_STATE_PRESENTATION } from './machines/machine-row';

it.each([
	[
		'provider',
		APPROVAL_REQUEST_STATUS_PRESENTATION,
		{
			waiting: 'warning',
			decided: 'positive',
			declined: 'destructive',
			aborted: 'destructive',
			denied: 'destructive',
			timedOut: 'neutral',
			cancelled: 'neutral',
			expired: 'neutral',
		},
	],
	[
		'session',
		SESSION_ACTION_STATUS_PRESENTATION,
		{
			waiting: 'warning',
			approved: 'positive',
			declined: 'destructive',
			withdrawn: 'neutral',
			superseded: 'neutral',
			expired: 'neutral',
		},
	],
	[
		'join',
		SESSION_JOIN_STATUS_PRESENTATION,
		{
			waiting: 'warning',
			approved: 'positive',
			declined: 'destructive',
			decided: 'neutral',
			cancelled: 'neutral',
			expired: 'neutral',
		},
	],
	[
		'signing key',
		SIGNING_KEY_STATUS_PRESENTATION,
		{
			active: 'positive',
			staged: 'warning',
			grace: 'warning',
			retired: 'neutral',
			revoked: 'destructive',
		},
	],
	[
		'generation',
		KEY_GENERATION_STATUS_PRESENTATION,
		{ active: 'positive', draining: 'warning', ready_to_retire: 'warning', retired: 'neutral' },
	],
	['machine', MACHINE_STATE_PRESENTATION, { active: 'positive', revoked: 'destructive' }],
	[
		'authenticator',
		TOTP_STATUS_PRESENTATION,
		{ loading: 'neutral', enrolled: 'positive', unenrolled: 'neutral', unavailable: 'neutral' },
	],
	[
		'workspace',
		WORKSPACE_JOIN_REQUEST_PRESENTATION,
		{
			pending: 'warning',
			approved: 'positive',
			declined: 'destructive',
			withdrawn: 'neutral',
			expired: 'neutral',
			superseded: 'neutral',
		},
	],
] as const)('shows a named icon and correct badge for every %s state', (_name, table, expected) => {
	const actual = Object.fromEntries(
		Object.entries(table).map(([state, entry]) => {
			expect(entry.label.length).toBeGreaterThan(0);
			expect(entry.Icon).toBeDefined();
			return [state, entry.variant];
		}),
	);
	expect(actual).toEqual(expected);
});

it('distinguishes irreversible actions, staging progress and safe setup', () => {
	expect(SIGNING_KEY_STATUS_PRESENTATION.grace.label).toBe('Phasing out');
	expect(SIGNING_KEY_ACTION_PRESENTATION.activate.progressLabel).toBe('Activating…');
	expect(SIGNING_KEY_ACTION_PRESENTATION.retire.reversibility).toContain('cannot be activated');
	expect(SIGNING_KEY_ACTION_PRESENTATION.revoke.reversibility).toContain('permanent');
	const headlines = SIGNING_KEY_HEADLINE_PRESENTATION;
	expect(headlines.first.actionLabel).toBe('Create first key');
	expect(headlines.active.busyLabel).toBe('Preparing rotation…');
	expect(headlines.previous.heading).toContain('phasing out');
	expect(headlines.paused.description('Research')).toContain('Research');
});
it('distinguishes fresh confirmation from passkey verification and every method and notice', () => {
	expect(Object.keys(SESSION_ACTION_ARMED_STEP_UP_PRESENTATION).toSorted()).toEqual([
		'armed-confirm',
		'armed-passkey',
	]);
	expect(STEP_UP_METHOD_PRESENTATION.passkey.label).toBe('Confirm with passkey');
	expect(STEP_UP_METHOD_PRESENTATION.app.linkLabel).toBe('6-digit code');
	expect(STEP_UP_METHOD_PRESENTATION.recovery.label).toBe('Use recovery code');
	expect(STEP_UP_NOTICE_PRESENTATION.warning.iconClass).toContain('text-warning');
	expect(STEP_UP_NOTICE_PRESENTATION.destructive.iconClass).toContain('text-destructive');
});
