# Performance config integration

Grimoire offers Clean FPS and eight community presets. This guide covers how
to update the pinned sources, review a change and recover a previous setup.
Read "Approval, policy and recovery" before integrating a new source.

## TL;DR decision

- **Curate a small set of pinned upstreams.** Two projects publish real
  `gameinfo.gi` configs under a bundle-able license: `Sqooky/OptimizationLock`
  (GPL-3.0, a collaborator, ships Sqooky / boot / Kaizu tiers plus three
  perf-addon VPKs) and `dacooderr/OptiLock` (GPL-3.0, genuinely different
  tuning, publishes git tags). Everything else is unlicensed, stale, or a
  dormant fork.
- **Do NOT build a generic "apply any GameBanana gameinfo.gi config" ingester.**
  The research below shows it cannot be made safe or low-maintenance.
- **Do nothing for QOL Lock.** The single most popular optimization mod is a
  plain VPK; the normal mod pipeline already handles it.

## Background: what these mods actually are

GameBanana hosts a cluster of Deadlock performance configs, all filed under the
generic **Quality of Life/Fixes** category (there is no dedicated config
category). Popularity by downloads (researched 2026-06-16):

| Downloads | Mod | Real type |
|--:|---|---|
| 3,768,048 | QOL Lock (650634) | **VPK / HUD mod** (no gameinfo.gi) |
| ~107,204  | dyson config (616141) | gameinfo.gi (full-file, ~20 versions) |
| ~66,584   | OptimizationLockV2 / Sqooky (656341) | gameinfo.gi bundle |
| ~57,876   | dacooderr QOL Lite + FPS (678180) | VPK + cfg bundle |
| ~30,628   | Optimisationlock (650519) | gameinfo.gi |
| ~22,651   | Fps config For Competitive (609804) | gameinfo.gi |
| ~17,231   | OptimizationDL / back3p (671812) | gameinfo.gi + textures |
| ~7,969    | Deadlock Competitive Config (658776) | gameinfo.gi + video.txt + VPK |

Key reframe: the headline mod (QOL Lock, 35x the next by downloads) is a single
`pak47_dir.vpk` with an in-game settings menu, not a gameinfo edit. The actual
gameinfo.gi-config niche is led by dyson and Sqooky and is an order of magnitude
smaller.

### Three archive shapes (all real, sampled)

- **Bare gameinfo.gi** (e.g. dyson `gameinfo_70.rar`): one file.
- **Bundle** (e.g. Deadlock Competitive Config): `gameinfo.gi` + `cfg/video.txt`
  + `addons/pak99_dir.vpk`.
- **Content-heavy** (e.g. Full FPS UP // skybox, 73 MB): mostly VPK content with
  a config rider.

So "config mod" is not a single file type. Payloads must be split by structure.

## Why a generic ingester is unsafe (the evidence)

Diffed five real configs' ConVars blocks (dyson, Deadlock Competitive, shintt,
Sqooky, boot). Findings:

1. **No reliable baseline.** Each author built on a different Deadlock patch
   version (filenames literally include `compatible_with_patch_2026-03-07`), so
   diffing an uploaded file against any single bundled baseline surfaces Valve's
   inter-patch changes as phantom "author edits." The intended delta cannot be
   recovered from one file.
2. **Every gameinfo.gi carries a full FileSystem/SearchPaths block** with
   `Game citadel/addons`. A drop-in install wipes Grimoire's search path and
   silently unloads every VPK mod (the issue #91 / DMM clobber). One sampled
   config even shipped a baked-in `// Deadlock Mod Manager - End` marker, i.e.
   it was built on a DMM-patched file. SearchPaths/FileSystem must always be
   discarded.
3. **`video.txt` is machine-specific and dangerous.** Sampled files contain
   `[CHANGE]` fields for `VendorID`, `DeviceID`, resolution, refresh rate, and
   monitor index, with the author warning not to copy them blindly. Applying it
   stomps the user's display setup. Never auto-apply; guided per-field merge
   only. (Bundled presets now write their video.txt render settings, with every
   display field held back: see "video.txt" under What shipped.)
4. **Boolean-encoding chaos.** The same convar is written `1` in one config and
   `true` in another, `0` vs `false` elsewhere (e.g. `cl_async_usercmd_send`,
   `r_directlighting`, `r_citadel_gpu_culling_shadows`). A naive value diff
   treats these as conflicts. Any comparison must normalize `1<->true` and
   `0<->false`.
5. **Configs disagree on aggressiveness and contain bugs.** Scope ranged 210 to
   443 convars (829 distinct keys across just five files). boot is the
   nuke-everything end; Deadlock Competitive is conservative. Visible author
   errors exist (`sc_instanced_mesh_lod_bias` is `0.15` in Sqooky vs `10`/`15`
   elsewhere; `r_size_cull_threshold_shadow` is `200` in boot vs `1`) - the same
   class as the upstream `r_aspectratio` bug, which is now offered as an opt-in
   rather than hardcoded out.
   Where configs differ, there is no "correct" universal value; that is
   inherently a preset/slider choice, not something auto-derivable.

There IS a real **consensus core**: ~50 convars that 4-5 independent authors set
to the same value (disable shadows/SSAO/bloom/DoF/grass/hair AO, panorama blur
and box-shadow off, phys threading on, particle batch mode, etc.). That
intersection is extractable and safe; everything beyond it is author-specific.

## What shipped

Grimoire ships nine presets. The first-party default is `grimoire-clean`
(Clean FPS). Its operations live in `scripts/performance-presets.json`.
The generator uses a digest of the local definition for its marker revision.
It cuts shadows, fog, post-processing, clutter, ragdolls and audio work while
leaving threading, DX11 buffers, texture streaming, draw distance, lighting,
display choices and spectator delta frames at stock.

The other eight presets are `sqooky-default`, `eskay`, `sqooky-testing`,
`boot-max-fps`, `kaizu-min-spec`, `optilock-fps`, `optilock-max` and
`optilock-ultra-potato`. The generator verifies pinned upstream files by
SHA-256 and computes a section/key diff against stock. Regenerate
`performanceConfigData.ts` with `npx --yes pnpm@12 perf:presets`.
Use `--check` to verify the committed output.

Invariants that hold:
- Patch in place, never replace the file.
- Never touch FileSystem/SearchPaths (`fixGameinfo` in `system.ts` owns it).
- Markers record stock values so Remove restores the original regardless of
  preset or overrides.
- LF-normalize before patching, restore EOL on write.
- Switching preset removes the applied one by its markers first, so the file
  always goes stock -> preset and never accumulates two presets' markers.

Documented safety exclusions live beside the pins. They currently include
boot's `DistanceField=0` section edit, which access-violates in the current
Deadlock build when combined with boot's convar body; live launch bisection
confirmed the full boot preset stays running without that one edit. No other
bundled preset currently sets it.

`r_lightmap_size` is excluded too. Since Valve's 2026-10-13 update, gameinfo.gi
can no longer switch off the sun, stationary lights or baked shadows
(`lb_enable_sunlight` and friends are `gameinfo_cannot_override`), and every
OptiLock config's tiny lightmap cap (4, or 0 for Potato and Ultra Potato) then
renders the map nearly black. Launch bisection on Ultra Potato v5.7 cleared it
with this key alone back at stock. Cached track-latest bodies are re-filtered
against today's excluded keys as well as sections, so an older cache cannot
bring it back.

`MaterialSystem2/RenderModes` is excluded as a whole section because it is a
list (seven `game` entries), not key/value pairs. The parser keeps the last
duplicate and the patcher edits every occurrence of a key, so configs written
before Valve added `ShadowSilhouette` (boot, OptiLock) diffed to
`game "FrontDepth"` and collapsed all seven render modes into one. Track-latest
users on v1.30.x hit this at runtime; `latestAsPreset` re-applies today's
section exclusions to cached bodies so the fix reaches them without a refetch.
Any future list-valued section needs the same treatment.

### video.txt

OptiLock's configs and Sqooky's Max FPS config ship a `video.txt` next to their
gameinfo.gi, and the authors are explicit that the config looks wrong without
it (OptiLock's README: "You *MUST* do both or else you will have a very weird
looking game").
Their instructions are to paste it over everything under `DeviceID` in the
user's own video.txt.

Since the 2026-09-29 update Deadlock keeps its cfg in Steam userdata and reads
`userdata/<account>/1422450/local/cfg/video.txt`, falling back to
`game/citadel/cfg/video.txt` only until the game first writes the userdata
copy. Writing the game folder's copy while the userdata one exists changes
nothing in game, which made every video-shipping config look broken: the
gameinfo.gi half ran against the user's own render settings. `getVideoPath`
takes the userdata copy of the account whose `machine_convars.vcfg` is newest
(the game rewrites it on every launch) and falls back to the game folder. The
sidecar records which file was written; when the game starts reading another
one, status counts the values as not applied and the next apply reverts the old
file before writing the new one.

Grimoire writes the `setting.*` entries in place (`performanceVideo.ts`) and
never the header. `videoSha256` on a preset pins the sibling file per release,
like `sha256` pins the gameinfo.gi. OptiLock's `verbatimVideo` preserves
authored render values and display candidates at import. The effective plan
protects resolution, monitor, refresh, window mode, V-Sync, FPS cap, latency
mode and the other `video.exclude` settings until the user explicitly sets
`allowDisplayOverrides`. Display consent also applies to the exact author config.
The generator drops gameplay controls such as `r_citadel_outlines` from
video settings so the corresponding gameinfo.gi toggle governs them.

`video.max` caps the imported mip bias at 4 for non-verbatim sources. All
sources also pass through the local hardware policy. On a GPU with at least
8 GB of dedicated VRAM, or when VRAM is unknown, the default plan withholds
a mip bias above 2. Opting into a more aggressive cut can affect lighting.
Grimoire does not install the Sinner's Light Fix VPK.

Deadlock rewrites video.txt whenever a graphics setting changes in game and
keeps no comments, so this half has no markers. The sidecar records, per key,
the value written and the value replaced (null = absent). A key Grimoire already
owns keeps its pre-Grimoire original across reapplies. Revert only touches keys
that still hold Grimoire's value: anything the user or the game changed since is
theirs, and a reapply (an opt-in toggle, an update, a version pick) leaves it
too, like hand edits on the gameinfo.gi side. Status reports how many written
values the file still holds, and the card's "Put them back" is the one apply
that writes over them (`restoreVideo`).

An I/O failure on video.txt aborts the transaction and rolls back all staged
changes. A missing or unparseable file leaves the corresponding operations
out of the effective plan. The preview reports why they were skipped.

#### Variants

OptiLock Ultra Potato (v5.6) ships two: `video(No Shadows).txt` and
`video(Shadows).txt` (the latter byte-identical to the Potato Config's
video.txt). After the exclusions and the mip-bias cap they differ in
`r_citadel_shadow_quality` and `shaderquality` (-1 vs 0). Such a preset lists
them in the manifest as `videoVariants` instead of `videoSha256`: an `id`, the
`file` name next to the gameinfo.gi (`fileByRef` for older names, v5.5 called
the No Shadows file `video.txt`) and a per-release sha256 each. The first is
the default, and a non-default variant may only exist where the default does.

The generated release keeps the default in `video`/`videoSha256` and the others
in `videoVariants`; the family's `upstream.videoFiles` lists every variant with
every name it has had, which is what the track-latest fetch tries next to the
config path. A release that ships one file (Ultra Potato v5.5) has no
`videoVariants`, so the card shows no choice. The user's pick is
`performanceVideoVariants[presetId]` in settings (missing, or one the release
does not ship, means the default) and rides every apply as `videoVariant`; the
sidecar records which variant was written so wipe recovery and Undo restore it.
Switching variants retains the approved gameinfo.gi source and requests the
new variant's video settings. Track-latest entries cached before variant support have no
`videoVariants` and are rebuilt on the next check (`cachedLatestIsCurrent`).

### Approval, policy and recovery

`checkPerformanceLatest` fetches candidates into `performance-latest.json`.
It never writes into the game installation. A matching pre-history source
is retained in app data before a new check replaces the cache. Opening
the card, checking for updates and changing settings leave the active
revision pinned. `getPerformanceUpstreamDiff` compares normalized operations
and returns a preview for explicit approval, including changes held back
by the policy. If an older install has no snapshot and its commit is missing,
the planner reconstructs only its marked operations and recorded video settings.
This also handles authors reusing a version label for a different commit.
The bundled-only option keeps offline reviews independent of the update cache.
Clean FPS never checks a remote feed.

The Performance config card shows all nine bundled presets. Selecting a preset
enables it immediately. The master switch enables the saved choice or Clean
FPS with hardware adaptation on, and removing the preset keeps CompLock
modules active. Each engine edit reads the last verified state at the head
of a per-installation queue. A background preview supplies counts only.
**Advanced** contains release tracking, video options, layer controls, pins,
the editor, setup codes, Recovery, Patch Guard and recent history.

Grimoire runs local diagnostics on load and after changes. Actionable findings
appear inline with source-specific instructions. **Check my setup** in
Settings search also shows informational findings. The check ignores unchanged ConVars from the first-edit
`gameinfo.gi.grimoire-bak` snapshot, falling back to `gameinfo.gi.grimoire-backup`.
It also recognizes Valve's stock defaults, including newer timing values than
the pinned generator fixture. Both checks apply to `gameinfo.gi` only.
Explicit `autoexec.cfg` and launch overrides still appear in the diagnostic.

`getPerformanceUpstreamDiff(presetId, bundledOnly, draft?)` can carry the
current layers, opt-ins and pins into an inline update review with PC tuning
on. It resets display consent, per-key exceptions and texture-cut consent.
A setup code that also changes modules commits a combined CompLock plan.
`replaceLayers` clears old
layer choices before applying the requested ones. The renderer groups
changes by the planner's `operationLayers` and displays any `blockers`
before enabling commit. The main process also enforces the No Cloth
dependency before writing.

The main process supplies immutable sources and local hardware evidence to
`resolvePerformancePlan`. A CompLock component can supply a
`PerformancePlanSource` with a revision and section, ConVar and video
operations. Later sources take precedence by qualified key. The shared
planner resolves layers, dependencies, local edits and enabled global pins.
It compares Boolean and numeric spellings with `normalizeConvarValue`.
The author spelling survives on disk. The renderer can request choices
but cannot submit file paths, hardware, arbitrary sources or committed bytes.

- Hard blocks apply to every destination regardless of user choices.
- The PC tuning filter skips engine scheduling and simulation changes.
  Unreviewed upstream scheduling patterns are withheld during import.
- Device, renderer and platform checks filter incompatible operations.
  Explicit texture consent permits cuts to memory and resolution budgets.
- Display changes need separate consent.

`getHardwareProfile` caches machine evidence locally. It re-reads launch
options and the active account's video file for planning. A game device ID
can disambiguate a laptop's adapters. Unresolved or conflicting evidence
leaves VRAM unknown. Capacity recommendations are estimates. No hardware
data goes into requests, saved approvals or the fetch cache.

`previewPerformancePlan` simulates the existing in-place patcher. The main
process tracks a bounded set of pending plan IDs. `commitPerformancePlan`
re-reads the sources, destination files, sidecar and relevant hardware
settings. A stale ID fails without committing. Legacy apply uses the same
planner. `policyWithheld` and disabled-layer omissions are recorded
separately from user omissions in `overridesByPreset`.

**See skipped** counts only settings that have an **Allow** control. Each
exception applies immediately. Turning **Adapt config to this PC** off
previews the current source and passes its plan ID to
`previewExactPerformancePlan(planId)`. Main verifies that source again,
sets `safetyShield: false` and adds eligible hardware exceptions before
issuing a fresh plan ID. Platform, renderer, display and hard limits still
apply. Turning adaptation on clears author exceptions.
An engine write returns a `changeId` for the Undo toast. Passing that ID
to `undoLastPerformanceChange` prevents an old toast undoing a later edit.

`performance-history` in app data holds per-installation, digest-verified
approvals and up to 20 changes. Every transaction stages sibling files and
journals the old and new contents of gameinfo.gi, any affected video files,
the sidecar and the history index. Removing the journal commits the change.
Recovery restores the old bytes or original absence and leaves external
edits untouched. Undo checks that files still match the last write.
Last-working restore and `restorePerformanceHistoryEntry(id)` replay a
verified approval on today's base, preserving local search paths and the
currently managed CompLock sources. The latest entry's `canUndo` tells
the renderer whether a previous change is available. Undo also checks
for changes to coupled modules before writing. A game session observed
running for at least a minute can mark its approval as working on exit.
The approved digest and gameinfo.gi
must still match. Until one is confirmed, restore falls back to a previous
approval.

`launchWithoutPerformance` temporarily removes managed edits independently
of VPK stashing. A restart can resume the pending restoration. The files
return after a confirmed exit, a cancelled start or a failed launch.
The game can rewrite video settings during play, so the restore can rebase
onto current files.

### Marker grammar

The block header is the authoritative record of what is in the file; the sidecar
can be stale, absent, or from a hand-copied install.

```
// ==== Grimoire Performance Config BEGIN (preset=<id> v<version> @<commit12>) ====
```

`@<commit12>` identifies the local definition or pinned upstream commit. It is
load-bearing, not decoration: these upstreams version in prose (Sqooky publishes
no git tags at all), so a regenerated preset can carry the same `version` string
and a different body. The commit is what makes "is the body in this file the body
this build generates?" answerable. It parses as optional so markers written
before it existed still read; a missing commit counts as "cannot prove it
matches".

Per-line markers are unchanged: injected lines end `// grimoire-perf added`,
edited stock lines end `// grimoire-perf was "<orig>"`, removed stock lines
become `// grimoire-perf removed: <line>`.

### Override harvesting and preset drift

Reapply harvests the user's deviations from the marker lines and layers them back
on. That inference is only valid while the definition in the file matches the
definition being applied. When the marker says otherwise (a Grimoire update moved
the preset), only a marker line the user commented out is unambiguous:

- a value differing from the preset value may be a value the bump changed
- a marker-added key the preset no longer lists is a key the bump dropped
- a preset key with no line in the file is a key the bump added

Reading those as user intent pinned retired upstream values forever, suppressed
every key the new version added, and re-applied gameplay convars the
creator-setting split keeps separate. Overrides banked while the definitions
matched are still layered on; only fresh inference is suspended.

### Creator gameplay convars are individually controlled

Convars that change what the player can see or how the camera is framed (enemy /
trooper / boss outlines and glows, see-thru-walls, `cl_glow_brightness`,
`r_citadel_*outline*`, `r_aspectratio`, FOV keys, camera pitch limits, bullet
tracers (`r_drawtracers*`, which OptiLock shipped off through v5.5 and boot and
Ultra Potato still do), hideout and debug-draw tooling, and the unit-status HUD
readability keys below) are
stripped from every preset body at generation time and exposed as individual
controls. The creator's visibility and camera values are included by default,
and the user can exclude any of them. Developer and hideout-testing tools stay
off unless explicitly enabled.

The enforcement is in the generator, not in a hand-audited list:
`optIn.patterns` in the pin manifest describes what a visibility or framing key
looks like, and any matching key that is not classified (`optIn.keys`,
`exclude.keys`, or `optIn.allowInBody` with a stated reason) is a hard failure.
A list alone would rot on the first `--refresh`.

#### The unit-status family is classified by key, not by pattern

`citadel_unit_status_use_new` (health bar style) and
`citadel_unit_status_hide_names` (names over units) are creator controls because they
change what the player reads off the HUD, but neither matches any entry in
`optIn.patterns`. They are held back purely by their `optIn.keys` membership,
so **a `--refresh` that introduces a new `citadel_unit_status_*` key will not
flag it**, and it would ship inside a preset body. Re-audit that prefix by hand
after any pin bump.

Closing the gap means adding a `unit_status` pattern, which in turn forces a
classification for the three keys the presets currently set in-body:
`citadel_unit_status_delta_decay_delay`, `..._delta_decay_rate`, and
`..._old_update_rate`. Those look like genuine render/update-cost settings
rather than readability choices, so they would want `allowInBody` entries with
a stated reason, and that reason should be verified in-game rather than
guessed. Left open deliberately.

## Explicitly out of scope

- Generic ingestion of arbitrary GameBanana gameinfo.gi configs (unsafe, see
  evidence above).
- dyson and other full-file replacement configs (no manifest, no relationship,
  per-patch churn; would force the unsafe auto-diff path).

## Still open

- **User-exposed sliders from an upstream-owned manifest**, ideally hosted in the
  OptimizationLock repo, Zod-validated, with a bundled pinned fallback. Controls:
  `key / section / type / range / presetValues / description / warning /
  requires`.
- **Perf-addon VPKs as optional installs.** OptiLock ships four under `Essential
  Fixes/` (SinnersLightFix, SoulContainer, ScopeDownscale,
  OptimizedMcGinnisWall). They belong in the normal VPK pipeline, not the
  gameinfo patcher. OptiLock's Potato configs ship `r_texture_stream_mip_bias`
  6 and 8, subject to hardware limits, and its README says past 4 you need Sinner's
  Light Fix, so these configs currently rely on the user installing it.
- **Ask Sqooky to cut git tags.** Published tags would give the five
  OptimizationLock presets a release identifier alongside the commit.

## Updating presets

```bash
npx --yes pnpm@12 perf:presets                    # regenerate from the current pins
npx --yes pnpm@12 perf:presets --check            # verify the committed data matches the pins
npx --yes pnpm@12 perf:presets --refresh all      # move pins deliberately, then regenerate
npx --yes pnpm@12 perf:presets --refresh optilock-fps
```

Edit Clean FPS in the manifest. Community preset values come directly from
upstream. Never hand-edit `performanceConfigData.ts`. A sha256 mismatch is a hard failure
by design: it means a tag moved, a branch was force-pushed, or the fetch was
tampered with, and none of those should quietly change what Grimoire writes into
someone's `gameinfo.gi`. A tag-pinned source is also checked against the tag it
claims, so the release the UI credits cannot drift from the code shipped.

`--check` is deliberately NOT wired into CI: it needs network access to
raw.githubusercontent.com, and a third-party outage failing CI is a bad trade
when the vitest suite already gates behavior offline.

## References

- Upstreams: https://github.com/Sqooky/OptimizationLock and
  https://github.com/dacooderr/OptiLock (both GPL-3.0)
- Implementation: `electron/main/services/performanceConfig.ts`,
  `performanceConfigData.ts` (generated), `ipc/performanceConfig.ts`,
  `scripts/gen-performance-presets.mjs`, `scripts/performance-presets.json`,
  `src/components/performance/` (`PerformanceConfigCard`,
  `GameplayOptIns`)
- Round-trip and drift tests: `electron/main/services/performanceConfig.test.ts`
- SearchPaths ownership: `electron/main/services/system.ts` (`fixGameinfo`),
  `deadworks-servers.md`
- GameBanana API: `gamebanana_api_reference.md` (Deadlock game id 20948)
