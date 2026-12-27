import {
	readMcpToolArgumentsPart,
	type McpToolApprovalRefusal,
} from '#sign-in-core/person-link/mcp-tool-approvals-client';

import type { OrganizationAdminLink } from './organization-admin-calls';
import { PersonLinkQueryFailure } from './person-link-query-factories';

export type McpToolArgumentsRead =
	/** The stored JSON text, character for character. */
	| { readonly kind: 'complete'; readonly rawJson: string; readonly totalBytes: number }
	| { readonly kind: 'expired' }
	/** Never with the parts that did arrive: half a text must not pass for the whole. */
	| {
			readonly kind: 'error';
			readonly reason: 'unavailable' | 'not-found' | 'not-permitted' | 'continuity-mismatch';
	  };

/** Central's parts are 128 KiB, so this is far more than it can store. It ends a broken sequence. */
const maxParts = 256;

type FailureReason = Extract<McpToolArgumentsRead, { kind: 'error' }>['reason'];
const refusalReasons: ReadonlyMap<unknown, FailureReason> = new Map<
	McpToolApprovalRefusal,
	FailureReason
>([
	['notFound', 'not-found'],
	['notPermitted', 'not-permitted'],
	['invalidPosition', 'continuity-mismatch'],
]);
function failureReason(refusal: unknown): FailureReason {
	return refusalReasons.get(refusal) ?? 'unavailable';
}

/** The person link reports a refusal as an answer or, to a query, as this failure. */
function thrownReason(error: unknown): FailureReason {
	if (!(error instanceof PersonLinkQueryFailure)) return 'unavailable';
	const { detail } = error;
	if (detail.kind !== 'call-refused' && detail.kind !== 'link-refused') return 'unavailable';
	const reason: unknown = detail.reason;
	return typeof reason === 'object' && reason !== null && 'kind' in reason
		? failureReason(reason.kind)
		: 'unavailable';
}

/**
 * Reads the whole arguments of one Portal approval. Central counts UTF-8 bytes, which JavaScript
 * string positions are not: each part's `nextByte` goes back unchanged, and every part must start
 * where the last one ended and be as long as it says.
 */
export async function readMcpToolArguments(props: {
	readonly link: OrganizationAdminLink;
	readonly approvalId: string;
	readonly signal?: AbortSignal;
}): Promise<McpToolArgumentsRead> {
	const { approvalId, link, signal } = props;
	const encoder = new TextEncoder();
	const texts: string[] = [];
	const wanted = (): boolean => signal?.aborted !== true;

	async function readFrom(
		fromByte: number,
		totalBytes: number | null,
	): Promise<McpToolArgumentsRead> {
		const part = await readMcpToolArgumentsPart(link, { approvalId, fromByte }, wanted);
		if (!wanted()) return { kind: 'error', reason: 'unavailable' };
		if (part.kind === 'expired') return part;
		if (part.kind !== 'part')
			return {
				kind: 'error',
				reason: failureReason(part.kind === 'refused' ? part.reason : undefined),
			};
		const end = fromByte + encoder.encode(part.text).byteLength;
		if (
			part.fromByte !== fromByte ||
			(totalBytes !== null && part.totalBytes !== totalBytes) ||
			end !== (part.nextByte ?? part.totalBytes) ||
			(part.nextByte !== null && end >= part.totalBytes) ||
			texts.length === maxParts
		)
			return { kind: 'error', reason: 'continuity-mismatch' };
		texts.push(part.text);
		return part.nextByte === null
			? { kind: 'complete', rawJson: texts.join(''), totalBytes: part.totalBytes }
			: readFrom(part.nextByte, part.totalBytes);
	}

	return readFrom(0, null).catch((error: unknown): McpToolArgumentsRead => ({
		kind: 'error',
		reason: thrownReason(error),
	}));
}
