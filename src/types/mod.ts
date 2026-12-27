import type { AppTheme } from '../lib/theme';

export interface MergedModSource {
  /** Filename of the source VPK after the merge: typically in `.disabled/`
   *  because mergeMods disables sources to free their priority slots. May
   *  drift if reconcile renames the file between merge and unmerge, which
   *  is why `sha256AtMergeTime` exists as a content-identity fallback. */
  fileName: string;
  modName: string;
  /** Source mod thumbnail at merge time. Captured here so the merged-mod
   *  thumbnail collage survives the source being deleted. */
  thumbnailUrl?: string;
  gameBananaId?: number;
  gameBananaFileId?: number;
  /** GameBanana section ("Mod" / "Sound" / etc.) for the source. Captured
   *  so the contents modal can build the right gamebanana.com URL (mods
   *  live under /mods/, sound mods under /sounds/). */
  section?: string;
  enabledAtMergeTime: boolean;
  priorityAtMergeTime: number;
  /** sha256 of the source VPK captured before disable. Used as a content-
   *  identity fallback when the fileName lookup misses (e.g. reconcile
   *  renamed the file after merge). Optional because legacy merges before
   *  this field existed don't have it. */
  sha256AtMergeTime?: string;
}

/** Provenance for a VPK handed to Grimoire by deadlockforge.net over the local
 *  install bridge. DeadlockForge forges VPKs in the browser, so unlike a
 *  GameBanana download there is no remote record to enrich from: everything we
 *  know is what the user confirmed in the install dialog. Presence of this
 *  block is what marks a mod as forge-built. */
export interface ForgeInstallInfo {
  /** Sanitized display name shown in the confirmation dialog. */
  name: string;
  /** Sanitized author, when the site sent one. */
  author?: string;
  /** Advisory forge category: sound, texture, itemart or hud. */
  type?: string;
  /** Validated web origin the install came from, e.g. https://deadlockforge.net.
   *  Recorded so the user can always see where a mod came from after the fact. */
  origin: string;
  installedAt: string;
}

export interface MergedModInfo {
  /** Random ID generated at merge time. Surfaced for UI keys and logging;
   *  the mod's normal `id` (md5 of filename) is what callers use to operate
   *  on the merged mod itself. */
  id: string;
  createdAt: string;
  /** Portable-profile share code (mp1:...) capturing the source list. This is
   *  both the unroll fallback when source VPKs are missing AND the shareable
   *  representation of this merged mod (paste into someone else's Grimoire). */
  shareCode: string;
  sources: MergedModSource[];
}

/**
 * One hero-card choice inside the Locker cosmetics VPK. The user picked this
 * hero's card art out of `source` (a mod they may or may not otherwise run);
 * the rebuild splits just this hero's `panorama/images/heroes/<codename>_`
 * files out of the source and folds them into the consolidated VPK.
 */
export interface LockerCardSelection {
  heroCodename: string;
  heroName: string;
  /** Variant tokens captured from the source (e.g. ["card","vertical","mm"]).
   *  Informational: the split takes the whole per-hero panorama prefix. */
  variants: string[];
  source: {
    /** Where this card came from. Absent or `"mod"` = an installed mod VPK
     *  (the original behavior). `"custom"` = a user-uploaded PNG set, built into
     *  a persistent staging VPK the rebuild resolves by `heroCodename` rather
     *  than by addon lookup. */
    kind?: 'mod' | 'custom';
    /** Folder-relative metaKey of the source VPK (bare filename for a base
     *  citadel/addons mod, "addonsN/<file>" for an overflow mod). Named
     *  `fileName` for back-compat: pre-overflow selections stored the bare
     *  filename, which IS the base mod's metaKey, so they still resolve. May
     *  drift if reconcile renames or overflow moves it; `sha256AtApplyTime` is
     *  the content-identity fallback for relocation. For a custom source this is
     *  the synthetic id `custom:<heroCodename>`. */
    fileName: string;
    modName?: string;
    gameBananaId?: number;
    sha256AtApplyTime: string;
  };
  addedAt: string;
}

/**
 * Manifest stamped on the single Locker-managed cosmetics VPK that holds every
 * applied hero card. Its presence marks the VPK as Locker-managed so the rest
 * of the UI (Installed, Locker piles, Conflicts, profile export) hides it.
 * Rebuilt automatically on every apply/revert; unlike `merged`, there is no
 * user-facing unmerge.
 */
export interface LockerCosmeticsInfo {
  /** One entry per hero, keyed by heroCodename. */
  cards: LockerCardSelection[];
  rebuiltAt: string;
}

export interface ApplyHeroCardResult {
  /** Source identity (folder-relative metaKey; == filename for base mods) now
   *  providing this hero's card, or null if reverted. */
  activeSourceFileName: string | null;
  /** Source identities (metaKeys) dropped because their VPK was gone at rebuild. */
  missingSourceFileNames: string[];
}

/**
 * Optional per-ability volume/pitch retune, applied on top of the chosen clips
 * via the soundevents codec. Absent (or all-neutral) means the clips play at
 * their native level. Empty when the bundled vpkmerge lacks the soundevents
 * packer (pre-v0.4.0).
 */
export interface AbilitySoundParams {
  /** Volume offset in dB added to each retuned event's level (0 = unchanged).
   *  Soundevents `volume` is an absolute dB field; this offset is layered onto
   *  the event's current value at synthesis time. */
  volumeDb?: number;
  /** Pitch multiplier written to each retuned event (1 = unchanged). Matches the
   *  soundevents `pitch` field (a multiplier; vanilla values cluster around 1). */
  pitch?: number;
}

/**
 * One per-(hero, ability) sound choice inside the Locker sound VPK. The user
 * picked this ability's sound out of `source`; the rebuild splits just that
 * ability's clip paths out of the source and folds them into the consolidated
 * VPK. (Slot 4 = ultimate; see AbilitySlot.)
 */
export interface LockerSoundSelection {
  heroName: string;
  heroCodename: string;
  slot: AbilitySlot;
  /** Exact `.vsnd_c` paths extracted from the source for this ability. */
  clipPaths: string[];
  /** Optional volume/pitch retune for this ability (see AbilitySoundParams). */
  params?: AbilitySoundParams;
  source: {
    /** Folder-relative metaKey of the source VPK (bare filename for base
     *  citadel/addons, "addonsN/<file>" for overflow). Named `fileName` for
     *  back-compat (see LockerCardSelection.source.fileName). `sha256AtApplyTime`
     *  relocates it if reconcile renamed or overflow moved it. */
    fileName: string;
    modName?: string;
    gameBananaId?: number;
    sha256AtApplyTime: string;
  };
  addedAt: string;
}

/**
 * Manifest on the single Locker-managed sound VPK that holds every applied
 * per-ability sound. Presence marks the VPK as Locker-managed so other surfaces
 * hide it. Rebuilt on every apply/revert; no user-facing unmerge. Separate from
 * lockerCosmetics (cards): disjoint paths, independent lifecycle.
 */
export interface LockerSoundsInfo {
  /** One entry per (heroCodename, slot). */
  sounds: LockerSoundSelection[];
  rebuiltAt: string;
}

export interface ApplyHeroSoundResult {
  /** Source identity (folder-relative metaKey; == filename for base mods) now
   *  providing this ability's sound, or null if reverted. */
  activeSourceFileName: string | null;
  /** Source identities (metaKeys) dropped because their VPK was gone at rebuild. */
  missingSourceFileNames: string[];
}

/** One applied hero-card override, summarized for the Locker Overrides popup. */
export interface LockerOverviewCard {
  heroName: string;
  /** Source identity (folder-relative metaKey; == filename for base mods) whose
   *  card art is applied. Joins to the installed mod by metaKey for its
   *  thumbnail/name; the revert itself is keyed by heroName. */
  sourceFileName: string;
  modName?: string;
}

/** One applied ability-sound override, summarized for the popup. */
export interface LockerOverviewSound {
  heroName: string;
  slot: AbilitySlot;
  /** Source identity (folder-relative metaKey; == filename for base mods)
   *  providing this ability's clip. Joins to the installed mod by metaKey for its
   *  preview audio/name; the revert is keyed by (heroName, slot). */
  sourceFileName: string;
  modName?: string;
  /** True when this slot carries a non-neutral volume/pitch retune. */
  tuned: boolean;
  /** The applied volume/pitch retune, so the popup's sliders reflect it. */
  params?: AbilitySoundParams;
}

/** Everything the Locker is currently overriding, for the Locker Overrides popup. */
export interface LockerOverview {
  cards: LockerOverviewCard[];
  sounds: LockerOverviewSound[];
  /** Applied ability-color recolors, one per hero (see LockerColorSelection). */
  colors: LockerColorSelection[];
  /** Applied trippy skin paints, one per hero (see LockerTrippySkinSelection). */
  trippySkins: LockerTrippySkinSelection[];
}

/** Which slice of Locker overrides to clear. */
export type LockerClearScope = 'all' | 'cards' | 'sounds' | 'colors' | 'trippy';

/** One applied hero card decoded to a preview thumbnail, for the popup. Decoded
 *  on demand from the managed cosmetics VPK (the real applied art, not the
 *  source mod's GameBanana cover), so it's a separate call from the cheap
 *  overview/count. */
export interface LockerCardThumbnail {
  heroName: string;
  /** PNG data URL of the most representative applied variant (card cover first). */
  dataUrl: string;
}

/** The source (and any volume/pitch retune) applied for one ability slot, read
 *  back so the picker can reflect the active pick + slider positions. */
export interface ActiveHeroSound {
  slot: AbilitySlot;
  /** Source identity (folder-relative metaKey; == filename for base mods). The
   *  sound picker compares this against each mod's metaKey to mark the active row. */
  sourceFileName: string;
  params?: AbilitySoundParams;
}

/**
 * One per-hero ability-color choice inside the Locker colors VPK. The user
 * recolored this hero's ability VFX (particles + color textures + baked vertex
 * colors) to a single absolute `hue`; the rebuild bakes that hero's VFX (cached
 * by codename+hue) and folds it into the consolidated colors VPK. At most one
 * selection per hero.
 */
export interface LockerColorSelection {
  heroName: string;
  /** Model/particle codename the recolor targets (Paige = `bookworm`). */
  heroCodename: string;
  /** Absolute hue (0-359 degrees) every ability color is set to. */
  hue: number;
  /** Saturation scale applied on top of each source color (1 = keep source, >1
   *  lifts pale washed-out areas toward the picked color, <1 mutes to a pastel).
   *  Hue alone can't make e.g. a light blue: saturation + brightness do. */
  saturation: number;
  /** Brightness (HSV value) scale (1 = keep source, >1 lighter, <1 darker). */
  brightness: number;
  /** Recolor mode. 'hue' (or absent, for older persisted entries) = one absolute
   *  color via `recolor-hero`. 'prism' = a rainbow spectrum via `vpkmerge prism`.
   *  'gradient' = a prism spread over a custom gradient (see `gradient`). In
   *  prism/gradient modes hue is a spectrum rotation, not an absolute color.
   *  'trippy' = a procedural trippy VFX paint via `vpkmerge trippy-vfx` (see
   *  `trippy`); hue/saturation/brightness are unused in that mode. */
  mode?: 'hue' | 'prism' | 'gradient' | 'trippy';
  /** Prism/gradient only: animate the spectrum so it sweeps over each particle's
   *  lifetime (`prism --animated`). Ignored in hue mode. */
  animated?: boolean;
  /** Gradient mode only: the `--gradient` spec, either a preset name
   *  (fire/ice/toxic/sunset/ocean/neon/gold/void) or a stop list
   *  `pos:hue:sat,...`. */
  gradient?: string;
  /** Trippy mode only: the procedural style/params for the VFX paint. */
  trippy?: TrippyVfxChoice;
  addedAt: string;
}

/**
 * Manifest on the single Locker-managed colors VPK that holds every applied
 * ability recolor. Presence marks the VPK as Locker-managed so other surfaces
 * hide it. Rebuilt on every apply/revert. Separate from lockerCosmetics (cards)
 * and lockerSounds (disjoint paths, independent lifecycle).
 */
export interface LockerColorsInfo {
  /** One entry per hero (heroCodename). */
  colors: LockerColorSelection[];
  rebuiltAt: string;
}

/** The color applied for a hero's ability VFX, read back so the color picker can
 *  reflect the active selection. */
export interface ActiveHeroColor {
  /** Applied absolute hue (0-359 degrees). Meaningless in prism mode. */
  hue: number;
  /** Applied saturation scale (1 = source). */
  saturation: number;
  /** Applied brightness scale (1 = source). */
  brightness: number;
  /** Which recolor is applied: a single hue, the rainbow prism, a custom
   *  gradient, or a trippy VFX paint. Absent on older persisted entries
   *  (treat as 'hue'). */
  mode?: 'hue' | 'prism' | 'gradient' | 'trippy';
  /** Prism/gradient only: whether the applied spectrum is animated. */
  animated?: boolean;
  /** Gradient mode only: the applied gradient spec (preset name or stop list). */
  gradient?: string;
  /** Trippy mode only: the applied procedural style/params. */
  trippy?: TrippyVfxChoice;
}

export interface ApplyHeroColorResult {
  /** The applied hue (0-359), or null after a revert. */
  hue: number | null;
  /** The applied saturation scale, or null after a revert. */
  saturation: number | null;
  /** The applied brightness scale, or null after a revert. */
  brightness: number | null;
}

/** Result of applying the rainbow prism (or a custom gradient) to a hero's VFX. */
export interface ApplyHeroPrismResult {
  /** Applied spectrum rotation in degrees (prism reuses the hue field as a rotation). */
  hue: number;
  /** Applied saturation scale on the spectrum. */
  saturation: number;
  /** Applied brightness scale on the spectrum. */
  brightness: number;
  /** Whether the applied spectrum animates over each particle's lifetime. */
  animated: boolean;
  /** The applied gradient spec, or null for the full rainbow. */
  gradient: string | null;
}

/** Procedural trippy pattern styles (vpkmerge trippy-skin / trippy-vfx /
 *  trippy-preview). Shared by the main-process bake services and the Locker
 *  Effects panel so the two never drift. */
export const TRIPPY_STYLES = [
  'confetti',
  'liquid',
  'moire',
  'kaleido',
  'holo',
  'glitch',
  'thermal',
  'gradient',
  'camo',
  'carbon',
  'galaxy',
  'halftone',
  'lava',
  'vaporwave',
  'moo',
] as const;
export type TrippyStyleName = (typeof TRIPPY_STYLES)[number];

/** Particle animation depth for trippy VFX (vpkmerge `--animation-style`).
 *  sweep retimes texture scroll, loop also loops color gradients, cycle also
 *  inserts runtime color-cycle operators where safe. */
export const TRIPPY_ANIMATION_STYLES = ['off', 'sweep', 'loop', 'cycle'] as const;
export type TrippyAnimationStyle = (typeof TRIPPY_ANIMATION_STYLES)[number];

/** Which materials a trippy SKIN paint touches. */
export type TrippySkinTargets = 'all' | 'body' | 'weapons';
/** Which effect sets a trippy VFX paint touches. */
export type TrippyVfxTargets = 'all' | 'abilities' | 'weapons';

/** Request for one animated trippy preview sprite (vpkmerge trippy-preview).
 *  Pure pattern generation: hero-independent and cheap (no VPK read). */
export interface TrippySpriteOptions {
  colors?: string[];
  /** Moo density multiplier, 0.25..8. Omitted means 1x. */
  scale?: number;
  style: TrippyStyleName;
  /** Pattern phase / hue offset, normalized 0..1. */
  phase: number;
  /** UV-scroll speed scale; advances the phase across the frame loop so the
   *  swatch loop speed mirrors the runtime scroll the bake would apply. */
  scroll: number;
  /** Pattern blend strength over the checkerboard base, 0..1. */
  intensity: number;
  /** Frames in the loop (clamped to 1..48 by the binary). */
  frames: number;
  /** Square tile size per frame in px (clamped to 16..512 by the binary). */
  size: number;
}

/** One rendered trippy preview sprite: a PNG strip of `frames` tiles, each
 *  `size` x `size`, laid out left to right. The renderer plays it as a flipbook. */
export interface TrippySpriteResult {
  dataUrl: string;
  frames: number;
  size: number;
}

/** The procedural style/params for a trippy ability-VFX paint. Lives inside a
 *  LockerColorSelection (mode 'trippy'): trippy VFX patches the same particles
 *  as recolor/prism, so it shares the one-selection-per-hero colors VPK and can
 *  never stack with another recolor for the same hero. */
export interface TrippyVfxChoice {
  style: TrippyStyleName;
  /** Texture blend / particle emphasis strength, 0..1. */
  intensity: number;
  /** Pattern phase / hue offset, normalized 0..1. */
  phase: number;
  animationStyle: TrippyAnimationStyle;
  /** Particle animation strength (0..3; 0 behaves like animationStyle 'off'). */
  animationIntensity: number;
  targets: TrippyVfxTargets;
}

/** Result of applying a trippy VFX paint: the normalized choice as baked. */
export type ApplyTrippyVfxResult = TrippyVfxChoice;

/**
 * One per-hero trippy SKIN paint inside the Locker trippy-skins VPK (pak04).
 * Disjoint from ability colors: this repaints the hero's body/weapon material
 * textures (models/heroes*), not particles, so it composes with an applied
 * ability color or trippy VFX. At most one selection per hero.
 */
export interface LockerTrippySkinSelection {
  heroName: string;
  /** Model/material codename the paint targets (same table as ability colors). */
  heroCodename: string;
  style: TrippyStyleName;
  /** Texture blend strength, 0..1 (0 = original texture). */
  intensity: number;
  /** Runtime VMAT UV-scroll speed scale (1 = reference speed). */
  scroll: number;
  /** Pattern phase / hue offset, normalized 0..1. */
  phase: number;
  targets: TrippySkinTargets;
  addedAt: string;
}

/** Manifest on the Locker-managed trippy-skins VPK (mirrors LockerColorsInfo). */
export interface LockerTrippySkinsInfo {
  /** One entry per hero (heroCodename). */
  skins: LockerTrippySkinSelection[];
  rebuiltAt: string;
}

/** The trippy skin currently applied for a hero, read back so the Effects panel
 *  can reflect the active selection. */
export interface ActiveTrippySkin {
  style: TrippyStyleName;
  intensity: number;
  scroll: number;
  phase: number;
  targets: TrippySkinTargets;
}

/** Result of applying/reverting a trippy skin: nulls after a revert. */
export interface ApplyTrippySkinResult {
  style: TrippyStyleName | null;
  intensity: number | null;
  scroll: number | null;
  phase: number | null;
  targets: TrippySkinTargets | null;
}

/**
 * Global (non-hero) cosmetic mod types the Locker groups on a second axis,
 * alongside the per-hero piles. Linked submissions derive their General
 * destination from GameBanana category ancestry. Explicit manual assignments
 * and previously classified local files retain their chosen destination.
 */
export type GlobalModType = 'hidden-king' | 'archmother' | 'patron' | 'sinner' | 'boxes' | 'sounds' | 'soul-container' | 'spirit-urn' | 'hideout' | 'icons' | 'hud' | 'announcer' | 'killstreak-music' | 'effects' | 'animations' | 'maps';

/** Asset-only result, independent of editable tags and category metadata. */
export interface InstalledPropDetection {
  version: number;
  size: number;
  modifiedAt: string;
  sha256?: string;
  types: GlobalModType[];
}

/** Asset-only result: heroes whose previewed body model the payload changes. */
export interface InstalledBodyModelDetection {
  version: number;
  size: number;
  modifiedAt: string;
  sha256?: string;
  heroes: string[];
}
export type LockerHeroSource = 'manual' | 'title' | 'vpk' | 'download-title' | 'download-vpk';

/** Cached automatic hero matches for one installed payload. */
export interface InstalledHeroDetection {
  version: number;
  heroes: string[];
  source: 'vpk' | 'description' | 'file' | 'name';
  size: number;
  modifiedAt: string;
  inputs: string;
}

/** Deadlock ability slot. 1-3 are the signature abilities; 4 is the ultimate. */
export type AbilitySlot = 1 | 2 | 3 | 4;

/** Reference metadata for one hero ability slot (from deadlock-api). */
export interface AbilitySlotMeta {
  /** Internal ability name used in sound paths (e.g. "storm_cloud"). */
  token: string;
  /** Localized display name (e.g. "Storm Cloud"). */
  display: string;
  /** deadlock-api ability icon URL, or null when unknown. */
  image: string | null;
}

/** One hero ability slot for the picker UI: the slot number plus its metadata. */
export interface HeroAbilitySlot extends AbilitySlotMeta {
  slot: AbilitySlot;
}

/**
 * One hero's ability-sound footprint inside a single mod. A mod can touch more
 * than one hero (usually a dominant hero plus a stray copy-pasted file), so the
 * classifier attributes each sound FILE to its (hero, slot) and reports per-hero
 * contributions rather than collapsing to a single hero.
 */
export interface HeroAbilityContribution {
  /** Canonical hero display name (e.g. "Seven"). */
  hero: string;
  /** Count of ability SFX files resolved to each slot. */
  slots: Partial<Record<AbilitySlot, number>>;
  /** Ability SFX files under this hero that matched no slot. */
  unclassified: number;
  /** Voice-over files under this hero (sounds/vo/<codename>/), not slotted. */
  voFiles: number;
  /** Total sound files attributed to this hero (SFX + VO). */
  total: number;
}

/**
 * Result of classifying a sound mod's VPK file list by hero + ability slot.
 * Drives the per-ability sound picker: which abilities a mod offers a sound for.
 */
export interface AbilitySoundClassification {
  /** Hero with the most attributed files, or null if no hero sound matched. */
  dominantHero: string | null;
  /** Per-hero footprint, sorted by total files descending. */
  perHero: HeroAbilityContribution[];
  /** True when the mod ships its own hero soundevents (.vsndevts_c). Such a
   *  mod can repoint/retune events, so its sounds may not mix losslessly with
   *  another vsndevts mod for the same hero (one file per hero path). */
  shipsHeroVsndevts: boolean;
  /** Total ability SFX files (sounds/abilities/<codename>/) seen. */
  abilitySoundFiles: number;
  /** Total voice-over files (sounds/vo/<codename>/) seen. */
  voSoundFiles: number;
}

/** User-tracked test status for a locally-built soul-container import. */
export type SoulImportStatus = 'untested' | 'in-game-ok' | 'broken';

/**
 * Provenance + transform record for a soul-container mod built from a user GLB
 * via `vpkmerge soul-container import` (the Locker's drag-and-drop import). Lets
 * the Installed/Locker UI label it as a local soul-container import and lets the
 * user reproduce/rebuild the exact orientation later. Presence of this field also
 * identifies the slot for idempotent re-import (replace the previous build).
 */
export interface SoulContainerImportInfo {
  /** Original GLB filename (basename), for display. */
  glbFileName: string;
  /** Orientation mode chosen in the import UI. */
  orient: 'y-up' | 'z-up' | 'flip-y' | 'auto';
  /** Extra Euler rotation in degrees [X, Y, Z] applied after orient, if any. */
  rotate?: [number, number, number];
  /** Facing yaw in degrees: turn about the orb's vertical axis, if any. */
  yaw?: number;
  /** False when the upright orientation pass was opted out (defaults true). */
  upright?: boolean;
  /** Soul-glow particle handling. */
  glow: 'recolor' | 'base' | 'off';
  /** vpkmerge version that built the VPK. */
  vpkmergeVersion?: string;
  /** Uniform fit scale applied to match the orb's span. */
  fitScale?: number;
  /** Import's largest-axis span before fitting (Source units). */
  sourceSpan?: number;
  /** Vanilla soul-container span the mesh was fit to (~12.65). */
  targetSpan?: number;
  /** User-tracked test status. */
  status: SoulImportStatus;
}

/**
 * Set on a mod imported via the Spirit Urn GLB importer (the carryable Idol/urn
 * objective, overriding `idol_urn.vmdl_c`). Mirrors SoulContainerImportInfo: it
 * labels the mod as a local urn import and lets the user reproduce/rebuild the
 * exact orientation later. Presence also identifies the slot for idempotent
 * re-import. Distinct from SoulContainerImportInfo because the urn has no
 * soul-glow particles (no `glow`), is not the spinning orb (no `yaw`/`upright`),
 * and is sized by an explicit `span` instead of fitting the orb's bounds.
 */
export interface UrnImportInfo {
  /** Original GLB filename (basename), for display. */
  glbFileName: string;
  /** Orientation mode chosen in the import UI. */
  orient: 'y-up' | 'z-up' | 'flip-y' | 'auto';
  /** Extra Euler rotation in degrees [X, Y, Z] applied after orient, if any. */
  rotate?: [number, number, number];
  /** Lift the mesh so its base sits at the origin instead of being centered. */
  ground?: boolean;
  /** Largest-axis size in Source units the mesh was fit to. */
  span: number;
  /** vpkmerge version that built the VPK. */
  vpkmergeVersion?: string;
  /** Uniform fit scale applied to match `span`. */
  fitScale?: number;
  /** Import's largest-axis span before fitting (Source units). */
  sourceSpan?: number;
  /** Target span the mesh was fit to (equals the requested `span`). */
  targetSpan?: number;
  /** User-tracked test status. */
  status: SoulImportStatus;
}

/**
 * Set on a mod built via the Foundry hero sound-swap (drop your own MP3 onto a
 * hero gameplay sound event). Labels the mod as a local sound swap and records
 * what was swapped, so the UI can show it and a later pass can reproduce it.
 * One addon per swap; v1 uses `--pool all`, overriding every clip in the event's
 * randomizer pool so the swapped sound always plays.
 */
export interface SoundSwapInfo {
  /** Sound-path codename whose soundevents tree was edited (e.g. `gigawatt`). */
  heroCodename: string;
  /** The soundevent that was swapped (e.g. `Gigawatt.LightningBall.Damage`). */
  event: string;
  /** Original audio filename (basename), for display. */
  audioFileName: string;
  /** Loop handling chosen in the swap UI. */
  loop: 'auto' | 'on' | 'off';
  /** How the event's randomizer pool was handled. v1 always 'all'. */
  pool: 'all' | 'collapse';
}

/** A game `.vdata_c` the mod ships that predates the game's copy (from
 *  `vpkmerge vdata-check`). The mod replaces the whole file, so every game
 *  field its copy lacks is deleted in game. */
export interface OutdatedVdata {
  /** VPK entry, e.g. `scripts/heroes.vdata_c`. */
  entry: string;
  /** Game fields the mod's copy lacks. */
  missing: number;
  /** First few missing key paths, shallowest first. */
  sample: string[];
}

/** A hero model the mod ships that predates Deadlock's camera change (from
 *  `vpkmerge attachments check`). Its camera and aim attachments still point
 *  the old way, which breaks the hero's camera in game. `healModAttachments`
 *  rewrites them from the game's model. */
export interface StaleModel {
  /** VPK entry, e.g. `models/heroes_wip/werewolf/werewolf.vmdl_c`. */
  entry: string;
  /** Attachments pointing the old way (`standing_pivot`, `aim`, ...). */
  attachments: string[];
}

/** User selections overlay detected tags without replacing category metadata. */
export interface ModTagOverrides {
  base?: string[];
  heroes?: string[];
}

export interface Mod {
  safety?: import('./modSafety').ModSafetySnapshot;
  outdatedVdata?: OutdatedVdata[];
  staleModels?: StaleModel[];
  id: string;
  name: string;
  fileName: string;
  path: string;
  /** Metadata/identity key derived from the VPK's addon folder. Bare filename
   *  for the base addons folder + .disabled; `addons{N}/<file>` for overflow
   *  folders. Mirrors the backend field so the IPC Mod stays in sync. */
  metaKey: string;
  enabled: boolean;
  priority: number;
  size: number;
  installedAt: string;
  description?: string;
  thumbnailUrl?: string;
  audioUrl?: string;
  /** Runtime marker for a managed gallery, including an explicitly empty one. */
  hasLocalGallery?: boolean;
  gameBananaId?: number;
  gameBananaFileId?: number;
  vpkIndex?: number;
  /** Where the VPK sat in the downloaded archive ("<variant folder>/<name>").
   *  Lets an update tell which new VPK replaces which old one. */
  archiveVpkPath?: string;
  categoryId?: number;
  categoryName?: string;
  sourceSection?: string;
  nsfw?: boolean;
  isArchived?: boolean;
  sha256?: string;
  isUnknown?: boolean;
  variantLabel?: string;
  fileDescription?: string;
  sourceFileName?: string;
  /** User-defined variant group, including mixed downloaded and imported files.
   *  Group membership is independent of GameBanana provenance and import origin. */
  localGroupId?: string;
  /** Import origin, independent of embedded GameBanana identity. Legacy entries infer it. */
  localImport?: boolean;
  /** Explicit hero choice, preserved local identity, or a single-hero hint
   *  for existing consumers. The full effective set is in lockerHeroes. */
  lockerHero?: string;
  /** Where lockerHero came from. Missing means legacy/inferred metadata. */
  lockerHeroSource?: LockerHeroSource;
  /** Effective hero identities, including multi-hero Sound, WiP, and HUD files. */
  lockerHeroes?: string[];
  tagOverrides?: ModTagOverrides;
  /** Runtime defaults before tagOverrides, used for reset indicators. Not persisted. */
  detectedTags?: { heroes: string[]; globalType?: GlobalModType };
  /** Effective General destination from category ancestry, a manual override,
   *  or a preserved legacy local classification. */
  globalType?: GlobalModType;
  propTypes?: GlobalModType[];
  /** Heroes whose body model this file's own assets change. Gates the hero 3D preview. */
  bodyModelHeroes?: string[];
  /** Explicit user classification, retained independently of automatic tags. */
  globalTypeSource?: 'manual';
  /** Set when this mod was produced by mergeMods. Carries the unroll payload
   *  (share code + source list). */
  merged?: MergedModInfo;
  /** Set when this mod was handed over by deadlockforge.net through the local
   *  install bridge. Drives the DeadlockForge badge in place of a thumbnail,
   *  and is a permanent record of where the mod came from. */
  forgeInstall?: ForgeInstallInfo;
  /** Set on the single Locker-managed cosmetics VPK that holds applied hero
   *  cards. Other surfaces treat a truthy value as "hide this artifact". */
  lockerCosmetics?: LockerCosmeticsInfo;
  /** Set on the single Locker-managed sound VPK that holds applied per-ability
   *  sounds. Like lockerCosmetics, a truthy value means "hide this artifact"
   *  (it's a Locker output, not a user-installed mod). */
  lockerSounds?: LockerSoundsInfo;
  /** Per-ability sound footprint, classified from the VPK file tree for mods
   *  that ship hero ability sounds (see classifyAbilitySounds). Undefined when
   *  not yet classified or the mod has no recognized hero ability sounds.
   *  Drives the per-ability sound picker. */
  abilitySounds?: AbilitySoundClassification;
  /** Set when this VPK was built from a user GLB via the soul-container import.
   *  Carries the orientation/glow transform so the build is reproducible and the
   *  UI can label it as a local soul-container import. */
  soulImport?: SoulContainerImportInfo;
  /** Set when this VPK was built from a user GLB via the Spirit Urn import.
   *  Carries the orientation/span transform so the build is reproducible and the
   *  UI can label it as a local urn import. */
  urnImport?: UrnImportInfo;
  /** Set on a Door Stuck skin-editor overlay: its hero, sources and edits. */
  skinEdit?: import('./skinEditor').SkinEditRecord;
  movementFx?: import('../lib/movementFx').MovementFxChoice;
  /** User opted out of the "update available" flag for this mod. Persisted
   *  in metadata; toggled from the mod details modal. */
  ignoreUpdates?: boolean;
  /** User marked this mod Global. It lives in citadel/grimoire, the search
   *  path the engine reads before citadel/addons, so it wins every file
   *  collision and the launch shuffle never disables it. Note this is the
   *  *precedence* axis and has nothing to do with `globalType`, which is the
   *  Locker's non-hero *classification* axis (labelled "General" in the UI). */
  priorityMod?: boolean;
  /** True once this VPK has been re-packed in place with a self-identifying
   *  `addoninfo.txt` embed (path B imprinting). A UI hint only: it does NOT
   *  affect canonical identity (sha256 stays the original). Projected from
   *  metadata.imprinted in enrichMod. */
  imprinted?: boolean;
  /** Meaningful only alongside `imprinted`: the embed is legacy format or has
   *  drifted from the metadata sidecar, so a re-imprint is pending work. Feeds
   *  the toolbar button's pending count; kept honest by the startup reconcile
   *  and cleared on every successful (re)imprint. */
  imprintStale?: boolean;
}

// Progress tick emitted after each mod a batch delete removes.
export interface DeleteModsProgress {
  done: number;
  total: number;
}

// What a delete names: ids are reused slot paths, so size + installedAt prove
// the mod at the id is still the one that was picked.
export type DeleteModEntry = Pick<Mod, 'id' | 'size' | 'installedAt'>;

export interface ModSwapPlacement {
  /** Selected pair that transfers its slot, apart from any requirement toggles. */
  incomingId: string;
  outgoingId: string;
}

export interface DeleteModsResult {
  /** Ids whose mod was gone or had changed since it was picked. Nothing was deleted for them. */
  skipped: string[];
}

export interface MergeModsArgs {
  modIds: string[];
  name: string;
  thumbnailDataUrl?: string;
  strict?: boolean;
}

export interface UnmergeModResult {
  recovered: Mod[];
  /** Source filenames that were no longer on disk at unmerge time. The
   *  renderer can offer the share code via the portable-profile import flow
   *  to recover them. */
  missingSourceFileNames: string[];
  shareCode: string;
}

export interface ExtractMergeSourceResult {
  /** True when extracting the source left fewer than 2 behind, so the whole
   *  merge was dissolved (the merged VPK is gone) rather than rebuilt. */
  collapsed: boolean;
  /** The rebuilt merged mod (same load-order slot as before). Null when the
   *  merge collapsed. */
  merged: Mod | null;
  /** Mods that are now standalone again: the extracted source plus any source
   *  restored when the merge collapsed. */
  restored: Mod[];
}

export interface AddMergeSourcesResult {
  /** Updated merge manifest. The merge keeps its existing on-disk mod id,
   *  load-order slot, metadata key, and stable merge id. */
  merged: MergedModInfo;
  /** Final on-disk filenames of the newly absorbed source VPKs. */
  addedFileNames: string[];
}

export interface MergeSourceReplacement {
  /** fileName of the absorbed source being swapped out, as recorded in the
   *  merge manifest. */
  oldFileName: string;
  /** Local mod id of the freshly installed replacement VPK. */
  newModId: string;
}

export interface ReplaceMergeSourcesResult {
  /** Updated merge manifest. The merge keeps its on-disk mod id, load-order
   *  slot, metadata key, and stable merge id. */
  merged: MergedModInfo;
  /** Final on-disk filenames of the newly absorbed replacement VPKs. */
  replacedFileNames: string[];
  /** Filenames of the old source VPKs deleted after the rebuild. Shorter than
   *  `replacedFileNames` when an old source was already gone from disk. */
  retiredFileNames: string[];
}

export interface UnknownModFilterGuess {
  modId: string;
  fileName: string;
  fileCount: number;
  section: 'Mod' | 'Sound';
  search: string | null;
  heroName?: string;
  heroFileName?: string;
  categoryName?: string;
  confidence: 'high' | 'medium' | 'low';
  contentHints: string[];
  reasons: string[];
  detectedHeroes: Array<{
    name: string;
    fileName: string;
    score: number;
    strongestSignal: 'strong' | 'medium' | 'weak';
    clues: string[];
  }>;
  samplePaths: string[];
  crcMatch: UnknownModCrcMatchResult;
}

export interface UnknownModDetectionProgress {
  modId: string;
  requestId?: string;
  phase: 'fingerprinting' | 'cache-hit' | 'searching' | 'fetching-files' | 'indexing' | 'found' | 'caching-remaining' | 'complete' | 'cancelled' | 'error';
  message: string;
  checkedFiles?: number;
  totalFiles?: number;
  indexedEntries?: number;
  bytesFetched?: number;
  currentFileName?: string;
  bucket?: {
    section: string;
    categoryId?: number;
    categoryName?: string;
    search?: string;
    label?: string;
  };
  result?: UnknownModFilterGuess;
}

/** One source reconstructed from a merged VPK's embedded grimoire_meta.json. */
export interface UnknownModMergeSource {
  modName: string;
  gameBananaId?: number;
  gameBananaFileId?: number;
  section?: string;
  fileName?: string;
}

export interface UnknownModCrcMatchResult {
  status: 'found' | 'not-found' | 'error';
  modId?: number;
  modName?: string;
  thumbnailUrl?: string;
  nsfw?: boolean;
  fileId?: number;
  fileName?: string;
  section?: 'Mod' | 'Sound';
  categoryName?: string;
  confidence?: 'exact';
  reason?: string;
  /** How a 'found' result was identified, so the UI can distinguish a self-
   *  reported embed from a verified upstream CRC hit:
   *  - 'crc-32': matched a GameBanana archive's CRC-32 (cached or live network).
   *  - 'embedded-metadata': read from the VPK's embedded Grimoire addoninfo.txt
   *    (offline, ungated). The file says which GameBanana mod it is.
   *  - 'embedded-merge': the VPK is a Grimoire merge carrying a grimoire_meta.json
   *    source list (offline, ungated); see `mergeSources`.
   *  Absent on legacy results (treat as 'crc-32'). */
  provenance?: 'crc-32' | 'embedded-metadata' | 'embedded-merge';
  /** For an 'embedded-merge' result: the source list reconstructed from the
   *  embedded grimoire_meta.json (no network). */
  mergeSources?: UnknownModMergeSource[];
  searchedBuckets: string[];
  checkedMods: number;
  checkedFiles: number;
  bytesFetched: number;
  skipped7z: number;
  errors: string[];
}

export interface ApplyUnknownModMatchArgs {
  gameBananaId: number;
  modName: string;
  gameBananaFileId?: number;
  sourceFileName?: string;
  sourceSection?: 'Mod' | 'Sound';
  categoryName?: string;
  thumbnailUrl?: string;
  nsfw?: boolean;
}

export interface ApplyUnknownCustomModArgs {
  name: string;
  thumbnailDataUrl?: string;
  nsfw?: boolean;
}

// Manually link an unknown local VPK to a GameBanana mod the user found via
// search. Unlike ApplyUnknownModMatchArgs, this tags the existing file in place
// (no re-download, no delete), so it costs zero GameBanana archive fetches.
export interface AssociateUnknownModArgs {
  gameBananaId: number;
  modName: string;
  gameBananaFileId?: number;
  thumbnailUrl?: string;
  nsfw?: boolean;
  categoryName?: string;
  sourceSection?: 'Mod' | 'Sound';
}

// Raw contents of an unknown VPK, surfaced so the user can eyeball what the mod
// touches before linking it. Pure local read: no network, no rate limiting.
export interface UnknownModFileList {
  paths: string[];
  fileCount: number;
}

export interface EditLocalModArgs {
  name: string;
  thumbnailDataUrl?: string;
  nsfw?: boolean;
}

// One mod the bulk "Imprint installed mods" action skipped because the running game
// has it loaded. Surfaced in the report rather than silently dropped (imprinting a
// loaded VPK in place is a hard refusal, same as merge/reorder).
export interface ImprintSkippedMod {
  fileName: string;
  modName: string;
  reason: 'loaded';
}

// One mod the bulk imprint action could not imprint (embed / repack / swap error). The
// installed VPK is left untouched on failure.
export interface ImprintFailedMod {
  fileName: string;
  modName: string;
  reason: string;
}

// Result of the retroactive bulk "Imprint installed mods" action.
export interface ImprintAllInstalledResult {
  // Count of mods now carrying a self-identifying embed: newly imprinted plus any
  // that were already imprinted (those skip the repack but still count).
  imprinted: number;
  // Mods skipped because the running game has them loaded.
  skipped: ImprintSkippedMod[];
  // Mods that errored during imprinting.
  failed: ImprintFailedMod[];
}

// Progress tick emitted while the bulk "Imprint installed mods" action runs.
export interface ImprintInstalledProgress {
  done: number;
  total: number;
  fileName: string;
  modName: string;
}

// One mod the preflight (or the bulk run's per-mod guard) refused to imprint
// because it looks anomalous: an unparseable/zero-byte VPK, a multi-chunk VPK,
// a live hash/size that drifted from the stored canonical identity (KEYSTONE:
// never re-recorded), a foreign addoninfo.txt with no recoverable original
// identity, or a merge whose manifest could not be reconstructed. Skipped and
// reported, never silently failed and never re-stamped.
export interface ImprintAnomalousMod {
  fileName: string;
  modName: string;
  // Why it was flagged. 'unparseable': parseVpkDirectoryCached returned null.
  // 'empty': zero-byte / truncated file. 'chunked': sibling <base>_NNN.vpk
  // chunk archives detected (an in-place repack would orphan their payload).
  // 'hash-drift': live identity != stored metadata.sha256 on a non-embedded
  // file. 'foreign-embed': carries an addoninfo.txt but no recoverable
  // original identity. 'orphan-merge': the metadata sidecar has no `merged`
  // entry, but the file's own embed/legacy companion is a merge whose source
  // list could not be read cleanly (NEVER FLATTEN: refused rather than
  // re-imprinted as a plain kind:"mod", which would destroy the source list).
  // 'unidentified': no metadata row and no embed. Repacking would permanently
  // change the live size/CRC the GameBanana archive matchers key on, with no
  // GameBanana source in the embed to compensate: identify first, imprint after.
  reason: 'unparseable' | 'empty' | 'chunked' | 'hash-drift' | 'foreign-embed' | 'orphan-merge' | 'unidentified';
}

// Per-bucket counts from imprintPreflight. Every scanMods() candidate lands in
// exactly one bucket, so the six counts sum to the total scanned candidate count.
// merged and lockerManaged are kept separate here even though the UI collapses
// them into one "auto-managed (merged or Locker)" line.
export interface ImprintPreflightCounts {
  // Not yet imprinted, not loaded, not auto-managed, not anomalous: safe to imprint.
  eligible: number;
  // Already carries a well-formed self-identifying embed.
  alreadyImprinted: number;
  // The running game has it loaded (imprinting in place is a hard refusal).
  blockedLoaded: number;
  // Produced by mergeMods (a single-mod imprint would clobber the richer merge embed).
  merged: number;
  // A Locker-managed artifact (rebuilt automatically; excluded from bulk imprint).
  lockerManaged: number;
  // Flagged by the anomaly guard (skipped + reported, never re-stamped).
  anomalous: number;
}

// Result of the no-network imprint-preflight dry-run: per-bucket counts plus the
// item lists for the buckets a user needs to see (loaded + anomalies). No VPK is
// mutated and no canonical identity is re-recorded.
export interface ImprintPreflightResult {
  counts: ImprintPreflightCounts;
  // Total scanMods() candidates classified (sum of all six bucket counts).
  total: number;
  // Mods skipped because the running game has them loaded.
  blockedLoaded: ImprintSkippedMod[];
  // Mods flagged by the anomaly guard.
  anomalous: ImprintAnomalousMod[];
}

// Full embedded imprint of one installed VPK, as returned by the read-only
// 'read-imprint-details' IPC. Null over the wire when the file carries no
// valid Grimoire embed (no addoninfo.txt, or a foreign embed without a
// recoverable original identity). KEYSTONE: originalSha256 is the canonical
// pre-imprint identity; this surface never writes anything.
export interface ImprintDetails {
  // Parsed addoninfo.txt fields. All optional: legacy imprints may omit them.
  title?: string;
  author?: string;
  gamebananaId?: string;
  gamebananaFileId?: string;
  sourceUrl?: string;
  buildDate?: string;
  // The original (pre-imprint) whole-file identity triple. sha256 is always
  // present (it is what makes the embed valid); crc32/size may be absent.
  originalSha256: string;
  originalCrc32?: string;
  originalSize?: number;
  // The raw addoninfo.txt text, verbatim, for the collapsible raw view.
  rawAddonInfo: string;
  // The parsed modinfo.json machine record. Null for a legacy (pre-redo)
  // imprint that carries only the old grimoire-branded embed; such a file is
  // stale format-wise and migrates on its next re-imprint.
  modinfo: import('./modinfo').ModinfoRecord | null;
}

// Small typed summary for the import dialog's recognition note, as returned by
// the read-only 'peek-imprint' IPC. Takes an absolute file path (not yet an
// installed mod: the dialog calls this on the picked source file BEFORE
// import runs), so it has no modId/mod-scan dependency at all. Null when the
// file carries no recoverable Grimoire embed. `kind` distinguishes a merge
// embed (whose title is the merge's name, not a single mod's) so the dialog
// can phrase the recognition note correctly.
export interface PeekImprintResult {
  title?: string;
  gamebananaId?: number;
  gamebananaFileId?: number;
  author?: string;
  /** The label the imprint recorded for this file among its mod's files. */
  variantLabel?: string;
  /** The recognized submission's art, from the local catalog mirror. */
  thumbnailUrl?: string;
  kind: 'mod' | 'merge';
}

export interface ModConflict {
  modA: string;
  modAName: string;
  modB: string;
  modBName: string;
  modAIdentity: string;
  modBIdentity: string;
  ignoreKey: string;
  conflictType: 'priority' | 'file';
  details: string;
  /** For `file` conflicts: every overlapping path still flagged for this pair
   *  (after subtracting any individually ignored files). Drives the per-file
   *  ignore UI. Undefined for `priority` conflicts. */
  files?: string[];
}

/** The customizable launcher/sidebar art surfaces (issue: unify launcher
 *  backgrounds). Each maps to one rendered area in the Sidebar. */
export type AppearanceSurface = 'launchModded' | 'launchVanilla' | 'activeTab' | 'volume';
/** Image storage keys include the four sidebar surfaces plus the app-wide wallpaper. */
export type AppearanceImageKey = AppearanceSurface | 'wallpaper';

/** Where a surface's background art comes from:
 *  - `default`: the built-in scenic art (launch buttons / volume popup) or, for
 *    the active tab, the plain accent glow.
 *  - `hero`: a hero render chosen by the user (`hero` holds the hero name).
 *  - `custom`: a user-uploaded image, stored out-of-band by the appearanceImages
 *    service and keyed by the surface id.
 *  - `none`: no art (hidden). */
export type AppearanceBgKind = 'default' | 'hero' | 'custom' | 'none';
export type NsfwContentMode = 'show' | 'blur' | 'hide';
export type UpdateChannel = 'stable' | 'nightly';

export interface AppearanceBg {
  kind: AppearanceBgKind;
  /** Hero name, only meaningful when `kind === 'hero'`. */
  hero?: string | null;
}

/** A GameBanana submitter whose uploads the user has hidden from Browse.
 *  The numeric id is the durable identity; name is retained only so Settings
 *  can render a useful management list if the submitter later renames. */
export interface HiddenCreator {
  id: number;
  name: string;
  /** When the user hid them, in ms since the epoch. Entries hidden before this
   *  was recorded have none. */
  hiddenAt?: number;
  /** The user's own reminder of why. */
  note?: string;
  /** The mod whose details the creator was hidden from, when there was one. */
  fromMod?: { id: number; name: string; section: string };
}

/** A single GameBanana submission the user has hidden from Browse. GameBanana
 *  numbers Mods, Sounds and WiPs separately, so section + id is the identity;
 *  the name only labels Settings. */
export interface HiddenMod {
  id: number;
  name: string;
  /** GameBanana model name: "Mod", "Sound" or "Wip". */
  section: string;
  /** When the user hid it, in ms since the epoch. */
  hiddenAt?: number;
  /** The user's own reminder of why. */
  note?: string;
}

/** Longest note kept for a hidden creator or mod. */
export const HIDDEN_NOTE_MAX_LENGTH = 140;

export interface AppSettings {
  updateChannel: UpdateChannel;
  /** Ask GitHub for a newer Grimoire release on launch. Settings > Updates
   *  can still check by hand when this is off. */
  autoCheckAppUpdates: boolean;
  deadlockPath: string | null;
  lastDialogDirectory: string | null;
  devMode: boolean;
  devDeadlockPath: string | null;
  /** Diagnostic switch: when true, the main process writes a detailed
   *  [modTrace] line for every folder scan and enable/disable/reorder so a
   *  desync (a mod that's enabled in the UI but missing on disk, or vice
   *  versa) can be traced in the diagnostic report. Off by default; meant to
   *  be flipped on temporarily to capture a repro. */
  verboseModTrace?: boolean;
  /** Opt-in: run the loopback HTTP bridge that lets deadlockforge.net hand a
   *  freshly forged VPK straight to Grimoire (see services/forgeBridge.ts).
   *  Off by default, so no listener exists at all unless the user asks for it.
   *  Every install still goes through a confirmation dialog. */
  forgeLocalInstallEnabled: boolean;
  /** How mods marked NSFW are shown app-wide. `hide` also drops them from
   *  Browse; surfaces that can't drop a mod (Installed, Locker) blur instead. */
  nsfwContentMode: NsfwContentMode;
  /** Reveal blurred mod thumbnails while their card is hovered. Off by default. */
  revealNsfwOnHover: boolean;
  /** Keep Browse's 18+ tags visible without hovering over the card. */
  browseAlwaysShowNsfwTag: boolean;
  /** Hide GameBanana mods flagged as outdated in Browse. */
  hideOutdatedMods: boolean;
  /** GameBanana submitters whose Mods, Sounds, and WiPs are excluded from
   *  Browse. This does not hide or disable content already installed. */
  hiddenCreators: HiddenCreator[];
  /** Individual GameBanana submissions excluded from Browse. Like
   *  hiddenCreators, this never hides or disables installed content. */
  hiddenMods: HiddenMod[];
  /** Open Locker list-view hero cards expanded on first load. */
  lockerCardsExpandedByDefault: boolean;
  /** Clicking a multi-file GameBanana card on Installed opens its mod page
   *  instead of the file picker. */
  installedGroupClickOpensDetails: boolean;
  /** Installing a different file of an already-enabled mod disables the
   *  prior variant (not about updates). */
  autoDisableSiblingVariants: boolean;
  /** Pair one unmatched installed file with one remaining new upload after
   *  normal update matching, even when their names and descriptions differ. */
  autoMatchRemainingFiles: boolean;
  /** Skip the confirmation before manually replacing an installed mod file. */
  skipModReplacementConfirmation: boolean;
  /** Make Replace the main action in the manual update replacement view. */
  swapManualReplacementActions: boolean;
  /** Retain removed mod files for 24 hours. Disabling stops new captures only. */
  keepModBackups: boolean;
  /** After a successful GameBanana download, immediately enable the installed
   *  VPKs instead of leaving them in the disabled library. Off by default. */
  autoEnableDownloads: boolean;
  /** Args written to Steam's localconfig.vdf for Deadlock just before launch. */
  steamLaunchOptions: string;
  /** Set once the user saves the Launch Options card. Until then (or while the
   *  string is non-empty) an empty `steamLaunchOptions` is just the default and
   *  must never overwrite what the user set in Steam themselves. */
  steamLaunchOptionsManaged: boolean;
  /** Currently active profile. */
  activeProfileId: string | null;
  /** The profile whose Locker effects last failed to apply. The Locker then holds a mix of two
   *  profiles, so its edits don't save into this one until an apply succeeds or it is updated. */
  lockerUnappliedProfileId: string | null;
  /** Ask for confirmation before "Update" overwrites a profile with the current
   *  mod set. On by default: Update sits next to Apply and overwriting is easy to
   *  trigger by accident, with no undo. Turn off to overwrite immediately. */
  confirmProfileUpdate: boolean;
  /** Show the enable confirmation for optional and recommended requirements too. */
  promptOptionalRequirements: boolean;
  /** Cycle Installed tag filters through included, excluded, and unselected. */
  cycleTagFilters: boolean;
  experimentalStats: boolean;
  experimentalCrosshair: boolean;
  /** Grimoire Social: Discover page + publish/account UI. */
  experimentalSocial: boolean;
  /** Auto-match unknown local VPKs against GameBanana (CRC-32 + filter
   *  search). Off by default while the matching path is reworked: the
   *  current implementation hits GameBanana rate limits hard on libraries
   *  with many unknown files. When off, the "Fix unknown" UI still opens
   *  but the search/find buttons and bulk auto-find are hidden, leaving
   *  only the manual "Make Custom Mod" path. */
  experimentalUnknownModMatching: boolean;
  /** Opt-in install-time VPK imprinting. When on, each newly installed single-mod
   *  VPK is re-packed in place with a self-identifying `addoninfo.txt` embed (its
   *  canonical original hash plus GameBanana id when known) so an orphaned file
   *  can be identified offline (see docs/vpk-metadata-embed-integration.md). Off
   *  by default. Also surfaces the retroactive "Imprint installed mods" bulk action
   *  on the Installed page. */
  experimentalVpkImprinting: boolean;
  /** Opt-in mod safety review (docs/mod-inspection.md): inspect each VPK for
   *  scripts and other executable content, ask before activating a flagged
   *  version, and import local mods disabled until reviewed. Off by default
   *  since Valve closed the CEF file:// read it was built against. When off,
   *  every safety gate passes without reading the archive. */
  experimentalModSafety: boolean;
  /** Opt-in: the 3D viewer opens on the hideout once its scene cache is built
   *  for the current game, and the cache builds in the background for every
   *  player. A hero's own scene choice still wins. Off by default. */
  experimentalHideoutDefault: boolean;
  /** First-run setup completed. */
  hasCompletedSetup: boolean;
  /** Mod pairs the user has dismissed in the Conflicts page. New entries use
   *  stable per-mod identities (GameBanana mod/file ids when available)
   *  joined sorted with `::`; older local-id pairs are still recognized. */
  ignoredConflicts: string[];
  /** When true, the conflict detector returns an empty list: every detected
   *  pair is hidden without persisting it to ignoredConflicts, so toggling
   *  back off restores the original conflict view. */
  ignoreConflictsByDefault: boolean;
  /** Per-pair ignored overlapping file paths. Keyed by the same stable
   *  identity pair key as ignoredConflicts ("identityA::identityB" sorted);
   *  the value lists individual paths the user dismissed. A file conflict is
   *  only hidden entirely when every overlapping path lands here. Lets users
   *  silence one shared file forever while still being warned about others. */
  ignoredConflictFiles?: Record<string, string[]>;
  /** Overlapping file paths the user has globally silenced: never counted as a
   *  conflict for ANY mod pair (the user-curated companion to the built-in
   *  compiler-artifact filter). For files that are never a real conflict no
   *  matter which mods ship them, e.g. a shared build artifact. */
  ignoredConflictFilesGlobal?: string[];
  /** Stable mod identities (same scheme as the halves of an ignoredConflicts
   *  pair key) the user has dismissed wholesale: any conflict involving the
   *  mod, against any other mod, is suppressed. Right-click a mod in a
   *  conflict -> "ignore this mod everywhere". */
  ignoredConflictMods?: string[];
  /** UI accent color (hex, e.g. "#f97316"). Used to theme buttons, links, and
   *  focus rings throughout the app. */
  accentColor: string;
  /** Surface palette: the default dark, true-black OLED, or light. */
  theme: AppTheme;
  /** Accent colors the user picked themselves, kept as swatches beside the
   *  presets (oldest first, at most MAX_CUSTOM_SWATCHES). */
  customAccentColors?: string[];
  /** Hero render used as the active sidebar highlight background.
   *  @deprecated Superseded by `appearanceBackgrounds.activeTab`. Kept as a
   *  legacy compat read so existing installs keep their chosen highlight; the
   *  Appearance UI now writes `appearanceBackgrounds` instead. */
  sidebarHeroHighlight?: string | null;
  /** Combine the separate Launch Modded / Launch Vanilla buttons into one
   *  dual-use launch button (swap mode via the trailing icon or right-click).
   *  Off by default: the sidebar keeps the two stacked buttons unless the user
   *  opts in from Appearance. The chosen mode for the combined button is UI
   *  state persisted in localStorage, not here. */
  unifiedLaunchButton?: boolean;
  /** Ambient background glow: two large radial gradients bleeding in from the
   *  top-left and bottom-right corners behind every page. A pair of hex colors
   *  (top-left, bottom-right) rather than a preset id, so a custom pick and a
   *  preset are the same shape. Null/absent leaves the flat background. */
  backgroundGradient?: { from: string; to: string } | null;
  /** Global wallpaper opacity (0-100), blur radius (0-20px), and overlay strength (0-85%). */
  wallpaperOpacity?: number;
  wallpaperBlur?: number;
  wallpaperOverlay?: number;
  /** Background glows the user made themselves, kept as swatches beside the
   *  presets (oldest first, at most MAX_CUSTOM_SWATCHES). */
  customBackgroundGradients?: { from: string; to: string }[];
  /** Drop the sidebar's own panel background so it sits flush with the page
   *  background instead of reading as a separate dark grey column. The divider,
   *  nav art, and launch buttons are unaffected. Off by default. */
  sidebarTransparent?: boolean;
  /** Per-surface launcher / sidebar background art (issue: unify launcher
   *  backgrounds). Each of the four surfaces independently chooses default art,
   *  a hero render, a custom upload, or none. Custom image bytes live out-of-band
   *  in the appearanceImages service (keyed by surface id), not here. Surfaces
   *  absent from the map fall back to their defaults (see resolveAppearanceBg). */
  appearanceBackgrounds?: Partial<Record<AppearanceSurface, AppearanceBg>>;
  /** Order used to render absolute dates (mod/file upload + update dates). */
  dateFormat: 'MM/DD/YYYY' | 'DD/MM/YYYY';
  /** Preferred UI language. Null uses the OS/browser language when available. */
  language?: string | null;
  /** UI zoom factor (webContents.setZoomFactor). Driven by Ctrl +/-/0 and
   *  persisted so hi-DPI laptops keep their preferred scale across launches.
   *  1 = 100%. */
  zoomFactor?: number;
  /** Opt-in Discord Rich Presence. When on, the main process shows what the
   *  user is doing in Grimoire on their Discord profile by talking to their
   *  local Discord client over an IPC socket. Off by default: it broadcasts
   *  activity outward (through Discord), so it stays a deliberate choice and
   *  never sends anything to a Grimoire server. */
  discordRpcEnabled: boolean;
  /** Contribute match salts to the community-run deadlock-api.com. Reads
   *  replay-server URLs from Steam's local HTTP cache and submits only the
   *  match id, cluster id, and download salts: no account id, no username,
   *  nothing identifying. Off by default (it sends data outward, so it stays
   *  a deliberate choice). */
  contributeMatchSalts: boolean;
  /** GameBanana mirror (`filecacheNN`) the user chose for downloads. Unset or
   *  null means automatic selection. */
  gameBananaFileServer?: string | null;
  /** Deadworks custom-server browser: list + join community dedicated servers. */
  experimentalDeadworksServers?: boolean;
  /** Foundry: in-app asset workshop. Browse the game's own asset catalog
   *  (textures/icons, hero roster, voice lines) built offline from the user's
   *  own pak via the bundled vpkmerge sidecar, and (later slices) swap/forge
   *  edits into the mod list. */
  experimentalFoundry?: boolean;
  /** Advanced override for the relay the server browser queries. No UI: defaults
   *  to the official Deadworks registry (api.deadworks.net) and can be repointed
   *  via settings.json at any deadworks-shaped relay (e.g. a future grimoire-relay). */
  deadworksRelayUrl?: string;
  /** Which bundled performance preset the user has selected. Undefined = the
   *  generated default. This is the pre-apply choice; what is actually in
   *  gameinfo.gi right now comes from the file's own marker. */
  performanceConfigPresetId?: string;
  /** Which bundled upstream release of a preset the user picked, per preset id.
   *  Absent (or naming a release this build no longer bundles) means the newest
   *  one. Kept per preset so rolling one preset back does not pin the others,
   *  and separate from `performanceConfigPresetId` so switching preset and
   *  switching version stay independent choices. */
  performanceConfigVersions?: Record<string, string>;
  /** Gameplay/visibility convar keys included for each preset. A missing entry
   *  means creator defaults (visibility/camera on, developer tools off); an
   *  explicit empty list means the user disabled every optional setting. */
  performanceConfigOptIns?: Record<string, string[]>;
  /** Which video.txt variant to write, per preset id, for a preset that ships
   *  several (OptiLock Ultra Potato: with or without shadows). A missing entry,
   *  or one the release does not ship, means the preset's default variant. */
  performanceVideoVariants?: Record<string, string>;
  /** Track the newest upstream release of the selected preset instead of the
   *  newest bundled one: the card fetches upstream (GitHub) on demand and
   *  Apply writes the fetched release, falling back to bundled data when
   *  offline. Undefined = on (the presets exist to mirror living community
   *  configs); explicit false = only ever apply the reviewed bundled
   *  releases. A per-preset version pick in `performanceConfigVersions` beats
   *  tracking: an explicit rollback is the stronger, deliberate choice. */
  performanceTrackLatest?: boolean;
  /** Editor binary used to open gameinfo.gi for hand edits. null = the OS
   *  default app; undefined = never chosen, so the picker is shown first.
   *  (.gi maps to text/plain, which often resolves to a word processor, so
   *  "default" alone makes a bad Edit File experience.) */
  externalEditorPath?: string | null;
  /** Last main-window position and size, persisted so the app reopens where
   *  the user left it instead of letting the OS/compositor place it (on some
   *  multi-monitor Linux setups that meant the secondary screen at a wrong
   *  size). Restored only when the saved rectangle still intersects a
   *  currently-connected display; otherwise we fall back to a centered default.
   *  Undefined until the first move/resize is recorded. */
  windowBounds?: {
    x?: number;
    y?: number;
    width: number;
    height: number;
    isMaximized?: boolean;
  };
}
