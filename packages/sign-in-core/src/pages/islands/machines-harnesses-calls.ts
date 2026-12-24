import {
	machineHarnessSnapshotSchema,
	type MachineHarnessSnapshotView,
} from '@agent-collaboration/switchboard-auth-ui/machines';

import type {
	MachineHandoffPublicKeyWire,
	MachineHarnessSnapshotWire,
	PersonLinkCallBody,
	SetMachineProfilePolicyRefusal,
} from '#sign-in-core/person-link/person-link-calls';

import type { ConfirmSecondFactor } from './organization-admin-calls';
import { readHarnessPages, type HarnessReader } from './person-machines-calls';

export type MachineHarnessInventory =
	| {
			readonly kind: 'loaded';
			readonly snapshotsByMachineId: Readonly<
				Record<string, readonly MachineHarnessSnapshotView[]>
			>;
			readonly handoffKeyByMachineId: Readonly<Record<string, MachineHandoffPublicKeyWire | null>>;
	  }
	| { readonly kind: 'unavailable'; readonly message: string };

export function toMachineHarnessSnapshotView(
	wire: MachineHarnessSnapshotWire,
): MachineHarnessSnapshotView {
	const { machineId, enrollmentId, harness, snapshotRevision, observedAtMs, scopeKey } = wire;
	const { exhaustionEpisodeStateTag, ...counts } = wire.exhaustion;
	return machineHarnessSnapshotSchema.parse({
		machineId,
		enrollmentId,
		harness,
		snapshotRevision,
		observedAtMs,
		scopeKey,
		profiles: wire.profiles.map(({ principalState: _, ...profile }) => profile),
		exhaustion: { ...counts, exhaustionEpisodeState: exhaustionEpisodeStateTag },
	});
}

const unavailable = {
	kind: 'unavailable',
	message: 'Harness accounts could not be loaded. Refresh to try again.',
} as const;
export async function loadMachineHarnessSnapshots(
	input: HarnessReader & { readonly nextId: () => string },
): Promise<MachineHarnessInventory> {
	try {
		const rows = await readHarnessPages(input);
		if (!rows) return unavailable;
		const snapshotsByMachineId: Record<string, MachineHarnessSnapshotView[]> = {};
		const handoffKeyByMachineId: Record<string, MachineHandoffPublicKeyWire | null> = {};
		for (const row of rows) {
			const { machineId, handoffKey } = row;
			const prior = handoffKeyByMachineId[machineId];
			if (
				prior !== undefined &&
				(prior?.kid !== handoffKey?.kid ||
					prior?.enrollmentId !== handoffKey?.enrollmentId ||
					prior?.mlDsa65PublicKeyB64 !== handoffKey?.mlDsa65PublicKeyB64)
			)
				return unavailable;
			if (handoffKey && handoffKey.enrollmentId !== row.enrollmentId) return unavailable;
			handoffKeyByMachineId[machineId] = handoffKey;
			(snapshotsByMachineId[machineId] ??= []).push(toMachineHarnessSnapshotView(row));
		}
		return { kind: 'loaded', snapshotsByMachineId, handoffKeyByMachineId };
	} catch {
		return unavailable;
	}
}
const refusalWords = {
	notPermitted: 'You cannot change policies on this Mac.',
	authorityLapsed: 'Your access changed. Sign in again.',
	notMachineOwner: 'Only the machine owner can change harness policies on this Mac.',
	secondFactorRequired: 'Confirm your identity to change this policy.',
	machineNotFound: 'Mac not found. Refresh the list.',
	machineOffline: 'This Mac is offline. Reconnect it to update harness policies.',
	machineCapabilityUnsupported: 'This Mac does not support harness policy changes.',
	invalidWeeklyQuotaFloor: 'Choose a weekly quota floor from 0% to 15%.',
	cursorFloorUnsupported: 'Cursor does not support a weekly quota floor.',
	profileNotFound: 'Profile not found. Refresh the list.',
} satisfies Record<SetMachineProfilePolicyRefusal['kind'], string>;
export async function setMachineProfilePolicyWithStepUp(
	input: HarnessReader &
		Omit<PersonLinkCallBody<'setMachineProfilePolicy'>, 'operationId'> & {
			readonly nextId: () => string;
			readonly confirmSecondFactor: ConfirmSecondFactor;
		},
): Promise<{ kind: 'applied' } | { kind: 'failed'; message: string }> {
	const { machineId, harness, profileId, weeklyQuotaFloorBps, creditPolicy } = input;
	const failure = {
		kind: 'failed',
		message: 'Could not confirm the policy change. Refresh the list.',
	} as const;
	try {
		const result = await input.link.call(
			{
				call: 'setMachineProfilePolicy',
				body: {
					operationId: input.nextId(),
					machineId,
					harness,
					profileId,
					...(creditPolicy === undefined ? {} : { creditPolicy }),
					...(weeklyQuotaFloorBps === undefined ? {} : { weeklyQuotaFloorBps }),
				},
			},
			input.confirmSecondFactor,
			input.shouldContinue,
		);
		if (result.kind !== 'answered') return failure;
		if (result.answer.result === 'refused')
			return { kind: 'failed', message: refusalWords[result.answer.reason.kind] };
		return result.answer.profileId === profileId ? { kind: 'applied' } : failure;
	} catch {
		return failure;
	}
}
