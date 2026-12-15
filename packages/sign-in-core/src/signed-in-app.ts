import { createSignedInApp } from './pages/islands/signed-in-app-factory';

export { createSignedInApp };
export type { RouteContribution } from './pages/islands/signed-in-app-factory';
export type { SignedInAppState } from './pages/islands/sign-in-island-state';
export type SignedInAppOptions = NonNullable<Parameters<typeof createSignedInApp>[0]>;
