import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

z.config({ jitless: true });

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const oxlintConfigSchema = z.object({
	jsPlugins: z.array(z.string()),
	overrides: z.array(
		z.object({
			files: z.array(z.string()),
			rules: z.record(z.string(), z.unknown()),
		}),
	),
});

function walkSourceFiles(dir: string): string[] {
	const results: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const fullPath = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '__generated__')
				continue;
			results.push(...walkSourceFiles(fullPath));
		} else if (
			(entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
			!entry.name.includes('.test.')
		) {
			results.push(fullPath);
		}
	}
	return results;
}

describe('V2 and V12 static design-system and M2 prod-gate invariants', () => {
	it('enforces @shadcn/lint drift rules as errors on packages/switchboard-ui in .oxlintrc.json', () => {
		const raw = readFileSync(join(repoRoot, '.oxlintrc.json'), 'utf8');
		const config = oxlintConfigSchema.parse(JSON.parse(raw));
		expect(config.jsPlugins).toContain('@shadcn/lint');
		const uiOverride = config.overrides.find((override) =>
			override.files.includes('packages/switchboard-ui/src/**/*.{ts,tsx}'),
		);
		expect(uiOverride).toBeDefined();
		expect(uiOverride?.rules['shadcn/no-raw-colors']).toBe('error');
		expect(uiOverride?.rules['shadcn/no-arbitrary-values']).toBe('error');
		expect(uiOverride?.rules['shadcn/no-inline-styles']).toBe('error');
		expect(uiOverride?.rules['shadcn/no-restyle']).toBe('error');
	});

	it('keeps M2 approvals production routes and feature flags absent from sign-in-core per approvals/R14', () => {
		const signInSrc = join(repoRoot, 'packages/sign-in-core/src');
		const files = walkSourceFiles(signInSrc);
		expect(files.length).toBeGreaterThan(10);
		for (const file of files) {
			const contents = readFileSync(file, 'utf8');
			expect(contents, `${file} must not expose unapproved M2 approvals flag`).not.toContain(
				'ENABLE_M2_APPROVALS',
			);
			expect(contents, `${file} must not serve M2 /approvals HTTP route yet`).not.toMatch(
				/case\s+['"]\/approvals['"]|pathname\s*===\s*['"]\/approvals['"]/u,
			);
		}
	});
});
