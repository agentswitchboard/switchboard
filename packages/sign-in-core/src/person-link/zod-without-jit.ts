/**
 * Zod 4 decides when constructing object schemas whether to enable its JIT parser by probing
 * `Function('')`. Every Person Link wire module imports this side-effect module first so all
 * codecs construct with `jitless: true` before any schema runs (D6 — strict CSP & workerd).
 */
import { z } from 'zod';

z.config({ jitless: true });
