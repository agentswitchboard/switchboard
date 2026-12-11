import {
	createOrgVaultSession,
	parseVaultKekRing,
	VAULT_SQLITE_DDL_STATEMENTS,
	vaultSqliteSchema,
	type AcquireRefreshLeaseProps,
	type AcquireRefreshLeaseResult,
	type ConsumeOAuthCeremonyProps,
	type ConsumeOAuthCeremonyResult,
	type CreateOAuthCeremonyProps,
	type CreateOAuthCeremonyResult,
	type CredentialDispatchTarget,
	type OrgVaultSession,
	type OutboundAuditRecord,
	type PromoteOAuthCeremonyResult,
	type PurgeCredentialResult,
	type RecordDispatchAuditResult,
	type StageOAuthCeremonyResultResult,
	type SweepVaultKekRotationProps,
	type UnlockForArmedDispatchResult,
	type VaultBootRefusal,
	type VaultCredentialMaterial,
	type VaultKeyRingBootResult,
	type VaultRotationSweepResult,
	type VaultSqliteDatabase,
	type WriteRefreshedCredentialProps,
	type WriteRefreshedCredentialResult,
} from '@agent-collaboration/tool-vault-core';
import { DurableObject } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/durable-sqlite';

/**
 * `OrgVaultDO`: one organization's private Vault on Cloudflare Durable Object SQLite (program
 * design §3b, Group D). It adapts `ctx.storage.sql` to the Vault store's synchronous
 * transaction port (`storage.transactionSync`) and serves every lifecycle operation through the
 * boot gate: no operation runs until `kek_verifier_v1` verifies the Worker's `MCP_VAULT_KEKS`
 * against this org's persisted commit floor.
 *
 * The namespace addresses one object per org (`idFromName(org_id)`). The org id each call
 * names is bound into the verifier, so a call naming another org fails the boot gate.
 * Only this Worker's own code holds the namespace binding; there is no public route.
 */
export interface OrgVaultBindings {
	readonly MCP_VAULT_KEKS: string;
}

export type VaultBootRefused = {
	readonly ok: false;
	readonly reason: 'vault_boot_refused';
	readonly bootRefusal: VaultBootRefusal;
};

export class OrgVaultDO extends DurableObject<OrgVaultBindings> {
	readonly #database: VaultSqliteDatabase;
	#session: OrgVaultSession | null = null;

	constructor(ctx: DurableObjectState, env: OrgVaultBindings) {
		super(ctx, env);
		for (const statement of VAULT_SQLITE_DDL_STATEMENTS) {
			ctx.storage.sql.exec(statement);
		}
		this.#database = drizzle(ctx.storage, { schema: vaultSqliteSchema });
	}

	#sessionFor(orgId: string): OrgVaultSession {
		if (this.#session?.store.orgId === orgId) return this.#session;
		const parsed = parseVaultKekRing(this.env.MCP_VAULT_KEKS);
		if (!parsed.ok) {
			// A missing or malformed key ring serves nothing; the reason names no key material.
			throw new Error('MCP_VAULT_KEKS is not a usable key ring');
		}
		const database = this.#database;
		this.#session = createOrgVaultSession({
			orgId,
			keyRing: parsed.keyRing,
			transactions: {
				runInTransaction: (work) => this.ctx.storage.transactionSync(() => work(database)),
			},
		});
		return this.#session;
	}

	async #whenBooted<Result>(
		orgId: string,
		work: (session: OrgVaultSession) => Promise<Result> | Result,
	): Promise<Result | VaultBootRefused> {
		const session = this.#sessionFor(orgId);
		const boot = await session.ensureBooted(Date.now());
		if (!boot.ok) return { ok: false, reason: 'vault_boot_refused', bootRefusal: boot.reason };
		return await work(session);
	}

	async bootStatus(orgId: string): Promise<VaultKeyRingBootResult> {
		return await this.#sessionFor(orgId).ensureBooted(Date.now());
	}

	async unlockForArmedDispatch(
		orgId: string,
		target: CredentialDispatchTarget,
	): Promise<UnlockForArmedDispatchResult> {
		return await this.#sessionFor(orgId).unlockForArmedDispatch(target, Date.now());
	}

	async recordDispatchAudit(
		orgId: string,
		record: OutboundAuditRecord,
	): Promise<RecordDispatchAuditResult> {
		return await this.#sessionFor(orgId).recordDispatchAudit(record, Date.now());
	}

	async createOAuthCeremony(
		orgId: string,
		props: CreateOAuthCeremonyProps,
	): Promise<CreateOAuthCeremonyResult | VaultBootRefused> {
		return await this.#whenBooted(
			orgId,
			async (session) => await session.store.createOAuthCeremony(props),
		);
	}

	async consumeOAuthCeremony(
		orgId: string,
		props: ConsumeOAuthCeremonyProps,
	): Promise<ConsumeOAuthCeremonyResult | VaultBootRefused> {
		return await this.#whenBooted(
			orgId,
			async (session) => await session.store.consumeOAuthCeremony(props),
		);
	}

	async stageOAuthCeremonyResult(
		orgId: string,
		props: { readonly ceremonyId: string; readonly material: VaultCredentialMaterial },
	): Promise<StageOAuthCeremonyResultResult | VaultBootRefused> {
		return await this.#whenBooted(
			orgId,
			async (session) => await session.store.stageOAuthCeremonyResult(props),
		);
	}

	async promoteOAuthCeremonyResult(
		orgId: string,
		props: { readonly ceremonyId: string; readonly nowMs: number },
	): Promise<PromoteOAuthCeremonyResult | VaultBootRefused> {
		return await this.#whenBooted(
			orgId,
			async (session) => await session.store.promoteOAuthCeremonyResult(props),
		);
	}

	async purgeCredential(
		orgId: string,
		props: {
			readonly accountId: string;
			readonly disconnectGeneration: number;
			readonly nowMs: number;
		},
	): Promise<PurgeCredentialResult | VaultBootRefused> {
		return await this.#whenBooted(orgId, (session) => session.store.purgeCredential(props));
	}

	async acquireRefreshLease(
		orgId: string,
		props: AcquireRefreshLeaseProps,
	): Promise<AcquireRefreshLeaseResult | VaultBootRefused> {
		return await this.#whenBooted(orgId, (session) => session.store.acquireRefreshLease(props));
	}

	async writeRefreshedCredential(
		orgId: string,
		props: WriteRefreshedCredentialProps,
	): Promise<WriteRefreshedCredentialResult | VaultBootRefused> {
		return await this.#whenBooted(
			orgId,
			async (session) => await session.store.writeRefreshedCredential(props),
		);
	}

	async sweepKekRotation(
		orgId: string,
		props: SweepVaultKekRotationProps,
	): Promise<VaultRotationSweepResult | VaultBootRefused> {
		return await this.#whenBooted(
			orgId,
			async (session) => await session.store.sweepKekRotation(props),
		);
	}
}
