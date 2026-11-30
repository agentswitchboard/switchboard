import type { ReactElement } from 'react';

import { Badge } from '../ui/badge';
import { Card } from '../ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table';

export interface PersonMemberRow {
	readonly id: string;
	readonly name: string;
	readonly email: string;
	readonly roleLabel: string;
	readonly statusLabel: string;
	readonly securitySummary: string;
}

export interface PeoplePanelProps {
	readonly members: readonly PersonMemberRow[];
}

export function PeoplePanel(props: PeoplePanelProps): ReactElement {
	return (
		<div className="flex flex-col gap-4">
			<h2 className="text-xl font-semibold tracking-tight text-foreground">People</h2>
			<Card className="overflow-hidden p-0">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>Person</TableHead>
							<TableHead>Role</TableHead>
							<TableHead>Status</TableHead>
							<TableHead>Security</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{props.members.map((member) => (
							<TableRow key={member.id}>
								<TableCell>
									<div className="font-semibold text-foreground">{member.name}</div>
									<div className="font-mono text-xs text-faint-foreground">{member.email}</div>
								</TableCell>
								<TableCell>
									<Badge variant="accent">{member.roleLabel}</Badge>
								</TableCell>
								<TableCell>
									<Badge variant="positive" dot>
										{member.statusLabel}
									</Badge>
								</TableCell>
								<TableCell className="text-muted-foreground">{member.securitySummary}</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</Card>
		</div>
	);
}
