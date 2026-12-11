import { CheckIcon, XIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { Button, type ButtonProps } from './button';

export type ConfirmActionButtonState = 'idle' | 'confirmed' | 'sibling';

export interface ConfirmActionButtonProps extends ButtonProps {
	readonly state?: ConfirmActionButtonState;
	readonly confirmedLabel: string;
	readonly tone?: 'positive' | 'neutral' | 'destructive';
}

export function ConfirmActionButton({
	state = 'idle',
	tone = 'positive',
	confirmedLabel,
	variant,
	disabled,
	children,
	...props
}: ConfirmActionButtonProps): ReactElement {
	const confirmed = state === 'confirmed';
	const ConfirmationIcon = tone === 'positive' ? CheckIcon : XIcon;
	const confirmedVariant: ButtonProps['variant'] = tone === 'neutral' ? 'secondary' : tone;
	return (
		<Button
			{...props}
			data-slot="confirm-action-button"
			data-confirm-state={state}
			variant={confirmed ? confirmedVariant : variant}
			disabled={disabled === true || state !== 'idle'}
			aria-hidden={state === 'sibling' ? true : props['aria-hidden']}
		>
			{confirmed ? (
				<>
					<ConfirmationIcon aria-hidden="true" />
					<span>{confirmedLabel}</span>
				</>
			) : (
				children
			)}
		</Button>
	);
}
