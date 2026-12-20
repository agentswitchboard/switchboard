import { z } from 'zod';
export const webSessionFactorClaimsShape = {
	second_factor_at: z.number().int().nonnegative().optional(),
	second_factor_method: z.enum(['passkey', 'totp', 'backup-code']).optional(),
};
