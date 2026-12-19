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
		case 'ticketSigningKeyStaged':
			return 'Signing key staged';
		case 'ticketSigningKeyActivated':
			return 'Signing key activated';
		case 'ticketSigningKeyRetired':
			return 'Signing key retired';
		case 'ticketSigningKeyRevoked':
			return 'Signing key revoked';
		case 'unknown':
			return 'Organization event';
		default:
			return kind satisfies never;
	}
}

const auditDateFormatter = new Intl.DateTimeFormat('en-US', {
	dateStyle: 'medium',
	timeStyle: 'short',
});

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

function changeRecordParts(
	record: AuditRecord,
	unknownSubject: string = 'Organization',
): {
	readonly time: string;
	readonly displayTime: string;
	readonly actorLabel: string;
	readonly eventLabel: string;
	readonly subject: string;
	readonly fullLine: string;
} {
	const date = new Date(record.createdAtMillis);
	const validTime = !Number.isNaN(date.getTime());
	const time = validTime ? date.toISOString() : '';
	const eventLabel = eventLabelFor(record.kind);
	const subject =
		record.kind === 'machineAllowanceChanged'
			? `${record.machineId} ${record.workspaceId} (${record.state})`
			: record.kind === 'unknown'
				? unknownSubject
				: record.targetId;
	const origin =
		record.origin.kind === 'person'
			? ` by ${record.origin.personId} (${record.origin.permissionChecked})`
			: record.origin.kind === 'automatic'
				? ' automatically in Central'
				: ' by sign-in';
	return {
		time,
		displayTime: validTime ? auditDateFormatter.format(date) : '',
		actorLabel:
			record.origin.kind === 'person'
				? `Person ${record.origin.personId} · ${record.origin.permissionChecked}`
				: record.origin.kind === 'automatic'
					? 'Automatic in Central'
					: 'Sign-in provisioning',
		eventLabel,
		subject,
		fullLine: `${time} ${record.kind === 'unknown' ? eventLabel : record.kind} ${subject}${origin}`,
	};
}

/** One change record as a line: when, what, which subject, and on whose authority. */
export function describeChangeRecord(record: AuditRecord): string {
	return changeRecordParts(record).fullLine;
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
	return records.filter((record) => {
		if (record.kind === 'unknown') {
			const { workspaceId, targetId } = record;
			if (workspaceId === null && targetId === null) return false;
			return (
				(workspaceId === null || !hiddenWorkspaceIds.has(workspaceId)) &&
				(targetId === null || !hiddenWorkspaceIds.has(targetId))
			);
		}
		return record.kind === 'machineAllowanceChanged'
			? !hiddenWorkspaceIds.has(record.workspaceId)
			: !hiddenWorkspaceIds.has(record.targetId);
	});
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
	function targetFor(record: AuditRecord): string {
		if (record.kind === 'machineAllowanceChanged') {
			const workspace = workspaceNameById.get(record.workspaceId) ?? record.workspaceId;
			return `${record.machineId} · ${workspace} (${record.state})`;
		}
		if (record.kind === 'unknown') {
			for (const id of [record.workspaceId, record.targetId]) {
				if (id === null) continue;
				const name = workspaceNameById.get(id);
				if (name !== undefined) return name;
			}
			return props.organizationName;
		}
		return (
			workspaceNameById.get(record.targetId) ??
			(record.targetId === props.organizationId ? props.organizationName : record.targetId)
		);
	}
	return props.records.map((record) => {
		const target = targetFor(record);
		const parts = changeRecordParts(record, target);
		const resolvedActor = resolveAuditActor(record.origin, props.viewerPersonId);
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
			fullLine: parts.fullLine,
		};
	});
}
