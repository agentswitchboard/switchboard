import { z } from 'zod';

export const returnToSchema = z
	.string()
	.refine(
		(value: string): boolean =>
			value.startsWith('/') && !value.startsWith('//') && !/[\\#\p{Cc}]/u.test(value),
		'A canonical relative return path is required',
	);
