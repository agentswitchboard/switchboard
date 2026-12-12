import { z } from 'zod';

import {
	agentSurfacePlacementStorageKey,
	createMemoryFallbackStorage,
	parseStoredJson,
	type AgentSurfaceStorage,
} from './agent-surface-storage';

z.config({ jitless: true });

/** Where the agent surface (E1) sits: the main view's top, floating over it, or docked right. */
export const AgentSurfaceLocationSchema = z.enum(['pane', 'floating', 'docked']);
export type AgentSurfaceLocation = z.infer<typeof AgentSurfaceLocationSchema>;

export const AgentSurfaceOpennessSchema = z.enum(['open', 'folded']);
export type AgentSurfaceOpenness = z.infer<typeof AgentSurfaceOpennessSchema>;

/** The floating surface's top-left corner as a percentage of the window (R4). */
export const AgentSurfaceFloatingOriginSchema = z.strictObject({
	xPercent: z.number().min(0).max(100),
	yPercent: z.number().min(0).max(100),
});
export type AgentSurfaceFloatingOrigin = z.infer<typeof AgentSurfaceFloatingOriginSchema>;

/** Stored under `switchboard:agent-surface:v1:${personId}:${organizationId}`. */
export const AgentSurfacePlacementSchema = z.strictObject({
	location: AgentSurfaceLocationSchema,
	openness: AgentSurfaceOpennessSchema,
	floatingOrigin: AgentSurfaceFloatingOriginSchema.nullable(),
});
export type AgentSurfacePlacement = z.infer<typeof AgentSurfacePlacementSchema>;

export const defaultAgentSurfacePlacement: AgentSurfacePlacement = {
	location: 'pane',
	openness: 'folded',
	floatingOrigin: null,
};

/** Parses a stored placement; anything malformed reads as no placement rather than throwing. */
export function parseStoredAgentSurfacePlacement(
	serialized: string | null,
): AgentSurfacePlacement | null {
	if (serialized === null) return null;
	const parsed = AgentSurfacePlacementSchema.safeParse(parseStoredJson(serialized));
	return parsed.success ? parsed.data : null;
}

export interface AgentSurfacePlacementStore {
	readonly storageKey: string;
	/** The saved placement, or the default (pane, folded) when none is saved or it is unreadable. */
	readonly load: () => AgentSurfacePlacement;
	readonly save: (placement: AgentSurfacePlacement) => void;
}

/**
 * One person's surface placement in one organization. A denied or throwing storage falls back to
 * memory for the page's life; unreadable data reads as the default placement.
 */
export function createAgentSurfacePlacementStore(props: {
	readonly storage: AgentSurfaceStorage | null;
	readonly personId: string;
	readonly organizationId: string;
}): AgentSurfacePlacementStore {
	const storageKey = agentSurfacePlacementStorageKey(props.personId, props.organizationId);
	const storage = createMemoryFallbackStorage(props.storage);
	return {
		storageKey,
		load: (): AgentSurfacePlacement =>
			parseStoredAgentSurfacePlacement(storage.getItem(storageKey)) ?? defaultAgentSurfacePlacement,
		save: (placement): void => {
			storage.setItem(storageKey, JSON.stringify(AgentSurfacePlacementSchema.parse(placement)));
		},
	};
}

export {
	agentSurfacePlacementStorageKey,
	clearAgentSurfaceKeysForPerson,
	type AgentSurfaceEnumerableStorage,
	type AgentSurfaceStorage,
} from './agent-surface-storage';
