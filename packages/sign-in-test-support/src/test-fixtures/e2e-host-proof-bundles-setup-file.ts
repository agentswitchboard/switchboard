import { inject } from 'vitest';

import { e2eHostPrebuiltProofBundlesProvideKey } from '#sign-in-test-support/test-fixtures/e2e-host-proof-bundles-global-setup';
import { registerPrebuiltProofBundleManifest } from '#sign-in-test-support/test-fixtures/proof-bundle-artifacts';

const manifestPath = inject(e2eHostPrebuiltProofBundlesProvideKey);
registerPrebuiltProofBundleManifest(typeof manifestPath === 'string' ? manifestPath : null);
