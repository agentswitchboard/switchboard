import type { VariantStep } from '#sign-in-test-support/fuzz/request-families/request-family';

/** The fieldless query, form, and JSON encoders emit the same unexpected field for these two labels. */
export function defaultRequestWitnessIndexes(steps: readonly VariantStep[]): readonly number[] {
	const retainedFieldlessEncodings = new Set(
		steps
			.filter(
				({ field, mutation, flow }) =>
					field === null && mutation === 'near-valid' && flow === undefined,
			)
			.map(({ encoding }) => encoding),
	);
	return steps.flatMap(({ encoding, field, mutation, flow }, index) =>
		field === null &&
		mutation === 'boundary' &&
		flow === undefined &&
		(encoding === 'query' || encoding === 'form' || encoding === 'json') &&
		retainedFieldlessEncodings.has(encoding)
			? []
			: [index],
	);
}
