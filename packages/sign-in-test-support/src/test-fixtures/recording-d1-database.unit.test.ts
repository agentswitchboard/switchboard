import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { PreparedDriverCall } from '#sign-in-test-support/test-fixtures/database-fault-identity';
import * as databaseProofHolds from '#sign-in-test-support/test-fixtures/database-proof-holds';
import {
	handleDatabaseProofControl,
	recordingD1Database,
} from '#sign-in-test-support/test-fixtures/recording-d1-database';

const memberQuery = 'select "name", "email", "role" from "member" where "organizationId" = ?';
const userQuery = 'select "id" from "user" where "id" = ?';

function unexpectedDriverCall(): never {
	throw new Error('The batch must execute through the underlying batch driver');
}

function emptyResult<TValue>(): D1Result<TValue> {
	return {
		success: true,
		results: [],
		meta: {
			duration: 0,
			size_after: 0,
			rows_read: 0,
			rows_written: 0,
			last_row_id: 0,
			changed_db: false,
			changes: 0,
		},
	};
}

function driverFixture(run: () => Promise<void>): {
	readonly binding: AuthWorkerEnv['DB'];
	readonly batchRoutes: string[];
	readonly prepared: D1PreparedStatement[];
} {
	const batchRoutes: string[] = [];
	const prepared: D1PreparedStatement[] = [];
	function prepare(_query: string): D1PreparedStatement {
		const statement: D1PreparedStatement = {
			bind: (..._values: unknown[]): D1PreparedStatement => statement,
			first: unexpectedDriverCall,
			run: unexpectedDriverCall,
			all: unexpectedDriverCall,
			raw: unexpectedDriverCall,
		};
		prepared.push(statement);
		return statement;
	}
	function batchRunner(route: string): D1DatabaseSession['batch'] {
		return async <TValue>(statements: D1PreparedStatement[]): Promise<D1Result<TValue>[]> => {
			batchRoutes.push(route);
			expect(statements).toEqual(prepared);
			await run();
			return statements.map(() => emptyResult<TValue>());
		};
	}
	return {
		batchRoutes,
		prepared,
		binding: {
			prepare,
			batch: batchRunner('binding'),
			exec: unexpectedDriverCall,
			dump: unexpectedDriverCall,
			withSession: () => ({
				prepare,
				batch: batchRunner('session'),
				getBookmark: () => null,
			}),
		},
	};
}

beforeEach(async () => {
	await handleDatabaseProofControl(
		new Request('https://proof.invalid/__auth-proof/database-control', {
			method: 'POST',
			body: JSON.stringify({ kind: 'reset-proof-state' }),
		}),
	);
});

afterEach(() => vi.restoreAllMocks());

it.each(['binding', 'session'] as const)(
	'holds the %s batch before the driver and observes every read after the driver resolves',
	async (route) => {
		// Arrange: both observers can hold the real wrapper at an event barrier.
		const events: string[] = [];
		const beforeEntered = Promise.withResolvers<'before'>();
		const releaseBefore = Promise.withResolvers<void>();
		const driverEntered = Promise.withResolvers<'driver'>();
		const releaseDriver = Promise.withResolvers<void>();
		const driverResolved = Promise.withResolvers<'driver-resolved'>();
		const afterEntered = Promise.withResolvers<'after'>();
		const releaseAfter = Promise.withResolvers<void>();
		const beforeRead = vi.fn(async (call: PreparedDriverCall): Promise<void> => {
			events.push(`before:${call.query}`);
			beforeEntered.resolve('before');
			await releaseBefore.promise;
		});
		const afterRead = vi.fn(async (call: PreparedDriverCall): Promise<void> => {
			events.push(`after:${call.query}`);
			afterEntered.resolve('after');
			await releaseAfter.promise;
		});
		vi.spyOn(databaseProofHolds, 'createDatabaseReadHold').mockReturnValue({
			beforeRead,
			afterRead,
		});
		const driver = driverFixture(async () => {
			events.push('driver-start');
			driverEntered.resolve('driver');
			await releaseDriver.promise;
			events.push('driver-resolved');
			driverResolved.resolve('driver-resolved');
		});
		const afterDriverRead = vi.fn(async (query: string): Promise<void> => {
			events.push(`driver-read:${query}`);
		});
		const recorded = recordingD1Database(
			driver.binding,
			{ kind: 'none' },
			() => null,
			afterDriverRead,
		);
		const database = route === 'binding' ? recorded : recorded.withSession('first-primary');
		const statements = [
			database.prepare(memberQuery).bind('organization'),
			database.prepare(userQuery).bind('person'),
		];
		const finished = Promise.withResolvers<'finished'>();
		const pending = database.batch(statements).then((result) => {
			finished.resolve('finished');
			return result;
		});
		try {
			// Act / Assert: a missing beforeRead reaches the driver and fails immediately.
			expect(await Promise.race([beforeEntered.promise, driverEntered.promise])).toBe('before');
			expect(driver.batchRoutes).toEqual([]);
			expect(afterRead).not.toHaveBeenCalled();
			releaseBefore.resolve();
			await driverEntered.promise;
			expect(beforeRead.mock.calls.map(([call]) => call.parameters)).toEqual([
				['organization'],
				['person'],
			]);
			expect(afterRead).not.toHaveBeenCalled();
			releaseDriver.resolve();
			await driverResolved.promise;
			// A missing afterRead completes the batch instead of entering its barrier.
			expect(await Promise.race([afterEntered.promise, finished.promise])).toBe('after');
			expect(afterDriverRead).not.toHaveBeenCalled();
			releaseAfter.resolve();
			expect(await pending).toEqual([emptyResult(), emptyResult()]);
			expect(driver.batchRoutes).toEqual([route]);
			expect(events).toEqual([
				`before:${memberQuery}`,
				`before:${userQuery}`,
				'driver-start',
				'driver-resolved',
				`after:${memberQuery}`,
				`after:${userQuery}`,
				`driver-read:${memberQuery}`,
				`driver-read:${userQuery}`,
			]);
		} finally {
			releaseBefore.resolve();
			releaseDriver.resolve();
			releaseAfter.resolve();
			await pending;
		}
	},
);

it.each(['binding', 'session'] as const)(
	'records and rethrows %s batch driver failures for every entry',
	async (route) => {
		const beforeRead = vi.fn(async (_call: PreparedDriverCall): Promise<void> => undefined);
		const afterRead = vi.fn(async (_call: PreparedDriverCall): Promise<void> => undefined);
		vi.spyOn(databaseProofHolds, 'createDatabaseReadHold').mockReturnValue({
			beforeRead,
			afterRead,
		});
		const failure = new Error('Unique constraint failed in the driver batch');
		const driver = driverFixture(async () => {
			throw failure;
		});
		const afterDriverRead = vi.fn(async (_query: string): Promise<void> => undefined);
		const recorded = recordingD1Database(
			driver.binding,
			{ kind: 'none' },
			() => null,
			afterDriverRead,
		);
		const database = route === 'binding' ? recorded : recorded.withSession('first-primary');
		const statements = [
			database.prepare(memberQuery).bind('organization'),
			database.prepare(userQuery).bind('person'),
		];

		await expect(database.batch(statements)).rejects.toBe(failure);
		expect(beforeRead).toHaveBeenCalledTimes(2);
		expect(afterRead).not.toHaveBeenCalled();
		expect(afterDriverRead).not.toHaveBeenCalled();
		const response = await handleDatabaseProofControl(
			new Request('https://proof.invalid/__auth-proof/database-control'),
		);
		if (response === null) throw new Error('Missing database proof response');
		expect(await response.json()).toMatchObject({
			driverFailures: [
				{ operation: 'select', table: 'member', reason: 'unique-key' },
				{ operation: 'select', table: 'user', reason: 'unique-key' },
			],
		});
	},
);
