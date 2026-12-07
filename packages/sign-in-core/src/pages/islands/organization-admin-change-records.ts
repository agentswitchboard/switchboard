import { formatShortId, type AuditChangeRow } from '@agent-collaboration/switchboard-auth-ui/admin';

import type {
	AuditRecord,
	OrganizationWorkspace,
} from '#sign-in-core/person-link/person-link-calls';

/** How the admin page words central's change records: labels, times, actors and full lines. */

function eventLabelFor(kind: AuditRecord['kind']): string {
	switch (kind) {
		case 'organizationProvisioned':
			return 'Organization provisioned';
		case 'workspaceCreated':
			return 'Workspace created';
		case 'machineEnrolled':
			return 'Machine enrolled';
		case 'machineAllowanceChanged':
			return 'Machine allowance changed';
		case 'machineRevoked':
			return 'Machine revoked';
		case 'machineExpired':
			return 'Machine expired';
		case 'stampRenewed':
			return 'Stamp renewed';
		default:
			return kind satisfies never;
	}
}

const auditDateFormatter = new Intl.DateTimeFormat('en-US', {
	dateStyle: 'medium',
	timeStyle: 'short',
});

function formatAuditTime(createdAtMillis: number): string {
	const date = new Date(createdAtMillis);
	if (Number.isNaN(date.getTime())) return '';
	return auditDateFormatter.format(date);
}

function resolveAuditActor(
	origin: AuditRecord['origin'],
	viewerPersonId: string | undefined,
): { readonly actor: string; readonly actorResolved: boolean } {
	if (origin.kind === 'automatic') {
		return { actor: 'Central (automatic)', actorResolved: true };
	}
	if (origin.kind === 'signInProvisioning') {
		return { actor: 'Sign-in provisioning', actorResolved: true };
	}
	if (viewerPersonId !== undefined && origin.personId === viewerPersonId) {
		return { actor: 'You', actorResolved: true };
	}
	return {
		actor: formatShortId(origin.personId),
		actorResolved: false,
	};
}

function changeRecordParts(record: AuditRecord): {
	readonly time: string;
	readonly displayTime: string;
	readonly actor: string;
	readonly actorLabel: string;
	readonly eventLabel: string;
	readonly subject: string;
	readonly origin: string;
} {
	return {
		time: new Date(record.createdAtMillis).toISOString(),
		displayTime: formatAuditTime(record.createdAtMillis),
		actor:
			record.origin.kind === 'person'
				? record.origin.personId
				: record.origin.kind === 'automatic'
					? 'Central (automatic)'
					: 'Sign-in provisioning',
		actorLabel:
			record.origin.kind === 'person'
				? `Person ${record.origin.personId} · ${record.origin.permissionChecked}`
				: record.origin.kind === 'automatic'
					? 'Automatic in Central'
					: 'Sign-in provisioning',
		eventLabel: eventLabelFor(record.kind),
		subject:
			record.kind === 'machineAllowanceChanged'
				? `${record.machineId} ${record.workspaceId} (${record.state})`
				: record.targetId,
		origin:
			record.origin.kind === 'person'
				? ` by ${record.origin.personId} (${record.origin.permissionChecked})`
				: record.origin.kind === 'automatic'
					? ' automatically in Central'
					: ' by sign-in',
	};
}

/** One change record as a line: when, what, which subject, and on whose authority. */
export function describeChangeRecord(record: AuditRecord): string {
	const parts = changeRecordParts(record);
	return `${parts.time} ${record.kind} ${parts.subject}${parts.origin}`;
}

/**
 * Directory privacy (R8): drops every change record about a workspace hidden from this caller,
 * so neither its name nor its ID shows in the change records.
 */
export function changeRecordsVisibleWith(
	records: readonly AuditRecord[],
	hiddenWorkspaceIds: ReadonlySet<string>,
): readonly AuditRecord[] {
	if (hiddenWorkspaceIds.size === 0) return records;
	return records.filter((record) =>
		record.kind === 'machineAllowanceChanged'
			? !hiddenWorkspaceIds.has(record.workspaceId)
			: !hiddenWorkspaceIds.has(record.targetId),
	);
}

/** The change records as `WorkspacesPanel` rows, naming workspaces and the organization. */
export function auditChangeRowsOf(props: {
	readonly records: readonly AuditRecord[];
	readonly workspaces: readonly OrganizationWorkspace[];
	readonly viewerPersonId: string | undefined;
	readonly organizationId: string;
	readonly organizationName: string;
}): readonly AuditChangeRow[] {
	const workspaceNameById = new Map(
		props.workspaces.map((workspace) => [workspace.workspaceId, workspace.name]),
	);
	return props.records.map((record) => {
		const parts = changeRecordParts(record);
		const resolvedActor = resolveAuditActor(record.origin, props.viewerPersonId);
		const target =
			record.kind === 'machineAllowanceChanged'
				? `${record.machineId} · ${workspaceNameById.get(record.workspaceId) ?? record.workspaceId} (${record.state})`
				: (workspaceNameById.get(record.targetId) ??
					(record.targetId === props.organizationId ? props.organizationName : record.targetId));
		return {
			id: record.id,
			when: parts.displayTime,
			whenIso: parts.time,
			actor: resolvedActor.actor,
			actorTitle: parts.actorLabel,
			actorResolved: resolvedActor.actorResolved,
			change: parts.eventLabel,
			changeTitle: parts.eventLabel,
			target,
			targetTitle: parts.subject,
			fullLine: describeChangeRecord(record),
		};
	});
}
