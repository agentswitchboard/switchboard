import { z } from 'zod';

z.config({ jitless: true });

/**
 * How a Workbench splits its width between the list (left) and inspector (right) panes, in whole
 * percentages of the track space; the reader (middle) takes the rest. Kept per organization in
 * browser storage so a person's chosen split survives reloads.
 */

export const WORKBENCH_LIST_MIN_PCT = 18;
export const WORKBENCH_LIST_MAX_PCT = 36;
/** Default list and inspector shares: the prototype's 290px / 300px look at 1440px. */
export const WORKBENCH_LIST_DEFAULT_PCT = 20;
export const WORKBENCH_INSPECTOR_MIN_PCT = 20;
export const WORKBENCH_INSPECTOR_MAX_PCT = 34;
export const WORKBENCH_INSPECTOR_DEFAULT_PCT = 21;
/** The reader always keeps at least this share: list + inspector never exceed 100 minus it. */
export const WORKBENCH_READER_MIN_PCT = 40;

const WORKBENCH_SIDE_PANES_MAX_PCT = 100 - WORKBENCH_READER_MIN_PCT;

export const workbenchPaneSplitSchema = z.strictObject({
	listPct: z.number().int().min(WORKBENCH_LIST_MIN_PCT).max(WORKBENCH_LIST_MAX_PCT),
	inspectorPct: z.number().int().min(WORKBENCH_INSPECTOR_MIN_PCT).max(WORKBENCH_INSPECTOR_MAX_PCT),
});

export type WorkbenchPaneSplit = z.infer<typeof workbenchPaneSplitSchema>;

/** The side pane a person is resizing; the other pane gives way first when both cannot fit. */
export type WorkbenchResizablePane = 'list' | 'inspector';

export const defaultWorkbenchPaneSplit: WorkbenchPaneSplit = {
	listPct: WORKBENCH_LIST_DEFAULT_PCT,
	inspectorPct: WORKBENCH_INSPECTOR_DEFAULT_PCT,
};

function clampWholePercent(value: number, min: number, max: number): number {
	if (!Number.isFinite(value)) return min;
	return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Any proposed split as an allowed one: whole percentages, each pane inside its range, and
 * list + inspector <= 60 so the reader keeps >= 40%. When both side panes cannot fit, the pane
 * not being resized (`resizing`, default the list) shrinks first; the resized pane is only cut
 * back if the other is already at its minimum.
 */
export function clampWorkbenchPaneSplit(
	input: { readonly listPct: number; readonly inspectorPct: number },
	resizing: WorkbenchResizablePane = 'list',
): WorkbenchPaneSplit {
	let listPct = clampWholePercent(input.listPct, WORKBENCH_LIST_MIN_PCT, WORKBENCH_LIST_MAX_PCT);
	let inspectorPct = clampWholePercent(
		input.inspectorPct,
		WORKBENCH_INSPECTOR_MIN_PCT,
		WORKBENCH_INSPECTOR_MAX_PCT,
	);
	if (listPct + inspectorPct > WORKBENCH_SIDE_PANES_MAX_PCT) {
		if (resizing === 'list') {
			inspectorPct = Math.max(WORKBENCH_INSPECTOR_MIN_PCT, WORKBENCH_SIDE_PANES_MAX_PCT - listPct);
			listPct = WORKBENCH_SIDE_PANES_MAX_PCT - inspectorPct;
		} else {
			listPct = Math.max(WORKBENCH_LIST_MIN_PCT, WORKBENCH_SIDE_PANES_MAX_PCT - inspectorPct);
			inspectorPct = WORKBENCH_SIDE_PANES_MAX_PCT - listPct;
		}
	}
	return { listPct, inspectorPct };
}

/** The slice of Web Storage the layout store uses; `window.localStorage` satisfies it. */
export type WorkbenchLayoutStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function workbenchLayoutStorageKey(organizationId: string): string {
	return `switchboard:workbench-layout:v1:${organizationId}`;
}

/** Parses a stored split; anything missing, malformed or out of range reads as the default. */
export function parseStoredWorkbenchPaneSplit(serialized: string | null): WorkbenchPaneSplit {
	if (serialized === null) return defaultWorkbenchPaneSplit;
	let parsedJson: unknown;
	try {
		parsedJson = JSON.parse(serialized);
	} catch {
		return defaultWorkbenchPaneSplit;
	}
	const parsedSplit = workbenchPaneSplitSchema.safeParse(parsedJson);
	return parsedSplit.success
		? clampWorkbenchPaneSplit(parsedSplit.data)
		: defaultWorkbenchPaneSplit;
}

export interface WorkbenchLayoutStore {
	readonly load: () => WorkbenchPaneSplit;
	readonly save: (split: WorkbenchPaneSplit) => void;
	readonly clear: () => void;
}

/**
 * One organization's Workbench split over injected storage. A storage that throws (quota, a
 * private mode that denies writes) never breaks the page: reads fall back to the default and
 * writes are dropped.
 */
export function createWorkbenchLayoutStore(props: {
	readonly storage: WorkbenchLayoutStorage;
	readonly organizationId: string;
}): WorkbenchLayoutStore {
	const storageKey = workbenchLayoutStorageKey(props.organizationId);
	return {
		load: (): WorkbenchPaneSplit => {
			try {
				return parseStoredWorkbenchPaneSplit(props.storage.getItem(storageKey));
			} catch {
				return defaultWorkbenchPaneSplit;
			}
		},
		save: (split): void => {
			try {
				props.storage.setItem(storageKey, JSON.stringify(clampWorkbenchPaneSplit(split)));
			} catch {
				// A denied write keeps the split for this page only.
			}
		},
		clear: (): void => {
			try {
				props.storage.removeItem(storageKey);
			} catch {
				// Nothing stored can be cleared where storage is denied.
			}
		},
	};
}
