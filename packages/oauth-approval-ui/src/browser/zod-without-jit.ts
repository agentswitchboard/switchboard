/**
 * zod 4 decides when it constructs an object schema whether to use its JIT
 * parser by probing `Function('')`. OAuth approval pages' CSP (`script-src`
 * nonce only) blocks that probe and logs a `script-src :: eval` violation.
 * `entry.tsx` imports this module first so every schema constructed afterwards
 * parses without JIT.
 */
import { z } from 'zod';

z.config({ jitless: true });
