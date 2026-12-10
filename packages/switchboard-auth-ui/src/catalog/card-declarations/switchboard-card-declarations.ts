import {
	createCardDeclarationRegistry,
	type CardDeclaration,
	type CardDeclarationRegistry,
} from '@agent-collaboration/switchboard-genui/card-declarations';
import { z } from 'zod';

import { approvalDecisionDeclaration } from './approval-decision-declaration';
import { createWorkspaceDeclaration } from './create-workspace-declaration';
import { removePasskeyDeclaration } from './remove-passkey-declaration';

z.config({ jitless: true });

/** Every Switchboard card the agent may fill, each declared once (E5, D21). */
export const SWITCHBOARD_CARD_DECLARATIONS: readonly CardDeclaration[] = [
	createWorkspaceDeclaration,
	removePasskeyDeclaration,
	approvalDecisionDeclaration,
];

/** The card kind ids, taken from the declarations themselves so the two never drift. */
export const SwitchboardCardKindIdSchema = z.enum([
	createWorkspaceDeclaration.cardKind,
	removePasskeyDeclaration.cardKind,
	approvalDecisionDeclaration.cardKind,
]);
export type SwitchboardCardKindId = z.infer<typeof SwitchboardCardKindIdSchema>;

export const switchboardCardDeclarationRegistry: CardDeclarationRegistry =
	createCardDeclarationRegistry(SWITCHBOARD_CARD_DECLARATIONS);
