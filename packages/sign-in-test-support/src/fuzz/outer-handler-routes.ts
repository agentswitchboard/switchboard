import { isPublicSignInRoute } from '@agent-collaboration/sign-in-core';
import ts from 'typescript';

import {
	discoverRoutesInSource,
	probedHttpMethods,
	reachableOuterRoutes,
	type DiscoveredHandlerRoutes,
	type OuterRouteIdentity,
} from '#sign-in-test-support/fuzz/handler-route-discovery';
import { withSampleApprovalRequestId } from '#sign-in-test-support/fuzz/request-families/shell-approvals';
import {
	isPathname,
	resolveDeclaration,
	unwrapExpression,
} from '#sign-in-test-support/fuzz/route-ast';
import { staticMethodsForPath } from '#sign-in-test-support/fuzz/static-route-dispatch';

const outerHandlerFiles = [
	'packages/sign-in-core/src/response-release/sign-in-request-handler.ts',
	'packages/sign-in-core/src/better-auth/sign-in-http-handler.ts',
	'packages/sign-in-core/src/response-release/machine-device-response.ts',
] as const;

function stringLiteralValue(
	expression: ts.Expression,
	checker: ts.TypeChecker,
): string | undefined {
	const current = unwrapExpression(expression);
	if (ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current))
		return current.text;
	if (ts.isIdentifier(current)) {
		const declaration = resolveDeclaration(current, checker);
		if (
			declaration !== undefined &&
			ts.isVariableDeclaration(declaration) &&
			declaration.initializer !== undefined
		) {
			const initializer = unwrapExpression(declaration.initializer);
			if (ts.isStringLiteral(initializer) || ts.isNoSubstitutionTemplateLiteral(initializer))
				return initializer.text;
		}
	}
	return undefined;
}

function containsRoutePredicateCall(node: ts.Node): boolean {
	if (
		ts.isCallExpression(node) &&
		ts.isIdentifier(node.expression) &&
		node.expression.text === 'isPublicSignInRoute'
	)
		return true;
	return (
		ts.forEachChild(node, (child) => (containsRoutePredicateCall(child) ? true : undefined)) ===
		true
	);
}

/**
 * Literal paths dispatched directly by the outer responder before `isPublicSignInRoute` (for
 * example `POST /api/ui/compose`, whose method guard is read by `staticMethodsForPath`). Walking
 * stops at `isPublicSignInRoute` so deployment-gated routes remain excluded.
 */
function discoverPrePredicateOuterPaths(): ReadonlySet<string> {
	const { responder, checker } = discoverOuterResponder();
	const body = responder.body;
	const paths = new Set<string>();
	if (body === undefined || !ts.isBlock(body)) return paths;

	function collectPathGuards(expression: ts.Expression): void {
		const current = unwrapExpression(expression);
		if (
			ts.isBinaryExpression(current) &&
			current.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
		) {
			for (const [subject, other] of [
				[current.left, current.right],
				[current.right, current.left],
			] as const) {
				if (isPathname(subject)) {
					const literal = stringLiteralValue(other, checker);
					if (literal !== undefined) paths.add(literal);
				}
			}
			return;
		}
		if (
			ts.isBinaryExpression(current) &&
			(current.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
				current.operatorToken.kind === ts.SyntaxKind.BarBarToken)
		) {
			collectPathGuards(current.left);
			collectPathGuards(current.right);
		}
	}

	function walk(statements: readonly ts.Statement[]): boolean {
		for (const statement of statements) {
			if (ts.isBlock(statement)) {
				if (walk(statement.statements)) return true;
				continue;
			}
			if (ts.isTryStatement(statement)) {
				if (walk(statement.tryBlock.statements)) return true;
				continue;
			}
			if (containsRoutePredicateCall(statement)) return true;
			if (ts.isIfStatement(statement)) {
				collectPathGuards(statement.expression);
			}
		}
		return false;
	}

	walk(body.statements);
	return paths;
}

let cachedPrePredicateOuterPaths: ReadonlySet<string> | undefined;
function prePredicateOuterPaths(): ReadonlySet<string> {
	cachedPrePredicateOuterPaths ??= discoverPrePredicateOuterPaths();
	return cachedPrePredicateOuterPaths;
}

/**
 * The host route inventory uses the same enabled machine configuration as the request campaign. A
 * classified template is asked at its sample instance (the D118 deeplink admits only a canonical
 * UUIDv7 segment), while the admitted pair keeps the template path.
 */
function isFuzzHostRoute(pathname: string, method: string): boolean {
	return (
		isPublicSignInRoute(withSampleApprovalRequestId(pathname), method, true) ||
		prePredicateOuterPaths().has(pathname)
	);
}

/**
 * Any route the Worker entry answers itself, before the sign-in core's HTTP route predicate: a
 * call to a link carrier like the retired `forwardWorkerMachineLink` (H1). There is none now.
 */
export function discoverWorkerOuterRoutes(): readonly OuterRouteIdentity[] {
	const root = 'packages/sign-in-host-cloudflare';
	const config = ts.readConfigFile(`${root}/tsconfig.json`, (path) => ts.sys.readFile(path));
	const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
	const program = ts.createProgram(parsed.fileNames, parsed.options);
	const checker = program.getTypeChecker();
	const entry = program.getSourceFile(`${root}/src/index.ts`);
	if (entry === undefined) throw new Error('Worker entry is missing from the route inventory');
	const routes: OuterRouteIdentity[] = [];
	function visitEntry(node: ts.Node): void {
		if (
			ts.isCallExpression(node) &&
			ts.isIdentifier(node.expression) &&
			node.expression.text === 'forwardWorkerMachineLink'
		) {
			const helper = resolveDeclaration(node.expression, checker);
			if (helper === undefined || !ts.isFunctionDeclaration(helper) || helper.body === undefined)
				throw new Error('Worker link dispatch has no readable implementation');
			const selectors: string[] = [];
			const methods: string[] = [];
			function visitDispatch(candidate: ts.Node): void {
				if (
					ts.isCallExpression(candidate) &&
					ts.isPropertyAccessExpression(candidate.expression) &&
					candidate.expression.name.text === 'startsWith'
				) {
					const argument = candidate.arguments[0];
					const prefix = argument === undefined ? undefined : resolveDeclaration(argument, checker);
					if (
						prefix === undefined ||
						!ts.isVariableDeclaration(prefix) ||
						prefix.initializer === undefined ||
						!ts.isStringLiteral(prefix.initializer)
					)
						throw new Error('Worker link dispatch needs a literal prefix');
					selectors.push(prefix.initializer.text);
				}
				if (
					ts.isBinaryExpression(candidate) &&
					ts.isPropertyAccessExpression(candidate.left) &&
					candidate.left.name.text === 'method' &&
					candidate.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken &&
					ts.isStringLiteral(candidate.right)
				)
					methods.push(candidate.right.text);
				ts.forEachChild(candidate, visitDispatch);
			}
			visitDispatch(helper.body);
			const [prefix] = selectors;
			const [method] = methods;
			if (
				selectors.length !== 1 ||
				methods.length !== 1 ||
				prefix === undefined ||
				method === undefined
			)
				throw new Error('Worker link dispatch needs one literal prefix and method');
			routes.push({ method, path: `${prefix}{organization_id}` });
		}
		ts.forEachChild(node, visitEntry);
	}
	visitEntry(entry);
	return routes;
}

/** Discover the literal paths and prefixes of both outer handlers, through the compiler (run from the workspace root). */
export function discoverOuterHandlerRoutes(): readonly DiscoveredHandlerRoutes[] {
	const config = ts.readConfigFile('packages/sign-in-core/tsconfig.json', (path) =>
		ts.sys.readFile(path),
	);
	if (config.error !== undefined)
		throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
	const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, 'packages/sign-in-core');
	const program = ts.createProgram(parsed.fileNames, parsed.options);
	const scannedFileNames = outerHandlerFiles.map((file) => {
		const source = program.getSourceFile(file);
		if (source === undefined) throw new Error(`Handler source not found: ${file}`);
		return source.fileName;
	});
	return outerHandlerFiles.map((file) => {
		const source = program.getSourceFile(file);
		if (source === undefined) throw new Error(`Handler source not found: ${file}`);
		return discoverRoutesInSource(source, program.getTypeChecker(), {
			scannedFiles: scannedFileNames,
		});
	});
}

/** The method and path pairs the real outer route predicate admits among the discovered paths and the classified ones. */
export function actualOuterRoutes(
	classifiedPaths: readonly string[],
): readonly OuterRouteIdentity[] {
	return reachableOuterRoutes(
		[...discoverOuterHandlerRoutes().flatMap((routes) => routes.paths), ...classifiedPaths],
		isFuzzHostRoute,
	);
}

/**
 * The request a method is probed with: a well-formed one of its kind (a body-carrying method gets a
 * JSON body, a content type and the issuer's origin), so a route that refuses a plain request the
 * same way for every method (say, 403 to a non-POST and to a POST without an origin)
 * still answers differently once a real POST of that kind arrives.
 */
export function outerProbeInit(method: string, issuerOrigin: string): RequestInit {
	return ['POST', 'PUT', 'PATCH'].includes(method)
		? {
				method,
				headers: { 'content-type': 'application/json', origin: issuerOrigin },
				body: '{}',
			}
		: { method };
}

/**
 * The pairs the outer handler serves. Where the real predicate admits a path under only some
 * methods, those pairs are exact. Where it admits a path under every method (the handler decides
 * downstream), each method is asked of the live host with a well-formed request of its kind and
 * compared with the answer to a method that is not served on that path: a pair that answers
 * differently is served, a pair that answers alike is not a route. PUT is the reference, PATCH the
 * reference for PUT itself.
 */
export async function servedOuterRoutes(props: {
	readonly classifiedPaths: readonly string[];
	/** The answer (status and body) of the live host to a method and path, asked with this request. */
	readonly answer: (route: OuterRouteIdentity, init: RequestInit) => Promise<string>;
	readonly issuerOrigin: string;
	/** The route predicate asked; the real one unless a unit test injects another. */
	readonly isPublicRoute?: (pathname: string, method: string) => boolean;
}): Promise<readonly OuterRouteIdentity[]> {
	const admitted = reachableOuterRoutes(
		[...discoverOuterHandlerRoutes().flatMap((routes) => routes.paths), ...props.classifiedPaths],
		props.isPublicRoute ?? isFuzzHostRoute,
	);
	const ask = (route: OuterRouteIdentity): Promise<string> =>
		props.answer(route, outerProbeInit(route.method, props.issuerOrigin));
	const served: OuterRouteIdentity[] = [];
	for (const path of new Set(admitted.map((route) => route.path))) {
		const pairs = admitted.filter((route) => route.path === path);
		if (pairs.length < probedHttpMethods.length) {
			served.push(...pairs);
			continue;
		}
		const reference = await ask({ method: 'PUT', path });
		const secondReference = await ask({ method: 'PATCH', path });
		for (const route of pairs) {
			const against = route.method === 'PUT' ? secondReference : reference;
			if ((await ask(route)) !== against) served.push(route);
		}
	}
	return served;
}

/**
 * For every path the predicate admits under every method, the methods the live host serves must be
 * exactly the methods the classification names (a classified method that is not served is stale, a
 * served method that is not classified is missing), except a documented admitted-but-unserved row.
 */
export function ambiguousMethodMismatches(props: {
	readonly served: readonly OuterRouteIdentity[];
	readonly classification: readonly {
		readonly method: string;
		readonly path: string;
		readonly documentedAnswers: readonly number[];
	}[];
	readonly admitted: readonly OuterRouteIdentity[];
}): readonly string[] {
	const ambiguousPaths = new Set(
		[...new Set(props.admitted.map((route) => route.path))].filter(
			(path) =>
				props.admitted.filter((route) => route.path === path).length === probedHttpMethods.length,
		),
	);
	const mismatches: string[] = [];
	for (const path of ambiguousPaths) {
		const servedMethods = new Set(
			props.served.filter((route) => route.path === path).map((route) => route.method),
		);
		const classifiedMethods = new Set(
			props.classification
				.filter(
					(row) =>
						row.path === path &&
						!row.documentedAnswers.every((status) => status === 404 || status === 429),
				)
				.map((row) => row.method),
		);
		for (const method of servedMethods)
			if (!classifiedMethods.has(method))
				mismatches.push(`${method} ${path}: served, not classified`);
		for (const method of classifiedMethods)
			if (!servedMethods.has(method)) mismatches.push(`${method} ${path}: classified, not served`);
	}
	return mismatches;
}

/** The request responder of the outer handler: the function that asks the public route predicate. */
export function discoverOuterResponder(): {
	readonly responder: ts.FunctionLikeDeclaration;
	readonly checker: ts.TypeChecker;
} {
	const config = ts.readConfigFile('packages/sign-in-core/tsconfig.json', (path) =>
		ts.sys.readFile(path),
	);
	const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, 'packages/sign-in-core');
	const program = ts.createProgram(parsed.fileNames, parsed.options);
	// The checker binds the files, which sets the parent links the climb below needs.
	const checker = program.getTypeChecker();
	const source = program.getSourceFile(outerHandlerFiles[1]);
	if (source === undefined) throw new Error(`Handler source not found: ${outerHandlerFiles[1]}`);
	let responder: ts.FunctionLikeDeclaration | undefined;
	const visit = (node: ts.Node): void => {
		if (
			ts.isCallExpression(node) &&
			ts.isIdentifier(node.expression) &&
			node.expression.text === 'isPublicSignInRoute'
		) {
			let owner: ts.Node | undefined = node.parent;
			while (owner !== undefined && !ts.isFunctionLike(owner)) owner = owner.parent;
			if (owner !== undefined && ts.isFunctionLike(owner))
				responder = owner as ts.FunctionLikeDeclaration;
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	if (responder === undefined) throw new Error('Unsupported route predicate form: no responder');
	return { responder, checker };
}

/** A provider path template (`/a/:id`) against a concrete path, segment by segment. */
function providerPathMatches(template: string, path: string): boolean {
	const templateSegments = template.split('/');
	const pathSegments = path.split('/');
	return (
		templateSegments.length === pathSegments.length &&
		templateSegments.every(
			(segment, index) => segment.startsWith(':') || segment === pathSegments[index],
		)
	);
}

/**
 * The method and path pairs the handlers' own code serves, the coverage authority. A path the
 * predicate admits under some methods is exact. A path admitted under every method is served under
 * the methods the handler dispatch names (comparisons and tables, read from the source); where the
 * handler names none, the provider router decides and its installed endpoint methods apply.
 */
export function staticServedOuterRoutes(props: {
	readonly responder: ts.FunctionLikeDeclaration;
	readonly checker: ts.TypeChecker;
	readonly admitted: readonly OuterRouteIdentity[];
	readonly providerRoutes: readonly OuterRouteIdentity[];
}): readonly OuterRouteIdentity[] {
	const served: OuterRouteIdentity[] = [];
	for (const path of new Set(props.admitted.map((route) => route.path))) {
		const pairs = props.admitted.filter((route) => route.path === path);
		if (pairs.length < probedHttpMethods.length) {
			served.push(...pairs);
			continue;
		}
		const handlerMethods = staticMethodsForPath({
			responder: props.responder,
			checker: props.checker,
			path: withSampleApprovalRequestId(path),
		}).methods;
		const methods =
			handlerMethods.size > 0
				? handlerMethods
				: new Set(
						props.providerRoutes
							.filter(
								(route) =>
									providerPathMatches(route.path, path) ||
									providerPathMatches(route.path.replace(/^\/api\/auth/u, ''), path),
							)
							.map((route) => route.method),
					);
		for (const method of probedHttpMethods) if (methods.has(method)) served.push({ method, path });
	}
	return served;
}

/**
 * Routes the provider serves from its request hook, not from an endpoint, so the installed endpoint
 * inventory cannot list them. The OAuth provider plugin answers the authorization-server metadata
 * at the issuer root for GET and HEAD and refuses every other method with 405 (`@better-auth/oauth-provider`
 * 1.7.11, `dist/authorize-CtCi8mAs.mjs` `handleIssuerMetadataRequest`, `authServerMetadataPaths`). HEAD is
 * a protocol alias of GET and is not a classified method; the discovered pair is GET.
 */
export const providerRequestHookRoutes: readonly OuterRouteIdentity[] = [
	{ method: 'GET', path: '/.well-known/oauth-authorization-server' },
];

/**
 * The live probe is a one-way cross-check of the static inventory: a pair the live host serves that
 * the static inventory lacks fails. A static pair the probe cannot tell from the reference answer is
 * not a mismatch (the probe is the weaker instrument there), so the reverse direction is not checked.
 */
export function liveServedButNotStatic(props: {
	readonly live: readonly OuterRouteIdentity[];
	readonly staticPairs: readonly OuterRouteIdentity[];
}): readonly string[] {
	const known = new Set(props.staticPairs.map((route) => `${route.method} ${route.path}`));
	return props.live
		.map((route) => `${route.method} ${route.path}`)
		.filter((key) => !known.has(key))
		.map((key) => `${key}: served by the live host, absent from the static inventory`);
}
