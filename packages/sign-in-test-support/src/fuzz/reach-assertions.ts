export interface ReachTracker<Outcome extends string> {
	mark(outcome: Outcome): void;
	counts(): ReadonlyMap<Outcome, number>;
	assertAllReached(label: string): void;
}

export function createReachTracker<Outcome extends string>(
	requiredOutcomes: readonly Outcome[],
): ReachTracker<Outcome> {
	const observed = new Map(requiredOutcomes.map((outcome) => [outcome, 0]));
	return {
		mark(outcome): void {
			const count = observed.get(outcome);
			if (count === undefined) throw new Error(`Unknown reach outcome: ${outcome}`);
			observed.set(outcome, count + 1);
		},
		counts(): ReadonlyMap<Outcome, number> {
			return new Map(observed);
		},
		assertAllReached(label): void {
			const missing = [...observed].filter(([, count]) => count === 0).map(([outcome]) => outcome);
			if (missing.length > 0)
				throw new Error(
					`${label} missed ${missing.join(', ')}. Observed counts: ${JSON.stringify(Object.fromEntries(observed))}`,
				);
		},
	};
}
