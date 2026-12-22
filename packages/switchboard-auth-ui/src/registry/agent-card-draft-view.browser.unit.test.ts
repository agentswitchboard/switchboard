import {
	applyAgentFills,
	editDraftFieldByPerson,
	type AgentFieldFill,
	type DraftFieldMap,
} from '@agent-collaboration/switchboard-genui/card-declarations';
import { createElement, useState, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { approvalDecisionDeclaration } from '../catalog/card-declarations/approval-decision-declaration';
import { createWorkspaceDeclaration } from '../catalog/card-declarations/create-workspace-declaration';
import { removePasskeyDeclaration } from '../catalog/card-declarations/remove-passkey-declaration';
import { AgentCardDraftView, type AgentCardDraftViewProps } from './agent-card-draft-view';

const mountedRoots: Root[] = [];

/** Mounts outside React's act() environment so real browser events drive every update. */
function mountInBrowser(element: ReactElement): HTMLElement {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	flushSync(() => {
		root.render(element);
	});
	return container;
}

afterEach(() => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
});

function requireElement(element: Element | null, description: string): HTMLElement {
	if (!(element instanceof HTMLElement)) throw new Error(`Expected ${description} to be rendered`);
	return element;
}

/** The filled-by-agent icons beside one field's label. */
function iconsOnField(container: HTMLElement, fieldId: string): readonly Element[] {
	const field = requireElement(
		container.querySelector(`[data-sb-card-field="${fieldId}"]`),
		`the ${fieldId} field`,
	);
	return [...field.querySelectorAll('[role="img"][aria-label="Filled by agent"]')];
}

function viewProps(overrides: Partial<AgentCardDraftViewProps>): AgentCardDraftViewProps {
	return {
		declaration: createWorkspaceDeclaration,
		fields: {},
		phase: 'ready',
		readOnly: false,
		preparedActionId: null,
		committingActionId: null,
		lastCommitError: null,
		destructiveTargetId: null,
		onFieldChange: vi.fn(),
		onActionPress: vi.fn(),
		onCheckAgain: vi.fn(),
		onCancel: vi.fn(),
		...overrides,
	};
}

const agentFilledWorkspace: DraftFieldMap = {
	name: { value: 'Research', filledBy: 'agent' },
	description: { value: 'Lab notebooks', filledBy: 'agent' },
};

/**
 * A New workspace draft wired as the store will wire it: the person's edits go through
 * `editDraftFieldByPerson`, and the "agent refill" button applies fills through `applyAgentFills`.
 */
function StatefulWorkspaceDraft(props: {
	readonly refill: readonly AgentFieldFill[];
}): ReactElement {
	const [fields, setFields] = useState<DraftFieldMap>(agentFilledWorkspace);
	return createElement(
		'div',
		null,
		createElement(
			AgentCardDraftView,
			viewProps({
				fields,
				onFieldChange: (fieldId, value): void => {
					setFields((current) => editDraftFieldByPerson(current, fieldId, value));
				},
			}),
		),
		createElement(
			'button',
			{
				type: 'button',
				onClick: (): void => {
					setFields(
						(current) =>
							applyAgentFills(
								createWorkspaceDeclaration,
								{ cardKind: 'createWorkspace', fields: current },
								props.refill,
							).nextFields,
					);
				},
			},
			'Agent refill',
		),
	);
}

describe('V6 · filled-by-agent icon (R11, D8, D18)', () => {
	it('marks each agent-filled field with an icon named "Filled by agent" and no visible text or chip', async () => {
		// Arrange + Act
		const container = mountInBrowser(
			createElement(AgentCardDraftView, viewProps({ fields: agentFilledWorkspace })),
		);

		// Assert
		await expect.element(page.getByRole('img', { name: 'Filled by agent' }).first()).toBeVisible();
		expect(iconsOnField(container, 'name')).toHaveLength(1);
		expect(iconsOnField(container, 'description')).toHaveLength(1);
		for (const icon of container.querySelectorAll('[aria-label="Filled by agent"]')) {
			expect(icon.textContent).toBe('');
			const box = icon.getBoundingClientRect();
			// An icon, not a chip: no wider or taller than a small glyph.
			expect(box.width).toBeLessThanOrEqual(16);
			expect(box.height).toBeLessThanOrEqual(16);
		}
		expect(container.textContent).not.toContain('Filled by agent');
		expect(container.textContent).not.toMatch(/agent/iu);
	});

	it('clears the icon on the field the person edits, keeps it on the others, and an agent refill brings it back', async () => {
		// Arrange
		const container = mountInBrowser(
			createElement(StatefulWorkspaceDraft, {
				refill: [{ fieldId: 'name', value: 'Research lab' }],
			}),
		);

		// Act: the person edits Name.
		await userEvent.fill(page.getByLabelText('Workspace name'), 'Ops');

		// Assert
		await expect.element(page.getByLabelText('Workspace name')).toHaveValue('Ops');
		expect(iconsOnField(container, 'name')).toHaveLength(0);
		expect(iconsOnField(container, 'description')).toHaveLength(1);

		// Act: the agent fills Name again.
		await userEvent.click(page.getByRole('button', { name: 'Agent refill' }));

		// Assert
		await expect.element(page.getByLabelText('Workspace name')).toHaveValue('Research lab');
		expect(iconsOnField(container, 'name')).toHaveLength(1);
		expect(iconsOnField(container, 'description')).toHaveLength(1);
	});
});

describe('only the person commits, through the card’s own buttons (R9)', () => {
	it('opens the trusted confirmation dialog for Remove passkey and runs nothing until the person confirms', async () => {
		// Arrange
		const onActionPress = vi.fn();
		mountInBrowser(
			createElement(
				AgentCardDraftView,
				viewProps({
					declaration: removePasskeyDeclaration,

					fields: { passkeyId: { value: 'pk-1', filledBy: 'agent' } },
					destructiveTargetId: 'pk-1',
					trustedDestructiveTargets: [{ id: 'pk-1', displayName: 'Work laptop passkey' }],
					onActionPress,
				}),
			),
		);

		// Act: press, then back out.
		const trigger = page.getByRole('button', { name: 'Remove passkey', exact: true }).element();
		if (!(trigger instanceof HTMLButtonElement)) throw new Error('Missing removal button');
		trigger.focus();
		flushSync(() => trigger.click());
		flushSync(() => trigger.click());
		expect(trigger.dataset.sbConfirmPhase).toBe('arming');
		expect(trigger.textContent).toBe('Confirm remove passkey');
		expect(trigger.hasAttribute('aria-busy')).toBe(false);
		await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
		await expect.poll(() => trigger.dataset.sbConfirmPhase).toBe('armed');
		expect(onActionPress).not.toHaveBeenCalled();
		await userEvent.keyboard('{Enter}');
		const dialog = page.getByRole('alertdialog');
		await expect.element(dialog).toBeVisible();
		await expect.element(dialog.getByText('Work laptop passkey')).toBeVisible();
		await expect.element(dialog).toHaveTextContent('This passkey stops working for sign-in.');
		await expect.element(dialog).toHaveTextContent('Register a new passkey in Security');
		await expect.element(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus();
		await userEvent.keyboard('{Enter}');

		// Assert
		await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
		expect(onActionPress).not.toHaveBeenCalled();

		// Act: press, then confirm in the dialog.
		await userEvent.click(page.getByRole('button', { name: 'Remove passkey' }));
		await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
		expect(onActionPress).not.toHaveBeenCalled();
		await expect
			.element(page.getByRole('button', { name: 'Confirm remove passkey' }))
			.toHaveAttribute('data-sb-confirm-phase', 'armed');
		await userEvent.click(page.getByRole('button', { name: 'Confirm remove passkey' }));
		await userEvent.click(
			page.getByRole('alertdialog').getByRole('button', { name: 'Remove passkey' }),
		);

		// Assert
		expect(onActionPress).toHaveBeenCalledTimes(1);
		expect(onActionPress).toHaveBeenCalledWith('remove');
	});

	it('blocks confirmation when the destructive target is not in the trusted records', async () => {
		// Arrange
		const onActionPress = vi.fn();
		mountInBrowser(
			createElement(
				AgentCardDraftView,
				viewProps({
					declaration: removePasskeyDeclaration,
					armDelayMs: 0,
					fields: { passkeyId: { value: 'pk-spoofed', filledBy: 'agent' } },
					destructiveTargetId: 'pk-spoofed',
					trustedDestructiveTargets: [{ id: 'pk-1', displayName: 'Work laptop passkey' }],
					onActionPress,
				}),
			),
		);

		// Act
		await userEvent.click(page.getByRole('button', { name: 'Remove passkey' }));
		await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
		expect(onActionPress).not.toHaveBeenCalled();
		await userEvent.click(page.getByRole('button', { name: 'Confirm remove passkey' }));

		// Assert
		const dialog = page.getByRole('alertdialog');
		await expect.element(dialog.getByText('Unverified target blocked')).toBeVisible();
		await expect.element(dialog.getByRole('button', { name: 'Remove passkey' })).toBeDisabled();
		expect(onActionPress).not.toHaveBeenCalled();
	});

	it('highlights the prepared Approve without pressing it; only the person’s press reports it', async () => {
		// Arrange
		const onActionPress = vi.fn();
		mountInBrowser(
			createElement(
				AgentCardDraftView,
				viewProps({
					declaration: approvalDecisionDeclaration,
					fields: { requestId: { value: 'req-7', filledBy: 'agent' } },
					preparedActionId: 'approve',
					onActionPress,
				}),
			),
		);
		const approve = page.getByRole('button', { name: 'Approve' });
		const decline = page.getByRole('button', { name: 'Decline' });

		// Assert: prepared, not pressed.
		await expect.element(approve).toHaveAttribute('data-sb-prepared-action', 'true');
		await expect.element(decline).toHaveAttribute('data-sb-prepared-action', 'false');
		expect(onActionPress).not.toHaveBeenCalled();

		// Act
		await userEvent.click(approve);

		// Assert
		expect(onActionPress).toHaveBeenCalledTimes(1);
		expect(onActionPress).toHaveBeenCalledWith('approve');
	});

	it('keeps the draft values beside the commit error so the person can retry or cancel', async () => {
		// Arrange + Act
		const onCancel = vi.fn();
		mountInBrowser(
			createElement(
				AgentCardDraftView,
				viewProps({
					fields: agentFilledWorkspace,
					lastCommitError: 'A workspace with that name already exists.',
					onCancel,
				}),
			),
		);

		// Assert
		await expect
			.element(page.getByText('A workspace with that name already exists.'))
			.toBeVisible();
		await expect.element(page.getByLabelText('Workspace name')).toHaveValue('Research');
		await expect.element(page.getByRole('button', { name: 'Create workspace' })).toBeEnabled();
		await userEvent.click(page.getByRole('button', { name: 'Cancel' }));
		expect(onCancel).toHaveBeenCalledTimes(1);
	});

	it('makes every field read-only and every action unpressable while the answer streams (D31)', async () => {
		// Arrange + Act
		mountInBrowser(
			createElement(
				AgentCardDraftView,
				viewProps({ fields: agentFilledWorkspace, readOnly: true }),
			),
		);

		// Assert
		await expect.element(page.getByLabelText('Workspace name')).toHaveAttribute('readonly');
		await expect.element(page.getByLabelText('Description')).toHaveAttribute('readonly');
		await expect.element(page.getByRole('button', { name: 'Create workspace' })).toBeDisabled();
	});
});

describe('unknown and unavailable commits (R19, R6)', () => {
	it('offers Check again and keeps Create disabled while the outcome is unconfirmed', async () => {
		// Arrange
		const onCheckAgain = vi.fn();
		const onActionPress = vi.fn();
		mountInBrowser(
			createElement(
				AgentCardDraftView,
				viewProps({
					fields: agentFilledWorkspace,
					phase: 'unconfirmed',

					onCheckAgain,
					onActionPress,
				}),
			),
		);

		// Assert
		await expect
			.element(page.getByText('We couldn’t confirm whether the workspace was created.'))
			.toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Create workspace' })).toBeDisabled();
		await expect.element(page.getByLabelText('Workspace name')).toHaveAttribute('readonly');

		// Act
		await userEvent.click(page.getByRole('button', { name: 'Check again' }));

		// Assert
		expect(onCheckAgain).toHaveBeenCalledTimes(1);
		expect(onActionPress).not.toHaveBeenCalled();
	});

	it('shows No longer available with Cancel and keeps Create disabled', async () => {
		// Arrange
		const onCancel = vi.fn();
		mountInBrowser(
			createElement(
				AgentCardDraftView,
				viewProps({ fields: agentFilledWorkspace, phase: 'no-longer-available', onCancel }),
			),
		);

		// Assert
		await expect.element(page.getByText('No longer available', { exact: true })).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Create workspace' })).toBeDisabled();

		// Act
		await userEvent.click(page.getByRole('button', { name: 'Cancel' }));

		// Assert
		expect(onCancel).toHaveBeenCalledTimes(1);
	});

	it('shows a spinner on the committing action and disables it and Cancel', async () => {
		// Arrange + Act
		mountInBrowser(
			createElement(
				AgentCardDraftView,
				viewProps({
					fields: agentFilledWorkspace,
					phase: 'committing',
					committingActionId: 'create',
				}),
			),
		);

		// Assert
		const create = page.getByRole('button', { name: /Create workspace/u });
		await expect.element(create).toBeDisabled();
		await expect.element(create.getByRole('status', { name: 'Loading' })).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Cancel' })).toBeDisabled();
	});
});
