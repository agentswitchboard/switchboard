import {
	BrandMark,
	CeremonyFrame,
	CeremonyHeader,
} from '@agent-collaboration/switchboard-ui/ceremony';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { CheckIcon, CopyIcon, DownloadIcon, KeyRoundIcon, PrinterIcon } from 'lucide-react';
import { useState, type ReactElement } from 'react';

export interface RecoveryCodesViewProps {
	readonly codes: readonly string[];
	readonly isPhone?: boolean;
	readonly continueLabel?: string;
	readonly onCopy?: (text: string) => void;
	readonly onContinue: () => void;
}

function formatRecoveryCodesText(codes: readonly string[]): string {
	return ['Switchboard recovery codes', '', ...codes, ''].join('\n');
}

function downloadRecoveryCodes(text: string): void {
	const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement('a');
	anchor.href = url;
	anchor.download = 'switchboard-recovery-codes.txt';
	document.body.append(anchor);
	anchor.click();
	anchor.remove();
	URL.revokeObjectURL(url);
}

/**
 * Prints recovery codes via a `blob:` text iframe, matching the signed-in CSP `frame-src blob:` contract.
 */
function printRecoveryCodes(text: string): void {
	const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
	const url = URL.createObjectURL(blob);
	const iframe = document.createElement('iframe');
	iframe.setAttribute('aria-hidden', 'true');
	iframe.className = 'sr-only';
	iframe.src = url;
	iframe.addEventListener('load', () => {
		try {
			iframe.contentWindow?.focus();
			iframe.contentWindow?.print();
		} finally {
			window.setTimeout(() => {
				iframe.remove();
				URL.revokeObjectURL(url);
			}, 1000);
		}
	});
	document.body.append(iframe);
}

export function RecoveryCodesView(props: RecoveryCodesViewProps): ReactElement {
	const [copied, setCopied] = useState(false);
	const isPhone = props.isPhone === true;
	const codesText = formatRecoveryCodesText(props.codes);

	const handleCopy = (): void => {
		if (props.onCopy !== undefined) {
			props.onCopy(codesText);
		} else {
			void navigator.clipboard?.writeText(codesText);
		}
		setCopied(true);
		window.setTimeout(() => {
			setCopied(false);
		}, 1800);
	};

	return (
		<CeremonyFrame isPhone={isPhone}>
			<div data-sb-view="recovery-codes" className="flex flex-1 flex-col">
				<BrandMark />
				<CeremonyHeader
					icon={<KeyRoundIcon className="size-5" aria-hidden="true" />}
					title="Save your recovery codes"
					description="Each code works once. Keep them somewhere safe — they will not be shown again."
				/>

				<ul
					aria-label="Recovery codes"
					className="mt-8 grid grid-cols-2 gap-2 rounded-lg border border-border-subtle bg-input p-4 font-mono text-sm text-foreground"
				>
					{props.codes.map((code) => (
						<li key={code} className="break-all tracking-wide">
							{code}
						</li>
					))}
				</ul>

				<div className="mt-4 flex flex-wrap gap-2">
					<Button type="button" variant="secondary" size="sm" onClick={handleCopy}>
						{copied ? (
							<CheckIcon className="size-3.5 text-positive" aria-hidden="true" />
						) : (
							<CopyIcon className="size-3.5" aria-hidden="true" />
						)}
						<span>{copied ? 'Copied' : 'Copy'}</span>
					</Button>
					<Button
						type="button"
						variant="secondary"
						size="sm"
						onClick={(): void => {
							downloadRecoveryCodes(codesText);
						}}
					>
						<DownloadIcon className="size-3.5" aria-hidden="true" />
						<span>Download</span>
					</Button>
					<Button
						type="button"
						variant="secondary"
						size="sm"
						onClick={(): void => {
							printRecoveryCodes(codesText);
						}}
					>
						<PrinterIcon className="size-3.5" aria-hidden="true" />
						<span>Print</span>
					</Button>
				</div>

				<div className="mt-8 flex flex-col">
					<Button type="button" size={isPhone ? 'xl' : 'lg'} onClick={props.onContinue}>
						<CheckIcon className="size-4" aria-hidden="true" />
						<span>{props.continueLabel ?? "I've saved my recovery codes"}</span>
					</Button>
				</div>
			</div>
		</CeremonyFrame>
	);
}
