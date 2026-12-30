import { QueryErrorResetBoundary } from '@tanstack/react-query';
import { Component, Suspense, type ReactElement, type ReactNode } from 'react';

interface DataBoundaryProps {
	readonly children: ReactNode;
	readonly pending: ReactElement;
	readonly renderFailure: (error: unknown, retry: () => void) => ReactElement;
}

class ReadFailure extends Component<
	DataBoundaryProps & { readonly reset: () => void },
	{ readonly failure?: { readonly error: unknown } | undefined }
> {
	override state: { readonly failure?: { readonly error: unknown } | undefined } = {};
	static getDerivedStateFromError(error: unknown): { failure: { error: unknown } } {
		return { failure: { error } };
	}
	override render(): ReactNode {
		const { failure } = this.state;
		if (failure)
			return this.props.renderFailure(failure.error, () => {
				this.props.reset();
				this.setState({ failure: undefined });
			});
		return <Suspense fallback={this.props.pending}>{this.props.children}</Suspense>;
	}
}
export function RouteDataBoundary(props: DataBoundaryProps): ReactElement {
	return (
		<QueryErrorResetBoundary>
			{({ reset }) => <ReadFailure {...props} reset={reset} />}
		</QueryErrorResetBoundary>
	);
}
