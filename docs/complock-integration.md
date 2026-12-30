# CompLock integration and Performance Hub API

CompLock is by HoppCX, jcStani and contributors. Show the catalog credit list and each module's byline, including contributors such as BreadRollius. Keep comparison images, clips, warnings, benchmark context and methodology links with their own component or variant. A missing measurement is `null`. Never add, multiply or project a combined FPS gain.

## Renderer contract

Import these functions from `src/lib/api.ts`. The result column gives the resolved value of each promise. The shared definitions live in `src/types/complock.ts`, `src/types/performance.ts` and `src/types/electron.ts`.

| Function | Result | IPC channel |
| --- | --- | --- |
| `diagnosePerformanceSetup()` | `PerformanceDiagnostic[]` | `diagnose-performance-setup` |
| `exportPerformanceSetupCode()` | `string` | `export-performance-setup-code` |
| `previewPerformanceSetupImport(code: string)` | `PerformanceSetupImport` | `preview-performance-setup-import` |
| `previewExactPerformancePlan(planId: string)` | `PerformancePlanPreview` | `preview-exact-performance-plan` |
| `undoLastPerformanceChange(expectedId?: string)` | `PerformanceConfigStatus` | `undo-last-performance-change` |
| `getComplockCatalog(force?: boolean)` | `CompLockCatalog` | `get-complock-catalog` |
| `getComplockSetup()` | `CompLockSetup` | `get-complock-setup` |
| `previewComplockInstall(request: CompLockInstallRequest)` | `CompLockPreview` | `preview-complock-install` |
| `previewPausedComplockModules(componentIds: string[])` | `CompLockPreview` | `preview-paused-complock-modules` |
| `chooseComplockHud(id: string, ownership: HudOwnership)` | `CompLockPreview` | `choose-complock-hud` |
| `commitComplockPlan(id: string, approvedFingerprints?: string[])` | `CompLockSetup` | `commit-complock-plan` |
| `cancelComplockPlan(id: string)` | `void` | `cancel-complock-plan` |
| `adoptComplockInstall(hudOwnership?: HudOwnership, replaceChangedToken?: string)` | `CompLockPreview` | `adopt-complock-install` |
| `archiveExternalComplockLedger(token: string)` | `CompLockSetup` | `archive-external-complock-ledger` |
| `importComplockPackZip(hudOwnership?: HudOwnership)` | `CompLockPreview \| null` | `import-complock-pack-zip` |
| `setComplockEnabled(componentId: string, enabled: boolean)` | `CompLockSetup` | `set-complock-enabled` |
| `resolveHudOwnership(ownership: HudOwnership, variantId?: string, approvedFingerprints?: string[])` | `CompLockSetup` | `resolve-hud-ownership` |
| `pinComplockRevision(componentId: string, pinned: boolean)` | `CompLockSetup` | `pin-complock-revision` |
| `rollbackComplockUpdate(expectedId?: string)` | `CompLockSetup` | `rollback-complock-update` |
| `checkComplockUpdates(force?: boolean)` | `CompLockUpdate[]` | `check-complock-updates` |
| `previewComplockUpdates(componentIds?: string[], restore?: boolean)` | `CompLockPreview \| null` | `preview-complock-updates` |
| `updateComplockComponents(componentIds?: string[])` | `CompLockSetup` | `update-complock-components` |
| `updateAndRestorePatchPausedModules(componentIds?: string[])` | `CompLockSetup` | `update-and-restore-patch-paused-modules` |
| `runPatchGuard()` | `PatchGuardResult` | `run-patch-guard` |
| `setPatchGuardPolicy(policy: PatchPolicy)` | `PatchPolicy` | `set-patch-guard-policy` |

The existing `getGameinfoStatus()` result also carries optional `patchGuard`. `ModUpdateState.updatingComplockIds` is present during a CompLock job, with an empty array for a batch without an explicit selection. Installed rows carry `mod.complock` for managed components. Refresh setup after a change.

## Performance Hub

Open `#/settings/performance` for **Setup**. Pick an FPS preset and toggle CompLock modules on the same screen. **Show all** reveals the rest of the catalog, pack import and custom builders. Installed, detected, paused and edited modules stay visible when the list collapses. An off module shows its variant picker when you inspect it or turn it on.

`?tab=complock` scrolls to CompLock on Setup. Adding `&module=particles` opens the inspector and moves keyboard focus there. A link to a non-featured module expands the full catalog. Inspection leaves the installation switch unchanged. Installed and the post-patch banner use the same review dialogs as Settings.

`?tab=history` opens **Tools** for diagnostics, PC tuning, setup codes, pack import, recovery, Patch Guard and setup history. A local setup read includes `cachedUpdates` from the last verified catalog. Match both component and variant and honor the current pin and custom-file flags. Tools can open without fetching the catalog.

**Review details** opens the full diff. **Apply** and switching Performance on request a fresh preview and commit immediately when ready. Blockers, HUD ownership, file adoption and unapproved scripts open the relevant dialog. **Use exact author config** changes the draft. Applying it checks any script approval against the new fingerprints.

## Install and review

1. Read `getComplockSetup()` locally. Opening Setup displays the CompLock catalog and requests it through the existing signed cache. Read setup again after that first fetch to recognize standalone files against the signed artifact list. Show `offline` and `checkedAt` when using cached results.
2. Pass `{ selections: [{ componentId, variantId?, fov? }], disable?, performance?, hudOwnership? }` to preview an install. Selections describe only the components to add or change. `disable` lists managed IDs to turn off. An optional `performance` request stages the engine changes in the same transaction. Submit only the CompLock token for this combined review. Use the catalog's default variant when omitted. FOV is a string on `gameinfo`, with `"0"` for the stock position. The Pack Builder's link can also select the base modules. The picker accepts a ZIP or a standalone `mods.txt`. Cancel returns `null`. A ZIP must contain the exact signed artifacts it names.
3. Only module edits require an ownership check. Engine presets, exact configs, reviews and custom layers work independently of the external installer. Use the adoption and recovery flow below when an installer file is present. Without a ledger, adoption can claim standalone copies that match the exact published bytes.
4. Render `changes`, `compatibility`, `safety`, optional `performance` and `blockers`. A blocker prevents the whole commit. For `COMPLOCK_HUD_CHOICE`, call `chooseComplockHud(id, choice)` with `keep-existing` or `switch-to-complock`. This consumes the previous preview, preserves the original pack or adoption context and returns a fresh review. Start each review with no accepted fingerprints. Only an explicit switch displaces HUDs. `resolveHudOwnership('keep-existing')` disables the managed HUD and restores the saved mod combination at its original locations. Occupied slots, changed backups and Locker-owned HUDs require manual resolution. Base performance VPKs start at the lowest available mounted priority. If a skin would lose at the bottom of the last folder, preflight stops.
5. For a plan's safety review, show the publisher digest, installed digest, AST findings and the added and removed risks. `unchangedProfile` compares against an approved profile. A new fingerprint still needs consent. Pass only explicitly accepted `requires-trust` fingerprints to `commitComplockPlan`. Approval is bound to the main window. Without inline consent the normal safety prompt handles untrusted bytes. A blocked or incomplete HUD review cannot be approved.
6. Cancel discarded previews. Tokens are single-use, expire after 20 minutes and are limited to the three most recent plans. Re-preview on `COMPLOCK_STALE`. The main process checks the active game path, catalog, library, game build, file contents and performance plan again before publishing.

## External installer recovery

`getComplockSetup()` reports an optional `externalLedger` with a state and a token bound to the installation and installer file. Only VPKs still present in the base `addons` folder are candidates. A source path supplies a catalog filename only. A saved pack cannot reinstall missing VPKs.

- **Ready** opens an adoption review. Current signed bytes stay in place. When a file matches the installer’s recorded hash, the review shows any update to the verified catalog revision. The installer hash alone never establishes publisher trust.
- **Changed** offers **Review replacements** for recognized files. Pass the token as `replaceChangedToken` only for this choice. Show each affected filename and the signed revision. Apply still requires a separate commit and the usual script checks.
- **Changed** or **unrecognized** offers **Reset & manage in Grimoire**. This calls `archiveExternalComplockLedger(token)` and refreshes setup. It archives only `addons/complock.json`, works offline and leaves all VPKs and engine settings untouched. With a verified catalog, standalone detection then finds matching published files even in renumbered slots or `.disabled`. Adoption preserves their enabled state.
- **Empty** leaves module controls available immediately. Grimoire avoids reusing the old filenames until the player archives the leftover installer file.

Adoption commits the selected modules and the ledger archive in one transaction. The first archive is `adopted.json` in the installation’s CompLock history directory. Later archives use a content digest to preserve previous backups.

## Presets, diagnostics and sharing

CompLock's engine template is diffed against the stock fixture in main. Local search paths and display preferences remain under Grimoire's existing controls. No Cloth and its required `cloth_update=false` are one transaction. A conflicting pin blocks the transaction. Installing modules without a preset uses the internal empty base `complock-only`. Keep it out of the preset picker.

Use `PerformancePlanPreview.conflicts` to explain the winning source and value and each overridden source and value for an operation. A null value denotes removal. `sourceSummary` lists the applied and overridden operation IDs per source. Local pins win. M1's held-back and skipped rows remain separate.

Pass each diagnostic's `reasonKey` to i18n. Its evidence names the affected settings and sources. Timing overrides share one finding with a row for each setting. The optional action opens a focused review. No diagnostic edits files.

`GRIM-PERF-1:` codes carry portable choices and gameplay pins only. Review the recipient's `hardwareMismatches`, `existingHud`, `localPinsKept`, revision changes and module states. Share import is read-only and grants no commit token. Re-preview accepted choices through the local preset and module APIs. A modules-only draft leaves the local engine preset and pins in place.

## Updates and Patch Guard

Use `previewComplockUpdates(ids, restore)` for a review, then commit the returned plan. Omit IDs to select all compatible changes. The renderer overloads of `updateComplockComponents` and `updateAndRestorePatchPausedModules` accept `{ planId, approvedFingerprints }` for an existing review. They send that exact token to `commitComplockPlan`. The component ID overloads prepare a new plan in main. A catalog revision by itself never triggers a download. Published SHA-256, installed SHA-256 and canonical VPK identity are separate. An embedded identity by itself can identify a possible duplicate but cannot authorize replacement. Pins and local custom variants are excluded from automatic updates.

A per-install journal stages files, metadata and performance history together. It recovers an interruption before another mod mutation. The most recent CompLock plan that changed files has one persistent rollback snapshot (up to 512 MiB) independent of 24-hour mod backups. A combined apply restores engine settings and modules together. Pass `rollbackId` from the commit result to Undo. The header uses this snapshot when `rollbackHistoryId` matches the latest performance entry, or both are null. Rollback rejects later edits, changed tokens and blocked engine settings.

Guard runs locally at startup, on gameinfo refresh and before a modded launch. A present Steam manifest must report `StateFlags = 4` for writes. Steam build ID, Steam last-update time, client version and the catalog's game label are independent. Auto-pause (`protective`) pauses modules with changed sensitive resources. Notify only (`warn-only`) reports findings. Pause all (`strict`) additionally pauses HUD++ on an unvalidated build. A pause preserves intent, settings, variant and prior mount, and uses managed disabled storage. Disabling a paused mod cancels automatic restoration.

**Update & restore** requires a matching signed per-component `validatedBuildId` or `validatedClientVersion`. Every supplied field must match. The sampled public revision 325000001 has neither field. Its `game` label alone never permits an automatic restore.

**Enable anyway** uses `previewPausedComplockModules` to check the installed bytes, ownership and scripts, then remounts those same files for this build. It preserves the selected policy, pins and engine config. The next patch still runs the usual checks. **Play without** starts the regular modded launch with the paused modules left off.

## Feed, builders and QA

The [catalog](https://deadlockconfig.com/docs/pack/pack-data.json) and [detached signature](https://deadlockconfig.com/docs/pack/pack-data.json.sig) use the [published Ed25519 public key](https://github.com/jcStanii/Complock-App/blob/7e02cbc21446ecb44ba08a62a11ca078e2111dd3/assets/manifest-public-key.txt). Main verifies exact bytes, rechecks the cached signature, rejects older or conflicting revisions and validates every downloaded VPK. The six-hour cache uses ETags. Explicit refresh and offline retries have a five-minute minimum interval. Requests share a rate limit of one per second with a burst of two. There is no background poll.

For isolated QA, use `createComplockCatalog({ cacheDir, publicKey, loader, baseUrl, now })` in main with a dedicated cache. The deterministic fixture in `electron/main/services/__fixtures__/complock.ts` signs synthetic packs and serves the compressed artifacts in memory. No renderer input can change the verification key or origin.

The independent `complockBuilderEnabled` toggle defaults off. With permission, `https://deadlockconfig.com` can use Forge v1 over loopback ports 43110 through 43114. Probe `GET /forge/v1/ping`, then send raw VPK bytes to `POST /forge/v1/install` with `Content-Type: application/octet-stream`, `X-Forge-Protocol: 1` and `X-Forge-Type: hpbars` or `hitsounds`. A 202 means confirmation is pending. Each accepted design starts disabled as a custom variant and stays outside automatic updates.

## Privacy guide text for publication

When you open or refresh CompLock's catalog, import a pack or request an install or update, Grimoire can contact deadlockconfig.com for the signed catalog, its signature and selected pack files. The site receives ordinary web request details such as your IP address and which files were requested. Hardware checks, launch options, installed mod lists, setup codes and Patch Guard stay on your computer. If you enable CompLock builder installs, deadlockconfig.com can check whether Grimoire is listening locally and offer a custom health bar or hit sound. Each install asks for confirmation. You can turn off the bridge for CompLock in Settings under Preferences.
