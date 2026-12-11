/// <reference types="../worker-configuration.gen.d.ts" preserve="true" />

/**
 * The private Vault Worker's main module. workerd accepts only handlers and classes as exports
 * of a Worker entry, so this module exports exactly: the `OrgVaultDO` Durable Object class, the
 * `VaultDispatch` Service Binding entrypoint, and a default handler that answers no public HTTP.
 */
export { OrgVaultDO } from '#vault-worker/org-vault-durable-object/org-vault-durable-object';
export type {
	OrgVaultBindings,
	VaultBootRefused,
} from '#vault-worker/org-vault-durable-object/org-vault-durable-object';
export { VaultDispatch } from '#vault-worker/vault-dispatch-entrypoint/vault-dispatch-entrypoint';
export type { VaultWorkerBindings } from '#vault-worker/vault-dispatch-entrypoint/vault-dispatch-entrypoint';

/** Its only callers are Service Bindings and its own Durable Objects; any fetch is a 404. */
export default {
	async fetch(): Promise<Response> {
		return Response.json({ error: 'not-found' }, { status: 404 });
	},
};
