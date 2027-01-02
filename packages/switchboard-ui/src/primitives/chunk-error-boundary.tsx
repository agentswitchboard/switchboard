import {
	Component,
	Fragment,
	lazy,
	type ComponentType,
	type ReactNode,
	type ReactElement,
} from 'react';

import { Button } from '../ui/button';

interface ChunkBoundaryProps {
	readonly children?: ReactNode;
	readonly resetKey?: string | number | undefined;
	readonly onReload?: () => void;
	readonly onRetry?: () => void;
	readonly onFailure?: () => void;
	readonly onClose?: () => void;
}

interface ChunkState {
	readonly failed: boolean;
	readonly attempt: number;
	readonly resetKey: ChunkBoundaryProps['resetKey'];
}

export class ChunkErrorBoundary extends Component<ChunkBoundaryProps, ChunkState> {
	override state: ChunkState = { failed: false, attempt: 0, resetKey: this.props.resetKey };
	static getDerivedStateFromError(): Pick<ChunkState, 'failed'> {
		return { failed: true };
	}
	static getDerivedStateFromProps(props: ChunkBoundaryProps, state: ChunkState): ChunkState | null {
		return props.resetKey === state.resetKey
			? null
			: { failed: false, attempt: state.attempt + 1, resetKey: props.resetKey };
	}
	override componentDidCatch(): void {
		this.props.onFailure?.();
	}
	override render(): ReactNode {
		if (!this.state.failed)
			return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
		return (
			<div role="alert" className="flex flex-wrap items-center gap-2 p-3 text-sm text-foreground">
				This section couldn’t load.
				<Button
					type="button"
					variant="outline"
					size="sm"
					onClick={() => {
						this.props.onRetry?.();
						this.setState(({ attempt }) => ({ failed: false, attempt: attempt + 1 }));
					}}
				>
					Try again
				</Button>
				{this.props.onReload ? (
					<Button type="button" variant="outline" size="sm" onClick={this.props.onReload}>
						Reload page
					</Button>
				) : null}
				{this.props.onClose ? (
					<Button type="button" size="sm" variant="ghost" onClick={this.props.onClose}>
						Close
					</Button>
				) : null}
			</div>
		);
	}
}

// React.lazy retains rejections. Replace the component as well as its import on retry.
export function lazyChunk<Props extends object>(
	load: () => Promise<{ default: ComponentType<Props> }>,
): { (props: Props): ReactElement; readonly retry: () => void } {
	let View = lazy(load);
	function Chunk(props: Props): ReactElement {
		return <View {...props} />;
	}
	Chunk.retry = (): void => {
		View = lazy(load);
	};
	return Chunk;
}
