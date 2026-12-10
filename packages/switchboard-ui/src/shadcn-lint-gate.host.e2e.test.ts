import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const DESIGN_SYSTEM_PACKAGE = '@agent-collaboration/switchboard-ui';

/**
 * Repository files the gate needs, copied verbatim: the real lint config; the switchboard-ui files
 * @shadcn/lint reads to recognise `<Button>` as a design-system component (components.json, the
 * package manifest, the tsconfig alias chain, the Button source with its variants, and the theme
 * tokens); and each consumer package's components.json, which points its theme at those tokens.
 */
const COPIED_REPOSITORY_FILES = [
	'.oxlintrc.json',
	'tsconfig.base.json',
	'packages/switchboard-ui/components.json',
	'packages/switchboard-ui/package.json',
	'packages/switchboard-ui/tsconfig.json',
	'packages/switchboard-ui/src/ui/button.tsx',
	'packages/switchboard-ui/src/tokens/theme.css',
	'packages/switchboard-genui/components.json',
	'packages/switchboard-auth-ui/components.json',
	'packages/oauth-approval-ui/components.json',
	'packages/switchboard-ui-demo/components.json',
	'packages/sign-in-core/components.json',
] as const;

const PLANTED_DRIFT_PATH = 'packages/switchboard-ui/src/planted-drift.tsx';

/** Consumer package root, and where its planted file sits inside the lint-enforced scope. */
const CONSUMER_PLANTED_DRIFT = [
	{
		packageDir: 'packages/switchboard-genui',
		path: 'packages/switchboard-genui/src/planted-drift.tsx',
	},
	{
		packageDir: 'packages/switchboard-auth-ui',
		path: 'packages/switchboard-auth-ui/src/planted-drift.tsx',
	},
	{
		packageDir: 'packages/oauth-approval-ui',
		path: 'packages/oauth-approval-ui/src/planted-drift.tsx',
	},
	{
		packageDir: 'packages/switchboard-ui-demo',
		path: 'packages/switchboard-ui-demo/src/planted-drift.tsx',
	},
	{
		packageDir: 'packages/sign-in-core',
		path: 'packages/sign-in-core/src/pages/planted-drift.tsx',
	},
] as const;

const PLANTED_DRIFT_SOURCE = [
	"import type { ReactElement } from 'react';",
	'',
	"import { Button } from './ui/button';",
	'',
	'export function PlantedDrift(props: { readonly size: string }): ReactElement {',
	'  return (',
	'    <div className="bg-blue-500 p-[13px] zz-not-a-real-utility" style={{ color: "#ff0000" }}>',
	'      <Button className="rounded-full p-4">drift</Button>',
	'      <Button className={`p-${props.size}`}>dynamic</Button>',
	'    </div>',
	'  );',
	'}',
	'',
].join('\n');

/**
 * Inside switchboard-ui's own primitives (`src/ui/**`) a component may style the components it
 * composes, so `shadcn/no-restyle` is off there while the token rules still apply.
 */
const PLANTED_INTERNAL_PATH = 'packages/switchboard-ui/src/ui/planted-internal.tsx';

const PLANTED_INTERNAL_SOURCE = [
	"import type { ReactElement } from 'react';",
	'',
	"import { Button } from './button';",
	'',
	'export function PlantedInternalComposition(): ReactElement {',
	'  return (',
	'    <div className="bg-blue-500">',
	'      <Button className="rounded-full">composed</Button>',
	'    </div>',
	'  );',
	'}',
	'',
].join('\n');

/**
 * One planted violation per @shadcn/lint rule, in a consumer package that imports `Button` from the
 * design-system package the way real consumers do.
 */
const CONSUMER_PLANTED_DRIFT_SOURCE = [
	"import type { ReactElement } from 'react';",
	'',
	`import { Button } from '${DESIGN_SYSTEM_PACKAGE}/ui/button';`,
	'',
	'export function PlantedConsumerDrift(props: { readonly size: string }): ReactElement {',
	'  return (',
	'    <div className="bg-blue-500 p-[13px] zz-not-a-real-utility" style={{ color: "#ff0000" }}>',
	'      <Button className="rounded-full p-4">restyled</Button>',
	'      <Button className={`p-${props.size}`}>dynamic</Button>',
	'    </div>',
	'  );',
	'}',
	'',
].join('\n');

const SHADCN_RULES = [
	'shadcn(no-raw-colors)',
	'shadcn(no-arbitrary-values)',
	'shadcn(no-inline-styles)',
	'shadcn(no-unknown-classes)',
	'shadcn(no-restyle)',
	'shadcn(require-static-classes)',
] as const;

interface OxlintRun {
	readonly exitCode: number;
	readonly output: string;
}

function readProcessOutput(error: object): string {
	const stdout = 'stdout' in error ? String(error.stdout) : '';
	const stderr = 'stderr' in error ? String(error.stderr) : '';
	return `${stdout}${stderr}`;
}

function runOxlint(cwd: string, targetPaths: readonly string[]): OxlintRun {
	try {
		const output = execFileSync(
			join(repoRoot, 'node_modules/.bin/oxlint'),
			['-c', '.oxlintrc.json', '-f', 'unix', ...targetPaths],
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

/** The unix-format (`path:line:column: message`) diagnostic lines reported against one file. */
function diagnosticsFor(output: string, relativePath: string): string {
	return output
		.split('\n')
		.filter((line) => line.includes(`${relativePath}:`))
		.join('\n');
}

function writePlantedFile(scratchDir: string, relativePath: string, source: string): void {
	mkdirSync(dirname(join(scratchDir, relativePath)), { recursive: true });
	writeFileSync(join(scratchDir, relativePath), source);
}

/**
 * Links the scratch switchboard-ui into a consumer's node_modules, as the pnpm workspace does, so
 * `@agent-collaboration/switchboard-ui/...` imports and the consumer's `aliases.ui` resolve to it.
 */
function linkDesignSystemPackage(scratchDir: string, consumerPackageDir: string): void {
	const link = join(scratchDir, consumerPackageDir, 'node_modules', DESIGN_SYSTEM_PACKAGE);
	mkdirSync(dirname(link), { recursive: true });
	symlinkSync(join(scratchDir, 'packages/switchboard-ui'), link, 'dir');
}

describe('V2 @shadcn/lint planted-drift rejection gate', () => {
	it('rejects raw colors, arbitrary values, inline styles, unknown and dynamic classes, and component restyling in switchboard-ui and every consumer package through the repository .oxlintrc.json', () => {
		const scratchDir = mkdtempSync(join(tmpdir(), 'switchboard-shadcn-lint-'));
		try {
			for (const relativePath of COPIED_REPOSITORY_FILES) {
				const destination = join(scratchDir, relativePath);
				mkdirSync(dirname(destination), { recursive: true });
				cpSync(join(repoRoot, relativePath), destination);
			}
			symlinkSync(join(repoRoot, 'node_modules'), join(scratchDir, 'node_modules'), 'dir');
			// theme.css imports tailwindcss, tw-animate-css and shadcn from switchboard-ui's own deps.
			symlinkSync(
				join(repoRoot, 'packages/switchboard-ui/node_modules'),
				join(scratchDir, 'packages/switchboard-ui/node_modules'),
				'dir',
			);

			writePlantedFile(scratchDir, PLANTED_DRIFT_PATH, PLANTED_DRIFT_SOURCE);
			writePlantedFile(scratchDir, PLANTED_INTERNAL_PATH, PLANTED_INTERNAL_SOURCE);
			for (const consumer of CONSUMER_PLANTED_DRIFT) {
				linkDesignSystemPackage(scratchDir, consumer.packageDir);
				writePlantedFile(scratchDir, consumer.path, CONSUMER_PLANTED_DRIFT_SOURCE);
			}

			const run = runOxlint(scratchDir, [
				PLANTED_DRIFT_PATH,
				PLANTED_INTERNAL_PATH,
				...CONSUMER_PLANTED_DRIFT.map((consumer) => consumer.path),
			]);

			expect(run.exitCode, run.output).not.toBe(0);
			const ownDiagnostics = diagnosticsFor(run.output, PLANTED_DRIFT_PATH);
			for (const rule of SHADCN_RULES) {
				expect(
					ownDiagnostics,
					`${PLANTED_DRIFT_PATH} must report ${rule}\n${run.output}`,
				).toContain(rule);
			}
			// The raw color proves the internal file was linted, so the missing restyle is the override.
			const internalDiagnostics = diagnosticsFor(run.output, PLANTED_INTERNAL_PATH);
			expect(
				internalDiagnostics,
				`${PLANTED_INTERNAL_PATH} must still report shadcn(no-raw-colors)\n${run.output}`,
			).toContain('shadcn(no-raw-colors)');
			expect(
				internalDiagnostics,
				`${PLANTED_INTERNAL_PATH} must not report shadcn(no-restyle)\n${run.output}`,
			).not.toContain('shadcn(no-restyle)');
			for (const consumer of CONSUMER_PLANTED_DRIFT) {
				const consumerDiagnostics = diagnosticsFor(run.output, consumer.path);
				for (const rule of SHADCN_RULES) {
					expect(
						consumerDiagnostics,
						`${consumer.path} must report ${rule}\n${run.output}`,
					).toContain(rule);
				}
			}
		} finally {
			rmSync(scratchDir, { recursive: true, force: true });
		}
	});
});
