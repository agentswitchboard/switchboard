import {
	chooseStep,
	queryFamily,
	type GeneratedRequest,
	type RequestFamily,
	type VariantStep,
} from './request-family';

// A provider refusal is a complete callback that needs no Vault binding. Each other
// case leaves one well-formed field so the route must reject the other one.
const providerError = queryFamily('/oauth/connectors/callback', () => ({ error: 'access_denied' }));
const malformed: readonly VariantStep[] = ['code', 'state'].flatMap((field): VariantStep[] => [
	{ encoding: 'query-missing', field, mutation: 'wrong-type' },
	{ encoding: 'query-blank', field, mutation: 'boundary' },
	{ encoding: 'query-duplicate', field, mutation: 'near-valid' },
	{ encoding: 'query-overlong', field, mutation: 'boundary' },
]);

export const requestFamily: RequestFamily = {
	...providerError,
	variantSteps: (context) => [...providerError.variantSteps(context), ...malformed],
	generate(testCase, context, given): GeneratedRequest {
		const step = chooseStep(testCase, requestFamily.variantSteps(context), given);
		if (step.encoding === 'query') return providerError.generate(testCase, context, step);
		const { field, encoding } = step;
		if (field === null) throw new Error('Missing connector callback field');
		const params = new URLSearchParams({ code: 'fixture-code', state: 'fixture-state' });
		switch (encoding) {
			case 'query-missing':
				params.delete(field);
				break;
			case 'query-blank':
				params.set(field, ' ');
				break;
			case 'query-duplicate':
				params.append(field, 'second');
				break;
			case 'query-overlong':
				params.set(field, 'x'.repeat(4097));
				break;
			default:
				throw new Error('Unknown connector callback variant');
		}
		return {
			pathname: providerError.route.path + '?' + params.toString(),
			init: { method: 'GET' },
			label: encoding + ':' + field,
			variant: step,
			expectation: 'success-or-refusal',
		};
	},
};
