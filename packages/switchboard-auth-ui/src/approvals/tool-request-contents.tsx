import { memo, useMemo, type ReactElement, type ReactNode } from 'react';

import type { ToolRequestOffer } from './approval-schema';
import { LiteralText } from './literal-text';
import { readToolInput, type ToolInputContent } from './tool-request-input';

const blankNotes = { empty: '(empty)', blank: '(blank)' };
const nameNotes = { empty: '(empty name)', blank: '(blank name)' };
const pathNotes = { empty: '(empty path)', blank: '(blank path)' };

/** One titled part of the request. Its rows are plain elements: a request can hold thousands. */
function RequestSection(props: {
	readonly part: 'input' | 'changes' | 'texts' | 'locations' | 'attachments';
	readonly heading: string;
	readonly children: ReactNode;
}): ReactElement {
	return (
		<section
			data-sb-tool-request-part={props.part}
			className="flex min-w-0 flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle bg-input"
		>
			<h3 className="px-3.5 py-2 text-xs text-faint-foreground">{props.heading}</h3>
			{props.children}
		</section>
	);
}

const rowClass = 'flex min-w-0 flex-col gap-1 px-3.5 py-2.5';

function InputRows({ content }: { readonly content: ToolInputContent }): ReactElement {
	if (content.kind === 'raw')
		return (
			<div className={rowClass}>
				<LiteralText
					place="tool-input"
					text={content.text}
					look="command"
					blankNotes={blankNotes}
				/>
			</div>
		);
	return (
		<>
			{content.members.map(({ name, value }, index) => (
				<div key={`${String(index)}:${name}`} data-sb-tool-input-member="" className={rowClass}>
					<LiteralText place="tool-input-name" text={name} look="name" blankNotes={nameNotes} />
					<LiteralText
						place="tool-input-value"
						text={value.kind === 'string' ? value.text : value.raw}
						look="command"
						blankNotes={blankNotes}
					/>
				</div>
			))}
		</>
	);
}

type ProposedChange = ToolRequestOffer['changes'][number];

function changeLabel(change: ProposedChange): string {
	if (change.oldText === null) return 'New file';
	return change.newText === '' ? 'Emptied' : 'Edit';
}

function ChangeRow({ change }: { readonly change: ProposedChange }): ReactElement {
	return (
		<div data-sb-tool-change="" className={rowClass}>
			<span className="text-xs font-medium text-foreground">{changeLabel(change)}</span>
			<LiteralText place="tool-change-path" text={change.path} look="name" blankNotes={pathNotes} />
			{change.oldText === null ? null : (
				<>
					<span className="pt-1 text-xs text-faint-foreground">Old text</span>
					<LiteralText
						place="tool-change-old"
						text={change.oldText}
						look="command"
						blankNotes={blankNotes}
					/>
				</>
			)}
			<span className="pt-1 text-xs text-faint-foreground">New text</span>
			<LiteralText
				place="tool-change-new"
				text={change.newText}
				look="command"
				blankNotes={{ empty: '(empty file)', blank: '(blank)' }}
			/>
		</div>
	);
}

const attachmentLabels = {
	image: 'Image',
	audio: 'Audio',
	resource: 'Resource',
	terminal: 'Terminal',
} as const satisfies Readonly<Record<ToolRequestOffer['attachments'][number]['kind'], string>>;

/** `1.5 MB (1,500,000 bytes)`. A size beyond exact JavaScript numbers says that it is rounded. */
export function formatAttachmentSize(size: number): string {
	const bytes = `${size.toLocaleString('en-US')} ${size === 1 ? 'byte' : 'bytes'}`;
	const exact = Number.isSafeInteger(size) ? bytes : `about ${bytes}`;
	if (size < 1000) return exact;
	const units = ['KB', 'MB', 'GB', 'TB', 'PB'] as const;
	let scaled = size / 1000;
	let unit = 0;
	while (scaled >= 999.95 && unit < units.length - 1) {
		scaled /= 1000;
		unit += 1;
	}
	const short = scaled.toLocaleString('en-US', { maximumFractionDigits: 1 });
	return `${short} ${units[unit] ?? 'PB'} (${exact})`;
}

/**
 * Everything the agent sent, in full: nothing is cut, folded, scrolled inside the card, masked or
 * put behind a click. `contentKey` names the content, so an unchanged request of any size is not
 * drawn again when its card is.
 */
export const ToolRequestContents = memo(
	function ToolRequestContents({
		offer,
	}: {
		readonly offer: ToolRequestOffer;
		readonly contentKey: string;
	}): ReactElement {
		const { attachments, changes, input, locations, texts } = offer;
		const json = input.kind === 'reported' ? input.json : null;
		const content = useMemo(() => (json === null ? null : readToolInput(json)), [json]);
		return (
			<>
				<RequestSection part="input" heading="Input">
					{content === null ? (
						<p className="px-3.5 py-2.5 text-sm text-foreground">
							The agent didn&apos;t say what the input is.
						</p>
					) : (
						<InputRows content={content} />
					)}
				</RequestSection>
				{changes.length === 0 ? null : (
					<RequestSection part="changes" heading={`Proposed changes (${String(changes.length)})`}>
						{changes.map((change, index) => (
							<ChangeRow key={`${String(index)}:${change.path}`} change={change} />
						))}
					</RequestSection>
				)}
				{texts.length === 0 ? null : (
					<RequestSection part="texts" heading="From the agent">
						{texts.map((text, index) => (
							<div key={`${String(index)}:text`} className={rowClass}>
								<LiteralText place="tool-text" text={text} look="command" blankNotes={blankNotes} />
							</div>
						))}
					</RequestSection>
				)}
				{locations.length === 0 ? null : (
					<RequestSection part="locations" heading="Locations">
						{locations.map(({ line, path }, index) => (
							<div
								key={`${String(index)}:${path}`}
								className="flex min-w-0 items-baseline px-3.5 py-2.5"
							>
								<LiteralText
									place="tool-location-path"
									text={path}
									look="command"
									blankNotes={pathNotes}
								/>
								{line === null ? null : (
									<span
										data-sb-tool-location-line=""
										className="shrink-0 font-mono text-xs text-muted-foreground"
									>{`:${String(line)}`}</span>
								)}
							</div>
						))}
					</RequestSection>
				)}
				{attachments.length === 0 ? null : (
					<RequestSection part="attachments" heading="Attachments">
						{attachments.map(({ kind, name, size }, index) => (
							<div
								key={`${String(index)}:${kind}`}
								data-sb-tool-attachment={kind}
								className={rowClass}
							>
								<span className="text-xs text-muted-foreground">
									{size === null
										? attachmentLabels[kind]
										: `${attachmentLabels[kind]} · ${formatAttachmentSize(size)}`}
								</span>
								{name === null ? null : (
									<LiteralText
										place="tool-attachment-name"
										text={name}
										look="command"
										blankNotes={nameNotes}
									/>
								)}
							</div>
						))}
					</RequestSection>
				)}
			</>
		);
	},
	(previous, next): boolean => previous.contentKey === next.contentKey,
);
