import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const rootRequire = createRequire(join(repoRoot, 'package.json'));

describe('V2 @shadcn/lint planted-drift rejection gate', () => {
	it('rejects raw palette colors, arbitrary Tailwind values, and inline styles via oxlint', () => {
		const scratchDir = mkdtempSync(join(tmpdir(), 'switchboard-shadcn-lint-'));
		try {
			const shadcnLintPluginPath = rootRequire.resolve('@shadcn/lint');
			const configPath = join(scratchDir, 'oxlint-drift.json');
			const probePath = join(scratchDir, 'planted-drift.tsx');
			writeFileSync(
				configPath,
				JSON.stringify({
					plugins: ['typescript', 'react'],
					jsPlugins: [shadcnLintPluginPath],
					rules: {
						'react/react-in-jsx-scope': 'off',
						'shadcn/no-raw-colors': 'error',
						'shadcn/no-arbitrary-values': 'error',
						'shadcn/no-inline-styles': 'error',
					},
				}),
			);
			writeFileSync(
				probePath,
				[
					"import type { ReactElement } from 'react';",
					'export function PlantedDrift(): ReactElement {',
					'  return (',
					'    <div className="bg-blue-500 p-[13px]" style={{ color: "#ff0000" }}>',
					'      drift',
					'    </div>',
					'  );',
					'}',
					'',
				].join('\n'),
			);

			let failedOutput = '';
			let exitCode = 0;
			try {
				execFileSync(join(repoRoot, 'node_modules/.bin/oxlint'), ['-c', configPath, probePath], {
					cwd: repoRoot,
					encoding: 'utf8',
					stdio: 'pipe',
				});
			} catch (error: unknown) {
				if (typeof error === 'object' && error !== null && 'status' in error) {
					exitCode = typeof error.status === 'number' ? error.status : 1;
				} else {
					exitCode = 1;
				}
				if (typeof error === 'object' && error !== null && 'stdout' in error) {
					failedOutput += String(error.stdout);
				}
				if (typeof error === 'object' && error !== null && 'stderr' in error) {
					failedOutput += String(error.stderr);
				}
			}

			expect(exitCode).not.toBe(0);
			expect(failedOutput).toContain('no-raw-colors');
			expect(failedOutput).toContain('no-arbitrary-values');
			expect(failedOutput).toContain('no-inline-styles');
		} finally {
			rmSync(scratchDir, { recursive: true, force: true });
		}
	});
});
