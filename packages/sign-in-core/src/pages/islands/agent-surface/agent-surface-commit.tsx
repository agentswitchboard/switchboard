/** @jsxImportSource react */
import {
	switchboardCardDeclarationRegistry,
	type KnownPasskeySummary,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import {
	beginTaskCommit,
	settleTaskCommitOutcome,
	type AgentTask,
	type AgentTaskStore,
	type TaskWriteOutcome,
} from '@agent-collaboration/switchboard-genui';
import * as React from 'react';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import { verifySecondFactor } from '#sign-in-core/pages/islands/browser-second-factor';
import type { PasskeyManagementPorts } from '#sign-in-core/pages/islands/live-security-view';
import {
	createOrganizationAdminLink,
	type OrganizationAdminLink,
	type PersonLinkCallPorts,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import { confirmBrowserPasskey } from '#sign-in-core/pages/islands/passkey-step-up';

import {
	createWorkspaceCommitPort,
	createRemovePasskeyCommitPort,
	runDeclaredCardCommit,
	settleUnconfirmedCardCommit,
	useCardCommitStepUp,
	type CardCommitPort,
	type CardValues,
	type CommitOutcome,
} from './commits/index';

export interface AgentCommitPorts {
	readonly personLink?: PersonLinkCallPorts;
	readonly passkeyPorts?: Pick<PasskeyManagementPorts, 'list' | 'remove'>;
	readonly onCommitCreateWorkspace?: (values: {
		readonly name: string;
		readonly description: string;
	}) => void | Promise<void>;
	readonly knownPasskeys?: readonly KnownPasskeySummary[];
}

export function useAgentCommit(options: {
	readonly ports: AgentCommitPorts;
	readonly navigation: SignedInNavigationState;
	readonly taskRef: React.RefObject<AgentTask | null>;
	readonly store: AgentTaskStore;
	readonly createId: () => string;
	readonly applyWrite: (outcome: TaskWriteOutcome) => void;
	readonly notice: (text: string) => void;
	readonly finish: () => void;
	readonly navigate: (href: string) => void;
}): {
	readonly press: (actionId: string) => void;
	readonly checkAgain: () => void;
	readonly dialog: React.ReactElement | null;
} {
	const { ports, navigation, taskRef, store, notice, applyWrite } = options;
	const stepUp = useCardCommitStepUp({
		verify: verifySecondFactor,
		...(navigation.hasEnrolledPasskey === false ? {} : { confirmPasskey: confirmBrowserPasskey }),
	});
	const link = React.useRef<OrganizationAdminLink | null>(null);
	const pending = React.useRef<string | null>(null);
	React.useLayoutEffect(
		() => () => {
			pending.current = null;
			link.current?.close();
			link.current = null;
		},
		[],
	);

	function finish(attemptId: string, outcome: CommitOutcome): void {
		if (pending.current !== attemptId) return;
		pending.current = null;
		const current = taskRef.current;
		if (!current || current.draft?.commitAttempt?.attemptId !== attemptId) return;
		const settlement = settleTaskCommitOutcome(current, outcome);
		if (settlement.kind === 'end') {
			options.finish();
		} else if (settlement.kind === 'save') {
			const saved = store.saveTask(settlement.task);
			applyWrite(saved);
			if (saved.kind === 'written' && outcome.kind === 'needs-page' && outcome.page === 'security')
				options.navigate('/me');
		}
	}

	async function run(actionId: string | null): Promise<void> {
		const task = taskRef.current;
		if (!task || !task.draft || pending.current !== null) return;
		const draft = task.draft;
		const checking = actionId === null;
		if (task.state.kind !== (checking ? 'unconfirmed' : 'ready')) return;
		const declaration = switchboardCardDeclarationRegistry.get(draft.cardKind);
		if (!declaration) return;
		const values = Object.fromEntries(
			Object.entries(draft.fields).map(([id, field]) => [id, field.value]),
		);
		const currentValues = (): CardValues => values;
		let port: CardCommitPort;
		if (draft.cardKind === 'createWorkspace' && navigation.showOrganizationAdmin) {
			if (!ports.personLink) {
				if (!checking && ports.onCommitCreateWorkspace) {
					await ports.onCommitCreateWorkspace({
						name: values['name'] ?? '',
						description: values['description'] ?? '',
					});
					notice('Review the workspace on the Workspaces page to finish creating it.');
				} else notice('Workspace creation is unavailable.');
				return;
			}
			link.current ??= createOrganizationAdminLink({
				organizationId: navigation.activeOrganization.organizationId,
				ports: ports.personLink,
			});
			port = createWorkspaceCommitPort({
				link: link.current,
				confirmSecondFactor: stepUp.confirmSecondFactor,
				currentValues,
			});
		} else if (draft.cardKind === 'removePasskey') {
			if (navigation.page !== '/me') {
				options.navigate('/me');
				return;
			}
			if (
				!ports.passkeyPorts ||
				(!checking && !ports.knownPasskeys?.some((item) => item.id === values['passkeyId']))
			) {
				notice('This passkey is no longer available.');
				return;
			}
			port = createRemovePasskeyCommitPort({
				currentPath: navigation.page,
				passkeyPorts: ports.passkeyPorts,
				currentValues,
			});
		} else {
			notice('Use the original page to review this request.');
			return;
		}

		if (actionId === null) {
			const attempt = draft.commitAttempt;
			if (!attempt) return;
			pending.current = attempt.attemptId;
			finish(attempt.attemptId, await settleUnconfirmedCardCommit({ attempt, port }));
			return;
		}
		const result = await runDeclaredCardCommit({
			declaration,
			actionId,
			values,
			port,
			nextAttemptId: options.createId,
			reusableAttempt: draft.commitAttempt,
			saveCommitAttempt: async (attempt) => {
				const next = beginTaskCommit(task, attempt);
				if (!next) throw new Error('Task is not ready.');
				const saved = store.saveTask(next);
				applyWrite(saved);
				if (saved.kind !== 'written') throw new Error('Could not save commit attempt.');
				pending.current = attempt.attemptId;
			},
		});
		if (result.kind === 'ran') finish(result.attempt.attemptId, result.outcome);
		else
			notice(
				result.refusal.kind === 'invalid-value'
					? `Check ${result.refusal.label} and try again.`
					: 'Could not start this change.',
			);
	}
	function checkAgain(): void {
		void run(null);
	}
	return {
		press: (actionId) => {
			void run(actionId).catch(() => notice('The change could not be confirmed.'));
		},
		checkAgain,
		dialog: stepUp.stepUpDialog,
	};
}
