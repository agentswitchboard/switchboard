import type { TaskStreamFrame } from '@agent-collaboration/switchboard-genui/card-declarations';
import { z } from 'zod';

import {
	ComposerDestinationSchema,
	DetailDrawerSizeSchema,
	SwitchboardReadOnlySectionSchema,
	type ComposerDestination,
	type DetailDrawerSize,
	type SwitchboardReadOnlySection,
} from '../switchboard-view-schemas';
import {
	SwitchboardCardKindIdSchema,
	type SwitchboardCardKindId,
} from './switchboard-card-declarations';

z.config({ jitless: true });

export type SwitchboardTaskStreamFrame = TaskStreamFrame<
	SwitchboardCardKindId,
	ComposerDestination,
	SwitchboardReadOnlySection,
	DetailDrawerSize
>;

export const TaskStreamViewActionSchema = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('go-to-page'), page: ComposerDestinationSchema }),
	z.strictObject({
		kind: z.literal('set-filter'),
		filterId: z.string().min(1).max(40),
		value: z.string().max(120),
	}),
	z.strictObject({
		kind: z.literal('select-item'),
		itemKind: z.string().min(1).max(40),
		itemId: z.string().min(1).max(200),
	}),
	z.strictObject({
		kind: z.literal('open-detail'),
		itemKind: z.string().min(1).max(40),
		itemId: z.string().min(1).max(200),
	}),
]);

/**
 * One answer frame of an agent task (program-design `#shapes-wire`). A closed union with no commit
 * variant: a frame of any other type, such as `{ "type": "commit" }`, fails to parse and the answer
 * is refused as malformed (R9, V5).
 */
export const SwitchboardTaskStreamFrameSchema: z.ZodType<SwitchboardTaskStreamFrame> =
	z.discriminatedUnion('type', [
		z.strictObject({
			type: z.literal('root'),
			mode: z.enum(['show', 'clarify', 'propose', 'detail-drawer']),
			drawerSize: DetailDrawerSizeSchema.nullable(),
		}),
		z.strictObject({ type: z.literal('reply'), textDelta: z.string().max(4000) }),
		z.strictObject({
			type: z.literal('fill'),
			fieldId: z.string().min(1).max(60),
			value: z.string().max(2000),
		}),
		z.strictObject({ type: z.literal('section'), section: SwitchboardReadOnlySectionSchema }),
		z.strictObject({
			type: z.literal('propose-card'),
			cardKind: SwitchboardCardKindIdSchema,
			targetRef: z.string().max(200).nullable(),
			preparedActionId: z.string().max(60).nullable(),
		}),
		z.strictObject({ type: z.literal('view-action'), action: TaskStreamViewActionSchema }),
		z.strictObject({ type: z.literal('done') }),
	]);
