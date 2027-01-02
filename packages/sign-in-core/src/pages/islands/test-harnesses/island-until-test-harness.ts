import * as React from 'react';
import { vi } from 'vitest';

async function holdsWithinTurns(condition: () => boolean, turns: number): Promise<boolean> {
	if (condition()) return true;
	if (turns <= 0) return false;
	await React.act(async (): Promise<void> => {
		await Promise.resolve();
	});
	return holdsWithinTurns(condition, turns - 1);
}

async function settleDynamicImports(): Promise<void> {
	await React.act(async (): Promise<void> => {
		await vi.dynamicImportSettled();
	});
}

/**
 * Waits for an island condition across chained microtask turns and on-demand dynamic imports
 * (such as lazy `browserCodecs` wire modules or step-up views); never a real-time sleep.
 */
export async function until(
	description: string,
	condition: () => boolean,
	turns = 200,
): Promise<void> {
	if (await holdsWithinTurns(condition, turns)) return;
	await settleDynamicImports();
	if (await holdsWithinTurns(condition, turns)) return;
	await settleDynamicImports();
	if (await holdsWithinTurns(condition, turns)) return;
	throw new Error(`Never happened: ${description}`);
}
