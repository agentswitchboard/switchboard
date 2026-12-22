import { createHash } from 'node:crypto';

import { compileCatalogTypescriptModules } from 'legacy-mcp-portal/catalog-typescript';
import { generateTypescriptCatalogArtifact } from 'legacy-mcp-portal/portal-config';
import { describe, it, expect } from 'vitest';
import { z } from 'zod';

import { createCatalogToolPresentationName } from '#mcp-gateway/agent-catalog-views/catalog-tool-presentation-name';
import {
	baselineInput,
	baselineArtifactSource,
	baselineBundleJson,
} from '#mcp-gateway/test-fixtures/catalog-v2-baseline';

// Baseline-only compiler observation by the Lead's S3a ruling. No new host compiler is claimed.
describe('frozen compiler v2 baseline', () => {
	it('pins the legacy TypeScript helper artifact source bytes', () => {
		const tools = baselineInput.tools.map((tool) => ({
			namespace: tool.namespace,
			toolName: tool.name,
			inputSchema: tool.inputSchema,
		}));
		expect(generateTypescriptCatalogArtifact({ tools })).toBe(baselineArtifactSource);
		expect(generateTypescriptCatalogArtifact({ tools: tools.toReversed() })).toBe(
			baselineArtifactSource,
		);
	});
	it('pins module sources, manifest, native names, fingerprints, file paths, lengths, hashes and versions', async () => {
		const expected: unknown = JSON.parse(baselineBundleJson);
		expect(
			z
				.object({
					manifest: z.object({
						generatorVersion: z.literal('2'),
						sdkContractVersion: z.literal('1'),
					}),
				})
				.safeParse(expected).success,
		).toBe(true);
		expect(await compileCatalogTypescriptModules(baselineInput)).toEqual(expected);
		expect(
			await compileCatalogTypescriptModules({ tools: [...baselineInput.tools].toReversed() }),
		).toEqual(expected);
	});
	it('binds each presentation suffix to its domain and the original namespace and name', async () => {
		const frozen = z
			.object({
				nativeTools: z.array(
					z.object({ namespace: z.string(), toolName: z.string(), registeredName: z.string() }),
				),
			})
			.parse(JSON.parse(baselineBundleJson));
		const actual = await Promise.all(
			frozen.nativeTools.map(async (tool) =>
				createCatalogToolPresentationName(tool.namespace, tool.toolName),
			),
		);
		expect(actual).toEqual(
			frozen.nativeTools.map((tool) => {
				const suffix = createHash('sha512')
					.update('switchboard/catalog-tool-presentation-name/v1\0')
					.update(JSON.stringify([tool.namespace, tool.toolName]))
					.digest('hex')
					.slice(0, 10);
				return tool.registeredName.slice(0, -10) + suffix;
			}),
		);
	});
});
