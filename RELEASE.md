# Cross-Repo Release & Deployment SOP (`RELEASE.md`)

Switchboard ships as one coupled cross-repository system across:

- **`agentswitchboard/agent-collaboration`** — Rust Central Workers (`switchboard-central`, `switchboard-central-link`), wire-export contracts (`crates/central-link-protocol/contracts/`, `crates/approval-request-protocol/contracts/`), and signed macOS CLI/Host binaries (`codex-router`, `agent-collaboration`, `agent-sessions`) published via Homebrew (`ShravanSunder/homebrew-taps`).
- **`agentswitchboard/switchboard`** — Sign-in & Web UI Cloudflare Worker (`switchboard-auth`), strict Zod person-link decoders (`packages/sign-in-core/src/person-link/`), and producer-aligned fixtures (`packages/sign-in-core/contract-fixtures/`).
- **`getagentstudio/agentswitchboard-tui`** — Local Gateway and terminal UI (`agstui`) consuming local Router/Central surfaces.

**Every staging cutover, production Cloudflare deploy, GitHub release tag, and Homebrew publication MUST follow this document.** Skipping a gate, testing only an empty org, or deploying a producer ahead of a strict consumer causes live production outages.

---

## 0. Authorization & Safety Boundaries

1. **Standing promotion authorization:** The owner's standing orders:
   - 25 December 2026: *"you can restart it. when I say deploy it means do the whole process"* and *"you don't need my approval, there is a process to follow"* (typing fixed).
   - 27 December 2026: *"I told you that you release when promotion passes"* and *"follow the process of promoting staging. it was always the goal"* (typing fixed).
   - Once a change merges to `main` after passing CI, paired verification, independent review, and Lead acceptance, **run this promotion process end-to-end without pausing to ask the owner per PR, per stage, or per release**:
     - **Cloudflare / Web / Central:** Complete §1 (wire parity), §2 (guarded candidate bundles), and §3 (isolated staging deploy + 100% PASS non-empty real-Chromium proof & self-hosted loopback Tier 3 parity), then promote directly through §4 production Cloudflare cutover in expand-before-contract order (`switchboard-auth` -> `switchboard-central` -> `switchboard-central-link`).
     - **macOS Router / CLI (`agent-collaboration`):** Verify cross-repo version coupling, push `v<version>`, run `release.yml`, publish Homebrew (`publish-homebrew-tap-local.ts`), record pre-restart existing-data counts, `brew upgrade codex-router`, restart the production Router on each enrolled Mac (secondary Macs first) at a quiet moment, verify post-restart counts, and run live real-path checks.
   - **When to stop and ask the owner:** Stop ONLY on a change or cutover that the owner has put on hold (for example, PQ2 cutover), a failed gate, a missing required proof needing an Owner Waiver, a production secret addition/rotation or key-custody mutation, a 1-way data/contract break, or an account-isolation mismatch. Never pause to ask permission to promote a green, staging-verified candidate that is not on hold.
   - **Outside a release promotion:** Local builds, tests, or `brew upgrade` alone never authorize restarting the running production `codex-router` process unless the owner directly asks for the restart.
2. **Account isolation guard:** Before every Cloudflare API read or Wrangler command, verify the active token resolves to **exactly one** expected account (`accounts.length === 1 && accounts[0].name === "<expected-account>"` — staging vs production). Abort immediately on mismatch.
3. **Secrets & private ops hygiene:** Real account IDs, Cloudflare tokens, private Wrangler configs, D1 IDs, and deployment receipts live strictly outside Git in owner-private `0700`/`0600` ops directories. Never commit credentials, vault paths, or personal runtime logs.

---

## Self-hosted loopback staging

PR Tier 1 runs the three Node binaries with controlled providers and a Central stand-in. For Tier 3, use Node 24+, the pinned pnpm, installed workspace dependencies, Chromium for Playwright and a compatible local `codex-router` executable. Run `pnpm build`, then `pnpm verify:self-hosted:staging --central-bin <path>` or set `SIGN_IN_PAIR_CENTRAL_BIN` and run `pnpm verify:self-hosted:staging`. Missing binaries fail with exit 2.

The gate creates isolated HTTP/WS loopback state, enrolls a synthetic owner, checks discovery, link refusals and five authenticated Chromium pages, then checks shutdown. `--composer` adds a socket readiness check only. The portal uses `signin.sock` by default. Pass `--central-portal-socket mcp-portal.sock` if Central serves the portal on that separate socket. Use `--central-kek-file <private-file>` only with a Central build that supports `ticketSigningKekFile`. See [automations](AUTOMATIONS.md) for the planned Ubuntu build workflow.

Production Router `wss://` WebPKI dialing needs HTTPS/Tailscale Serve. Live providers, that dial and hosted cutover remain separate proofs.

## 1. Cross-Repo Compatibility & Expand-Before-Contract Gate (Mandatory Before Staging)

> **Existing data (`AGENTS.md`, `Upgrades And Existing Data`):** production holds the owner's real data, so the checks below apply to every release that touches their target. Before a Sign-in or Central deploy, or a Router restart onto new code, record the counts and ids of the oldest and newest threads, posts, messages and sessions through the public reads, never their contents. Read the same items once the new code is running and compare. Until it runs, record that check as pending. The release's risk list names what could happen to existing data, or says why nothing can.

Because `switchboard` decodes Central person-link replies with `z.strictObject` (unknown fields are treated as `protocol-violation`), **producer and consumer releases must be compatibility-checked together** before touching staging or production:

1. **Exact Commit Pair Pinning:** Record the exact verified commit SHAs to be released together (`origin/main`, or the exact §5 Class-1 code-only hotfix tag):
   - `agent-collaboration`: `<last-prod-sha>..<candidate-sha>`
   - `switchboard`: `<last-prod-sha>..<candidate-sha>`
2. **Wire-Parity Diff Audit:**
   - Diff every change in `agent-collaboration` under `crates/central-link-protocol/`, `crates/approval-request-protocol/`, and their exported `contracts/*.ts` & reply vector JSONs across `<last-prod-sha>..<candidate-sha>`.
   - Verify every added, renamed, or tightened field is matched in `switchboard/packages/sign-in-core/src/person-link/` and `packages/sign-in-core/contract-fixtures/`.
   - Before each Central staging or production cutover, require a passing `central-person-link-provenance.unit.test.ts`, a clean typecheck of `person-link-wire-parity.ts`, and exit `0` from the following digest check. Run it from the pinned `switchboard` root, replacing `<agent-collaboration-checkout>` with the pinned producer checkout path.

     ```sh
     node <agent-collaboration-checkout>/verification/tooling/check-person-link-wire-parity.ts \
       --producer-file <agent-collaboration-checkout>/crates/central-link-protocol/contracts/central-person-link.ts \
       --consumer-dir packages/sign-in-core/src/person-link/generated
     ```

   - **Rule:** Never deploy a Central commit that emits a new field or changes a wire shape until the matching `switchboard-auth` consumer update is merged and deployed first.
3. **Expand-Before-Contract Rule:**
   - Prefer additive/compatible wire transitions when mixed versions can overlap during rollout.
   - Deploy **consumer (`switchboard-auth`) FIRST**, then **Central storage (`switchboard-central`) SECOND**, then **Central private link (`switchboard-central-link`) THIRD**.
4. **Schema, Migration & Runtime-Flag Audit:**
   - Check D1 migrations (`packages/sign-in-core/drizzle/`), Central DO SQLite migrations (`0001..N`), new Durable Object classes (additive `new_sqlite_classes` migrations only; never drop/rename live DO classes), and required Wrangler `compatibility_date` / `compatibility_flags` (e.g., `webcrypto_modern_algorithms`).
   - Check new fail-closed authorization or standing rules against **existing production data** (for example, pre-existing workspaces or enrollments that predate a new membership table) and document any required operator action or backfill before deploying. This applies only to data the new system created after the owner-authorized initial change-over; legacy `0.1.125` stored state is left behind and is never migrated or backfilled.

---

## 2. Build & Guard Production Candidate Bundles (From Clean Isolated Worktrees)

Build from clean isolated worktrees with zero dirty tracked files. Pin each checkout to its verified commit (`HEAD == origin/main` or, for a §5 Class-1 code-only hotfix, the exact hotfix tag descending from an existing release tag on `main`). Record exact SHA-256 digests so production deploys the **exact bytes proven in staging**:

1. **Sign-in (`switchboard`):**
   - Run `pnpm install --frozen-lockfile` and `pnpm --filter @agent-collaboration/sign-in-host-cloudflare... build`.
   - Run Wrangler `--dry-run` against the target private config and verify zero leaked secrets, expected D1 migration count, and `SIGN_IN_CONFIGURATION` schema validity (`workers_dev: false`, `preview_urls: false`, and Turnstile enabled for production; zero staging flags/secrets in production).
   - Record SHA-256 of `packages/sign-in-host-cloudflare/dist/index.js` and the Wrangler dry-run bundle.
2. **Central Workers (`agent-collaboration`):**
   - Build Central storage without test features:
     ```sh
     env -u CC -u CXX CARGO_INCREMENTAL=0 worker-build crates/collaboration-central-cloudflare --profile worker-release --no-opt -- --locked --no-default-features
     node verification/tooling/check-central-worker-bundle.ts production
     ```
   - Build Central private link (`--features link`) into its separate `build-link` output directory and guard that directory explicitly (`0` forbidden test/debug symbols; without `--bundle-directory` the check re-scans `build/`):
     ```sh
     env -u CC -u CXX CARGO_INCREMENTAL=0 worker-build crates/collaboration-central-cloudflare --profile worker-release --no-opt --out-dir build-link -- --locked --no-default-features --features link
     node verification/tooling/check-central-worker-bundle.ts production --bundle-directory crates/collaboration-central-cloudflare/build-link
     ```
   - Verify Wrangler `--dry-run` output is byte-equal to the checked `build/index.js` + `build/index_bg.wasm` (and `build-link/`). Record all 4 SHA-256 digests.

---

## 3. Mandatory Staging Cutover & Real-Chromium Proof (Isolated `<staging-account>`)

Every production Cloudflare candidate **MUST** pass a full staging cutover on the isolated staging account first:

1. **Account & Declaration Guard:** Assert `accountCount === 1` on the staging account. Diff the applied Wrangler declarations against the previous known-good staging baseline so only intentional fields (`main`, additive DO classes/flags) change.
2. **Ordered Staging Deploy:**
   1. Deploy staging Sign-in Worker (`staging-auth`) FIRST → verify `pnpm verify:sign-in:deployed --origin <staging-auth-origin>` (5/5 PASS) and `GET /.well-known/fleet-login` (`200`), `GET /api/auth/jwks` (`200`).
   2. Deploy staging Central storage Worker (`staging-central`) SECOND → verify `GET /` (`404`) and `GET /v1/organizations/<org-id>/link` (`426`).
   3. Deploy staging Central link Worker (`staging-central-link`) THIRD (`workers_dev: false`, `preview_urls: false`, `CENTRAL` DO binding intact).
3. **Mandatory Non-Empty Real-Chromium Browser Proof (Blocking Gate):**
   - **CLI-only scripts and empty-org checks are NOT sufficient.**
   - Provision/seed a staging organization with:
     - **≥ 1 active workspace** and **≥ 1 organization change record**,
     - **≥ 1 enrolled isolated signed debug Host** (started as a direct child process with an isolated temp root and ephemeral ports — **NEVER** register a `~/Library/LaunchAgents/*.plist` that pollutes macOS Login Items),
     - **≥ 1 real pending approval** (session admission and/or provider approval/question).
   - Open **real Chromium** against live `staging-auth` connected to live `staging-central` and prove, with **zero uncaught console errors and zero `protocol-violation` / unavailable banners**:
     - `/approvals` renders the real pending approval(s) (never `"Approvals are unavailable right now"`) and completes an approve/decide round-trip end-to-end.
     - `/organization-admin` renders the real active workspace(s) (`Active Workspaces (>= 1)`), renders real change records (never `"Change records are unavailable"`), and exercises workspace `Join` / `Members` flows cleanly.
   - Prove live CLI round-trip against the same staging deployment (`codex-router session admit`, idempotent retry, Board post/read, and concurrent read wave).
4. **Feature Checks:** First list what this release changes: every merged pull request since the version now in production. Then run the [feature checks](.agents/skills/verify-auth/SKILL.md#features) that it needs:
   - **Every release:** Sign-in and Approvals on staging. The browser proof in step 3 is the staging part of Approvals and People; do it once.
   - **When [VERIFICATION.md](VERIFICATION.md#which-features-to-check) names them for a change in this release:** People, Machines, Boards, Assistant.
   - **When the release changes Central, the link to it, or how an approval or a session is handled:** also the feature checks of the Router's repository against the same staging deployment, with real agent programs switched on (its `RELEASE.md` §3.9).
   - Every check must pass, with one exception: one that fails in the same way on the version now in production, and that this release does not claim to repair, does not stop it. Name it in the receipt with its ticket. "Not run" is not a pass.
5. **Teardown & Local Process Safety:** Stop the direct child Host process, remove its ephemeral temp root, confirm ephemeral ports are free, confirm zero leftover LaunchAgents, and confirm running production Mac `codex-router` processes were untouched.

**Stop if any staging check fails.** Fix the defect via normal reviewed PRs and re-run staging from Step 1.

---

## 4. Production Cloudflare Cutover (Standing Promotion After Staging Pass, §0.1)

Execute automatically once a 100% PASS staging receipt is recorded — do not pause to ask the owner for per-release approval (§0.1):

1. **Preflight & `before-full.json` (`0600`):**
   - Assert `accountCount === 1` on the production account.
   - Capture `before-full.json` (all Workers, active Version IDs for instant rollback, D1 databases, DO namespaces, custom domains, Worker bindings, and `workers_dev`/`preview_urls` settings).
   - Confirm D1 migration parity and re-verify exact SHA-256 digests match the staging-proven bundles.
2. **Ordered Production Deploy (preserve strict expand-before-contract order):**
   1. **`switchboard-auth` FIRST:**
      - Deploy via `scripts/deploy-cloudflare-sign-in.ts` / Wrangler against private prod config.
      - Verify BEFORE moving on: `pnpm verify:sign-in:deployed --origin <production-sign-in-origin>` (**5/5 PASS**), `GET /.well-known/fleet-login` (`200`), `GET /api/auth/jwks` (`200`), `workers_dev: false`, `preview_urls: false`.
   2. **`switchboard-central` SECOND** (when Central is part of the release):
      - Verify `32/32` bundle guards + byte-equal `--dry-run` + required `compatibility_flags` & additive DO migrations.
      - Deploy `switchboard-central`.
      - Verify `GET <production-central-origin>/` (`404`) and `GET /v1/organizations/<org-id>/link` (`426`).
   3. **`switchboard-central-link` THIRD** (when Central is part of the release):
      - Verify `32/32` bundle guards + byte-equal `--dry-run` (`workers_dev: false`, `preview_urls: false`, `CENTRAL` DO binding intact).
      - Deploy `switchboard-central-link`.
3. **Post-Deploy Inventory Diff & Live Continuity:**
   - Capture `after-full.json` and `inventory-diff.json` (`0600`): confirm zero unrelated Workers, D1 databases, DO namespaces, bindings, or custom domains changed, and `workers_dev: false` / `preview_urls: false` remain enforced.
   - Verify local production Mac `codex-router` PIDs are untouched and `codex-router enrollment status` reports `enrolled, connected`.
4. **Immediate Rollback Rule:** If any post-deploy smoke, inventory invariant, or real-browser check fails, halt remaining deploys immediately and roll back the affected Worker to its prior active Version ID captured in `before-full.json`.

---

## 5. `agent-collaboration` Version Bumps, GitHub Release & Homebrew Tap

1. **When the release is cut, before §1 pins the candidate:**
   - In `agent-collaboration`, fetch tags with `git fetch --tags origin`. Pick a version higher than both the workspace version and every release tag, including off-`main` hotfixes.
   - Preview with `pnpm --dir verification run release:version -- <version> --dry-run`. Run `pnpm --dir verification run release:version -- <version>` once to update the workspace version, inheriting packages in `Cargo.lock` and the exact `x-router-version` bytes in `provider_observation.schema.json`. Audit without writing with `pnpm --dir verification run release:version -- --check`.
2. **Publishing `v<version>` (Standing Promotion, §0.1):**
   - For a normal release, only after the versioned commit is on `main` (and any required Central/Website/TUI consumers are live when coupled), push the matching `v<version>` tag, then start the release from `main` with `gh workflow run release.yml --ref main -f tag=v<version> -f dry_run=false` (pushing the tag alone starts nothing) so `.github/workflows/release.yml` builds the Developer ID signed Apple Silicon release asset (`dev.shravansunder.<executable>`).
   - Once the build job has published the GitHub release asset, optionally run `node verification/tooling/publish-homebrew-tap-local.ts` from the repository root on Apple Silicon to verify the digest, update `ShravanSunder/homebrew-taps`, test a real Homebrew install, and push without waiting for a second CI runner. Confirm all applicable jobs in `.github/workflows/release.yml` pass.
   - Do **not** `cargo install` release binaries into `~/.cargo/bin` (they shadow `/opt/homebrew/bin`).
   - A passing `RELEASE.md` promotion covers installation and restarting the production Router on each enrolled Mac at a quiet moment (§0.1). Outside a release promotion or a direct owner request for the restart, installing or upgrading Homebrew alone never authorizes a restart.
   - **On each real Mac**, save the upgrade inventory before the upgrade. Afterwards run the upgrade, tools and sessions checks there with the person's own settings, following §3.9 of `agent-collaboration`'s `RELEASE.md`. These checks start a few short sessions and close them.
   - Complete the cutover reconciliation in §3.7 of `agent-collaboration`'s `RELEASE.md` before declaring a Homebrew release cutover complete.

### OD-3c Class-1 code-only hotfix

Use this exception only for a verified code-only fix. Keep the usual review, verification and promotion gates. Confirm the scope in review. The path check rejects migrations, Durable Object class migrations, `schema.sql`, Wrangler and Cloudflare binding configuration and changes under `.github/`, `verification/tooling/`, `verification/release/` or `scripts/tooling/`. Class-2 changes require the normal release path.

1. Branch from a published `v<base>` on `main`. Commit the fix separately from the version bump. If the base predates the bumper, run the script from a current `main` checkout with `--repo <hotfix-checkout>`. Push the verified, strictly newer `v<version>` tag on the hotfix branch. For an off-`main` hotfix, open a PR targeting a branch at `v<base>` and confirm that `CI Gate` passes on the exact tagged tree before dispatching `release.yml`.
2. Dispatch `gh workflow run release.yml --ref main -f release_kind=hotfix -f base_tag=v<base> -f tag=v<version> -f dry_run=true`. The workflow uses automation from the dispatch commit and checks the exact tag, strict descent and nonempty diff even on dry runs. After the gates pass, repeat with `-f dry_run=false`. Hotfixes never save or prune the main release cache.
3. For local tap publication after the asset is available, run `node verification/tooling/publish-homebrew-tap-local.ts --version <version> --release-kind hotfix --base-tag v<base>` from current `main` on Apple Silicon. Follow the same installation and cutover checks above.
4. **Cherry-pick the fix commits back to `main`** through review. Leave the hotfix version bump on its branch. The next normal release must exceed the hotfix tag.
