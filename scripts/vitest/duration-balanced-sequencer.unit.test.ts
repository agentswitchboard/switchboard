import { describe, expect, it } from 'vitest';
import { BaseSequencer, createVitest } from 'vitest/node';

import {
	assignFilesToShards,
	DEFAULT_FILE_DURATION_SECONDS,
	DurationBalancedSequencer,
	loadE2eHostDurationManifest,
	normalizeRepoRelativePath,
	type FileDurationManifest,
} from './duration-balanced-sequencer.ts';

class ThrowingManifestSequencer extends DurationBalancedSequencer {
	protected override loadManifest(): FileDurationManifest {
		throw new Error('Duration manifest must not be loaded for non-e2e-host runs');
	}
}

describe('duration-balanced Vitest sequencer', () => {
	it('partitions all files into pairwise disjoint shards whose union equals the input', () => {
		// Arrange
		const files = [
			'packages/a/heavy.host.e2e.test.ts',
			'packages/a/medium-1.host.e2e.test.ts',
			'packages/a/medium-2.host.e2e.test.ts',
			'packages/a/light-1.host.e2e.test.ts',
			'packages/a/light-2.host.e2e.test.ts',
			'packages/a/unknown-1.host.e2e.test.ts',
			'packages/a/unknown-2.host.e2e.test.ts',
		];
		const weights = {
			'packages/a/heavy.host.e2e.test.ts': 200,
			'packages/a/medium-1.host.e2e.test.ts': 120,
			'packages/a/medium-2.host.e2e.test.ts': 110,
			'packages/a/light-1.host.e2e.test.ts': 40,
			'packages/a/light-2.host.e2e.test.ts': 30,
		};

		// Act
		const shards = assignFilesToShards(files, weights, 4);

		// Assert
		expect(shards).toHaveLength(4);
		const flattened = shards.flat();
		expect(flattened).toHaveLength(files.length);
		expect(new Set(flattened).size).toBe(files.length);
		expect(flattened.toSorted()).toEqual(files.toSorted());
	});

	it('is deterministic across arbitrary input orderings', () => {
		// Arrange
		const weights = {
			'packages/p/a.host.e2e.test.ts': 100,
			'packages/p/b.host.e2e.test.ts': 100,
			'packages/p/c.host.e2e.test.ts': 50,
			'packages/p/d.host.e2e.test.ts': 50,
			'packages/p/e.host.e2e.test.ts': 25,
		};
		const forward = [
			'packages/p/a.host.e2e.test.ts',
			'packages/p/b.host.e2e.test.ts',
			'packages/p/c.host.e2e.test.ts',
			'packages/p/d.host.e2e.test.ts',
			'packages/p/e.host.e2e.test.ts',
			'packages/p/z-unknown.host.e2e.test.ts',
			'packages/p/a-unknown.host.e2e.test.ts',
		];
		const reversed = forward.toReversed();
		const interleaved = [
			'packages/p/z-unknown.host.e2e.test.ts',
			'packages/p/d.host.e2e.test.ts',
			'packages/p/b.host.e2e.test.ts',
			'packages/p/a-unknown.host.e2e.test.ts',
			'packages/p/e.host.e2e.test.ts',
			'packages/p/a.host.e2e.test.ts',
			'packages/p/c.host.e2e.test.ts',
		];

		// Act
		const fromForward = assignFilesToShards(forward, weights, 3);
		const fromReversed = assignFilesToShards(reversed, weights, 3);
		const fromInterleaved = assignFilesToShards(interleaved, weights, 3);

		// Assert
		expect(fromReversed).toEqual(fromForward);
		expect(fromInterleaved).toEqual(fromForward);
	});

	it('assigns unknown files using the default weight and preserves total coverage', () => {
		// Arrange
		const unknownFiles = Array.from(
			{ length: 11 },
			(_, index) => `packages/x/file-${String(index).padStart(2, '0')}.host.e2e.test.ts`,
		);

		// Act
		const shards = assignFilesToShards(unknownFiles, {}, 4);

		// Assert
		expect(shards.map((shard) => shard.length)).toEqual([3, 3, 3, 2]);
		expect(shards.flat().toSorted()).toEqual(unknownFiles.toSorted());
	});

	it('distributes all-zero weight files evenly across shards using file-count tie-breaking', () => {
		// Arrange
		const zeroWeightFiles = Array.from(
			{ length: 10 },
			(_, index) => `packages/zero/file-${String(index).padStart(2, '0')}.host.e2e.test.ts`,
		);
		const zeroWeights = Object.fromEntries(zeroWeightFiles.map((filePath) => [filePath, 0]));

		// Act
		const shards = assignFilesToShards(zeroWeightFiles, zeroWeights, 3, 0);

		// Assert
		expect(shards.map((shard) => shard.length)).toEqual([4, 3, 3]);
		expect(shards.flat().toSorted()).toEqual(zeroWeightFiles.toSorted());
	});

	it('satisfies the LPT balance bound (max load <= ideal + largest item)', () => {
		// Arrange
		const manifest = loadE2eHostDurationManifest();
		const allFiles = Object.keys(manifest);
		const shardCount = 3;

		// Act
		const shards = assignFilesToShards(allFiles, manifest, shardCount);

		// Assert
		const weightOf = (filePath: string): number =>
			manifest[filePath] ?? DEFAULT_FILE_DURATION_SECONDS;
		const shardLoads = shards.map((shard) =>
			shard.reduce((total, filePath) => total + weightOf(filePath), 0),
		);
		const totalWeight = allFiles.reduce((total, filePath) => total + weightOf(filePath), 0);
		const idealLoad = totalWeight / shardCount;
		const largestWeight = Math.max(...allFiles.map(weightOf));
		const maxLoad = Math.max(...shardLoads);

		expect(maxLoad).toBeLessThanOrEqual(idealLoad + largestWeight);
		// Every shard runs heaviest file first.
		for (const shard of shards) {
			for (let index = 1; index < shard.length; index += 1) {
				const previous = shard[index - 1];
				const current = shard[index];
				if (previous !== undefined && current !== undefined) {
					expect(weightOf(previous)).toBeGreaterThanOrEqual(weightOf(current));
				}
			}
		}
	});

	it('returns the full weight-sorted list for a 1-shard run', () => {
		// Arrange
		const files = [
			'packages/s/small.host.e2e.test.ts',
			'packages/s/big.host.e2e.test.ts',
			'packages/s/tie-b.host.e2e.test.ts',
			'packages/s/tie-a.host.e2e.test.ts',
			'packages/s/unlisted.host.e2e.test.ts',
		];
		const weights = {
			'packages/s/small.host.e2e.test.ts': 5,
			'packages/s/big.host.e2e.test.ts': 180,
			'packages/s/tie-b.host.e2e.test.ts': 60,
			'packages/s/tie-a.host.e2e.test.ts': 60,
		};

		// Act
		const [onlyShard] = assignFilesToShards(files, weights, 1);

		// Assert
		expect(onlyShard).toEqual([
			'packages/s/big.host.e2e.test.ts',
			'packages/s/tie-a.host.e2e.test.ts',
			'packages/s/tie-b.host.e2e.test.ts',
			'packages/s/unlisted.host.e2e.test.ts',
			'packages/s/small.host.e2e.test.ts',
		]);
	});

	it('delegates non-e2e-host and empty runs directly to BaseSequencer without reading the duration manifest', async () => {
		// Arrange
		const vitest = await createVitest('test', {
			config: false,
			root: process.cwd(),
			watch: false,
			shard: '1/3',
			projects: [
				{
					test: {
						name: 'unit',
						include: ['scripts/*.unit.test.ts', 'scripts/vitest/*.unit.test.ts'],
					},
				},
				{
					test: {
						name: 'e2e-host',
						include: [
							'packages/sign-in-test-support/src/fuzz/route-requests-part-1.host.e2e.test.ts',
						],
					},
				},
			],
		});

		try {
			const allSpecs = await vitest.globTestSpecifications();
			const unitSpecs = allSpecs.filter((spec) => spec.project.name === 'unit');
			expect(unitSpecs.length).toBeGreaterThan(0);

			const throwingSequencer = new ThrowingManifestSequencer(vitest);
			const baseSequencer = new BaseSequencer(vitest);

			// Act / Assert: unit-only, mixed-project, and empty runs never load the E2E manifest
			// and match BaseSequencer exactly.
			expect(await throwingSequencer.shard(unitSpecs)).toEqual(
				await baseSequencer.shard(unitSpecs),
			);
			expect(await throwingSequencer.sort(unitSpecs)).toEqual(await baseSequencer.sort(unitSpecs));
			expect(await throwingSequencer.shard(allSpecs)).toEqual(await baseSequencer.shard(allSpecs));
			expect(await throwingSequencer.sort(allSpecs)).toEqual(await baseSequencer.sort(allSpecs));
			expect(await throwingSequencer.shard([])).toEqual([]);
			expect(await throwingSequencer.sort([])).toEqual([]);
		} finally {
			await vitest.close();
		}
	});

	it('preserves mixed-project delegation from shard() into sort() even when a shard slice contains only e2e-host specs', async () => {
		// Arrange: 1 unit spec + 1 e2e-host spec across 2 shards guarantees one shard slice
		// handed to sort() contains solely [hostSpec].
		const root = process.cwd();
		const shardObservations = await Promise.all(
			[1, 2].map(async (shardIndex) => {
				const vitest = await createVitest('test', {
					config: false,
					root,
					watch: false,
					shard: `${String(shardIndex)}/2`,
					projects: [
						{
							test: {
								name: 'unit',
								include: ['scripts/ci-workflow.unit.test.ts'],
							},
						},
						{
							test: {
								name: 'e2e-host',
								include: [
									'packages/sign-in-test-support/src/fuzz/route-requests-part-1.host.e2e.test.ts',
								],
							},
						},
					],
				});
				try {
					const mixedSpecs = await vitest.globTestSpecifications();
					expect(mixedSpecs).toHaveLength(2);
					const throwingSequencer = new ThrowingManifestSequencer(vitest);
					const baseSequencer = new BaseSequencer(vitest);

					const sharded = await throwingSequencer.shard(mixedSpecs);
					const sorted = await throwingSequencer.sort(sharded);
					const expectedSharded = await baseSequencer.shard(mixedSpecs);
					const expectedSorted = await baseSequencer.sort(expectedSharded);
					expect(sorted).toEqual(expectedSorted);
					return sorted.map((spec) => spec.project.name);
				} finally {
					await vitest.close();
				}
			}),
		);

		// Assert: one shard slice contained only ['e2e-host'] and still delegated sort() to BaseSequencer.
		expect(shardObservations).toContainEqual(['e2e-host']);
		expect(shardObservations).toContainEqual(['unit']);
	});

	it('partitions real e2e-host specs across 3 shards with zero duplicates and heaviest-first sorting', async () => {
		// Arrange
		const manifest = loadE2eHostDurationManifest();
		const root = process.cwd();
		const seenPaths = new Set<string>();
		let discoveredCount = 0;

		// Act
		const shardRuns = await Promise.all(
			[1, 2, 3].map(async (shardIndex) => {
				const vitest = await createVitest('test', {
					config: false,
					root,
					watch: false,
					shard: `${String(shardIndex)}/3`,
					projects: [
						{
							test: {
								name: 'e2e-host',
								include: ['packages/**/*.host.e2e.test.ts'],
							},
						},
					],
				});
				try {
					const specs = await vitest.globTestSpecifications();
					const sequencer = new DurationBalancedSequencer(vitest);
					const sharded = await sequencer.shard(specs);
					const sorted = await sequencer.sort(sharded);
					return {
						discoveredCount: specs.length,
						paths: sorted.map((spec) => normalizeRepoRelativePath(root, spec.moduleId)),
					};
				} finally {
					await vitest.close();
				}
			}),
		);

		// Assert
		for (const shardRun of shardRuns) {
			discoveredCount = shardRun.discoveredCount;
			expect(shardRun.paths.length).toBeGreaterThan(0);
			for (let index = 0; index < shardRun.paths.length; index += 1) {
				const relativePath = shardRun.paths[index];
				if (relativePath === undefined) {
					continue;
				}
				expect(seenPaths.has(relativePath)).toBe(false);
				seenPaths.add(relativePath);

				const previousPath = shardRun.paths[index - 1];
				if (previousPath !== undefined) {
					const previousWeight = manifest[previousPath] ?? DEFAULT_FILE_DURATION_SECONDS;
					const currentWeight = manifest[relativePath] ?? DEFAULT_FILE_DURATION_SECONDS;
					expect(previousWeight).toBeGreaterThanOrEqual(currentWeight);
				}
			}
		}

		// Assert
		expect(discoveredCount).toBeGreaterThan(0);
		expect(seenPaths.size).toBe(discoveredCount);
	});

	it('normalizes absolute and relative paths to POSIX repo-relative keys', () => {
		// Arrange / Act / Assert
		expect(
			normalizeRepoRelativePath(
				'/repo/root',
				'/repo/root/packages/sign-in-test-support/src/sign-in-navigation.host.e2e.test.ts',
			),
		).toBe('packages/sign-in-test-support/src/sign-in-navigation.host.e2e.test.ts');
		expect(
			normalizeRepoRelativePath(
				'/repo/root',
				'packages/sign-in-test-support/src/sign-in-navigation.host.e2e.test.ts',
			),
		).toBe('packages/sign-in-test-support/src/sign-in-navigation.host.e2e.test.ts');
	});

	it('rejects invalid shard counts and negative default weights', () => {
		expect(() => assignFilesToShards([], {}, 0)).toThrow(RangeError);
		expect(() => assignFilesToShards([], {}, -2)).toThrow(RangeError);
		expect(() => assignFilesToShards([], {}, 1.5)).toThrow(RangeError);
		expect(() => assignFilesToShards([], {}, 2, -1)).toThrow(RangeError);
		expect(() => assignFilesToShards([], {}, 2, Number.NaN)).toThrow(RangeError);
	});
});
