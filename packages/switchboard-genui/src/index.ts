import { z } from 'zod';

z.config({ jitless: true });

export { createSpecStreamCompiler, type Spec } from '@json-render/core';
export {
	buildLocalComposedSpec,
	matchPromptToLocalIntent,
	RequestBar,
	type LocalComposerIntent,
	type RequestBarProps,
	type RequestBarQuickChip,
	type SpecValidationResult,
} from './composer/index';
export {
	transitionProposalState,
	type EditableProposal,
	type ProposalEvent,
	type ProposalState,
} from './proposal-state';
