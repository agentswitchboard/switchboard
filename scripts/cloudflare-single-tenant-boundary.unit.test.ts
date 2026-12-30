import { globSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { resolveExternalWranglerConfig } from './deploy-cloudflare-sign-in.ts';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));

/** The complete set of bindings one public Worker may declare, at the root and in every environment. */
interface WorkerBindingPolicy {
	/** Service bindings, written `BINDING` or `BINDING/Entrypoint`. */
	readonly services?: readonly string[];
	readonly optionalServices?: readonly string[];
	readonly rateLimits?: readonly string[];
	readonly secrets?: readonly string[];
	readonly variables?: readonly string[];
	readonly databases?: readonly string[];
	/** Durable Object bindings, written `BINDING/ClassName`. */
	readonly durableObjects?: readonly string[];
	/** Every class a migration may name, including classes that no longer have a binding. */
	readonly migrationClasses?: readonly string[];
	readonly analyticsDatasets?: readonly string[];
	readonly environments?: readonly string[];
}

const signInTemplate = 'packages/sign-in-host-cloudflare/wrangler.example.jsonc';
const toolHostTemplate = 'packages/tool-host-cloudflare/wrangler.example.jsonc';
const portalTemplate = 'packages/tool-host-cloudflare/wrangler.mcp-portal.example.jsonc';
const appHostTemplate = 'packages/app-host-cloudflare/wrangler.example.jsonc';
const composerTemplate = 'packages/composer-proxy/wrangler.example.jsonc';
const helperFixture =
	'packages/tool-host-cloudflare/src/deployed-checks/test-helper-worker/test-fixtures/wrangler.helper-local.jsonc';

const workerBindingPolicies: Readonly<Record<string, WorkerBindingPolicy>> = {
	[appHostTemplate]: {
		services: ['AUTH_HTTP', 'AUTH_BFF/AuthBff', 'AUTH_JWKS/SignInJwks', 'COMPOSER_PROXY'],
		rateLimits: ['COMPOSER_REQUESTS'],
		secrets: ['APP_SESSION_KEYS', 'APP_OAUTH_CLIENT_SECRET'],
		variables: ['APP_CONFIGURATION'],
	},
	[composerTemplate]: { secrets: ['OPENROUTER_API_KEY'] },
	[signInTemplate]: {
		services: ['CENTRAL'],
		optionalServices: ['VAULT_OAUTH/VaultOAuth'],
		databases: ['DB'],
		rateLimits: ['SIGN_IN_ATTEMPTS', 'AUTH_REQUESTS', 'PERSON_LINK_TOKENS'],
		secrets: [
			'TURNSTILE_SECRET_KEY',
			'AUTH_SECRET',
			'GOOGLE_CLIENT_SECRET',
			'GITHUB_CLIENT_SECRET',
			'SIGN_IN_KEY_WRAP_KEKS',
		],
		variables: [
			'SIGN_IN_CONFIGURATION',
			'SIGN_IN_DB_IDENTITY',
			'GOOGLE_CLIENT_ID',
			'GITHUB_CLIENT_ID',
		],
		environments: ['staging', 'production'],
	},
	[toolHostTemplate]: {
		services: ['SIGN_IN/AgentClientManagement'],
		durableObjects: ['WORKSPACES/WorkspaceAuthority'],
		migrationClasses: ['OrganizationAuthorization', 'WorkspaceAuthority'],
		analyticsDatasets: ['CALL_ANALYTICS'],
		variables: [
			'MANAGEMENT_AUDIENCE',
			'WORKSPACE_CONFIGURATIONS',
			'SIGN_IN_ISSUER',
			'SIGN_IN_JWKS_URL',
			'TOOL_PORTAL_ORIGIN',
		],
	},
	[portalTemplate]: { services: ['VAULT_DISPATCH/VaultDispatch'] },
	[helperFixture]: {
		durableObjects: ['WORKSPACES/WorkspaceAuthority', 'OBSERVATIONS/TestObservations'],
		migrationClasses: ['OrganizationAuthorization', 'WorkspaceAuthority', 'TestObservations'],
	},
};

const classNames = z.array(z.string()).default([]);

/** Strict at every level that can grant reach, so an unlisted Wrangler key is a violation. */
const workerSectionSchema = z.strictObject({
	name: z.string(),
	$schema: z.string().optional(),
	main: z.string().optional(),
	compatibility_date: z.string().optional(),
	compatibility_flags: z.array(z.string()).optional(),
	observability: z.unknown().optional(),
	routes: z.unknown().optional(),
	workers_dev: z.literal(false),
	preview_urls: z.literal(false),
	services: z
		.array(
			z.strictObject({
				binding: z.string(),
				service: z.string(),
				entrypoint: z.string().optional(),
			}),
		)
		.default([]),
	ratelimits: z.array(z.looseObject({ name: z.string() })).default([]),
	secrets: z.strictObject({ required: z.array(z.string()) }).default({ required: [] }),
	vars: z.record(z.string(), z.unknown()).default({}),
	d1_databases: z.array(z.looseObject({ binding: z.string() })).default([]),
	durable_objects: z
		.strictObject({
			bindings: z.array(z.strictObject({ name: z.string(), class_name: z.string() })),
		})
		.default({ bindings: [] }),
	migrations: z
		.array(
			z.strictObject({
				tag: z.string(),
				new_sqlite_classes: classNames,
				new_classes: classNames,
				deleted_classes: classNames,
				renamed_classes: z.array(z.strictObject({ from: z.string(), to: z.string() })).default([]),
			}),
		)
		.default([]),
	analytics_engine_datasets: z.array(z.looseObject({ binding: z.string() })).default([]),
});
const workerTemplateSchema = z.looseObject({
	env: z.record(z.string(), z.unknown()).default({}),
});

function differenceFromAllowlist(
	kind: string,
	declared: readonly string[],
	required: readonly string[] = [],
	optional: readonly string[] = [],
): readonly string[] {
	return [
		...declared
			.filter(
				(name, index) =>
					![...required, ...optional].includes(name) || declared.indexOf(name) !== index,
			)
			.map((name) => `unlisted ${kind} ${name}`),
		...required.filter((name) => !declared.includes(name)).map((name) => `missing ${kind} ${name}`),
	];
}

function collectWorkerSectionViolations(
	section: unknown,
	policy: WorkerBindingPolicy,
	staticRoot = false,
): readonly string[] {
	const schema = staticRoot
		? workerSectionSchema.extend({
				assets: z.strictObject({ directory: z.literal(join(repositoryRoot, 'dist/public')) }),
			})
		: workerSectionSchema;
	const parsed = schema.safeParse(section);
	if (!parsed.success) {
		return parsed.error.issues.map((issue) =>
			['invalid', issue.path.join('.'), ...(issue.code === 'unrecognized_keys' ? issue.keys : [])]
				.filter((part) => part !== '')
				.join(' '),
		);
	}
	const worker = parsed.data;
	const migrationClasses = worker.migrations.flatMap((migration) => [
		...migration.new_sqlite_classes,
		...migration.new_classes,
		...migration.deleted_classes,
		...migration.renamed_classes.flatMap(({ from, to }) => [from, to]),
	]);
	return [
		...differenceFromAllowlist(
			'service',
			worker.services.map(({ binding, entrypoint }) =>
				entrypoint === undefined ? binding : `${binding}/${entrypoint}`,
			),
			policy.services,
			policy.optionalServices,
		),
		...differenceFromAllowlist(
			'rate limit',
			worker.ratelimits.map(({ name }) => name),
			policy.rateLimits,
		),
		...differenceFromAllowlist('secret', worker.secrets.required, policy.secrets),
		...differenceFromAllowlist('variable', Object.keys(worker.vars), policy.variables),
		...differenceFromAllowlist(
			'database',
			worker.d1_databases.map(({ binding }) => binding),
			policy.databases,
		),
		...differenceFromAllowlist(
			'Durable Object',
			worker.durable_objects.bindings.map(({ name, class_name }) => `${name}/${class_name}`),
			policy.durableObjects,
		),
		...differenceFromAllowlist(
			'migration class',
			[...new Set(migrationClasses)],
			policy.migrationClasses,
		),
		...differenceFromAllowlist(
			'analytics dataset',
			worker.analytics_engine_datasets.map(({ binding }) => binding),
			policy.analyticsDatasets,
		),
	];
}

/** Reads a template the way the deploy helper does, then checks its root and each environment. */
function collectSingleTenantTemplateViolations(path: string, jsoncText: string): readonly string[] {
	const policy = workerBindingPolicies[path];
	if (policy === undefined) return ['no single-tenant policy'];
	const { env, ...root } = workerTemplateSchema.parse(
		JSON.parse(resolveExternalWranglerConfig(jsoncText, repositoryRoot)),
	);
	return [
		...collectWorkerSectionViolations(
			root,
			policy,
			path === signInTemplate || path === appHostTemplate,
		).map((violation) => `root: ${violation}`),
		...differenceFromAllowlist('environment', Object.keys(env), policy.environments),
		...Object.entries(env).flatMap(([name, section]) =>
			collectWorkerSectionViolations(section, policy).map(
				(violation) => `env.${name}: ${violation}`,
			),
		),
	];
}

const runtimeGuardPath = 'packages/sign-in-host-cloudflare/src/worker-configuration.ts';
const runtimeGuardBindings = ['ORG_VAULT', 'BILLING_DB', 'TENANT_ROUTER', 'PORTAL_ADMIN'];
const privateCloudPackages = ['tool-vault-cloudflare', 'portal-admin-cloudflare'];
const privateCloudIdentifiers = [
	...runtimeGuardBindings,
	...privateCloudPackages,
	'OrgVaultDO',
	'SUBSCRIPTION_DB',
];

/** The runtime guard must name the bindings it refuses; no other source may name any of them. */
function collectPrivateCloudIdentifiers(path: string, sourceText: string): readonly string[] {
	const allowed = path === runtimeGuardPath ? runtimeGuardBindings : [];
	return privateCloudIdentifiers.filter(
		(identifier) => !allowed.includes(identifier) && sourceText.includes(identifier),
	);
}

function repositoryPaths(pattern: string): readonly string[] {
	return globSync(pattern, {
		cwd: repositoryRoot,
		exclude: ['**/node_modules/**', '**/dist/**'],
		withFileTypes: true,
	})
		.filter((entry) => entry.isFile())
		.map((entry) =>
			join(entry.parentPath, entry.name).slice(repositoryRoot.length).split(sep).join('/'),
		);
}

function repositoryText(path: string): string {
	return readFileSync(join(repositoryRoot, path), 'utf8');
}

describe('public Cloudflare Worker templates', () => {
	it('has a single-tenant policy for every Wrangler configuration in the repository', (): void => {
		// Git ignores the deployer's own private configuration by exact path.
		const ignoredPaths = new Set(repositoryText('.gitignore').split('\n'));
		const configurations = repositoryPaths('packages/**/wrangler*.{json,jsonc,toml}').filter(
			(path) => !ignoredPaths.has(path),
		);
		expect(new Set(configurations)).toEqual(new Set(Object.keys(workerBindingPolicies)));
	});

	it.each(Object.keys(workerBindingPolicies))('keeps %s single-tenant', (path: string): void => {
		expect(collectSingleTenantTemplateViolations(path, repositoryText(path))).toEqual([]);
	});

	it('accepts the optional vault callback service', (): void => {
		const text = repositoryText(signInTemplate).replace(
			'"services": [{ "binding": "CENTRAL",',
			'"services": [{ "binding": "VAULT_OAUTH", "service": "vault", "entrypoint": "VaultOAuth" }, { "binding": "CENTRAL",',
		);
		expect(text).toContain('"service": "vault"');
		expect(collectSingleTenantTemplateViolations(signInTemplate, text)).toEqual([]);
	});
});

describe('single-tenant template violations', () => {
	interface TemplateMutation {
		readonly name: string;
		readonly path: string;
		/** Where the section to change starts; the first match of `find` after it is replaced. */
		readonly within?: string;
		readonly find: string;
		readonly replacement: string;
		readonly violations: readonly string[];
	}

	const mutations: readonly TemplateMutation[] = [
		{
			name: 'a different static directory',
			path: signInTemplate,
			find: '"./dist/public"',
			replacement: '"./dist/private"',
			violations: ['root: invalid assets.directory'],
		},
		{
			name: 'an asset binding',
			path: appHostTemplate,
			find: '"directory": "./dist/public"',
			replacement: '"directory":"./dist/public","binding":"ASSETS"',
			violations: ['root: invalid assets binding'],
		},
		{
			name: 'assets on a non-asset Worker',
			path: composerTemplate,
			find: '"workers_dev": false',
			replacement: '"assets":{"directory":"./dist/public"},"workers_dev":false',
			violations: ['root: invalid assets'],
		},
		{
			name: 'an environment asset override',
			path: signInTemplate,
			within: '"staging": {',
			find: '"workers_dev": false',
			replacement: '"assets":{"directory":"./dist/public"},"workers_dev":false',
			violations: ['env.staging: invalid assets'],
		},
		{
			name: 'a workers.dev route at the root',
			path: composerTemplate,
			find: '"workers_dev": false',
			replacement: '"workers_dev": true',
			violations: ['root: invalid workers_dev'],
		},
		{
			name: 'a workers.dev route in staging',
			path: signInTemplate,
			within: '"staging": {',
			find: '"workers_dev": false',
			replacement: '"workers_dev": true',
			violations: ['env.staging: invalid workers_dev'],
		},
		{
			name: 'preview URLs left to the default in production',
			path: signInTemplate,
			within: '"production": {',
			find: '"preview_urls": false,',
			replacement: '',
			violations: ['env.production: invalid preview_urls'],
		},
		{
			name: 'an unlisted service in production',
			path: signInTemplate,
			within: '"production": {',
			find: '"services": [',
			replacement: '"services": [{ "binding": "TENANT_ROUTER", "service": "router" },',
			violations: ['env.production: unlisted service TENANT_ROUTER'],
		},
		{
			name: 'an unlisted database in production',
			path: signInTemplate,
			within: '"production": {',
			find: '"d1_databases": [',
			replacement: '"d1_databases": [{ "binding": "BILLING_DB" },',
			violations: ['env.production: unlisted database BILLING_DB'],
		},
		{
			name: 'the vault callback with another entrypoint',
			path: signInTemplate,
			within: '"staging": {',
			find: '"services": [',
			replacement:
				'"services": [{ "binding": "VAULT_OAUTH", "service": "vault", "entrypoint": "VaultAdmin" },',
			violations: ['env.staging: unlisted service VAULT_OAUTH/VaultAdmin'],
		},
		{
			name: 'a service that lost its entrypoint',
			path: portalTemplate,
			find: '"entrypoint": "VaultDispatch",',
			replacement: '',
			violations: [
				'root: unlisted service VAULT_DISPATCH',
				'root: missing service VAULT_DISPATCH/VaultDispatch',
			],
		},
		{
			name: 'an unlisted environment',
			path: composerTemplate,
			find: '"vars": {},',
			replacement:
				'"env": { "tenant": { "name": "t", "workers_dev": false, "preview_urls": false, "secrets": { "required": ["OPENROUTER_API_KEY"] } } },',
			violations: ['unlisted environment tenant'],
		},
		{
			name: 'an unlisted variable',
			path: composerTemplate,
			find: '"vars": {},',
			replacement: '"vars": { "TENANT_ID": "one" },',
			violations: ['root: unlisted variable TENANT_ID'],
		},
		{
			name: 'an unlisted secret',
			path: appHostTemplate,
			find: '"APP_SESSION_KEYS",',
			replacement: '"APP_SESSION_KEYS", "BILLING_API_KEY",',
			violations: ['root: unlisted secret BILLING_API_KEY'],
		},
		{
			name: 'a renamed rate limit',
			path: appHostTemplate,
			find: '"name": "COMPOSER_REQUESTS"',
			replacement: '"name": "TENANT_REQUESTS"',
			violations: [
				'root: unlisted rate limit TENANT_REQUESTS',
				'root: missing rate limit COMPOSER_REQUESTS',
			],
		},
		{
			name: 'an unlisted analytics dataset',
			path: toolHostTemplate,
			find: '"analytics_engine_datasets": [',
			replacement: '"analytics_engine_datasets": [{ "binding": "BILLING_USAGE" },',
			violations: ['root: unlisted analytics dataset BILLING_USAGE'],
		},
		{
			name: 'an unlisted Durable Object binding',
			path: toolHostTemplate,
			find: '"bindings": [',
			replacement: '"bindings": [{ "name": "ORG_VAULT", "class_name": "OrgVaultDO" },',
			violations: ['root: unlisted Durable Object ORG_VAULT/OrgVaultDO'],
		},
		{
			name: "another Worker's Durable Object behind a listed binding",
			path: toolHostTemplate,
			find: '"class_name": "WorkspaceAuthority"',
			replacement: '"class_name": "WorkspaceAuthority", "script_name": "private-cloud"',
			violations: ['root: invalid durable_objects.bindings.0 script_name'],
		},
		...[
			'"new_sqlite_classes": ["OrgVaultDO"]',
			'"new_classes": ["OrgVaultDO"]',
			'"deleted_classes": ["OrgVaultDO"]',
			'"renamed_classes": [{ "from": "OrgVaultDO", "to": "WorkspaceAuthority" }]',
			'"renamed_classes": [{ "from": "WorkspaceAuthority", "to": "OrgVaultDO" }]',
		].map((migration): TemplateMutation => ({
			name: `a migration-only class: ${migration}`,
			path: toolHostTemplate,
			find: '"migrations": [',
			replacement: `"migrations": [{ "tag": "v0", ${migration} },`,
			violations: ['root: unlisted migration class OrgVaultDO'],
		})),
		{
			name: 'a private-cloud class in the local helper',
			path: helperFixture,
			find: '"TestObservations"] }',
			replacement: '"TestObservations", "OrgVaultDO"] }',
			violations: ['root: unlisted migration class OrgVaultDO'],
		},
		...['kv_namespaces', 'dispatch_namespaces', 'queues'].map((key): TemplateMutation => ({
			name: `the unlisted binding kind ${key}`,
			path: portalTemplate,
			find: '"preview_urls": false,',
			replacement: `"preview_urls": false, "${key}": [],`,
			violations: [`root: invalid ${key}`],
		})),
	];

	it.each(mutations)(
		'rejects $name',
		({ path, within = '', find, replacement, violations }: TemplateMutation): void => {
			const text = repositoryText(path);
			const position = text.indexOf(find, text.indexOf(within));
			expect(position).toBeGreaterThan(-1);
			const changed = `${text.slice(0, position)}${replacement}${text.slice(position + find.length)}`;
			expect(collectSingleTenantTemplateViolations(path, changed)).toEqual(violations);
		},
	);
});

describe('private multi-tenant cloud code', () => {
	it('stays out of public packages, manifests and sources', (): void => {
		const packageDirectories = globSync('packages/*', { cwd: repositoryRoot });
		const sources = [
			...repositoryPaths('packages/*/package.json'),
			...repositoryPaths('packages/*/src/**'),
		].filter((path) => !/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path));
		expect(sources).toContain(runtimeGuardPath);

		expect(
			packageDirectories.filter((directory) =>
				privateCloudPackages.some((name) => directory.includes(name)),
			),
		).toEqual([]);
		expect(
			sources.flatMap((path) =>
				collectPrivateCloudIdentifiers(path, repositoryText(path)).map(
					(identifier) => `${path}: ${identifier}`,
				),
			),
		).toEqual([]);
	});

	it.each(privateCloudIdentifiers)('rejects %s in a public source', (identifier: string): void => {
		const sourceText = `export const planted = '${identifier}';`;
		expect(
			collectPrivateCloudIdentifiers('packages/tool-host-core/src/index.ts', sourceText),
		).toEqual([identifier]);
		expect(collectPrivateCloudIdentifiers(runtimeGuardPath, sourceText)).toEqual(
			runtimeGuardBindings.includes(identifier) ? [] : [identifier],
		);
	});
});
