import {
	deviceCode,
	personCliDeviceCode,
	type SignInDatabase,
} from '@agent-collaboration/sign-in-core';
import { eq } from 'drizzle-orm';

async function rejectsCollision(
	write: () => PromiseLike<unknown>,
	table: string,
): Promise<boolean> {
	try {
		await write();
		return false;
	} catch (error) {
		let cause: unknown = error;
		while (cause instanceof Error) {
			if (cause.message.includes('UNIQUE constraint failed: ' + table + '.userCode')) return true;
			cause = cause.cause;
		}
		throw error;
	}
}

export async function exerciseDeviceCodeConstraints(
	database: SignInDatabase,
): Promise<readonly boolean[]> {
	const shared = {
		status: 'pending',
		expiresAt: new Date(2208989400000),
		organizationId: '019a3dce-2000-7000-8000-000000000001',
	} as const;
	const machine = {
		...shared,
		id: '019a3dce-2000-7000-8000-000000000002',
		machineId: '019a3dce-2000-7000-8000-000000000003',
		machineLabel: 'Test',
		deviceCode: 'machine-device',
		userCode: 'ABCDEFGH',
	};
	const person = {
		...shared,
		id: '019a3dce-2000-7000-8000-000000000004',
		clientId: 'test-cli',
		resource: 'https://central.example.invalid/admin',
		scope: 'fleet:admin offline_access',
		createdAt: new Date(2208988800000),
		updatedAt: new Date(2208988800000),
		pollingInterval: 5000,
		deviceCode: 'person-device',
		userCode: 'JKLMNPQR',
	};
	await database.insert(deviceCode).values(machine);
	const machineFirst = await rejectsCollision(
		() => database.insert(personCliDeviceCode).values({ ...person, userCode: machine.userCode }),
		'personCliDeviceCode',
	);
	await database.insert(personCliDeviceCode).values(person);
	const personFirst = await rejectsCollision(
		() =>
			database.insert(deviceCode).values({
				...machine,
				id: '019a3dce-2000-7000-8000-000000000005',
				deviceCode: 'new-machine-device',
				userCode: person.userCode,
			}),
		'deviceCode',
	);
	const machineUpdate = await rejectsCollision(
		() =>
			database
				.update(deviceCode)
				.set({ userCode: person.userCode })
				.where(eq(deviceCode.id, machine.id)),
		'deviceCode',
	);
	const personUpdate = await rejectsCollision(
		() =>
			database
				.update(personCliDeviceCode)
				.set({ userCode: machine.userCode })
				.where(eq(personCliDeviceCode.id, person.id)),
		'personCliDeviceCode',
	);
	return [machineFirst, personFirst, machineUpdate, personUpdate];
}
