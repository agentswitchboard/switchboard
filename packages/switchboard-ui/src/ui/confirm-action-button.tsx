import { CheckIcon, XIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { Button, type ButtonProps } from './button';

export type ConfirmActionButtonState = 'idle' | 'confirmed' | 'sibling';

export interface ConfirmActionButtonProps extends ButtonProps {
	readonly state?: ConfirmActionButtonState;
	readonly confirmedLabel: string;
	readonly tone?: 'positive' | 'destructive';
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
	return (
		<Button
			{...props}
			data-slot="confirm-action-button"
			data-confirm-state={state}
			variant={confirmed ? tone : variant}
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
