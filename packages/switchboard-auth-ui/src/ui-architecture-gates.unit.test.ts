import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

z.config({ jitless: true });

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const oxlintConfigSchema = z.object({
	jsPlugins: z.array(z.string()),
	settings: z.object({
		shadcn: z.object({
			ui: z.array(z.string()),
		}),
	}),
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
			if (
				entry.name === 'node_modules' ||
				entry.name === 'dist' ||
				entry.name === '__generated__'
			) {
				continue;
			}
			results.push(...walkSourceFiles(fullPath));
		} else if (
			(entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
			!entry.name.includes('.test.') &&
			!entry.name.includes('-test-harness.')
		) {
			results.push(fullPath);
		}
	}
	return results;
}

function stripComments(source: string): string {
	return source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/[^\n]*/gu, '');
}

export function findUiTransportViolations(source: string): readonly string[] {
	const code = stripComments(source);
	return [...code.matchAll(/@tanstack\/(?:react-router|router-core)\b|\bfetch\b/gu)].map(
		(match) => match[0],
	);
}

it.each(['switchboard-ui', 'switchboard-auth-ui'])(
	'keeps %s free of routers and network calls',
	(name) => {
		const files = walkSourceFiles(join(repoRoot, 'packages', name, 'src'));
		expect(files.length).toBeGreaterThan(10);
		for (const file of files)
			expect(findUiTransportViolations(readFileSync(file, 'utf8')), file).toEqual([]);
	},
);

it.each([
	["import {Link} from '@tanstack/react-router';", '@tanstack/react-router'],
	["export * from '@tanstack/router-core';", '@tanstack/router-core'],
	["import('@tanstack/react-router')", '@tanstack/react-router'],
	['window.fetch("/")', 'fetch'],
	['globalThis.fetch', 'fetch'],
	['const f = fetch;', 'fetch'],
] as const)('flags a planted UI dependency in %s', (source, token) => {
	expect(findUiTransportViolations(source)).toEqual([token]);
	expect(findUiTransportViolations('/* ' + source + ' */')).toEqual([]);
});

const forgedMarkerPattern = /\bdata-sb-(?:frame|view)\b/u;

export function findForgedMarkersInSource(source: string): boolean {
	return forgedMarkerPattern.test(source);
}

const moduleSpecifierPattern =
	/(?:(?:import|export)\s+(?:[^'"]*?\s+from\s+)?|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/gu;

const FORBIDDEN_COMPOSER_PROXY_SPECIFIER_PATTERNS: readonly RegExp[] = [
	/(?:^|\/|-)jwks(?:\.|\/|$|-)/iu,
	/(?:^|\/|-)c8(?:\.|\/|$|-)/iu,
	/(?:^|\/)auth(?:\.[a-z0-9]+|\/|$)/iu,
	/(?:better-auth|drizzle-orm|sign-in-core|tool-access-ui|person-link)/iu,
];

export function findForbiddenComposerProxyImports(source: string): readonly string[] {
	const code = stripComments(source);
	const violations: string[] = [];
	for (const match of code.matchAll(moduleSpecifierPattern)) {
		const specifier = match[1];
		if (specifier === undefined) {
			continue;
		}
		if (FORBIDDEN_COMPOSER_PROXY_SPECIFIER_PATTERNS.some((pattern) => pattern.test(specifier))) {
			violations.push(specifier);
		}
	}
	return violations;
}

const FORBIDDEN_M2_APPROVALS_TOKENS = [
	'M2ApprovalsInboxView',
	'm2DecideCallRequest',
	'providerApproval',
	'providerQuestion',
	'unprovenCall',
	'ProviderApprovalCard',
	'ProviderQuestionCard',
	'UnprovenCallCard',
	'/api/approvals',
	'ENABLE_M2_APPROVALS',
] as const;

const FORBIDDEN_M2_FEATURE_FLAG_PATTERN =
	/\b(?:ENABLE_|FEATURE_|FLAG_)?M2_APPROVALS(?:_[A-Z0-9]+)?\b|\bm2Approvals(?:Enabled|Flag|Feature)\b/u;

export function findForbiddenM2ApprovalsTokens(source: string): readonly string[] {
	const hits: string[] = [];
	for (const token of FORBIDDEN_M2_APPROVALS_TOKENS) {
		if (source.includes(token)) {
			hits.push(token);
		}
	}
	const flagMatch = FORBIDDEN_M2_FEATURE_FLAG_PATTERN.exec(source);
	if (flagMatch !== null && !hits.includes(flagMatch[0])) {
		hits.push(flagMatch[0]);
	}
	return hits;
}

const REQUIRED_SHADCN_SCOPES = [
	'packages/switchboard-ui/src/**/*.{ts,tsx}',
	'packages/switchboard-genui/src/**/*.{ts,tsx}',
	'packages/switchboard-auth-ui/src/**/*.{ts,tsx}',
	'packages/oauth-approval-ui/src/**/*.{ts,tsx}',
	'packages/sign-in-core/src/pages/**/*.{ts,tsx}',
	'packages/switchboard-ui-demo/src/**/*.{ts,tsx}',
] as const;

/** A rule entry is `"error"` or `["error", options]`; anything else leaves the rule weaker. */
function ruleSeverityOf(entry: unknown): unknown {
	if (!Array.isArray(entry)) {
		return entry;
	}
	const items: readonly unknown[] = entry;
	return items[0];
}

describe('V2 5-package UI boundary, @shadcn/lint, marker-forgery, and V12 M2 prod gates', () => {
	it('enforces @shadcn/lint drift rules as errors on all 6 UI scopes in .oxlintrc.json', () => {
		const raw = readFileSync(join(repoRoot, '.oxlintrc.json'), 'utf8');
		const config = oxlintConfigSchema.parse(JSON.parse(raw));
		expect(config.jsPlugins).toContain('@shadcn/lint');
		// Without this, @shadcn/lint recognizes no design-system component outside switchboard-ui and
		// shadcn/no-restyle silently checks nothing in consumer packages.
		expect(config.settings.shadcn.ui).toContain('@agent-collaboration/switchboard-ui');
		const uiOverride = config.overrides.find((override) =>
			override.files.includes('packages/switchboard-ui/src/**/*.{ts,tsx}'),
		);
		expect(uiOverride).toBeDefined();
		for (const scope of REQUIRED_SHADCN_SCOPES) {
			expect(uiOverride?.files).toContain(scope);
		}
		for (const rule of [
			'shadcn/no-raw-colors',
			'shadcn/no-arbitrary-values',
			'shadcn/no-inline-styles',
			'shadcn/no-unknown-classes',
			'shadcn/require-static-classes',
			'shadcn/no-restyle',
		]) {
			expect(ruleSeverityOf(uiOverride?.rules[rule]), rule).toBe('error');
		}
	});

	const legacyToolAccessUiPackage = ['@agent-collaboration', 'tool-access-ui'].join('/');
	const legacyBetterAuthUiPackage = ['@better-auth-ui', 'react'].join('/');
	const legacyJsonRenderPackage = ['@json', 'render/'].join('-');

	it('enforces Layer 1 switchboard-ui directional boundary (zero domain, genui, auth, or legacy deps)', () => {
		const files = walkSourceFiles(join(repoRoot, 'packages/switchboard-ui/src'));
		expect(files.length).toBeGreaterThan(5);
		const forbidden = [
			'@agent-collaboration/switchboard-genui',
			'@agent-collaboration/switchboard-auth-ui',
			'@agent-collaboration/sign-in-core',
			legacyToolAccessUiPackage,
			'@agent-collaboration/oauth-approval-ui',
			legacyJsonRenderPackage,
			'@better-auth',
			'sonner',
			'input-otp',
		];
		for (const file of files) {
			const contents = readFileSync(file, 'utf8');
			for (const token of forbidden) {
				expect(contents, `${file} must not reference ${token}`).not.toContain(token);
			}
		}
	});

	it('enforces Layer 2 switchboard-genui directional boundary', () => {
		const files = walkSourceFiles(join(repoRoot, 'packages/switchboard-genui/src'));
		expect(files.length).toBeGreaterThan(2);
		const forbidden = [
			'@agent-collaboration/switchboard-auth-ui',
			'@agent-collaboration/sign-in-core',
			legacyToolAccessUiPackage,
			legacyJsonRenderPackage,
			'@agent-collaboration/tool-host-',
			'@better-auth',
		];
		for (const file of files) {
			const contents = readFileSync(file, 'utf8');
			for (const token of forbidden) {
				expect(contents, `${file} must not reference ${token}`).not.toContain(token);
			}
		}
	});

	it('enforces Layer 3A switchboard-auth-ui pure presentational boundary (zero better-auth, tool-access-ui, sign-in-core, or browser network/storage globals)', () => {
		const files = walkSourceFiles(join(repoRoot, 'packages/switchboard-auth-ui/src'));
		expect(files.length).toBeGreaterThan(10);
		const forbidden = [
			legacyToolAccessUiPackage,
			legacyBetterAuthUiPackage,
			legacyJsonRenderPackage,
			'better-auth',
			'@agent-collaboration/sign-in-core',
			'fetch(',
			'XMLHttpRequest',
			'localStorage',
			'document.cookie',
		];
		for (const file of files) {
			const contents = stripComments(readFileSync(file, 'utf8'));
			for (const token of forbidden) {
				expect(contents, `${file} must not reference ${token}`).not.toContain(token);
			}
		}
	});

	it('enforces oauth-approval-ui Zero-SSR Switchboard boundary (zero hono/jsx, node:fs, tool-access-ui, or legacy copy)', () => {
		const files = walkSourceFiles(join(repoRoot, 'packages/oauth-approval-ui/src'));
		expect(files.length).toBeGreaterThan(4);
		const forbiddenCode = [legacyToolAccessUiPackage, 'hono/jsx', 'react-dom/server', 'node:fs'];
		const forbiddenCopy = ['Hermes', 'household administrator'];
		for (const file of files) {
			const raw = readFileSync(file, 'utf8');
			const code = stripComments(raw);
			for (const token of forbiddenCode) {
				expect(code, `${file} must not import or use ${token}`).not.toContain(token);
			}
			for (const token of forbiddenCopy) {
				expect(raw, `${file} must not contain legacy copy ${token}`).not.toContain(token);
			}
		}
	});

	it('enforces sign-in-core/src/pages Zero-SSR boundary and bans forged data-sb-frame / data-sb-view markers', () => {
		// Planted-forgery falsifier check: prove the scanner catches forged markers.
		expect(
			findForgedMarkersInSource(
				'<div data-sb-frame="ceremony-frame" data-sb-view="sign-in-card" />',
			),
		).toBe(true);
		expect(findForgedMarkersInSource('<SignInCardView />')).toBe(false);

		const files = walkSourceFiles(join(repoRoot, 'packages/sign-in-core/src/pages'));
		expect(files.length).toBeGreaterThan(10);
		const forbidden = [
			legacyToolAccessUiPackage,
			'@agent-collaboration/auth-ui',
			'react-dom/server',
			'sonner',
		];
		for (const file of files) {
			const contents = stripComments(readFileSync(file, 'utf8'));
			for (const token of forbidden) {
				expect(contents, `${file} must not reference ${token}`).not.toContain(token);
			}
			expect(
				findForgedMarkersInSource(contents),
				`${file} must not forge literal data-sb-frame or data-sb-view markers`,
			).toBe(false);
		}
	});

	it('keeps M2 approvals routes, components, and feature flags absent from sign-in-core per approvals/R14', () => {
		// Planted-violation falsifier checks: prove the gate fails on M2 routes, mounts, calls, or flags.
		expect(findForbiddenM2ApprovalsTokens("app.get('/api/approvals', handleApprovals);")).toContain(
			'/api/approvals',
		);
		expect(findForbiddenM2ApprovalsTokens('return <M2ApprovalsInboxView />;')).toContain(
			'M2ApprovalsInboxView',
		);
		expect(
			findForbiddenM2ApprovalsTokens('const parsed = m2DecideCallRequestSchema.parse(x);'),
		).toContain('m2DecideCallRequest');
		expect(findForbiddenM2ApprovalsTokens("const kind = 'providerApproval';")).toContain(
			'providerApproval',
		);
		expect(findForbiddenM2ApprovalsTokens("const kind = 'providerQuestion';")).toContain(
			'providerQuestion',
		);
		expect(findForbiddenM2ApprovalsTokens("const kind = 'unprovenCall';")).toContain(
			'unprovenCall',
		);
		expect(findForbiddenM2ApprovalsTokens('if (process.env.ENABLE_M2_APPROVALS) {}')).toContain(
			'ENABLE_M2_APPROVALS',
		);
		expect(findForbiddenM2ApprovalsTokens('if (config.FEATURE_M2_APPROVALS_PREVIEW) {}')).toContain(
			'FEATURE_M2_APPROVALS_PREVIEW',
		);
		expect(findForbiddenM2ApprovalsTokens('if (flags.m2ApprovalsEnabled) {}')).toContain(
			'm2ApprovalsEnabled',
		);
		expect(
			findForbiddenM2ApprovalsTokens(
				'return <ApprovalsHomeView organizationName="staging" canApproveMachines pendingLogins={[]} />;',
			),
		).toEqual([]);

		// Release 1 Live Browser /approvals explicitly owns the live Central person-link approval
		// schemas, call adapter, and /approvals island. Narrow allowances per file and token so wire
		// and call modules can never import UI components, no other sign-in-core module may leak
		// approval tokens, and no module may ever add an /api/approvals relay or M2 feature flag.
		const release1AllowedTokensByFile: Readonly<Record<string, ReadonlySet<string>>> = {
			'person-link/person-approval-wire.ts': new Set([
				'providerApproval',
				'providerQuestion',
				'unprovenCall',
			]),
			'pages/islands/person-approvals-calls.ts': new Set([
				'providerApproval',
				'providerQuestion',
				'unprovenCall',
				'm2DecideCallRequest',
			]),
			'pages/islands/live-approvals-view.tsx': new Set([
				'M2ApprovalsInboxView',
				'm2DecideCallRequest',
			]),
		};
		const signInSrc = join(repoRoot, 'packages/sign-in-core/src');
		const files = walkSourceFiles(signInSrc);
		expect(files.length).toBeGreaterThan(10);
		for (const file of files) {
			const contents = readFileSync(file, 'utf8');
			const relativePath = file.slice(signInSrc.length + 1).replaceAll('\\', '/');
			const allowed = release1AllowedTokensByFile[relativePath];
			const hits = findForbiddenM2ApprovalsTokens(contents);
			const disallowed = allowed === undefined ? hits : hits.filter((token) => !allowed.has(token));
			expect(
				disallowed,
				`${file} must not expose disallowed M2 approvals routes, components, or feature flags`,
			).toEqual([]);
		}
	});

	it('enforces V10 zero-auth isolation boundary on packages/composer-proxy/src', () => {
		// Planted-violation falsifier checks: prove the static import detector catches auth/c8/jwks leaks.
		expect(findForbiddenComposerProxyImports("import { mint } from './c8.js';")).toEqual([
			'./c8.js',
		]);
		expect(findForbiddenComposerProxyImports("import { verify } from './jwks.js';")).toEqual([
			'./jwks.js',
		]);
		expect(findForbiddenComposerProxyImports("import { getSession } from 'auth';")).toEqual([
			'auth',
		]);
		expect(findForbiddenComposerProxyImports("import { session } from './auth.js';")).toEqual([
			'./auth.js',
		]);
		expect(
			findForbiddenComposerProxyImports(
				"import { ComposerTaskRequestSchema } from '@agent-collaboration/switchboard-auth-ui/catalog';",
			),
		).toEqual([]);

		const proxySrc = join(repoRoot, 'packages/composer-proxy/src');
		const files = walkSourceFiles(proxySrc);
		expect(files.length).toBeGreaterThanOrEqual(3);
		const forbiddenProxyTokens = [
			'better-auth',
			'@better-auth',
			'drizzle-orm',
			'sign-in-core',
			'SignInJwks',
			legacyToolAccessUiPackage,
			legacyJsonRenderPackage,
			'tool-access-ui',
			'person-link',
		];
		for (const file of files) {
			const contents = stripComments(readFileSync(file, 'utf8'));
			expect(
				findForbiddenComposerProxyImports(contents),
				`${file} must not import auth, jwks, or c8 modules in stateless composer-proxy`,
			).toEqual([]);
			for (const token of forbiddenProxyTokens) {
				expect(
					contents,
					`${file} must not import or reference ${token} in stateless composer-proxy`,
				).not.toContain(token);
			}
		}
	});
});
