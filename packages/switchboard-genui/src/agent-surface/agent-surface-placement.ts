import { z } from 'zod';

import {
	agentSurfacePlacementStorageKey,
	createMemoryFallbackStorage,
	parseStoredJson,
	type AgentSurfaceStorage,
} from './agent-surface-storage';

z.config({ jitless: true });

/** Where the agent surface (E1) sits: the main view's top or docked right. */
export const AgentSurfaceLocationSchema = z.enum(['pane', 'docked']);
export type AgentSurfaceLocation = z.infer<typeof AgentSurfaceLocationSchema>;

export const AgentSurfaceOpennessSchema = z.enum(['open', 'folded']);
export type AgentSurfaceOpenness = z.infer<typeof AgentSurfaceOpennessSchema>;

/** Stored under `switchboard:agent-surface:v1:${personId}:${organizationId}`. */
export const AgentSurfacePlacementSchema = z.strictObject({
	location: AgentSurfaceLocationSchema,
	openness: AgentSurfaceOpennessSchema,
});
export type AgentSurfacePlacement = z.infer<typeof AgentSurfacePlacementSchema>;

const LegacyAgentSurfaceFloatingOriginSchema = z.strictObject({
	xPercent: z.number().min(0).max(100),
	yPercent: z.number().min(0).max(100),
});

const StoredAgentSurfacePlacementSchema = z.strictObject({
	location: z.enum(['pane', 'floating', 'docked']),
	openness: AgentSurfaceOpennessSchema,
	floatingOrigin: LegacyAgentSurfaceFloatingOriginSchema.nullable().optional(),
});

export const defaultAgentSurfacePlacement: AgentSurfacePlacement = {
	location: 'pane',
	openness: 'folded',
};

/**
 * Parses a stored placement, migrating legacy v1 `'floating'` / `floatingOrigin` rows without
 * dropping `openness` or `'docked'`. Anything malformed reads as no placement rather than throwing.
 */
export function parseStoredAgentSurfacePlacement(
	serialized: string | null,
): AgentSurfacePlacement | null {
	if (serialized === null) return null;
	const parsed = StoredAgentSurfacePlacementSchema.safeParse(parseStoredJson(serialized));
	if (!parsed.success) return null;
	const { location, openness } = parsed.data;
	return {
		location: location === 'floating' ? 'pane' : location,
		openness,
	};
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
