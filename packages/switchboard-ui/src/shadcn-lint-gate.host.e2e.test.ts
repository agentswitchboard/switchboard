import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * Repository files the gate needs, copied verbatim: the real lint config, and the switchboard-ui
 * files @shadcn/lint reads to recognise `<Button>` as a design-system component (components.json,
 * the tsconfig alias chain, the Button source with its variants, and the theme tokens).
 */
const COPIED_REPOSITORY_FILES = [
	'.oxlintrc.json',
	'tsconfig.base.json',
	'packages/switchboard-ui/components.json',
	'packages/switchboard-ui/tsconfig.json',
	'packages/switchboard-ui/src/ui/button.tsx',
	'packages/switchboard-ui/src/tokens/theme.css',
] as const;

const PLANTED_DRIFT_PATH = 'packages/switchboard-ui/src/planted-drift.tsx';
const SIGN_IN_PLANTED_DRIFT_PATH = 'packages/sign-in-core/src/pages/planted-drift.tsx';

const PLANTED_DRIFT_SOURCE = [
	"import type { ReactElement } from 'react';",
	'',
	"import { Button } from './ui/button';",
	'',
	'export function PlantedDrift(): ReactElement {',
	'  return (',
	'    <div className="bg-blue-500 p-[13px]" style={{ color: "#ff0000" }}>',
	'      <Button className="rounded-full p-4">drift</Button>',
	'    </div>',
	'  );',
	'}',
	'',
].join('\n');

const SIGN_IN_PLANTED_DRIFT_SOURCE = [
	"import type { ReactElement } from 'react';",
	'',
	'export function PlantedSignInDrift(): ReactElement {',
	'  return (',
	'    <div className="bg-blue-500 p-[13px]" style={{ color: "#ff0000" }}>',
	'      drift',
	'    </div>',
	'  );',
	'}',
	'',
].join('\n');

interface OxlintRun {
	readonly exitCode: number;
	readonly output: string;
}

function readProcessOutput(error: object): string {
	const stdout = 'stdout' in error ? String(error.stdout) : '';
	const stderr = 'stderr' in error ? String(error.stderr) : '';
	return `${stdout}${stderr}`;
}

function runOxlint(cwd: string, targetPath: string): OxlintRun {
	try {
		const output = execFileSync(
			join(repoRoot, 'node_modules/.bin/oxlint'),
			['-c', '.oxlintrc.json', '-f', 'unix', targetPath],
			{ cwd, encoding: 'utf8', stdio: 'pipe' },
		);
		return { exitCode: 0, output };
	} catch (error: unknown) {
		if (typeof error !== 'object' || error === null) {
			return { exitCode: 1, output: String(error) };
		}
		const exitCode = 'status' in error && typeof error.status === 'number' ? error.status : 1;
		return { exitCode, output: readProcessOutput(error) };
	}
}

describe('V2 @shadcn/lint planted-drift rejection gate', () => {
	it('rejects raw colors, arbitrary values, inline styles, and component restyling through the repository .oxlintrc.json', () => {
		const scratchDir = mkdtempSync(join(tmpdir(), 'switchboard-shadcn-lint-'));
		try {
			for (const relativePath of COPIED_REPOSITORY_FILES) {
				const destination = join(scratchDir, relativePath);
				mkdirSync(dirname(destination), { recursive: true });
				cpSync(join(repoRoot, relativePath), destination);
			}
			symlinkSync(join(repoRoot, 'node_modules'), join(scratchDir, 'node_modules'), 'dir');
			writeFileSync(join(scratchDir, PLANTED_DRIFT_PATH), PLANTED_DRIFT_SOURCE);

			const run = runOxlint(scratchDir, PLANTED_DRIFT_PATH);

			expect(run.exitCode, run.output).not.toBe(0);
			expect(run.output).toContain('shadcn(no-raw-colors)');
			expect(run.output).toContain('shadcn(no-arbitrary-values)');
			expect(run.output).toContain('shadcn(no-inline-styles)');
			expect(run.output).toContain('shadcn(no-restyle)');

			mkdirSync(dirname(join(scratchDir, SIGN_IN_PLANTED_DRIFT_PATH)), { recursive: true });
			writeFileSync(join(scratchDir, SIGN_IN_PLANTED_DRIFT_PATH), SIGN_IN_PLANTED_DRIFT_SOURCE);
			const signInRun = runOxlint(scratchDir, SIGN_IN_PLANTED_DRIFT_PATH);
			expect(signInRun.exitCode, signInRun.output).not.toBe(0);
			expect(signInRun.output).toContain('shadcn(no-raw-colors)');
			expect(signInRun.output).toContain('shadcn(no-arbitrary-values)');
			expect(signInRun.output).toContain('shadcn(no-inline-styles)');
		} finally {
			rmSync(scratchDir, { recursive: true, force: true });
		}
	});
});
