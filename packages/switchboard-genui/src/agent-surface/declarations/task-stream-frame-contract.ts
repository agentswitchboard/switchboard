/**
 * The closed set of answer frames an agent task streams (program-design `#shapes-wire`), generic
 * over the host's card kinds, pages, read-only sections and drawer sizes, which the host's catalog
 * owns. Its Zod schema lives beside those schemas in the host catalog
 * (`SwitchboardTaskStreamFrameSchema`), typed against this union.
 *
 * There is no commit frame: nothing the agent sends can commit (R9). A frame of any other type is
 * malformed and refuses the answer.
 */
export const TASK_STREAM_FRAME_TYPES = [
	'root',
	'reply',
	'fill',
	'section',
	'propose-card',
	'view-action',
	'done',
] as const;

export type TaskStreamFrameType = (typeof TASK_STREAM_FRAME_TYPES)[number];

export type TaskStreamRootMode = 'show' | 'clarify' | 'propose' | 'detail-drawer';

/** A change to what the page shows; it never stores anything. */
export type TaskStreamViewAction<Page extends string> =
	| { readonly kind: 'go-to-page'; readonly page: Page }
	| { readonly kind: 'set-filter'; readonly filterId: string; readonly value: string }
	| { readonly kind: 'select-item'; readonly itemKind: string; readonly itemId: string }
	| { readonly kind: 'open-detail'; readonly itemKind: string; readonly itemId: string };

export type TaskStreamFrame<
	CardKind extends string,
	Page extends string,
	Section,
	DrawerSize extends string,
> =
	| {
			readonly type: 'root';
			readonly mode: TaskStreamRootMode;
			readonly drawerSize: DrawerSize | null;
	  }
	| { readonly type: 'reply'; readonly textDelta: string }
	| { readonly type: 'fill'; readonly fieldId: string; readonly value: string }
	| { readonly type: 'section'; readonly section: Section }
	| {
			readonly type: 'propose-card';
			readonly cardKind: CardKind;
			readonly targetRef: string | null;
			/** Highlight only; checked against the declaration's actions when the answer is done. */
			readonly preparedActionId: string | null;
	  }
	| { readonly type: 'view-action'; readonly action: TaskStreamViewAction<Page> }
	| { readonly type: 'done' };
