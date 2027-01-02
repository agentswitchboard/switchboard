import type { AgentTaskMemory } from '@agent-collaboration/switchboard-genui';
import {
	clearAgentSurfaceKeysForPerson,
	type AgentSurfaceEnumerableStorage,
} from '@agent-collaboration/switchboard-genui/agent-surface-placement';
import { clearComposeDraftKeysForPerson } from '@agent-collaboration/switchboard-ui/compose-draft';

import { clearComposeRecipientKeysForPerson } from '#sign-in-core/pages/islands/compose-recipient-store';

/**
 * Sign-out (R7): forgets every agent task, exchange, draft and ended marker the person has in the
 * page's task memory, and removes every placement they left in browser storage, in every
 * organization. Called before the person leaves the page.
 */
export function clearAgentSurfaceForPerson(props: {
	readonly storage: AgentSurfaceEnumerableStorage | null;
	readonly taskMemory: AgentTaskMemory | null;
	readonly personId: string;
	readonly clearComposeDrafts?: boolean;
	readonly knownOrganizationIds?: readonly string[];
}): void {
	try {
		props.taskMemory?.clearPerson(props.personId);
	} catch {
		// A failed task-memory reset must not leave browser drafts behind.
	}
	if (props.storage === null) return;
	clearAgentSurfaceKeysForPerson(props.storage, props.personId, props.knownOrganizationIds ?? []);
	if (props.clearComposeDrafts !== false) {
		clearComposeDraftKeysForPerson(props.storage, props.personId, props.knownOrganizationIds);
		clearComposeRecipientKeysForPerson(props.storage, props.personId, props.knownOrganizationIds);
	}
}
