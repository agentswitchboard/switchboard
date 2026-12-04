import fs from 'node:fs';
import path from 'node:path';

import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { z } from 'zod';

export const DEFAULT_FILE_DURATION_SECONDS = 10;
export const E2E_HOST_PROJECT_NAME = 'e2e-host';

const durationManifestSchema = z.record(z.string(), z.number().finite().nonnegative());

export type FileDurationManifest = Readonly<Record<string, number>>;

let cachedDurationManifest: FileDurationManifest | undefined;

export function loadE2eHostDurationManifest(): FileDurationManifest {
	if (cachedDurationManifest !== undefined) {
		return cachedDurationManifest;
	}
	const manifestUrl = new URL('./e2e-host-file-durations.json', import.meta.url);
	const parsed: unknown = JSON.parse(fs.readFileSync(manifestUrl, 'utf8'));
	cachedDurationManifest = durationManifestSchema.parse(parsed);
	return cachedDurationManifest;
}

export function normalizeRepoRelativePath(root: string, moduleId: string): string {
	const resolvedModulePath = path.resolve(root, moduleId);
	return path.relative(root, resolvedModulePath).split(path.sep).join('/');
}

function compareStringsLexicographically(left: string, right: string): number {
	if (left < right) {
		return -1;
	}
	if (left > right) {
		return 1;
	}
	return 0;
}

function resolveFileWeight(
	filePath: string,
	weightsByPath: FileDurationManifest,
	defaultWeightSeconds: number,
): number {
	const manifestWeight = weightsByPath[filePath];
	if (manifestWeight !== undefined && Number.isFinite(manifestWeight) && manifestWeight >= 0) {
		return manifestWeight;
	}
	return defaultWeightSeconds;
}

function isHostE2eOnlySelection(files: readonly TestSpecification[]): boolean {
	return files.length > 0 && files.every((spec) => spec.project.name === E2E_HOST_PROJECT_NAME);
}

export function assignFilesToShards(
	files: readonly string[],
	weightsByPath: FileDurationManifest,
	shardCount: number,
	defaultWeightSeconds: number = DEFAULT_FILE_DURATION_SECONDS,
): readonly (readonly string[])[] {
	if (!Number.isInteger(shardCount) || shardCount < 1) {
		throw new RangeError(`shardCount must be a positive integer, received ${String(shardCount)}`);
	}
	if (!Number.isFinite(defaultWeightSeconds) || defaultWeightSeconds < 0) {
		throw new RangeError(
			`defaultWeightSeconds must be a non-negative finite number, received ${String(defaultWeightSeconds)}`,
		);
	}

	const sortedFiles = files.toSorted((leftPath, rightPath) => {
		const weightDiff =
			resolveFileWeight(rightPath, weightsByPath, defaultWeightSeconds) -
			resolveFileWeight(leftPath, weightsByPath, defaultWeightSeconds);
		if (weightDiff !== 0) {
			return weightDiff;
		}
		return compareStringsLexicographically(leftPath, rightPath);
	});

	const bins: { load: number; files: string[] }[] = Array.from({ length: shardCount }, () => ({
		load: 0,
		files: [],
	}));

	for (const filePath of sortedFiles) {
		let targetBinIndex = 0;
		for (let binIndex = 1; binIndex < bins.length; binIndex += 1) {
			const candidateBin = bins[binIndex];
			const currentBest = bins[targetBinIndex];
			if (
				candidateBin !== undefined &&
				currentBest !== undefined &&
				(candidateBin.load < currentBest.load ||
					(candidateBin.load === currentBest.load &&
						candidateBin.files.length < currentBest.files.length))
			) {
				targetBinIndex = binIndex;
			}
		}
		const targetBin = bins[targetBinIndex];
		if (targetBin !== undefined) {
			targetBin.files.push(filePath);
			targetBin.load += resolveFileWeight(filePath, weightsByPath, defaultWeightSeconds);
		}
	}

	return bins.map((bin) => bin.files);
}

export class DurationBalancedSequencer extends BaseSequencer {
	private delegatedShardToBase = false;

	protected loadManifest(): FileDurationManifest {
		return loadE2eHostDurationManifest();
	}

	override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
		const shouldDelegate = !isHostE2eOnlySelection(files);
		this.delegatedShardToBase = shouldDelegate;
		if (shouldDelegate) {
			return await super.shard(files);
		}

		const shardConfig = this.ctx.config.shard;
		if (shardConfig === undefined) {
			return files;
		}
		if (
			!Number.isInteger(shardConfig.count) ||
			shardConfig.count < 1 ||
			!Number.isInteger(shardConfig.index) ||
			shardConfig.index < 1 ||
			shardConfig.index > shardConfig.count
		) {
			throw new RangeError(
				`Invalid Vitest shard configuration: ${String(shardConfig.index)}/${String(shardConfig.count)}`,
			);
		}

		const weightsByPath = this.loadManifest();
		const root = this.ctx.config.root;
		const specsByPath = new Map<string, TestSpecification[]>();
		const relativePaths: string[] = [];

		for (const spec of files) {
			const relativePath = normalizeRepoRelativePath(root, spec.moduleId);
			relativePaths.push(relativePath);
			const bucket = specsByPath.get(relativePath);
			if (bucket === undefined) {
				specsByPath.set(relativePath, [spec]);
			} else {
				bucket.push(spec);
			}
		}

		const shardAssignments = assignFilesToShards(relativePaths, weightsByPath, shardConfig.count);
		const assignedPaths = shardAssignments[shardConfig.index - 1] ?? [];
		const selectedSpecs: TestSpecification[] = [];

		for (const relativePath of assignedPaths) {
			const spec = specsByPath.get(relativePath)?.shift();
			if (spec !== undefined) {
				selectedSpecs.push(spec);
			}
		}

		return selectedSpecs;
	}

	override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
		if (this.delegatedShardToBase || !isHostE2eOnlySelection(files)) {
			return await super.sort(files);
		}

		const weightsByPath = this.loadManifest();
		const root = this.ctx.config.root;
		const hasManifestWeight = files.some((spec) => {
			const relativePath = normalizeRepoRelativePath(root, spec.moduleId);
			return Object.hasOwn(weightsByPath, relativePath);
		});

		if (!hasManifestWeight) {
			return await super.sort(files);
		}

		return files.toSorted((leftSpec, rightSpec) => {
			const groupOrderDiff =
				leftSpec.project.config.sequence.groupOrder - rightSpec.project.config.sequence.groupOrder;
			if (groupOrderDiff !== 0) {
				return groupOrderDiff;
			}
			if (leftSpec.project.name !== rightSpec.project.name) {
				return compareStringsLexicographically(leftSpec.project.name, rightSpec.project.name);
			}
			const leftPath = normalizeRepoRelativePath(root, leftSpec.moduleId);
			const rightPath = normalizeRepoRelativePath(root, rightSpec.moduleId);
			const weightDiff =
				resolveFileWeight(rightPath, weightsByPath, DEFAULT_FILE_DURATION_SECONDS) -
				resolveFileWeight(leftPath, weightsByPath, DEFAULT_FILE_DURATION_SECONDS);
			if (weightDiff !== 0) {
				return weightDiff;
			}
			return compareStringsLexicographically(leftPath, rightPath);
		});
	}
}
