import { createHash } from 'node:crypto';

import { signInSchema, type SignInDatabase } from '@agent-collaboration/sign-in-core';
import { getTableColumns, getTableName, sql, type SQL } from 'drizzle-orm';
import { getTableConfig, type SQLiteColumn, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import { z } from 'zod';

import { storedRowProjection } from '#sign-in-test-support/test-fixtures/stored-row-projection';

export type StoredRow = Readonly<Record<string, unknown>>;
export type RequestStorageSnapshot = Readonly<Record<string, readonly StoredRow[]>>;
export type SignInSchemaTableKey = keyof typeof signInSchema;

export interface CapturedRequestStorageRestore {
	readonly restoreSql: string;
	readonly rowCounts: Readonly<Record<string, number>>;
}

const signInTables = Object.entries(signInSchema);
const signInTableNames: readonly string[] = signInTables.map(([name]) => name);
const signInTableByKey = new Map<string, SQLiteTable>(signInTables);

/**
 * Explicit parent-before-child FK topological order covering every table in `signInSchema`.
 * Restores insert in this order; wipes delete in the reverse order (child-before-parent).
 */
export const signInSchemaRestoreOrder = [
	'user',
	'organization',
	'oauthResource',
	'verification',
	'signInKekGenerationReservations',
	'signInKekRotationOperations',
	'signInKekDualSlotState',
	'signInSigningKeyState',
	'signInSigningKeys',
	'signInSigningKeyOperations',
	'oauthClientAssertion',
	'deviceCode',
	'personCliDeviceCode',
	'signInAudit',
	'organizationAuthorizationRevisions',
	'personOrganizationAuthorizationRevisions',
	'session',
	'account',
	'twoFactor',
	'passkey',
	'member',
	'invitation',
	'oauthClient',
	'oauthClientResource',
	'oauthConsent',
	'oauthRefreshToken',
	'oauthAccessToken',
] as const satisfies readonly SignInSchemaTableKey[];

/**
 * Validate that a restore order matches `Object.keys(signInSchema)` with zero missing, extra,
 * or duplicate keys, and satisfies every foreign-key dependency parent-before-child.
 */
export function assertValidSignInSchemaRestoreOrder(order: readonly string[]): void {
	const seenKeys = new Set<string>();
	const duplicates: string[] = [];
	for (const key of order) {
		if (seenKeys.has(key)) duplicates.push(key);
		seenKeys.add(key);
	}
	if (duplicates.length > 0)
		throw new Error(`signInSchemaRestoreOrder contains duplicate keys: ${duplicates.join(', ')}`);

	const schemaKeys = new Set(Object.keys(signInSchema));
	const missing = [...schemaKeys].filter((key) => !seenKeys.has(key));
	const extra = [...seenKeys].filter((key) => !schemaKeys.has(key));
	if (missing.length > 0 || extra.length > 0)
		throw new Error(
			`signInSchemaRestoreOrder drifted from signInSchema (missing: [${missing.join(', ')}], extra: [${extra.join(', ')}])`,
		);

	const restoredTables = new Set<SQLiteTable>();
	for (const key of order) {
		const table = signInTableByKey.get(key);
		if (table === undefined)
			throw new Error(`signInSchemaRestoreOrder references unknown table key: ${key}`);
		for (const foreignKey of getTableConfig(table).foreignKeys) {
			const parentTable = foreignKey.reference().foreignTable;
			if (parentTable !== table && !restoredTables.has(parentTable))
				throw new Error(
					`signInSchemaRestoreOrder places child ${key} before parent ${getTableName(parentTable)}`,
				);
		}
		restoredTables.add(table);
	}
}

assertValidSignInSchemaRestoreOrder(signInSchemaRestoreOrder);

const signInRestoreTables: readonly (readonly [SignInSchemaTableKey, SQLiteTable])[] =
	signInSchemaRestoreOrder.map((name) => [name, signInSchema[name]] as const);
const signInRestoreTableNames: readonly string[] = signInRestoreTables.map(([name]) => name);

/** One sorted row list per table: the snapshot shape every assertion compares. */
function sortedRows(rows: readonly StoredRow[]): readonly StoredRow[] {
	return rows.toSorted((left, right) => rowBytes(left).localeCompare(rowBytes(right)));
}

/**
 * The reference reader: one `SELECT` per table. Each costs a round trip (about 10 ms on D1, which
 * runs statements one at a time), so cases use `readRequestStorageSnapshot`; this stays as the
 * definition its one-statement form must equal (request-storage-snapshot.host.e2e.test.ts).
 */
export async function readRequestStorageSnapshotPerTable(
	database: SignInDatabase,
): Promise<RequestStorageSnapshot> {
	const entries = await Promise.all(
		signInTables.map(async ([name, table]) => {
			const rows = z
				.array(z.record(z.string(), z.unknown()))
				.parse(await database.select(storedRowProjection(table)).from(table));
			return [name, sortedRows(rows)] as const;
		}),
	);
	return Object.fromEntries(entries);
}

/** A blob would need an explicit hex() projection; the schema has none, and this refuses one. */
function nonBlobColumns(table: SQLiteTable): SQLiteColumn[] {
	return Object.values(getTableColumns(table)).map((column) => {
		if (column.columnType.includes('Blob'))
			throw new Error(
				`Storage snapshot: blob column ${column.name} needs an explicit hex() projection`,
			);
		return column;
	});
}

/** The one result row of a statement whose columns are named by table: object or positional. */
async function readTableKeyedRow(
	database: SignInDatabase,
	statement: SQL,
	tableNames: readonly string[],
): Promise<Readonly<Record<string, unknown>>> {
	const rows: unknown = await database.all(statement);
	const first = z.array(z.unknown()).parse(rows)[0];
	if (Array.isArray(first))
		return Object.fromEntries(tableNames.map((name, index) => [name, first[index]]));
	return z.record(z.string(), z.unknown()).parse(first);
}

/**
 * Read every table, including credential and fence rows, in ONE statement: each table is a scalar
 * sub-select of `json_group_array(json_array(...columns))`, so a case pays one round trip instead of
 * 21 (about 11 ms instead of about 190 ms on D1). A single `UNION ALL` over the tables is refused by
 * D1 (too many compound terms), which is why the tables are columns of one row.
 */
export async function readRequestStorageSnapshot(
	database: SignInDatabase,
): Promise<RequestStorageSnapshot> {
	const statement = sql`select ${sql.join(
		signInTables.map(
			([name, table]) =>
				sql`(select json_group_array(json_array(${sql.join(nonBlobColumns(table), sql`, `)})) from ${table}) as ${sql.identifier(name)}`,
		),
		sql`, `,
	)}`;
	const row = await readTableKeyedRow(database, statement, signInTableNames);
	return Object.fromEntries(
		signInTables.map(([name, table]) => {
			const columns = nonBlobColumns(table);
			const values = z.array(z.array(z.unknown())).parse(JSON.parse(z.string().parse(row[name])));
			return [
				name,
				sortedRows(
					values.map((value) =>
						Object.fromEntries(columns.map((column, index) => [column.name, value[index]])),
					),
				),
			] as const;
		}),
	);
}

/** Row count of every table in one statement; the empty-baseline assertion reads this. */
export async function readRequestStorageRowCounts(
	database: SignInDatabase,
): Promise<Readonly<Record<string, number>>> {
	const statement = sql`select ${sql.join(
		signInTables.map(
			([name, table]) => sql`(select count(*) from ${table}) as ${sql.identifier(name)}`,
		),
		sql`, `,
	)}`;
	const row = await readTableKeyedRow(database, statement, signInTableNames);
	return Object.fromEntries(
		signInTables.map(([name]) => [name, z.number().int().nonnegative().parse(row[name])] as const),
	);
}

function quoteSqlIdentifier(identifier: string): string {
	return `"${identifier.replaceAll('"', '""')}"`;
}

function quotedSqlLiteralExpression(column: SQLiteColumn): SQL {
	// SQLite `quote(col)` preserves NULL, INTEGER, REAL and single-quoted TEXT exactly (for non-NUL
	// TEXT; embedded NUL bytes are rejected upfront by `assertNoEmbeddedNulTextColumns`).
	// Replacing LF/CR with SQLite `char(10)`/`char(13)` concatenation keeps every generated INSERT
	// strictly single-line (safe for D1 `exec()` line splitting and per-statement fallback splitting).
	return sql`replace(replace(quote(${column}), char(10), '''||char(10)||'''), char(13), '''||char(13)||''')`;
}

function sqlStringLiteral(value: string): SQL {
	return sql.raw(`'${value.replaceAll("'", "''")}'`);
}

/**
 * SQLite `quote()` truncates TEXT at embedded NUL bytes (`char(0)`). Reject any stored TEXT value
 * containing an embedded NUL before generating restore SQL, naming only `table.column`.
 */
async function assertNoEmbeddedNulTextColumns(database: SignInDatabase): Promise<void> {
	const statement = sql`select ${sql.join(
		signInRestoreTables.map(([name, table]) => {
			const checks = nonBlobColumns(table).map(
				(column) =>
					sql`case when exists(select 1 from ${table} where typeof(${column}) = 'text' and instr(${column}, char(0)) > 0) then ${sqlStringLiteral(column.name)} end`,
			);
			return sql`coalesce(${sql.join([...checks, sql`null`], sql`, `)}) as ${sql.identifier(name)}`;
		}),
		sql`, `,
	)}`;
	const row = await readTableKeyedRow(database, statement, signInRestoreTableNames);
	for (const [name] of signInRestoreTables) {
		const offendingColumn = row[name];
		if (typeof offendingColumn === 'string' && offendingColumn.length > 0)
			throw new Error(
				`Storage restore capture refused: embedded NUL byte in ${name}.${offendingColumn}`,
			);
	}
}

/**
 * Capture every existing row across all `signInSchema` tables in parent-before-child FK order as
 * exact, type-preserving SQLite `INSERT` statements using SQLite's native `quote(col)`.
 */
export async function captureRequestStorageRestoreSql(
	database: SignInDatabase,
): Promise<CapturedRequestStorageRestore> {
	await assertNoEmbeddedNulTextColumns(database);
	const statement = sql`select ${sql.join(
		signInRestoreTables.map(
			([name, table]) =>
				sql`(select json_group_array(json_array(${sql.join(
					nonBlobColumns(table).map(quotedSqlLiteralExpression),
					sql`, `,
				)})) from ${table}) as ${sql.identifier(name)}`,
		),
		sql`, `,
	)}`;
	const row = await readTableKeyedRow(database, statement, signInRestoreTableNames);
	const rowCounts = await readRequestStorageRowCounts(database);
	const insertStatements: string[] = [];
	for (const [name, table] of signInRestoreTables) {
		const columns = nonBlobColumns(table);
		const rawRows = z.array(z.array(z.string())).parse(JSON.parse(z.string().parse(row[name])));
		if (rawRows.length !== rowCounts[name])
			throw new Error(
				`Storage restore capture drift for ${name}: captured ${String(rawRows.length)} rows, counted ${String(rowCounts[name])}`,
			);
		if (rawRows.length === 0) continue;
		const sqlTableName = quoteSqlIdentifier(getTableName(table));
		const sqlColumns = columns.map((column) => quoteSqlIdentifier(column.name)).join(', ');
		for (const values of rawRows) {
			if (values.length !== columns.length)
				throw new Error(
					`Storage restore capture column count mismatch for ${name}: expected ${String(columns.length)}, got ${String(values.length)}`,
				);
			insertStatements.push(
				`INSERT INTO ${sqlTableName} (${sqlColumns}) VALUES (${values.join(', ')});`,
			);
		}
	}
	return { restoreSql: insertStatements.join('\n'), rowCounts };
}

function hasExec(client: unknown): client is { exec: (statements: string) => unknown } {
	return sqlClientSchema.safeParse(client).success;
}

const sqlClientSchema = z.object({
	exec: z.custom<(statements: string) => unknown>((value) => typeof value === 'function'),
});

function hasTransactionalExec(client: unknown): client is {
	exec: (statements: string) => unknown;
	transaction: (fn: () => void) => () => void;
} {
	return sqlTransactionClientSchema.safeParse(client).success;
}

const sqlTransactionClientSchema = z.object({
	exec: z.custom<(statements: string) => unknown>((value) => typeof value === 'function'),
	transaction: z.custom<(fn: () => void) => () => void>((value) => typeof value === 'function'),
});

const reverseRestoreTables: readonly SQLiteTable[] = signInRestoreTables
	.toReversed()
	.map(([, table]) => table);

function buildWipeAndRestoreScript(database: SignInDatabase, restoreSql: string): string {
	const deleteStatements = reverseRestoreTables.map(
		(table) => `${database.delete(table).toSQL().sql};`,
	);
	return [...deleteStatements, restoreSql].filter((part) => part.trim() !== '').join('\n');
}

/**
 * Delete every row of every table, in reverse FK order (child-before-parent). Where the driver
 * exposes `exec` (D1, better-sqlite3), one call runs all Drizzle-rendered `DELETE`s: about 5 ms
 * instead of about 225 ms for 21 statements; better-sqlite3 has it too. A driver without `exec`
 * deletes table by table. Test harness only: host code never runs `exec`
 * (openSignInDatabase forbids it), which is why this lives in test support.
 */
export async function wipeRequestStorage(database: SignInDatabase): Promise<void> {
	const client: unknown = Reflect.get(database, '$client');
	if (hasExec(client)) {
		// Called on the driver itself: a parsed copy would lose its `this`.
		// D1's exec is asynchronous (better-sqlite3's is not): wait, or the next read races it.
		await client.exec(
			reverseRestoreTables.map((table) => `${database.delete(table).toSQL().sql};`).join('\n'),
		);
		return;
	}
	for (const table of reverseRestoreTables) await database.delete(table);
}

/**
 * Wipe every table in reverse FK order (child-before-parent) and restore the captured SQLite
 * statements in parent-before-child order. Atomic via `client.transaction` on better-sqlite3,
 * D1's internal transaction on `client.exec`, and `BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK` on the
 * statement fallback. Failure diagnostics are sanitized so raw SQL and row values never leak.
 */
export async function wipeAndRestoreRequestStorage(
	database: SignInDatabase,
	restoreSql: string,
): Promise<void> {
	const client: unknown = Reflect.get(database, '$client');
	if (hasTransactionalExec(client)) {
		const script = buildWipeAndRestoreScript(database, restoreSql);
		try {
			const runAtomic = client.transaction(() => {
				client.exec(script);
			});
			runAtomic();
			return;
		} catch {
			throw new Error('S2 storage restore failed during exec');
		}
	}
	if (hasExec(client)) {
		const script = buildWipeAndRestoreScript(database, restoreSql);
		try {
			await client.exec(script);
			return;
		} catch {
			throw new Error('S2 storage restore failed during exec');
		}
	}
	const statements = restoreSql
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line !== '');
	let inTransaction = false;
	try {
		await database.run(sql.raw('BEGIN IMMEDIATE'));
		inTransaction = true;
		for (const table of reverseRestoreTables) await database.delete(table);
		for (const statement of statements) await database.run(sql.raw(statement));
		await database.run(sql.raw('COMMIT'));
		inTransaction = false;
	} catch {
		if (inTransaction) {
			try {
				await database.run(sql.raw('ROLLBACK'));
			} catch {
				// Ignore rollback failure and report the sanitized restore failure below.
			}
		}
		throw new Error('S2 storage restore failed during statement restore');
	}
}

export function rowBytes(row: StoredRow): string {
	return JSON.stringify(
		Object.fromEntries(
			Object.entries(row).toSorted(([left], [right]) => left.localeCompare(right)),
		),
	);
}

/** Failures name only the changed table; assertions must never print stored credentials. */
export function snapshotDigest(snapshot: unknown): string {
	return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

export function rowsAdded(props: {
	readonly before: readonly StoredRow[];
	readonly after: readonly StoredRow[];
}): readonly StoredRow[] {
	const before = new Set(props.before.map(rowBytes));
	return props.after.filter((row) => !before.has(rowBytes(row)));
}

export function storedCredentials(snapshot: RequestStorageSnapshot): readonly string[] {
	const columns = new Set([
		'token',
		'accessToken',
		'deviceCode',
		'refreshToken',
		'idToken',
		'clientSecret',
		'password',
		'privateKey',
		'secret',
		'backupCodes',
	]);
	return Object.values(snapshot).flatMap((rows) =>
		rows.flatMap((row) =>
			Object.entries(row).flatMap(([column, value]) =>
				columns.has(column) && typeof value === 'string' && value.length > 0 ? [value] : [],
			),
		),
	);
}
