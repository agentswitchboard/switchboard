# Third-party notices

This inventory covers copied material in the repository source. Original Switchboard material is licensed under the root FSL-1.1-ALv2 [LICENSE](LICENSE), except the public SDK and contract packages, which are licensed under Apache-2.0 (see [LICENSES/README.md](LICENSES/README.md)). The third-party licenses below continue to apply to their respective material. Inclusion of a dependency or an import does not mean its complete source is copied into this repository.

## Better Auth UI

Source: https://github.com/daveyplate/better-auth-ui/tree/2b028ec5256d6f04879c1a6a1d83822ac23e896f (gitHead `2b028ec5256d6f04879c1a6a1d83822ac23e896f`). Official GitHub and Google SVG brand marks are retained and adapted in `packages/switchboard-auth-ui/src/icons/github.tsx` and `packages/switchboard-auth-ui/src/icons/google.tsx`. Non-test source files carry an inline notice. License source: https://github.com/daveyplate/better-auth-ui/blob/2b028ec5256d6f04879c1a6a1d83822ac23e896f/LICENSE.

MIT License

Copyright (c) 2025 daveycodez

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## shadcn UI

Source: https://github.com/shadcn-ui/ui; MIT. The exact registry revision used for the copies is unknown. `packages/tool-access-ui/src/components/ui/*.tsx` and `packages/tool-access-ui/src/hooks/use-mobile.ts` use or adapt the `base-mira` Base UI registry components. The synced subset also came through BridgeWeb; see [BridgeWeb theme](#bridgeweb-theme). Imports and component implementations were adapted for this package. Components in `packages/switchboard-ui/src/ui/` adapt the same `base-mira` Base UI registry components to Switchboard's design tokens and variants. Both packages declare shadcn 4.22.0, which is not evidence of the copied registry revision. License source: https://github.com/shadcn-ui/ui/blob/main/LICENSE.md.

Two wrappers follow Switchboard’s shadcn slot conventions. `packages/switchboard-ui/src/ui/message-scroller.tsx` wraps `@shadcn/react/message-scroller` from `@shadcn/react` 0.3.1. `packages/switchboard-ui/src/ui/drawer.tsx` wraps `@base-ui/react/drawer` from `@base-ui/react` 1.9.0.

MIT License

Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Self-hosted variable fonts (Inter and JetBrains Mono)

`packages/switchboard-ui` bundles Latin variable `.woff2` font files from `@fontsource-variable/inter` (5.3.0) and `@fontsource-variable/jetbrains-mono` (5.3.0) during build (`packages/switchboard-ui/scripts/copy-fonts.ts`), which are in turn embedded into memory-served static assets in `packages/sign-in-core` and `packages/oauth-approval-ui`.

- **Inter** — Source: https://github.com/rsms/inter (via `@fontsource-variable/inter` 5.3.0). Licensed under the SIL Open Font License 1.1 (OFL-1.1). Copyright (c) 2016–2024 The Inter Project Authors.
- **JetBrains Mono** — Source: https://github.com/JetBrains/JetBrainsMono (via `@fontsource-variable/jetbrains-mono` 5.3.0). Licensed under the SIL Open Font License 1.1 (OFL-1.1). Copyright (c) 2020 JetBrains s.r.o.

For local previews, `packages/switchboard-ui-demo/src/preview-fonts.css` imports `@fontsource-variable/inter` (5.3.0) and `@fontsource-variable/jetbrains-mono` (5.3.0) directly. The preview includes all subsets from both packages, beyond the Latin files copied by `switchboard-ui`.

Both families use the [SIL Open Font License 1.1](LICENSES/OFL-1.1.txt). See also the [official license text](https://openfontlicense.org/open-font-license-official-text/).

## Cloudflare runtime

`packages/sign-in-host-cloudflare/worker-configuration.gen.d.ts` and `packages/tool-host-cloudflare/worker-configuration.gen.d.ts` contain generated runtime declarations from workerd 1.20261216.1, generated by Wrangler with different compatibility dates and host environment bindings. Their original notices credit Cloudflare and Microsoft Corporation and remain in those files; additional Cloudflare copyright notices also appear within them. The repository added its first-line notice, and the generated declarations include application-specific environment configuration. Source: https://github.com/cloudflare/workerd and https://github.com/cloudflare/workerd/tree/main/types; [Apache License 2.0](LICENSES/Apache-2.0.txt). The complete workerd `v1.20261216.1` repository tree contains no file named `NOTICE`, `NOTICE.txt`, or `NOTICE.md`: https://github.com/cloudflare/workerd/tree/v1.20261216.1. This does not establish whether a separately distributed component has an applicable notice.

## Agent Studio app icon

`SwitchboardBrandIcon` adapts `Sources/AgentStudio/Resources/AppIcon.svg` from AgentStudio at `bb6fe6735a72176c83b4e66eb6bb23e5bf0e1dd6` (2026-04-01). It is owner-origin material, copyright 2025 Shravan Sunder, doing business as AskLuna, originally extracted under AGPL-3.0 and distributed in Switchboard under the root FSL-1.1-ALv2 [LICENSE](LICENSE). `packages/switchboard-ui/src/ui/brand-mark.tsx` draws the SVG geometry inline. The `.sb-brand-icon-*` rules in `packages/switchboard-ui/src/tokens/theme.css` supply the gradient stops, fills, strokes and shadow colors.

## BridgeWeb theme

`packages/tool-access-ui/src/panel-theme.css`, the token mirrors `packages/tool-access-ui/src/design-tokens/bridge-design-palette.ts` and `bridge-design-row-metrics.ts`, the associated `bridge-design-tokens.unit.test.ts`, and the synced UI primitives listed in `packages/tool-access-ui/BRIDGE_SYNC.md` derive from AgentStudio BridgeWeb at `d77e97bb320e1788b475f72aaf1ee042a0b61f14`. BridgeWeb's own material is owner-origin, copyright 2025 Shravan Sunder, doing business as AskLuna, originally extracted under AGPL-3.0 and distributed in Switchboard under the root FSL-1.1-ALv2 [LICENSE](LICENSE). The panel theme adjusts source paths and omits application-shell styles; the primitives adapt package imports. `packages/sign-in-core/src/pages/sign-in-theme.css` composes the shared theme and auth styles for the sign-in page. BridgeWeb's theme includes the Pierre-related values described below and imports Tailwind CSS, tw-animate-css and shadcn CSS. These imports reference dependencies rather than copying their full source here.

`packages/switchboard-ui/src/tokens/theme.css` also imports `tailwindcss`, `tw-animate-css` and `shadcn/tailwind.css` directly. The OAuth approval page loads them through the shared theme by importing `@agent-collaboration/switchboard-ui/theme.css` in `packages/oauth-approval-ui/src/styles/oauth.css`.

### Pierre theme and diffs

The BridgeWeb theme identifies its ANSI palette and source/gutter selection ratios with Pierre. The exact source revision and extent of copied Pierre values have not been established. The synced BridgeWeb lockfile uses `@pierre/theme` 1.0.3 (MIT) and `@pierre/diffs` 1.2.10 (Apache-2.0). The latter's [Apache license](LICENSES/Apache-2.0.txt) is also included here; its npm 1.2.10 package contained no separate NOTICE file. The applied copyright in `@pierre/diffs` 1.2.10's `package/LICENSE.md` is **Copyright 2025 Pierre Computer Company**; package metadata and license: https://registry.npmjs.org/@pierre%2fdiffs/1.2.10. Pierre theme source: https://github.com/pierrecomputer/theme; package metadata and license: https://registry.npmjs.org/@pierre%2ftheme/1.0.3. Its separate MIT notice follows:

MIT License

Copyright (c) 2026 The Pierre Computer Company

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### Tailwind CSS

The shared theme imports `tailwindcss`. The Switchboard lockfile resolves 4.3.3 and 4.3.5. The synced BridgeWeb lockfile resolves 4.1.13. Source: https://github.com/tailwindlabs/tailwindcss; license: https://github.com/tailwindlabs/tailwindcss/blob/main/LICENSE.

MIT License

Copyright (c) Tailwind Labs, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### tw-animate-css

The shared theme imports `tw-animate-css`; both lockfiles resolve 1.4.0. Source: https://github.com/Wombosvideo/tw-animate-css; license: https://github.com/Wombosvideo/tw-animate-css/blob/main/LICENSE.

MIT License

Copyright (c) 2025 Wombosvideo

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### shadcn CSS

The shared theme imports `shadcn/tailwind.css`. The shadcn MIT notice appears in [shadcn UI](#shadcn-ui).

## @noble/post-quantum

`packages/sign-in-core` bundles [@noble/post-quantum 0.8.1](https://www.npmjs.com/package/@noble/post-quantum/v/0.8.1) in the browser chunk loaded when machine onboarding opens. The package includes the following MIT license in `LICENSE`.

The MIT License (MIT)

Copyright (c) 2024 Paul Miller (https://paulmillr.com)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the “Software”), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## @noble/hashes

The lazy machine onboarding chunk in `packages/sign-in-core` includes `@noble/hashes` 2.5.1 through `@noble/post-quantum` 0.8.1. The following MIT license is reproduced from the installed `@noble/hashes` package.

The MIT License (MIT)

Copyright (c) 2022 Paul Miller (https://paulmillr.com)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the “Software”), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## Producer contract fixtures and generated wire files

The JSON in the following directories consists of consumer copies of codex-router producer contracts, owner material from the same copyright holder. The files use Switchboard formatting while preserving the parsed producer objects; the adjacent README records the producer paths and any additional details. No inline comments are inserted into JSON.

- `packages/sign-in-core/contract-fixtures/central-provisioning/`: `ProvisionOrganization*` from codex-router `13e69413bab1cf61378ece1a137cb9b2644be9b6`.
- `packages/sign-in-core/contract-fixtures/central-authorization-revisions/`: `AuthorizationRevision*` from codex-router `c74b7792dc70f96d981e73c4018c5c2781bd1524`.
- `packages/sign-in-core/contract-fixtures/central-approval-person/approval-person-reply-vectors.json` comes from `crates/collaboration-central-core/contracts/approval-person-reply-vectors.json` at codex-router `4d32bdcf7b89` (`v0.1.227`).
- `packages/sign-in-core/contract-fixtures/recorded-tool-requests/agent-permission-asks.json` holds permission asks the owner recorded, for the translation at codex-router `f59a02fa5031b4be0bef975d0bd3228349b31886`.

The generated TypeScript wire files also come from codex-router. Each adjacent provenance module records the source path, commit and checksum.

- `packages/sign-in-core/src/person-link/generated/central-person-link.gen.ts` comes from `crates/central-link-protocol/contracts/central-person-link.ts` at `092021e2e82d20cdbc74d8a83831a31057b88758` (`central-person-link-provenance.ts`, SHA-256 `f95de3094c6d636474a40d57f0f4a05decd1dc5899b097e4ba8260d024bab7e0`).
- `packages/sign-in-core/src/central-link/generated/central-sign-in.gen.ts` comes from `crates/collaboration-central-core/contracts/central-sign-in.ts` at `98afd41744d3dc6435872b49f6c827d4a9815cf0` (`central-sign-in-provenance.ts`).

## Drizzle declaration diagnostics

`packages/sign-in-test-support/contract-fixtures/drizzle-0.45.2-declarations/drizzle-orm-0.45.2-diagnostics.json` and `advisor-experiment/vendor-diagnostics86.public.json` contain diagnostic inventories of Drizzle ORM 0.45.2 declarations under TypeScript 6.0.3. These are diagnostic records, not a copy of the full library. Drizzle ORM declares Apache-2.0: https://github.com/drizzle-team/drizzle-orm and https://registry.npmjs.org/drizzle-orm/0.45.2. The [Apache License 2.0](LICENSES/Apache-2.0.txt) is included for any reproduced declaration material. The package tarball did not contain a separate NOTICE or license file; the upstream repository root supplies the license and has no root NOTICE. No specific Drizzle copyright holder has been established from those sources.

## Other owner-origin copies

`packages/tool-access/src/authorization/{compiled-google-command-resolution,portal-access-policy,mcp-approval-policy}.ts`, `packages/tool-access/src/authorization/cli-allowances/models/cli-allowance-schema.ts`, and `packages/tool-access/src/contracts/{tool-selectors,cli-allowance-policy,mcp-approval-profile,google-application-id,compiled-google-command-set}.ts` identify copies from agent-vm at `7cb295d1`; `packages/tool-access/src/authorization/tool-selector-policy.ts` identifies the corresponding config-contracts source at that pin. `packages/tool-engine/src/test-fixtures/legacy-baselines/gateway-runtime/managed-tool-engine/test-fixtures/managed-profile-test-fixture.ts` identifies a copy from `managed-tool-portal-real-backends.integration.test.ts` at `3031ad24`. These are owner-origin material and remain subject to the root license; original source comments record the provenance.
