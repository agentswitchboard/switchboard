import { inject } from 'vitest';

import { e2eHostPrebuiltD1TemplateProvideKey } from '#sign-in-test-support/test-fixtures/e2e-host-d1-template-global-setup';
import { registerPrebuiltLocalD1TemplateManifest } from '#sign-in-test-support/test-fixtures/local-d1-migration-template';

const manifestPath = inject(e2eHostPrebuiltD1TemplateProvideKey);
registerPrebuiltLocalD1TemplateManifest(typeof manifestPath === 'string' ? manifestPath : null);
