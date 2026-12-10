import {
	AgentCardDraftView,
	createWorkspaceDeclaration,
	type AgentCardDraftPhase,
	type DraftFieldMap,
} from '@agent-collaboration/switchboard-auth-ui';
import { createElement, useState, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import {
	scriptedBoardCentral,
	type SentBoardFrame,
} from '#sign-in-core/pages/islands/board-central-test-harness';
import {
	createOrganizationAdminLink,
	type PersonLinkCallPorts,
	type SecondFactorCode,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import {
	runDeclaredCardCommit,
	type CardCommitAttempt,
	type CardValues,
} from './card-commit-ports';
import { useCardCommitStepUp } from './card-commit-step-up';
import { createWorkspaceCommitPort } from './create-workspace-commit-port';

const organizationId = organizationIdSchema.parse('019a3dce-6000-7000-8000-0000000000a1');
const values: CardValues = { name: 'Research', description: 'Lab notebooks' };
const agentFilled: DraftFieldMap = {
	name: { value: 'Research', filledBy: 'agent' },
	description: { value: 'Lab notebooks', filledBy: 'agent' },
};

const mountedRoots: Root[] = [];

function mountInBrowser(element: ReactElement): void {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	flushSync(() => {
		root.render(element);
	});
}

afterEach(() => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
});

/**
 * A New workspace card on a page that is not Workspaces, wired as the agent surface host will
 * wire it: the card's own Create button runs the declared commit through the create-workspace
 * port over the person's link, and step-up shows the real confirmation dialog.
 */
function CreateWorkspaceCardHost(props: {
	readonly ports: PersonLinkCallPorts;
	readonly verify: (factor: SecondFactorCode) => Promise<boolean>;
	readonly saved: CardCommitAttempt[];
}): ReactElement {
	const { confirmSecondFactor, stepUpDialog } = useCardCommitStepUp({ verify: props.verify });
	const [link] = useState(() =>
		createOrganizationAdminLink({ organizationId, ports: props.ports }),
	);
	const [phase, setPhase] = useState<AgentCardDraftPhase>('ready');
	const [outcome, setOutcome] = useState('');
	return createElement(
		'div',
		null,
		createElement(AgentCardDraftView, {
			declaration: createWorkspaceDeclaration,
			fields: agentFilled,
			phase,
			readOnly: false,
			preparedActionId: null,
			committingActionId: phase === 'committing' ? 'create' : null,
			lastCommitError: null,
			destructiveTargetId: null,
			onFieldChange: (): void => {},
			onActionPress: (actionId): void => {
				setPhase('committing');
				void runDeclaredCardCommit({
					declaration: createWorkspaceDeclaration,
					actionId,
					values,
					reusableAttempt: null,
					nextAttemptId: props.ports.nextId,
					saveCommitAttempt: async (attempt): Promise<void> => {
						props.saved.push(attempt);
					},
					port: createWorkspaceCommitPort({
						link,
						confirmSecondFactor,
						currentValues: () => values,
					}),
				}).then((result): void => {
					setOutcome(result.kind === 'ran' ? result.outcome.kind : result.refusal.kind);
					setPhase('ready');
				});
			},
			onCheckAgain: (): void => {},
			onCancel: (): void => {},
		}),
		createElement('output', { id: 'commit-outcome' }, outcome),
		stepUpDialog,
	);
}

function creates(sent: readonly SentBoardFrame[]): readonly SentBoardFrame[] {
	return sent.filter((frame) => frame.request.call === 'createOrganizationWorkspace');
}

function commitOutcome(): string {
	return document.getElementById('commit-outcome')?.textContent ?? '';
}

it('pressing Create asks for step-up in the real dialog and creates the workspace only after the person confirms', async () => {
	// Arrange: central first asks for a recent second factor, then creates.
	const central = scriptedBoardCentral({
		organizationId,
		script: (frame) =>
			creates(central.sent).length === 1
				? { result: 'refused', reason: { kind: 'secondFactorRequired', withinSeconds: 300 } }
				: {
						result: 'created',
						workspace: {
							workspaceId: frame.request.envelope.body['operationId'],
							name: 'Research',
							description: 'Lab notebooks',
							state: 'active',
						},
					},
	});
	const verify = vi.fn(async (): Promise<boolean> => true);
	const saved: CardCommitAttempt[] = [];
	mountInBrowser(createElement(CreateWorkspaceCardHost, { ports: central.ports, verify, saved }));

	// Act: the person presses Create.
	await userEvent.click(page.getByRole('button', { name: 'Create workspace' }));

	// Assert: step-up is asked for; nothing is created and nothing is reported yet.
	const dialog = page.getByRole('alertdialog');
	await expect.element(dialog).toBeVisible();
	await expect
		.element(dialog.getByText('Confirm it’s you before Switchboard makes this change.'))
		.toBeVisible();
	expect(creates(central.sent)).toHaveLength(1);
	expect(verify).not.toHaveBeenCalled();
	expect(commitOutcome()).toBe('');
	// The modal hides the page behind it from the accessibility tree, so read the card's own
	// Create button from the DOM: it stays disabled while the step-up waits.
	const createButton = document.querySelector('button[data-sb-action-id="create"]');
	if (!(createButton instanceof HTMLButtonElement)) throw new Error('Missing the Create button');
	expect(createButton.disabled).toBe(true);

	// Act: the person enters their app code.
	await userEvent.fill(dialog.getByLabelText('App code'), '123456');

	// Assert: confirmed, the same create is sent once more with the saved attempt id, and created.
	await expect.poll(commitOutcome).toBe('committed');
	expect(verify).toHaveBeenCalledWith({ factor: 'app', code: '123456' });
	const [attempt] = saved;
	expect(attempt?.actionId).toBe('create');
	expect(creates(central.sent).map((frame) => frame.request.envelope.body['operationId'])).toEqual([
		attempt?.attemptId,
		attempt?.attemptId,
	]);
	await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
});

it('cancelling step-up creates nothing and leaves the create unconfirmed, safe to repeat with the same id', async () => {
	// Arrange
	const central = scriptedBoardCentral({
		organizationId,
		script: () => ({
			result: 'refused',
			reason: { kind: 'secondFactorRequired', withinSeconds: 300 },
		}),
	});
	const verify = vi.fn(async (): Promise<boolean> => true);
	const saved: CardCommitAttempt[] = [];
	mountInBrowser(createElement(CreateWorkspaceCardHost, { ports: central.ports, verify, saved }));

	// Act
	await userEvent.click(page.getByRole('button', { name: 'Create workspace' }));
	await userEvent.click(page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }));

	// Assert
	await expect.poll(commitOutcome).toBe('unconfirmed');
	expect(verify).not.toHaveBeenCalled();
	expect(creates(central.sent)).toHaveLength(1);
});
