import {
	clearAgentSurfaceForPerson as clearAgentSurfaceInMemoryAndStorage,
	type AgentSurfaceEnumerableStorage,
	type AgentTaskMemory,
} from '@agent-collaboration/switchboard-genui';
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
	clearAgentSurfaceInMemoryAndStorage({
		memory: props.taskMemory,
		storage: props.storage,
		personId: props.personId,
		...(props.knownOrganizationIds === undefined
			? {}
			: { knownOrganizationIds: props.knownOrganizationIds }),
	});
	if (props.storage !== null && props.clearComposeDrafts !== false) {
		clearComposeDraftKeysForPerson(props.storage, props.personId, props.knownOrganizationIds);
		clearComposeRecipientKeysForPerson(props.storage, props.personId, props.knownOrganizationIds);
	}
}
