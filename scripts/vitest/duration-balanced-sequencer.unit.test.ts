import { describe, expect, it } from 'vitest';

import {
	assignFilesToShards,
	DEFAULT_FILE_DURATION_SECONDS,
	loadE2eHostDurationManifest,
	normalizeRepoRelativePath,
} from './duration-balanced-sequencer.ts';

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

	it('satisfies the LPT balance bound (max load <= ideal + largest item)', () => {
		// Arrange
		const manifest = loadE2eHostDurationManifest();
		const tailFiles = Array.from(
			{ length: 89 },
			(_, index) => `packages/tail/file-${String(index).padStart(3, '0')}.host.e2e.test.ts`,
		);
		const allFiles = [...Object.keys(manifest), ...tailFiles];
		const shardCount = 8;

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
