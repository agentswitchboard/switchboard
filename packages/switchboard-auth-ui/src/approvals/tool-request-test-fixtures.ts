/** Test-only tool requests. Never imported by production code. */
import type { ApprovalRequestRecord, OfferedOption, ToolRequestOffer } from './approval-schema';

export type ToolRequestRecord = Extract<
	ApprovalRequestRecord,
	{ readonly kind: 'providerToolRequest' }
>;

export const toolRequestOptions = [
	{ id: 1, label: 'Allow', effect: 'allow', lasts: { kind: 'thisRequest' } },
	{ id: 2, label: 'Decline', effect: 'decline', lasts: { kind: 'thisRequest' } },
	{ id: 3, label: 'Abort', effect: 'abort', lasts: { kind: 'thisRequest' } },
] as const satisfies readonly OfferedOption[];

/** The producer's own first example of a tool request. */
export const editTwoFiles: ToolRequestOffer = {
	title: 'Edit two files',
	tool: 'write_to_file',
	kind: 'edit',
	input: { kind: 'reported', json: '{"path":"/a","force":true,"ratio":0.5}' },
	changes: [{ path: '/a', oldText: null, newText: 'one\ntwo\n' }],
	texts: ['why'],
	locations: [{ path: '/a', line: 3 }],
	attachments: [{ kind: 'image', name: 'shot.png', size: 1_500_000 }],
	options: [...toolRequestOptions],
};

export function toolRequest(
	offer: Partial<ToolRequestOffer> = {},
	requestId = 'tool-request',
): ToolRequestRecord {
	return {
		kind: 'providerToolRequest',
		requestId,
		expiresLabel: 'Expires in 40m',
		status: 'waiting',
		offer: { ...editTwoFiles, ...offer },
	};
}
