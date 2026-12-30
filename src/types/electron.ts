import type { ProfileShuffle } from '../lib/profileShuffle';
import type {
    PerformanceHardwareProfile, PerformanceHistoryEntry, PerformancePlanPreview,
    PerformancePlanRequest, PerformanceUpstreamDiff, PerformanceDiagnostic, PerformanceSetupImport,
} from './performance';
export type * from './performance';
import type {
    CompLockCatalog, CompLockInstallRequest, CompLockPreview, CompLockSetup, CompLockUpdate, HudOwnership,
    PatchGuardResult, PatchPolicy,
} from './complock';
export type * from './complock';
import type { AppTheme } from '../lib/theme';
import type { ModSafetyPrompt, InstalledModSafety } from './modSafety';
import type { ChooseModUpdateReplacementArgs, ModUpdateState, StartModUpdatesArgs } from './modUpdates';
import type {
    Mod,
    ModTagOverrides,
    AppSettings,
    DeleteModEntry,
    ModSwapPlacement,
    DeleteModsProgress,
    DeleteModsResult,
    GlobalModType,
    ModConflict,
    UnknownModDetectionProgress,
    UnknownModFilterGuess,
    ApplyUnknownModMatchArgs,
    ApplyUnknownCustomModArgs,
    AssociateUnknownModArgs,
    UnknownModFileList,
    EditLocalModArgs,
    MergeModsArgs,
    UnmergeModResult,
    ExtractMergeSourceResult,
    AddMergeSourcesResult,
    MergeSourceReplacement,
    ReplaceMergeSourcesResult,
    ImprintAllInstalledResult,
    ImprintInstalledProgress,
    ImprintPreflightResult,
    ImprintDetails,
    PeekImprintResult,
    ApplyHeroCardResult,
    HeroAbilitySlot,
    AbilitySlot,
    AbilitySoundParams,
    ActiveHeroSound,
    ApplyHeroSoundResult,
    ActiveHeroColor,
    ApplyHeroColorResult,
    ApplyHeroPrismResult,
    ActiveTrippySkin,
    ApplyTrippySkinResult,
    ApplyTrippyVfxResult,
    TrippySpriteOptions,
    TrippySpriteResult,
    TrippyVfxChoice,
    LockerOverview,
    LockerColorSelection,
    LockerTrippySkinSelection,
    LockerCardThumbnail,
    LockerClearScope,
    SoulImportStatus,
    AppearanceSurface,
    AppearanceImageKey,
} from './mod';
import type {
    GameBananaModsResponse,
    GameBananaModDetails,
    GameBananaModFileList,
    GameBananaModUpdatesResponse,
    GameBananaSection,
    GameBananaCategoryNode,
    GameBananaCollection,
    GameBananaCollectionItemsResponse,
    GameBananaCommentsResponse,
    GameBananaArtistLink,
} from './gamebanana';
import type { HeroPortrait, CustomCardSlot, SoulModelInfo, HeroPoseInfo, HeroPoseSkinSource, HeroEffectInfo, HeroParticleBundleInfo } from './portrait';
import type {
    DeadworksServer,
    DeadworksContentItem,
    DeadworksConnectResult,
    DeadworksConnectProgress,
    DeadworksRelayStats,
} from './deadworks';
import type {
    InterchangeDocument,
    InterchangeExportReport,
    InterchangeExportSelection,
    InterchangeImportReport,
    InterchangeImportSelection,
    InterchangePreview,
    InterchangeProgress,
    InterchangeSourceInfo,
    InterchangeSourceRequest,
} from '../lib/modInterchange';

export interface BrowseModsArgs {
    page: number;
    perPage: number;
    search?: string;
    section?: string;
    categoryId?: number;
    sort?: string;
    submitterId?: number;
}

export interface GetModDetailsArgs {
    modId: number;
    section?: string;
    includeSubmitter?: boolean;
}

export interface GetModCommentsArgs {
    modId: number;
    section?: string;
    page?: number;
}

export interface GetModUpdatesArgs {
    modId: number;
    section?: string;
    page?: number;
}

export interface DownloadModArgs {
    modId: number;
    fileId: number;
    fileName: string;
    modName?: string;
    section?: string;
    categoryId?: number;
    /** Replaces installed content without auto-disabling sibling variants.
     *  With replacementModIds, main owns cleanup and state restoration.
     *  Legacy merge/source callers still finalize their own replacement. */
    isReplacement?: boolean;
    /** Installed sources finalized by main after a successful queued install. */
    replacementModIds?: string[];
}

export interface GetCategoriesArgs {
    categoryModelName: string;
    /** Refetch a cached tree older than an hour and resolve with the fresh one. */
    revalidate?: boolean;
}

export interface CleanupResult {
    removedArchives: number;
}

export interface GameinfoStatus {
    configured: boolean;
    patchGuard?: PatchGuardResult;
    /** Why, as a code the renderer can word for users; `message` stays the
     *  technical detail. 'language-paths-missing' and 'boot-paths-missing'
     *  still load mods. */
    reason: 'ok' | 'not-found' | 'mods-not-loaded' | 'language-paths-missing' | 'boot-paths-missing' | 'unrepairable' | 'error';
    message: string;
    missing: boolean;
    candidates: string[];
}

/** A text editor detected on this machine (for the Edit File picker). */
export interface EditorCandidate {
    name: string;
    path: string;
}

/** A gameplay/visibility convar a preset's author set, which Grimoire holds
 *  back from the preset body and writes only when the user opts in. */
export interface PerformanceOptIn {
    key: string;
    /** The value this preset's author chose, used when the user opts in. */
    value: string;
    group: 'visibility' | 'camera' | 'devtools';
}

/** A user-pinned convar value, shared by every preset. Disabling a pin keeps
 *  its value for later but leaves the preset's own value in the file. */
export interface PerformanceConvarPin {
    value: string;
    enabled: boolean;
}

export type PerformanceConvarPins = Record<string, PerformanceConvarPin>;

/** One bundled upstream release of a preset. Users can roll back to an older
 *  release when a newer one runs worse on their machine, so every release we
 *  ship is described here rather than fetched on demand. */
export interface PerformancePresetVersion {
    /** Upstream version, e.g. '2.7' or '4.2'. Goes in the gameinfo.gi marker. */
    version: string;
    /** Human-facing upstream version (a git tag where one exists). */
    ref: string;
    /** Whether `ref` is a real git tag or a version stated in prose. */
    refKind: 'tag' | 'prose';
    commit: string;
    /** Upstream release date, yyyy-mm-dd. Shown because upstream tag names do
     *  not reliably sort into release order (OptiLock tagged v4.0d after v4.1),
     *  so the name alone cannot tell a user which release is older. */
    date: string;
    /** How many settings this release changes, for a rough intensity signal. */
    settingCount: number;
    /** How many video.txt settings this release writes; 0 when upstream ships
     *  no video.txt for it. */
    videoSettingCount: number;
    /** The video.txt variants this release ships, default first, when there is
     *  more than one to pick from (OptiLock Ultra Potato: noShadows, shadows). */
    videoVariants?: string[];
    /** Creator-authored gameplay convars exposed as individual controls.
     *  Differs between releases, so it is recorded per version. */
    optIn: PerformanceOptIn[];
}

/** One selectable performance preset, as the renderer sees it. Generated from
 *  pinned upstream commits; see scripts/performance-presets.json.
 *
 *  The top-level fields describe the NEWEST bundled release, so a caller that
 *  ignores `versions` behaves exactly as it did before version selection
 *  existed. */
export interface PerformancePresetSummary {
    id: string;
    name: string;
    /** Upstream version of the newest bundled release, e.g. '2.8.2' or '4.2'. */
    version: string;
    tier:
        | 'clean'
        | 'light'
        | 'balanced'
        | 'preview'
        | 'aggressive'
        | 'potato'
        | 'ultraPotato'
        | 'competitive'
        | 'maximum';
    author: string;
    /** Upstream itself labels this config experimental. */
    unstable: boolean;
    isDefault: boolean;
    /** How many settings the preset changes, for a rough intensity signal. */
    settingCount: number;
    upstream: {
        url: string;
        repo: string;
        ref: string;
        /** Whether `ref` is a real git tag or a version stated in prose. */
        refKind: 'tag' | 'prose';
        commit: string;
        license: string;
        credit: string;
    };
    /** Creator-authored gameplay convars exposed as individual controls. */
    optIn: PerformanceOptIn[];
    /** Every bundled release of this preset, newest first, never empty.
     *  Releases whose upstream file was byte-identical are collapsed, so two
     *  entries here always write different things. */
    versions: PerformancePresetVersion[];
}

/** State of the applied performance preset in gameinfo.gi.
 *  'wiped' means it was applied before but a game update reset the file. */
export interface PerformanceConfigStatus {
    /** Only returned for a write that created an undoable history entry. */
    changeId?: string;
    policy?: import('./performance').PerformancePolicyOptions;
    needsSafetyReview?: boolean;
    heldBackActiveCount?: number;
    policyWithheld?: string[];
    approvedDigest?: string;
    appliedRelease?: PerformancePresetVersion;
    errorKey?: 'stale' | 'suspended' | 'missingSource' | 'recovery' | 'write' | 'pinProtected' | 'pinGameplay' | 'pinInvalid';
    state: 'not-applied' | 'applied' | 'unmanaged' | 'wiped' | 'error';
    /** The unmarked file still contains the last preset’s expected ConVars. */
    unmanagedConvarsMatch?: boolean;
    /** Which preset the file's marker names; null when nothing is applied. */
    appliedPresetId?: string | null;
    appliedVersion: string | null;
    bundledVersion: string;
    /** Opt-in convar keys the last apply wrote. */
    appliedOptIns?: string[];
    /** The video.txt variant the last apply wrote, for a release that ships
     *  more than one. */
    appliedVideoVariant?: string;
    /** Current values of the active ConVars lines Grimoire manages in
     *  gameinfo.gi, hand edits included. */
    managedConvarValues?: Record<string, string>;
    /** ConVars values banked as overrides for the applied preset. A disabled
     *  opt-in with one here comes back at this value when re-enabled. */
    savedConvarValues?: Record<string, string>;
    /** User-pinned convar values, shared by every preset. A disabled pin keeps
     *  its value but is not written into gameinfo.gi. */
    pinnedConvars?: PerformanceConvarPins;
    /** Applied, but the file no longer matches what Grimoire wrote (hand edits). */
    handEdited?: boolean;
    /** Applied from another upstream commit of that release, or under older
     *  Grimoire rules (an exclusion added since), so a reapply writes
     *  something different. */
    outdated?: boolean;
    /** Saved user deviations from the preset (hand edits harvested on reapply,
     *  layered onto every apply, surviving game-update wipes). */
    overrideCount?: number;
    /** video.txt settings the last apply changed (`total`) and how many still
     *  hold Grimoire's value (`applied`): Deadlock rewrites the file whenever
     *  graphics settings change in game. Absent when the last apply left
     *  video.txt alone (video off, the preset ships none, or an apply from
     *  before video.txt support). */
    video?: { applied: number; total: number };
    /** Video settings the applied release carries, which can differ from the
     *  bundled release the card has selected (track-latest, a rolled-back version). */
    videoAvailable?: number;
    /** game/citadel/cfg/video.txt does not exist yet (Deadlock writes it on
     *  first launch), so video settings cannot be applied. */
    videoFileMissing?: boolean;
    /** gameinfo.gi is empty/corrupt (no ConVars section to patch) AND a
     *  Grimoire backup exists, so the UI can offer a one-click restore. Only
     *  set on the broken-file states (error / wiped). */
    canRestoreBackup?: boolean;
    message: string;
}

/** What is known about the newest upstream release of a performance preset,
 *  from the track-latest fetch cache. All-null data fields mean no check has
 *  ever succeeded for this preset. */
export interface PerformanceLatestInfo {
    presetId: string;
    /** Version identity of the newest fetched release: the upstream tag with
     *  any leading `v` removed for tag-published sources, or the short commit
     *  sha for sources that publish no tags. What Apply writes into the
     *  gameinfo.gi marker. */
    version: string | null;
    ref: string | null;
    refKind: 'tag' | 'prose' | null;
    commit: string | null;
    /** Upstream commit date, yyyy-mm-dd. */
    date: string | null;
    /** ISO timestamp of the fetch that produced the cached release. */
    fetchedAt: string | null;
    /** Gameplay-shaped upstream keys held back because nobody has classified
     *  them yet; they are never written. */
    withheldCount: number;
    /** The fetched latest is byte-identical to this bundled (human-reviewed)
     *  release version; the card can say "up to date" instead of offering it. */
    matchesBundled: string | null;
    /** Fetch or validation failure. The cached fields above may still be
     *  populated from an earlier successful check. */
    error: string | null;
}

export interface OpenDialogOptions {
    directory?: boolean;
    title?: string;
    defaultPath?: string;
    filters?: Array<{ name: string; extensions: string[] }>;
}

export interface SaveDialogOptions {
    title?: string;
    /** Pre-filled path/filename (e.g. a suggested VPK name). */
    defaultPath?: string;
    filters?: Array<{ name: string; extensions: string[] }>;
}

export interface PreparedLocalModMember {
    fileName: string;
    recognized: PeekImprintResult | null;
    heroes: string[];
    baseTags: string[];
}

export interface PreparedLocalModImport {
    id: string;
    size: number;
    members: PreparedLocalModMember[];
}

export interface ImportCustomModArgs {
    vpkPath: string;
    name: string;
    /** Optional user-facing name for this variant source. Exact for a bare VPK;
     *  used as a prefix when an archive expands into several VPK members. */
    variantLabel?: string;
    thumbnailDataUrl?: string;
    nsfw?: boolean;
    preparationId?: string;
    /** Shared artwork is saved once under the resolved local group id. */
    galleryImages?: string[];
    tagChanges?: { add: ModTagOverrides; remove: ModTagOverrides };
    /** Renderer-only assignments applied after the final imported ids arrive. */
    customTagIds?: string[];
    /** Join this existing local variant group instead of standing alone. Every
     *  VPK this source yields gets the id, so a SINGLE-vpk source imported into
     *  a group joins it rather than collapsing it. Omitted for a normal import,
     *  where a multi-VPK archive still mints its own group id. */
    localGroupId?: string;
    /** Groups sources within this one batch without letting the renderer mint
     *  persistent ids. Main maps equal non-empty keys to one random UUID. The
     *  key itself is request-local and is never written to metadata. */
    localGroupBatchKey?: string;
}

/**
 * What `setLocalVariantGroup` should do with the mods it is handed.
 *
 * A discriminated shape rather than a nullable id, so "mint a fresh group" is
 * not spelled as a magic string a real group id could collide with, and so uuid
 * minting stays in ONE place (the main process). The minted id comes back in
 * the result, which is what the "add a variant to a standalone local mod" flow
 * hands to the import that follows.
 */
export type LocalVariantGroupTarget =
    /** Mint a fresh group id and put every listed mod in it. */
    | { mode: 'mint' }
    /** Put every listed mod into an existing group. */
    | { mode: 'join'; groupId: string }
    /** Take every listed mod out of whatever group it is in. */
    | { mode: 'clear' };

export interface SetLocalVariantGroupResult {
    /** The group every listed mod now belongs to, or null after a clear. */
    groupId: string | null;
    /** The full enriched mod list after the change. */
    mods: Mod[];
}

/**
 * Reattach a freshly downloaded GameBanana replacement to the explicit local
 * variant group its still-installed source belongs to. Main validates the
 * source and replacement provenance; this is intentionally separate from the
 * user-facing grouping API so ordinary GameBanana mods remain ineligible.
 */
export interface RestoreLocalVariantGroupReplacementArgs {
    sourceModId: string;
    sourceGameBananaFileId: number;
    replacementModIds: string[];
    expectedGameBananaId: number;
    replacementGameBananaFileId: number;
}

/** Batch local import: one entry per picked file, imported in array order. */
export interface ImportCustomModsBatchArgs {
    items: ImportCustomModArgs[];
}

/** Per-source outcome of a batch import. Failures never abort the batch. */
export interface ImportCustomModResult {
    vpkPath: string;
    ok: boolean;
    /** Mod slots this source produced (an archive can yield several). */
    imported: number;
    importedModIds?: string[];
    /** Imported disabled; this source contains versions still needing consent. */
    needsReview?: boolean;
    /** Resolved local group id when this source was imported as a variant.
     *  Returned even on failure so a retry joins files that already landed. */
    localGroupId?: string;
    error?: string;
}

export interface ImportCustomModsBatchResult {
    /** The full enriched mod list after the batch (whatever landed). */
    mods: Mod[];
    /** One entry per requested source, in request order. */
    results: ImportCustomModResult[];
}

/** Streamed while a batch import runs, keyed by the request-order index. */
export interface ImportCustomModsProgress {
    index: number;
    total: number;
    vpkPath: string;
    phase: 'importing' | 'done' | 'failed';
    imported?: number;
    error?: string;
}

export interface ImportSoulContainerGlbArgs {
    /** Path to the source `.glb` on disk. */
    glbPath: string;
    name: string;
    orient: 'y-up' | 'z-up' | 'flip-y' | 'auto';
    /** Extra Euler degrees [X, Y, Z] applied after orient. */
    rotate?: [number, number, number];
    /** Facing yaw in degrees: turn the fitted orb about its vertical axis. */
    yaw?: number;
    /** Upright orientation (psyduck recipe); defaults true when omitted. */
    upright?: boolean;
    glow: 'recolor' | 'base' | 'off';
    /** User-tracked test status; defaults to 'untested'. */
    status?: SoulImportStatus;
    /** Free-text label shown as the variant sublabel in Installed. */
    notes?: string;
    nsfw?: boolean;
    /** Captured 3D preview as a data URL, used as the Installed thumbnail. */
    thumbnailDataUrl?: string;
    /** metaKey of an existing soul-container import to REPLACE in place (reuse
     *  its slot) instead of allocating a new one. Avoids stacking two enabled
     *  soul containers. */
    replaceMetaKey?: string;
}

export interface PreviewSoulContainerGlbArgs {
    glbPath: string;
    orient: 'y-up' | 'z-up' | 'flip-y' | 'auto';
    rotate?: [number, number, number];
    /** Facing yaw in degrees: turn the fitted orb about its vertical axis. */
    yaw?: number;
    /** Upright orientation (psyduck recipe); defaults true when omitted. */
    upright?: boolean;
    glow: 'recolor' | 'base' | 'off';
}

export interface SoulContainerPreview {
    /** The built model exported back to a GLB, base64-encoded. */
    glbBase64: string;
    /** Resolved orientation label from the build (e.g. `y-up`, `auto:z-up`). */
    orient: string;
    /** Uniform fit scale applied to match the orb's span. */
    fitScale?: number;
    /** Import's largest-axis span before fitting (Source units). */
    sourceSpan?: number;
    /** Vanilla soul-container span the mesh was fit to (~12.65). */
    targetSpan?: number;
}

export interface ImportSpiritUrnGlbArgs {
    /** Path to the source `.glb` on disk. */
    glbPath: string;
    name: string;
    orient: 'y-up' | 'z-up' | 'flip-y' | 'auto';
    /** Extra Euler degrees [X, Y, Z] applied after orient. */
    rotate?: [number, number, number];
    /** Lift the mesh so its base sits at the origin instead of being centered. */
    ground?: boolean;
    /** Largest-axis size in Source units to fit the import to. */
    span: number;
    /** User-tracked test status; defaults to 'untested'. */
    status?: SoulImportStatus;
    /** Free-text label shown as the variant sublabel in Installed. */
    notes?: string;
    nsfw?: boolean;
    /** Captured 3D preview as a data URL, used as the Installed thumbnail. */
    thumbnailDataUrl?: string;
    /** metaKey of an existing urn import to REPLACE in place (reuse its slot)
     *  instead of allocating a new one. Avoids stacking two enabled urns. */
    replaceMetaKey?: string;
}

export interface PreviewSpiritUrnGlbArgs {
    glbPath: string;
    orient: 'y-up' | 'z-up' | 'flip-y' | 'auto';
    rotate?: [number, number, number];
    ground?: boolean;
    span: number;
}

export interface SpiritUrnPreview {
    /** The built model exported back to a GLB, base64-encoded. */
    glbBase64: string;
    /** Resolved orientation label from the build (e.g. `y-up`, `auto:z-up`). */
    orient: string;
    /** Uniform fit scale applied to match the requested span. */
    fitScale?: number;
    /** Import's largest-axis span before fitting (Source units). */
    sourceSpan?: number;
    /** Span the mesh was fit to (equals the requested span). */
    targetSpan?: number;
}

export interface VanillaStashStatus {
    active: boolean;
    startedAt?: string;
    modCount?: number;
}

export interface SteamLaunchOptionsStatus {
    available: boolean;
    configPath: string | null;
    currentValue: string | null;
    steamRunning: boolean;
}

export interface VanillaRestoreResult {
    restored: number;
    skipped: number;
    failed: string[];
}

export interface GameRunningStatus {
    running: boolean;
    /** Mods loaded at launch. Remains populated during the launch grace period. */
    lockedModIds: string[];
}

export interface StopGameResult {
    wasRunning: boolean;
    stopped: boolean;
    restoreResult?: VanillaRestoreResult;
}

export interface DownloadProgressData {
    jobId?: string;
    modId: number;
    fileId: number;
    downloaded: number;
    total: number;
}

export interface DownloadServerStatusData {
    jobId?: string;
    modId: number;
    fileId: number;
    server: string;
    phase: 'selected' | 'switching';
    previousServer?: string;
}

export interface GameBananaDownloadProxyConfig {
    enabled: boolean;
    url: string;
    hasCredentials: boolean;
}

export interface GameBananaFileServerDiagnostics {
    status: 'healthy' | 'degraded' | 'unavailable';
    availableServers: number;
    totalServers: number;
    directoryCheckedAt?: number;
    directoryExpiresAt?: number;
    preferredServer?: string;
    /** Online mirrors from the last directory check, in name order. */
    servers: string[];
    needsProbe: boolean;
    localProbeCheckedAt?: number;
    testedServers: Array<{
        server: string;
        bytesPerSecond?: number;
        available: boolean;
    }>;
    error?: string;
}

export interface DownloadEventData {
    jobId?: string;
    modId: number;
    fileId: number;
    /** Replaced installed sources, retained until the renderer's fresh scan. */
    replacementModIds?: string[];
}

export interface DownloadErrorData {
    jobId?: string;
    modId: number;
    fileId: number;
    errorCode: 'MISSING_7ZIP' | 'EXTRACTION_FAILED' | 'CANCELLED_BY_USER' | 'UNKNOWN';
    message: string;
    helpUrl?: string;
}

export interface ModsAutoDisabledData {
    reason: 'sibling-variant';
    modId: number;
    fileId: number;
    disabled: Array<{ id: string; name: string; fileName: string }>;
}

export interface DownloadQueueItem {
    /** Assigned by main. Optimistic renderer requests have no job id yet. */
    jobId?: string;
    phase?: 'queued' | 'preparing' | 'downloading' | 'paused' | 'installing' | 'finalizing';
    progress?: { downloaded: number; total: number };
    modId: number;
    fileId: number;
    fileName: string;
    modName?: string;
}

export interface DownloadQueueData {
    queue: DownloadQueueItem[];
    count: number;
    currentDownload: DownloadQueueItem | null;
}

export interface OneClickInstallData {
    archiveUrl: string;
    modId?: number;
    modType?: string;
    modName?: string;
    error?: string;
}

export interface OneClickSuspiciousFilesData {
    requestId: string;
    modName: string;
    files: string[];
}

/**
 * An install offered by an enabled builder over the local bridge, awaiting
 * the user's confirmation.
 *
 * Every field here has already been validated or sanitized in the main process.
 * `sizeBytes` is what the bridge actually received, never a caller-supplied
 * figure, and `origin` is an allowlisted origin rather than anything the page
 * chose to call itself.
 */
export interface ForgeInstallRequestData {
    requestId: string;
    name: string;
    author?: string;
    type?: string;
    sizeBytes: number;
    origin: string;
}

export interface ForgeBridgeStatus {
    listening: boolean;
    port: number | null;
}

export interface MultiVpkPickData {
    requestId: string;
    modName: string;
    vpkFileNames: string[];
    /** filename → human-readable label derived from VPK contents. Missing
     *  entries fall back to the filename in the picker. */
    vpkLabels?: Record<string, string>;
    /** filename → file size in bytes. */
    vpkFileSizes?: Record<string, number>;
}

export interface SyncProgressData {
    section: string;
    currentPage: number;
    totalPages: number;
    modsProcessed: number;
    totalMods: number;
    phase: 'fetching' | 'complete' | 'error';
    error?: string;
}

export interface SearchLocalModsOptions {
    query?: string;
    section?: string;
    sections?: string[];
    categoryId?: number;
    /** Root category name for `categoryId`, resolved from the live category
     *  tree. The cached catalog stores only a mod's root category *name* (the
     *  list API omits `_aRootCategory._idRow`, so every cached `category_id` is
     *  null), so this is what actually scopes a local category filter. Without
     *  it the id comparison matches no rows at all. */
    categoryName?: string;
    /** Matching hero branches and descendants, keyed by section because
     *  category IDs can collide between their independent trees. */
    heroCategoryIds?: Record<string, number[]>;
    /** Hero name, matched in Sound/Wip titles, plus Mod titles when extended
     *  matching is enabled. Combined with category matches using OR. */
    heroName?: string;
    /** Include Mod title matches and hero branches outside Skins. */
    extendedHeroMatching?: boolean;
    sortBy?: 'relevance' | 'likes' | 'date' | 'date_added' | 'views' | 'name';
    nsfw?: 'all' | 'sfw' | 'nsfw';
    addedWithin?: 'all' | 'today' | 'week' | 'month' | 'custom';
    addedFrom?: number;
    addedTo?: number;
    /** GameBanana submitter ids to exclude before count/limit/offset are
     *  applied, keeping hidden creators from producing sparse result pages. */
    hiddenCreatorIds?: number[];
    limit?: number;
    offset?: number;
}

export interface LocalSearchResult {
    mods: CachedMod[];
    totalCount: number;
    offset: number;
    limit: number;
}

/** What the local catalog knows about a hidden mod or one of a hidden creator's uploads. */
export interface HiddenPreviewMod {
    id: number;
    section: string;
    name: string;
    thumbnailUrl: string | null;
    isNsfw: boolean;
    submitterName: string | null;
}

/** Previews for Settings' hidden lists, read from the local catalog only. A mod
 *  or creator the catalog does not hold is simply absent. */
export interface HiddenContentPreviews {
    /** By creator id: how many uploads the catalog holds and its most liked few. */
    creators: Record<number, { count: number; mods: HiddenPreviewMod[] }>;
    /** By `${section}:${id}`. */
    mods: Record<string, HiddenPreviewMod>;
}

export interface CachedMod {
    id: number;
    name: string;
    section: string;
    categoryId: number | null;
    categoryName: string | null;
    /** Deepest category (a hero under Skins). Null until the mod is re-synced
     *  after the column was added, or when it has no sub-category. */
    subCategoryId: number | null;
    submitterName: string | null;
    submitterId: number | null;
    likeCount: number;
    viewCount: number;
    downloadCount: number | null;
    dateAdded: number;
    dateModified: number;
    hasFiles: boolean;
    isNsfw: boolean;
    thumbnailUrl: string | null;
    audioUrl: string | null;
    profileUrl: string;
    cachedAt: number;
}

/**
 * Full crosshair model, matching the current in-game convar surface
 * (citadel_crosshair_*). Pip and dot outlines are (border width, gap,
 * opacity) triples sharing one outline color; the old single `pipBorder`
 * bool convar no longer exists in the game.
 */
export interface CrosshairSettings {
    pipGap: number;
    /** Keep the gap fixed in game; when false the gap blooms with weapon spread. */
    pipGapStatic: boolean;
    pipHeight: number;
    pipWidth: number;
    pipOpacity: number;
    /** Outline stroke width in px; 0 disables the pip outline. */
    pipOutlineBorder: number;
    pipOutlineGap: number;
    pipOutlineOpacity: number;
    dotOpacity: number;
    /** Dot diameter in px (1080p reference). */
    dotSize: number;
    dotOutlineBorder: number;
    dotOutlineGap: number;
    dotOutlineOpacity: number;
    colorR: number;
    colorG: number;
    colorB: number;
    outlineColorR: number;
    outlineColorG: number;
    outlineColorB: number;
    disableHeroSpecificCrosshairs: boolean;
    /** Legacy pre-outline-system flag. Derived from pipOutlineBorder/Opacity
     *  by normalizeCrosshairSettings and kept on the wire so older Grimoire
     *  builds importing shared profiles still render a border. Never edited
     *  directly. */
    pipBorder: boolean;
}

export interface CursorPack {
    id: string;
    name: string;
    /** Archive folder this set came from when the mod shipped several. */
    variant?: string;
    /** Lowercased file names the pack writes into the game's cursor folder. */
    files: string[];
    installedAt: string;
    gameBananaId?: number;
    gameBananaFileId?: number;
}

export interface CursorPacksState {
    packs: CursorPack[];
    /** The applied pack, or null when the game has its stock cursors. */
    activeId: string | null;
}

export type CursorPreview = Record<string, string>;

export interface CrosshairPreset {
    id: string;
    name: string;
    settings: CrosshairSettings;
    /** base64 PNG */
    thumbnail: string;
    createdAt: string;
}

export interface UpdateStatus {
    checked: boolean;
    /** The offered update is a stable release older than this nightly build:
     *  only offered in Settings > Updates, never announced as an update. */
    olderStable: boolean;
    errorCode: string | null;
    checking: boolean;
    available: boolean;
    downloading: boolean;
    downloaded: boolean;
    error: string | null;
    progress: number;
    updateInfo: UpdateInfo | null;
}

export interface UpdateInfo {
    version: string;
    releaseDate?: string;
    releaseNotes?: string | ReleaseNoteInfo[] | null;
}

export interface ReleaseNoteInfo {
    version: string;
    note: string | null;
}

export interface SaltIngestStatus {
    running: boolean;
    lastScanAt: number | null;
    /** Salts found in the cache on the last scan (before dedupe). */
    lastScanFound: number;
    /** Total salts successfully submitted since the feature was enabled. */
    totalSubmitted: number;
    lastError: string | null;
}

/** Which Locker surface a per-skin image override applies to. Maps 1:1 to the
 *  storage dirs in lockerModImages.ts (issue #208). */
export type LockerImageVariant = 'card' | 'thumbnail' | 'background';

/** A viewport-independent crop rectangle in source-image fractions (each 0..1):
 *  sx/sy = top-left, sw/sh = width/height. Persisted alongside the original
 *  source so the crop editor can be reopened on the exact framing. */
export interface CropRect {
    sx: number;
    sy: number;
    sw: number;
    sh: number;
}

/** The persisted editable state for a per-skin Locker image override: the
 *  ORIGINAL (pre-crop) source as a data URL plus the normalized crop rect. */
export interface LockerImageEdit {
    source: string;
    crop: CropRect;
}

export type SetAppearanceWallpaperErrorCode =
    | 'INVALID_PATH'
    | 'UNSUPPORTED_TYPE'
    | 'NOT_FOUND'
    | 'NOT_A_FILE'
    | 'IMAGE_TOO_LARGE'
    | 'VIDEO_TOO_LARGE'
    | 'COPY_FAILED';

export type SetAppearanceWallpaperResult =
    | { ok: true; url: string }
    | { ok: false; code: SetAppearanceWallpaperErrorCode; maxBytes?: number };

export interface ElectronAPI {
    listModBackups: () => Promise<import('./modBackup').ModBackupSummary[]>;
    restoreModBackup: (backupId: string) => Promise<void>;
    deleteModBackup: (backupId: string) => Promise<void>;
    onModBackupsChanged: (callback: () => void) => () => void;
    // Host platform ('win32', 'linux', ...), captured in the preload. The
    // renderer uses it to decide whether to draw the custom Windows title
    // bar strip (the native frame is hidden on Windows only).
    platform: string;

    // Saved theme at window creation, forwarded through the preload's argv so
    // it can apply before the settings IPC round-trip.
    initialTheme: AppTheme;

    // Settings
    detectDeadlock: () => Promise<string | null>;
    validateDeadlockPath: (path: string) => Promise<boolean>;
    createDevDeadlockPath: () => Promise<string>;
    copyModsToDev: () => Promise<void>;
    onCopyModsToDevProgress: (callback: (percent: number) => void) => () => void;
    getSettings: () => Promise<AppSettings>;
    setSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;

    // Mod transfer between mod managers (neutral interchange format; no cloud)
    interchange: {
        sources: () => Promise<InterchangeSourceInfo[]>;
        read: (req: InterchangeSourceRequest) => Promise<InterchangePreview>;
        import: (req: {
            document: InterchangeDocument;
            selection: InterchangeImportSelection;
        }) => Promise<InterchangeImportReport>;
        export: (req: {
            destinationDir: string;
            selection: InterchangeExportSelection;
        }) => Promise<InterchangeExportReport>;
        onProgress: (callback: (progress: InterchangeProgress) => void) => () => void;
    };

    // Discord Rich Presence (opt-in; talks only to the local Discord client)
    discord: {
        update: (ctx: { surface: string; count?: number; hero?: string }) => Promise<void>;
        clear: () => Promise<void>;
    };

    // Match-salt contribution to deadlock-api.com (opt-in)
    saltIngest: {
        setEnabled: (enabled: boolean) => Promise<void>;
        getStatus: () => Promise<SaltIngestStatus>;
    };

    // Mods
    getCrashAdvisories: () => Promise<import('./crashAdvisory').CrashAdvisory[]>;
    dismissCrashAdvisory: (id: string) => Promise<import('./crashAdvisory').CrashAdvisory[]>;
    onCrashAdvisoriesChanged: (callback: (findings: import('./crashAdvisory').CrashAdvisory[]) => void) => () => void;
    getModSafetyPrompts: () => Promise<ModSafetyPrompt[]>;
    respondModSafety: (id: string, accepted: boolean) => Promise<void>;
    getInstalledModSafety: () => Promise<{ mods: InstalledModSafety[]; running: boolean; failed: boolean }>;
    rescanModSafety: () => Promise<InstalledModSafety[]>;
    reviewModSafety: (id: string, fingerprint: string) => Promise<Mod>;
    disallowModSafety: (id: string) => Promise<Mod>;
    onModSafetyChanged: (callback: () => void) => () => void;
    /** Fires when the background check flags a mod's outdated vdata or stale hero models. */
    onModVdataChecked: (callback: () => void) => () => void;
    /** Rewrites the mod's `staleModels` from the game's models. Resolves to how many were healed. */
    healModAttachments: (modId: string) => Promise<number>;
    reviewModCompatibility: () => Promise<import('../lib/modCompatibility').CompatibilityReview[]>;
    repairModCompatibility: (modId: string) => Promise<import('../lib/modCompatibility').CompatibilityRepairResult>;
    getMods: () => Promise<Mod[]>;
    enableMod: (modId: string) => Promise<Mod>;
    disableMod: (modId: string) => Promise<Mod>;
    swapMods: (enableIds: string[], disableIds: string[], placement: ModSwapPlacement) => Promise<Mod[]>;
    deleteMod: (entry: DeleteModEntry) => Promise<DeleteModsResult>;
    deleteMods: (entries: DeleteModEntry[]) => Promise<DeleteModsResult>;
    onDeleteModsProgress: (callback: (progress: DeleteModsProgress) => void) => () => void;
    revealModInFolder: (modId: string) => Promise<void>;
    detectUnknownModFilters: (modId: string, requestId?: string) => Promise<UnknownModFilterGuess>;
    detectUnknownModCacheBulk: (requests: Array<{ modId: string; requestId?: string }>) => Promise<UnknownModFilterGuess[]>;
    cancelUnknownModDetection: (modId: string) => Promise<void>;
    onUnknownModDetectionProgress: (callback: (progress: UnknownModDetectionProgress) => void) => () => void;
    applyUnknownModMatch: (modId: string, args: ApplyUnknownModMatchArgs) => Promise<Mod>;
    applyUnknownCustomMod: (modId: string, args: ApplyUnknownCustomModArgs) => Promise<Mod>;
    associateUnknownMod: (modId: string, args: AssociateUnknownModArgs) => Promise<Mod>;
    listUnknownModFiles: (modId: string) => Promise<UnknownModFileList>;
    editLocalMod: (modId: string, args: EditLocalModArgs) => Promise<Mod>;
    setLocalVariantGroup: (
        modIds: string[],
        target: LocalVariantGroupTarget
    ) => Promise<SetLocalVariantGroupResult>;
    setVariantLabel: (modId: string, label: string) => Promise<Mod>;
    setModLockerHero: (modId: string, heroName: string | null) => Promise<Mod>;
    getHeroPortraits: (heroName: string) => Promise<HeroPortrait[]>;
    getHeroAbilitySlots: (heroName: string) => Promise<HeroAbilitySlot[]>;
    applyHeroCard: (heroName: string, sourceFileName: string) => Promise<ApplyHeroCardResult>;
    revertHeroCard: (heroName: string) => Promise<ApplyHeroCardResult>;
    getActiveHeroCard: (
        heroName: string
    ) => Promise<{ sourceFileName: string; variants: string[] } | null>;
    getCustomCardSlots: (heroName: string) => Promise<CustomCardSlot[]>;
    applyCustomHeroCard: (
        heroName: string,
        uploads: { variant: string; dataUrl: string }[]
    ) => Promise<ApplyHeroCardResult>;
    exportCustomHeroCard: (
        heroName: string,
        uploads: { variant: string; dataUrl: string }[],
        destPath: string
    ) => Promise<string>;
    getAppliedCustomCard: (
        heroName: string
    ) => Promise<{ variant: string; dataUrl: string }[]>;
    getSoulPreviewThumbnail: (key: string) => Promise<import('./portrait').SoulPreviewThumbnailInfo>;
    saveSoulPreviewThumbnail: (key: string, capture: import('./portrait').SoulPreviewThumbnailCapture) => Promise<import('./portrait').SoulPreviewThumbnailInfo>;
    getSoulModelInfo: (key: string) => Promise<SoulModelInfo>;
    /** `entry` selects which model entry to export (soul container vs urn);
     *  defaults to the soul-container model when omitted. `animated` keeps a
     *  real rig and its clips (the Installed preview); use its own cacheKey. */
    exportSoulModel: (metaKey: string, cacheKey: string, entry?: string, options?: { animated?: boolean }) => Promise<SoulModelInfo>;
    /** An animation mod's clips exported onto its hero (the Installed preview); null when it has none to play. */
    exportAnimationModPreview: (metaKey: string) => Promise<{ heroName: string; key: string; clips: string[]; meshGroup: string | null } | null>;
    getSkinEditInfo: (source: import('./skinEditor').SkinEditSource) => Promise<import('./skinEditor').SkinEditInfo>;
    previewMovementFx: (request: import('../lib/movementFx').MovementFxPreviewRequest) => Promise<import('../lib/movementFx').MovementFxPreview>;
    previewMovementEngine: (request: import('../lib/movementFx').MovementFxPreviewRequest) => Promise<import('../lib/movementFx').MovementEnginePreview>;
    exportMovementFx: (choice: import('../lib/movementFx').MovementFxChoice) => Promise<import('./foundry').VpkExportResult>;
    saveMovementFx: (request: import('../lib/movementFx').MovementFxSaveRequest) => Promise<void>;
    /** Swaps a saved skin-editor overlay in the stack for its own sources and returns its edits. */
    resumeSkinEdit: (source: import('./skinEditor').SkinEditSource) => Promise<import('./skinEditor').SkinEditResume>;
    exportSkinEdits: (request: import('./skinEditor').SkinEditExport) => Promise<import('./foundry').VpkExportResult>;
    saveSkinEdits: (request: import('./skinEditor').SkinEditSave) => Promise<import('./skinEditor').SkinEditSaveResult>;
    onSkinEditProgress: (callback: (progress: import('./skinEditor').SkinEditProgress) => void) => () => void;
    loadHideoutScene: () => Promise<import('./skinEditor').HideoutSceneInfo>;
    /** Whether the hideout scene cache for the current game build is complete. */
    isHideoutSceneReady: () => Promise<boolean>;
    /** How far the running hideout cache build has come, from 0 to 1, or null when none runs. */
    getHideoutBuildProgress: () => Promise<number | null>;
    /** Saves a room frame next to the hideout scene cache `key`, served back at `grimoire-hero://s/<key>/snapshots/<name>`. */
    saveHideoutSnapshot: (key: string, name: string, bytes: Uint8Array) => Promise<void>;
    getHeroShaderNoise: () => Promise<string>;
    getHeroPoseInfo: (
        heroName: string,
        skinSources?: HeroPoseSkinSource[]
    ) => Promise<HeroPoseInfo>;
    exportHeroPose: (
        heroName: string,
        skinSources?: HeroPoseSkinSource[],
        fallbackSkinMetaKey?: string
    ) => Promise<HeroPoseInfo>;
    getRiggedHeroPose: (
        heroName: string,
        skinSources?: HeroPoseSkinSource[],
        meshGroup?: string
    ) => Promise<HeroPoseInfo>;
    exportRiggedHeroPose: (
        heroName: string,
        skinSources?: HeroPoseSkinSource[],
        fallbackSkinMetaKey?: string,
        meshGroup?: string
    ) => Promise<HeroPoseInfo>;
    getHeroEffectInfo: (heroName: string, skinSources?: HeroPoseSkinSource[]) => Promise<HeroEffectInfo>;
    exportHeroEffect: (heroName: string, skinSources?: HeroPoseSkinSource[]) => Promise<HeroEffectInfo>;
    /** The faithful particle runtime's bundle for a hero's own effects (served at grimoire-hero://m/<key>/particles/). */
    exportHeroParticles: (heroName: string, skinSources?: HeroPoseSkinSource[], clips?: string[]) => Promise<HeroParticleBundleInfo>;
    getPreviewCacheSize: () => Promise<{ bytes: number }>;
    clearPreviewCache: () => Promise<{ bytesFreed: number }>;
    onPreviewCacheCleared: (callback: () => void) => () => void;
    getGameBananaFileServerDiagnostics: () => Promise<GameBananaFileServerDiagnostics>;
    getGameBananaDownloadProxy: () => Promise<GameBananaDownloadProxyConfig>;
    setGameBananaDownloadProxy: (config: Pick<GameBananaDownloadProxyConfig, 'enabled' | 'url'>) => Promise<GameBananaDownloadProxyConfig>;
    refreshGameBananaFileServerCache: () => Promise<GameBananaFileServerDiagnostics>;
    testGameBananaFileServers: () => Promise<GameBananaFileServerDiagnostics>;
    applyHeroSound: (
        heroName: string,
        slot: AbilitySlot,
        sourceFileName: string,
        params?: AbilitySoundParams
    ) => Promise<ApplyHeroSoundResult>;
    revertHeroSound: (heroName: string, slot: AbilitySlot) => Promise<ApplyHeroSoundResult>;
    getActiveHeroSounds: (heroName: string) => Promise<ActiveHeroSound[]>;
    getHeroColorSupport: (heroName: string) => Promise<boolean>;
    applyHeroColor: (
        heroName: string,
        hue: number,
        saturation: number,
        brightness: number,
    ) => Promise<ApplyHeroColorResult>;
    applyHeroPrism: (
        heroName: string,
        hue: number,
        saturation: number,
        brightness: number,
        animated: boolean,
        gradient: string | null,
    ) => Promise<ApplyHeroPrismResult>;
    previewHeroColor: (
        heroName: string,
        hue: number,
        saturation: number,
        brightness: number,
    ) => Promise<string>;
    revertHeroColor: (heroName: string) => Promise<ApplyHeroColorResult>;
    getActiveHeroColor: (heroName: string) => Promise<ActiveHeroColor | null>;
    previewTrippySprite: (opts: TrippySpriteOptions) => Promise<TrippySpriteResult>;
    applyTrippySkin: (
        heroName: string,
        paint: Partial<ActiveTrippySkin>,
    ) => Promise<ApplyTrippySkinResult>;
    revertTrippySkin: (heroName: string) => Promise<ApplyTrippySkinResult>;
    getActiveTrippySkin: (heroName: string) => Promise<ActiveTrippySkin | null>;
    applyTrippyVfx: (
        heroName: string,
        choice: Partial<TrippyVfxChoice>,
    ) => Promise<ApplyTrippyVfxResult>;
    getLockerOverview: () => Promise<LockerOverview>;
    getLockerCardThumbnails: () => Promise<LockerCardThumbnail[]>;
    clearLockerOverrides: (scope: LockerClearScope) => Promise<void>;
    setModGlobalType: (modId: string, globalType: GlobalModType | null) => Promise<Mod>;
    setModTags: (modId: string, tags: ModTagOverrides | null) => Promise<Mod>;
    setModIgnoreUpdates: (modId: string, ignore: boolean) => Promise<Mod>;
    /** Mark a mod Global (moves it to the citadel/grimoire priority root) or
     *  clear it. See Mod.priorityMod. Distinct from setModPriority, which sets
     *  a mod's pakNN slot within citadel/addons. */
    setModPriorityFolder: (modId: string, priority: boolean) => Promise<Mod>;
    /** Atomically mark a batch of mods Global (or clear it) under one mutation lock. */
    setModsPriorityFolder: (modIds: string[], priority: boolean) => Promise<Mod[]>;
    backfillGameBananaFileId: (
      modId: string,
      payload: { gameBananaFileId: number; fileDescription?: string; sourceFileName?: string }
    ) => Promise<Mod>;
    setModPriority: (modId: string, priority: number) => Promise<Mod>;
    reorderMods: (orderedIds: string[]) => Promise<Mod[]>;
    reorderPriorityMods: (orderedIds: string[]) => Promise<Mod[]>;
    applyModToggleBatch: (
        enableIds: string[],
        disableIds: string[]
    ) => Promise<{ mods: Mod[]; failures: string[] }>;
    swapModPriority: (modIdA: string, modIdB: string) => Promise<Mod[]>;
    importCustomMods: (args: ImportCustomModsBatchArgs) => Promise<ImportCustomModsBatchResult>;
    prepareLocalModImport: (path: string, requestId: string) => Promise<PreparedLocalModImport>;
    releaseLocalModImport: (requestId: string) => Promise<void>;
    getLocalModGallery: (groupId: string) => Promise<string[]>;
    setLocalModGallery: (groupId: string, images: string[]) => Promise<Mod[]>;
    setModsNsfw: (modIds: string[], nsfw: boolean) => Promise<Mod[]>;
    onImportCustomModsProgress: (
        callback: (progress: ImportCustomModsProgress) => void
    ) => () => void;
    importSoulContainerGlb: (args: ImportSoulContainerGlbArgs) => Promise<Mod[]>;
    exportSoulContainerGlb: (
        args: ImportSoulContainerGlbArgs
    ) => Promise<import('./foundry').VpkExportResult>;
    previewSoulContainerGlb: (args: PreviewSoulContainerGlbArgs) => Promise<SoulContainerPreview>;
    importSpiritUrnGlb: (args: ImportSpiritUrnGlbArgs) => Promise<Mod[]>;
    exportSpiritUrnGlb: (
        args: ImportSpiritUrnGlbArgs
    ) => Promise<import('./foundry').VpkExportResult>;
    previewSpiritUrnGlb: (args: PreviewSpiritUrnGlbArgs) => Promise<SpiritUrnPreview>;
    readGlbFile: (glbPath: string) => Promise<string>;
    readImageDataUrl: (imagePath: string) => Promise<string>;
    /** Read a bundled renderer asset (built-in art, hero render) as a data URL.
     *  Lets the Appearance crop editor frame built-in images without a file://
     *  fetch (blocked in packaged builds). Path is confined to the renderer dir. */
    readRendererAsset: (relPath: string) => Promise<string>;
    /** Issue #208: per-mod (per-skin) Locker view images (display override).
     *  Map is { skinKey -> data URL }; `source` is a `data:` URL (custom upload)
     *  or an `http(s)` gallery URL to download. Setter returns the new data URL. */
    getLockerModImages: () => Promise<Record<string, string>>;
    setLockerModImage: (skinKey: string, source: string) => Promise<string>;
    removeLockerModImage: (skinKey: string) => Promise<void>;
    /** Per-skin display flags for the Locker image override. Map is
     *  { skinKey -> true } for skins whose hero name label should be hidden
     *  (the art already shows the name). Cleared when the image is removed. */
    getLockerModImageFlags: () => Promise<Record<string, boolean>>;
    setLockerModImageHideName: (skinKey: string, hide: boolean) => Promise<void>;
    /** Fetch a remote gallery image as a data URL (no storage) to seed the crop
     *  editor; a renderer canvas can't read pixels from a cross-origin image. */
    fetchLockerImageDataUrl: (url: string) => Promise<string>;
    /** Issue #208: per-skin hero-detail backdrop images (framed to 16:9). Same
     *  shape as the card images; the backdrop falls back to the card image when
     *  a skin has no background override. */
    getLockerModBackgrounds: () => Promise<Record<string, string>>;
    setLockerModBackground: (skinKey: string, source: string) => Promise<string>;
    removeLockerModBackground: (skinKey: string) => Promise<void>;
    /** Per-skin backdrop hide-name flags (sparse { skinKey -> true }); hides the
     *  hero name logo in the focus view when the backdrop art already shows it. */
    getLockerModBackgroundFlags: () => Promise<Record<string, boolean>>;
    setLockerModBackgroundHideName: (skinKey: string, hide: boolean) => Promise<void>;
    /** Per-skin grid thumbnail images (framed 3:4) for the main Locker hero-grid
     *  card. Independent of the skin-panel card image; the grid card falls back
     *  to the card image, then the hero render, when a skin has no thumbnail. */
    getLockerModThumbnails: () => Promise<Record<string, string>>;
    setLockerModThumbnail: (skinKey: string, source: string) => Promise<string>;
    removeLockerModThumbnail: (skinKey: string) => Promise<void>;
    /** Per-skin grid-thumbnail hide-name flags (sparse { skinKey -> true }). */
    getLockerModThumbnailFlags: () => Promise<Record<string, boolean>>;
    setLockerModThumbnailHideName: (skinKey: string, hide: boolean) => Promise<void>;
    /** Full-fidelity crop persistence (issue #208 follow-up): the ORIGINAL source
     *  (data URL) + a viewport-independent crop rect for a surface, so reopening
     *  the crop editor restores the exact framing and lets the user zoom out / pan
     *  to recover area cropped outside the last baked frame. Returns null when a
     *  skin has no stored edit (legacy overrides predate this). */
    getLockerModImageEdit: (
        variant: LockerImageVariant,
        skinKey: string
    ) => Promise<LockerImageEdit | null>;
    setLockerModImageEdit: (
        variant: LockerImageVariant,
        skinKey: string,
        source: string,
        crop: CropRect
    ) => Promise<void>;
    /** Custom launcher / sidebar background images (issue: unify launcher
     *  backgrounds) and the global app wallpaper. Sidebar surfaces return data
     *  URLs; the wallpaper returns a `grimoire-wallpaper://` URL so large
     *  images/videos stream without base64 IPC overhead. */
    getAppearanceImages: () => Promise<Partial<Record<AppearanceImageKey, string>>>;
    setAppearanceImage: (surface: AppearanceImageKey, source: string) => Promise<string>;
    setAppearanceWallpaperFromFile: (filePath: string) => Promise<SetAppearanceWallpaperResult>;
    removeAppearanceImage: (surface: AppearanceImageKey) => Promise<void>;
    /** Full-fidelity crop persistence for a custom surface image: the ORIGINAL
     *  source (data URL) + a normalized crop rect, so the crop editor reopens on
     *  the exact framing. Returns null when the surface has no stored edit. */
    setAppearanceImageEdit: (
        surface: AppearanceSurface,
        source: string,
        crop: CropRect
    ) => Promise<void>;
    getAppearanceImageEdit: (
        surface: AppearanceSurface
    ) => Promise<LockerImageEdit | null>;
    mergeMods: (args: MergeModsArgs) => Promise<Mod>;
    unmergeMod: (mergedModId: string) => Promise<UnmergeModResult>;
    extractMergeSource: (mergedModId: string, sourceFileName: string) => Promise<ExtractMergeSourceResult>;
    addMergeSources: (mergedModId: string, addModIds: string[], strict?: boolean) => Promise<AddMergeSourcesResult>;
    replaceMergeSources: (
        mergedModId: string,
        replacements: MergeSourceReplacement[],
        strict?: boolean,
    ) => Promise<ReplaceMergeSourcesResult>;
    imprintOneMod: (modId: string) => Promise<Mod>;
    imprintAllInstalled: () => Promise<ImprintAllInstalledResult>;
    imprintPreflight: () => Promise<ImprintPreflightResult>;
    /** Read-only: the full embedded imprint (addoninfo.txt + optional
     *  grimoire_meta.json merge companion) of one installed VPK, or null when
     *  the file carries no valid Grimoire embed. */
    readImprintDetails: (modId: string) => Promise<ImprintDetails | null>;
    /** Read-only recognition check for the import dialog: peek at an arbitrary
     *  absolute .vpk path (before it's imported anywhere) for a recoverable
     *  Grimoire embed. Null when the path isn't a readable .vpk or carries no
     *  valid embed. No lock, no writes, no scanMods. */
    peekImprint: (filePath: string) => Promise<PeekImprintResult | null>;
    onImprintAllInstalledProgress: (callback: (progress: ImprintInstalledProgress) => void) => () => void;

    // Launch
    launchModded: () => Promise<void>;
    launchWithoutPerformance: () => Promise<void>;
    launchVanilla: () => Promise<void>;
    getGameRunningStatus: () => Promise<GameRunningStatus>;
    stopGame: () => Promise<StopGameResult>;
    getVanillaStashStatus: () => Promise<VanillaStashStatus>;
    restoreVanillaStash: () => Promise<VanillaRestoreResult>;
    onVanillaRestoreComplete: (callback: (result: VanillaRestoreResult) => void) => () => void;
    getSteamLaunchOptionsStatus: () => Promise<SteamLaunchOptionsStatus>;

    // GameBanana
    browseMods: (args: BrowseModsArgs) => Promise<GameBananaModsResponse>;
    getModDetails: (args: GetModDetailsArgs) => Promise<GameBananaModDetails>;
    getModRequirements: (targets: import('./gamebanana').GameBananaItemRef[], refresh?: boolean) => Promise<Record<string, import('./gamebanana').ModRequirementSnapshot>>;
    onRequirementInstallCheck: (callback: (request: { requestId: string; source: import('./gamebanana').ModRequirementSource }) => void) => () => void;
    respondToRequirementInstallCheck: (requestId: string, accepted: boolean) => Promise<void>;
    getModFileList: (args: GetModDetailsArgs) => Promise<GameBananaModFileList>;
    getModComments: (args: GetModCommentsArgs) => Promise<GameBananaCommentsResponse>;
    getModUpdates: (args: GetModUpdatesArgs) => Promise<GameBananaModUpdatesResponse>;
    getSubmitterLinks: (memberId: number) => Promise<GameBananaArtistLink[]>;
    downloadMod: (args: DownloadModArgs) => Promise<void>;
    startModUpdates: (args: StartModUpdatesArgs) => Promise<void>;
    getModUpdateState: () => Promise<ModUpdateState>;
    onModUpdateStateUpdated: (callback: (state: ModUpdateState) => void) => () => void;
    chooseModUpdateReplacement: (args: ChooseModUpdateReplacementArgs) => Promise<void>;
    removeModUpdateRequest: (requestId: string) => Promise<void>;
    getGameBananaSections: () => Promise<GameBananaSection[]>;
    getGameBananaCategories: (args: GetCategoriesArgs) => Promise<GameBananaCategoryNode[]>;
    onGamebananaCategoriesChanged: (callback: (model: string) => void) => () => void;
    getCollection: (args: { collectionId: number }) => Promise<GameBananaCollection>;
    getCollectionItems: (args: { collectionId: number; page?: number }) => Promise<GameBananaCollectionItemsResponse>;

    // Maintenance
    copyImageToClipboard: (source: string) => Promise<void>;
    cleanupAddons: () => Promise<CleanupResult>;
    getGameinfoStatus: () => Promise<GameinfoStatus>;
    fixGameinfo: () => Promise<GameinfoStatus>;
    getPerformanceConfigStatus: () => Promise<PerformanceConfigStatus>;
    getHardwareProfile: () => Promise<PerformanceHardwareProfile>;
    diagnosePerformanceSetup: () => Promise<PerformanceDiagnostic[]>;
    exportPerformanceSetupCode: () => Promise<string>;
    previewPerformanceSetupImport: (code: string) => Promise<PerformanceSetupImport>;
    getComplockCatalog: (force?: boolean) => Promise<CompLockCatalog>;
    getComplockSetup: () => Promise<CompLockSetup>;
    previewComplockInstall: (request: CompLockInstallRequest) => Promise<CompLockPreview>;
    previewPausedComplockModules: (componentIds: string[]) => Promise<CompLockPreview>;
    commitComplockPlan: (id: string, approvedFingerprints?: string[]) => Promise<CompLockSetup>;
    cancelComplockPlan: (id: string) => Promise<void>;
    chooseComplockHud: (id: string, ownership: HudOwnership) => Promise<CompLockPreview>;
    adoptComplockInstall: (hudOwnership?: HudOwnership, replaceChangedToken?: string) => Promise<CompLockPreview>;
    archiveExternalComplockLedger: (token: string) => Promise<CompLockSetup>;
    importComplockPackZip: (hudOwnership?: HudOwnership) => Promise<CompLockPreview | null>;
    setComplockEnabled: (componentId: string, enabled: boolean) => Promise<CompLockSetup>;
    resolveHudOwnership: (ownership: HudOwnership, variantId?: string, approvedFingerprints?: string[]) => Promise<CompLockSetup>;
    pinComplockRevision: (componentId: string, pinned: boolean) => Promise<CompLockSetup>;
    rollbackComplockUpdate: (expectedId?: string) => Promise<CompLockSetup>;
    checkComplockUpdates: (force?: boolean) => Promise<CompLockUpdate[]>;
    previewComplockUpdates: (componentIds?: string[], restore?: boolean) => Promise<CompLockPreview | null>;
    updateComplockComponents: (componentIds?: string[]) => Promise<CompLockSetup>;
    updateAndRestorePatchPausedModules: (componentIds?: string[]) => Promise<CompLockSetup>;
    runPatchGuard: () => Promise<PatchGuardResult>;
    setPatchGuardPolicy: (policy: PatchPolicy) => Promise<PatchPolicy>;
    previewPerformancePlan: (request?: PerformancePlanRequest) => Promise<PerformancePlanPreview>;
    previewExactPerformancePlan: (planId: string) => Promise<PerformancePlanPreview>;
    commitPerformancePlan: (planId: string) => Promise<PerformanceConfigStatus>;
    getPerformanceUpstreamDiff: (presetId: string, bundledOnly?: boolean, draft?: PerformancePlanRequest) => Promise<PerformanceUpstreamDiff>;
    getPerformanceHistory: () => Promise<PerformanceHistoryEntry[]>;
    undoLastPerformanceChange: (expectedId?: string) => Promise<PerformanceConfigStatus>;
    restoreLastWorkingPerformanceSetup: () => Promise<PerformanceConfigStatus>;
    restorePerformanceHistoryEntry: (id: string) => Promise<PerformanceConfigStatus>;
    repairPerformanceWithShield: () => Promise<PerformanceConfigStatus>;
    listPerformancePresets: () => Promise<PerformancePresetSummary[]>;
    applyPerformanceConfig: (
        presetId?: string,
        optIns?: string[],
        version?: string | null,
        restoreVideo?: boolean,
        videoVariant?: string | null
    ) => Promise<PerformanceConfigStatus>;
    removePerformanceConfig: () => Promise<PerformanceConfigStatus>;
    resetPerformanceConfigOverrides: (
        presetId?: string,
        optIns?: string[],
        version?: string | null,
        videoVariant?: string | null
    ) => Promise<PerformanceConfigStatus>;
    setPerformanceConvarOverride: (key: string, value: string | null) => Promise<PerformanceConfigStatus>;
    setPerformanceConvarOverrideEnabled: (key: string, enabled: boolean) => Promise<PerformanceConfigStatus>;
    reapplyWipedPerformanceConfig: () => Promise<PerformanceConfigStatus>;
    restorePerformanceConfigBackup: () => Promise<PerformanceConfigStatus>;
    getPerformanceLatestInfo: (presetId: string) => Promise<PerformanceLatestInfo>;
    checkPerformanceLatest: (presetId: string, force?: boolean) => Promise<PerformanceLatestInfo>;
    openPerformanceConfigFile: () => Promise<void>;
    listEditorCandidates: () => Promise<EditorCandidate[]>;
    openModsFolder: () => Promise<void>;
    openGameFolder: () => Promise<void>;

    // Window control
    setAlwaysOnTop: (enabled: boolean) => Promise<boolean>;
    getAlwaysOnTop: () => Promise<boolean>;

    // Dialogs
    showOpenDialog: (options: OpenDialogOptions) => Promise<string | null>;
    /** Multi-select open dialog. Returns [] when the user cancels. */
    showOpenDialogMulti: (options: OpenDialogOptions) => Promise<string[]>;
    showSaveDialog: (options: SaveDialogOptions) => Promise<string | null>;
    revealPath: (targetPath: string) => Promise<void>;

    // Drag & drop
    getDroppedFilePath: (file: File) => string;

    // Events
    onGameBananaRateLimited: (callback: () => void) => () => void;
    onDownloadProgress: (callback: (data: DownloadProgressData) => void) => () => void;
    onDownloadServerStatus: (callback: (data: DownloadServerStatusData) => void) => () => void;
    onDownloadExtracting: (callback: (data: DownloadEventData) => void) => () => void;
    onDownloadComplete: (callback: (data: DownloadEventData) => void) => () => void;
    onDownloadError: (callback: (data: DownloadErrorData) => void) => () => void;
    onModsAutoDisabled: (callback: (data: ModsAutoDisabledData) => void) => () => void;

    // Download Queue
    getDownloadQueue: () => Promise<DownloadQueueItem[]>;
    moveQueuedDownload: (jobId: string, beforeJobId: string | null) => Promise<boolean>;
    prioritizeQueuedDownload: (jobId: string) => Promise<boolean>;
    getCurrentDownload: () => Promise<DownloadQueueItem | null>;
    removeFromQueue: (modId: number, fileId?: number) => Promise<boolean>;
    cancelActiveDownload: () => Promise<boolean>;
    cancelDownloadTarget: (modId: number, fileId: number, jobId?: string) => Promise<boolean>;
    cancelQueuedDownloads: (pendingTargets?: Pick<DownloadQueueItem, 'modId' | 'fileId'>[]) => Promise<void>;
    onDownloadQueueUpdated: (callback: (data: DownloadQueueData) => void) => () => void;

    // GameBanana 1-Click protocol handler
    onOneClickInstall: (callback: (data: OneClickInstallData) => void) => () => void;
    onOneClickSuspiciousFiles: (
        callback: (data: OneClickSuspiciousFilesData) => void
    ) => () => void;
    respondToOneClickSuspiciousFiles: (
        requestId: string,
        accepted: boolean
    ) => Promise<void>;
    onMultiVpkPick: (callback: (data: MultiVpkPickData) => void) => () => void;
    respondToMultiVpkPick: (
        requestId: string,
        selected: string[] | null
    ) => Promise<void>;

    // DeadlockForge and CompLock local install bridge
    onForgeInstallRequest: (
        callback: (data: ForgeInstallRequestData) => void
    ) => () => void;
    respondToForgeInstall: (requestId: string, accepted: boolean) => Promise<void>;
    /** Fired when the site asked Grimoire to start and the bridge is still off,
     *  so the user can opt in without hunting through Settings. */
    onForgeEnableRequest: (callback: () => void) => () => void;
    respondToForgeEnable: (accepted: boolean) => Promise<void>;
    getForgeBridgeStatus: () => Promise<ForgeBridgeStatus>;

    // Conflicts
    getConflicts: () => Promise<ModConflict[]>;
    getIgnoredConflicts: () => Promise<string[]>;
    ignoreConflict: (modA: string, modB: string) => Promise<string[]>;
    unignoreConflict: (modA: string, modB: string) => Promise<string[]>;
    getIgnoredConflictFiles: () => Promise<Record<string, string[]>>;
    ignoreConflictFile: (ignoreKey: string, filePath: string) => Promise<Record<string, string[]>>;
    unignoreConflictFile: (ignoreKey: string, filePath: string | null) => Promise<Record<string, string[]>>;
    getIgnoredConflictFilesGlobal: () => Promise<string[]>;
    ignoreConflictFileGlobal: (filePath: string) => Promise<string[]>;
    unignoreConflictFileGlobal: (filePath: string) => Promise<string[]>;
    getIgnoredConflictMods: () => Promise<string[]>;
    ignoreConflictMod: (identity: string) => Promise<string[]>;
    unignoreConflictMod: (identity: string) => Promise<string[]>;

    // Profiles
    getProfiles: () => Promise<Profile[]>;
    createProfile: (name: string, crosshairSettings?: ProfileCrosshairSettings, shuffle?: ProfileShuffle) => Promise<Profile>;
    createProfileFromGameBananaIds: (args: { name: string; gameBananaIds: number[] }) => Promise<Profile>;
    updateProfile: (profileId: string, crosshairSettings?: ProfileCrosshairSettings, shuffle?: ProfileShuffle) => Promise<Profile>;
    applyProfile: (profileId: string) => Promise<ApplyProfileResult>;
    deleteProfile: (profileId: string) => Promise<void>;
    renameProfile: (profileId: string, newName: string) => Promise<Profile>;
    /** Saves the listing order and returns the profiles in it. */
    reorderProfiles: (orderedIds: string[]) => Promise<Profile[]>;
    removeProfileCrosshair: (profileId: string) => Promise<Profile>;
    exportPortableProfile: (profileId: string) => Promise<import('./portableProfile').PortableExportResult>;
    parsePortableProfile: (input: string) => Promise<import('./portableProfile').PortableProfile>;
    resolvePortableProfile: (
        profile: import('./portableProfile').PortableProfile
    ) => Promise<import('./portableProfile').PortableResolutionReport>;
    finalizePortableImport: (args: {
        profile: import('./portableProfile').PortableProfile;
        resolved: import('./portableProfile').PortableResolvedMod[];
    }) => Promise<Profile>;

    // Snapshots: automatic recovery points captured before risky operations
    // (currently just mod updates). Restore re-uses the portable-import flow.
    snapshots: {
        create: (
            trigger: import('./snapshot').SnapshotTrigger
        ) => Promise<import('./snapshot').SnapshotSummary>;
        list: () => Promise<import('./snapshot').SnapshotSummary[]>;
        load: (snapshotId: string) => Promise<string>;
        delete: (snapshotId: string) => Promise<void>;
    };

    // Mod Database (Local Cache)
    syncAllMods: () => Promise<{ success: boolean }>;
    syncSection: (section: string) => Promise<{ success: boolean }>;
    /** Launch-time top-up: page 1 of each section only, leaving the 24h full-sync
     *  cadence (`needsSync`) untouched. */
    refreshCatalogHead: (sections?: string[]) => Promise<{ success: boolean }>;
    wipeModCache: () => Promise<{ success: boolean }>;
    getSyncStatus: () => Promise<Record<string, { lastSync: number; count: number } | null>>;
    needsSync: () => Promise<boolean>;
    isSyncInProgress: () => Promise<boolean>;
    searchLocalMods: (options: SearchLocalModsOptions) => Promise<LocalSearchResult>;
    getCachedMod: (id: number, section?: string) => Promise<CachedMod | null>;
    getHiddenContentPreviews: (creatorIds: number[], mods: Array<{ id: number; section: string }>) => Promise<HiddenContentPreviews>;
    getLocalModCount: (section?: string) => Promise<number>;
    getLocalCategories: (section?: string) => Promise<Array<{ id: number; name: string; count: number }>>;
    getSectionStats: () => Promise<Array<{ section: string; count: number }>>;
    getModsNsfwStatus: (ids: number[], section?: string) => Promise<Record<number, boolean>>;
    getModsDownloadCounts: (ids: number[], section?: string) => Promise<Record<number, number>>;
    updateModNsfw: (modId: number, isNsfw: boolean, section?: string) => Promise<void>;
    updateModDownloadCount: (modId: number, downloadCount: number, section?: string) => Promise<void>;
    onSyncProgress: (callback: (data: SyncProgressData) => void) => () => void;
    /** Write a renderer-side trace line into main.log (and therefore into
     *  diagnostic reports). Fire-and-forget, returns nothing. */
    traceDiagnostic: (scope: string, message: string) => void;

    // Crosshair Presets
    getCrosshairPresets: () => Promise<{ presets: CrosshairPreset[]; activePresetId: string | null }>;
    saveCrosshairPreset: (name: string, settings: CrosshairSettings, thumbnail: string) => Promise<CrosshairPreset>;
    deleteCrosshairPreset: (id: string) => Promise<boolean>;
    applyCrosshairPreset: (presetId: string, gamePath: string) => Promise<{ success: boolean; path: string }>;
    clearCrosshairAutoexec: (gamePath: string) => Promise<{ success: boolean }>;
    getAutoexecStatus: (gamePath: string) => Promise<{ exists: boolean; path: string | null; hasCrosshairSettings: boolean }>;
    createAutoexec: (gamePath: string) => Promise<{ success: boolean; path: string }>;
    /** Read the player's live in-game crosshair from machine_convars.vcfg.
     *  settings is null when the file is missing or has no crosshair convars. */
    importCrosshairFromGame: (gamePath: string) => Promise<{ found: boolean; settings: CrosshairSettings | null }>;
    /** Copy settings to the clipboard as the game's crosshair share code (via deadlock-api). */
    copyCrosshairShareCode: (settings: CrosshairSettings) => Promise<void>;
    /** Decode the share code on the clipboard, or null when it holds none (nothing is sent then). */
    pasteCrosshairShareCode: (current: CrosshairSettings) => Promise<CrosshairSettings | null>;
    getAutoexecCommands: (gamePath: string) => Promise<{ commands: string[]; manualCommands: string[]; exists: boolean }>;
    saveAutoexecCommands: (gamePath: string, commands: string[]) => Promise<{ success: boolean; path: string }>;

    // Cursor packs (loose BMPs over game/citadel/resource/cursors, not VPKs)
    getCursorPacks: () => Promise<CursorPacksState>;
    /** Write a pack's files over the game's cursors, or put the stock set back for null. */
    setActiveCursorPack: (id: string | null) => Promise<CursorPacksState>;
    deleteCursorPack: (id: string) => Promise<CursorPacksState>;
    /** Image data URLs by file name, for a pack or (null) the stock set. */
    getCursorPreview: (id: string | null) => Promise<CursorPreview>;
    /** Install one archive or a set of loose cursor files, then apply it. */
    importCursorPack: (paths: string[]) => Promise<CursorPacksState>;

    // Updater
    updater: {
        setChannel: (channel: import('./mod').UpdateChannel) => Promise<AppSettings>;
        getVersion: () => Promise<string>;
        getStatus: () => Promise<UpdateStatus>;
        getInstallSource: () => Promise<'managed' | 'appimage' | 'standard' | 'manual'>;
        checkForUpdates: () => Promise<UpdateInfo | null>;
        downloadUpdate: () => Promise<void>;
        installUpdate: () => void;
        onStatus: (callback: (status: UpdateStatus) => void) => () => void;
    };

    // Diagnostics
    diagnostics: {
        buildReport: (description: string, options?: { includeFullLog?: boolean; crashReportIds?: string[] }) => Promise<string>;
        listCrashes: (offset?: number) => Promise<import('./crashHistory').CrashHistoryPage>;
        crashDetail: (id: string) => Promise<import('./crashHistory').CrashReportDetail>;
        revealCrash: (id: string) => Promise<void>;
        saveCrashDump: (id: string) => Promise<boolean>;
    };

    // Grimoire Social
    social: {
        getSessionStatus: () => Promise<import('./social').SocialSessionStatus>;
        getAuthProviders: () => Promise<import('@grimoire/social-types').AuthProvider[]>;
        login: (provider?: import('@grimoire/social-types').AuthProvider) => Promise<import('./social').SocialSessionStatus>;
        linkProvider: (provider: import('@grimoire/social-types').AuthProvider) => Promise<import('./social').SocialSessionStatus>;
        unlinkProvider: (provider: import('@grimoire/social-types').AuthProvider) => Promise<import('./social').SocialSessionStatus>;
        cancelLogin: () => Promise<void>;
        logout: () => Promise<import('./social').SocialSessionStatus>;
        me: () => Promise<import('@grimoire/social-types').MeResponse>;
        listProfiles: (args?: {
            sort?: import('@grimoire/social-types').ProfileSort;
            hero?: string;
            tags?: import('@grimoire/social-types').ProfileTag[];
            q?: string;
            hideNsfw?: boolean;
            page?: number;
        }) => Promise<import('@grimoire/social-types').ListProfilesResponse>;
        getProfile: (id: string) => Promise<import('@grimoire/social-types').ProfileDetail>;
        publish: (
            body: import('@grimoire/social-types').PublishRequest
        ) => Promise<import('@grimoire/social-types').PublishResponse>;
        updateProfile: (
            id: string,
            body: import('@grimoire/social-types').UpdateProfileRequest
        ) => Promise<import('@grimoire/social-types').UpdateProfileResponse>;
        updateProfileContents: (
            id: string,
            body: import('@grimoire/social-types').UpdateProfileContentsRequest
        ) => Promise<import('@grimoire/social-types').UpdateProfileResponse>;
        like: (id: string) => Promise<import('@grimoire/social-types').LikeResponse>;
        unlike: (id: string) => Promise<import('@grimoire/social-types').LikeResponse>;
        report: (
            id: string,
            body: import('@grimoire/social-types').ReportRequest
        ) => Promise<void>;
        deleteProfile: (id: string) => Promise<void>;
        deleteAccount: () => Promise<import('./social').SocialSessionStatus>;
        onSessionChanged: (
            callback: (status: import('./social').SocialSessionStatus) => void
        ) => () => void;
    };

    // Foundry: in-app asset workshop. Catalog browse backed by the bundled
    // `vpkmerge catalog *` sidecar (codename -> name, texture/icon index +
    // thumbnails). Experimental, gated behind settings.experimentalFoundry.
    foundry: {
        heroes: () => Promise<import('./foundry').HeroInfo[]>;
        textures: (
            filters?: import('./foundry').TextureFilters
        ) => Promise<import('./foundry').TextureEntry[]>;
        voicelines: (
            filters?: import('./foundry').VoicelineFilters
        ) => Promise<import('./foundry').VoiceLine[]>;
        heroSounds: (
            filters?: import('./foundry').HeroSoundFilters
        ) => Promise<import('./foundry').HeroSound[]>;
        ensureThumbnails: (
            category: import('./foundry').TextureCategory
        ) => Promise<import('./foundry').TextureGridItem[]>;
        fullImage: (
            category: import('./foundry').TextureCategory,
            entryPath: string
        ) => Promise<string | null>;
        voiceclip: (vsndPath: string) => Promise<string | null>;
        exportAsset: (request: import('./foundry').FoundryAssetExportRequest) => Promise<import('./foundry').VpkExportResult>;
        warmCache: () => Promise<void>;
        exportHeroEffect: (
            req: import('./foundry').HeroEffectExportRequest
        ) => Promise<import('./foundry').VpkExportResult>;
        swapSound: (
            req: import('./foundry').HeroSoundSwapRequest
        ) => Promise<import('./mod').Mod[]>;
    };

    // Language packs (downloaded on demand from GitHub)
    locales: {
        getManifest: () => Promise<import('./locales').LocaleManifest>;
        listDownloaded: () => Promise<import('./locales').DownloadedLocale[]>;
        download: (
            languageCode: string
        ) => Promise<import('./locales').DownloadedLocale>;
        refresh: () => Promise<import('./locales').DownloadedLocale[]>;
    };

    // Stats API
    stats: {
        // Steam Detection
        detectSteamUsers: () => Promise<Array<{ steamId64: string; accountId: number; personaName: string; mostRecent: boolean }>>;
        getMostRecentSteamUser: () => Promise<{ steamId64: string; accountId: number; personaName: string } | null>;
        parseSteamId: (input: string) => Promise<number | null>;

        // Player Management
        addTrackedPlayer: (accountId: number, isPrimary?: boolean) => Promise<unknown>;
        removeTrackedPlayer: (accountId: number) => Promise<void>;
        getTrackedPlayers: () => Promise<unknown[]>;
        getPrimaryPlayer: () => Promise<unknown | null>;
        setPrimaryPlayer: (accountId: number) => Promise<void>;

        // Player Data (API)
        getPlayerRank: (accountIds: number[]) => Promise<unknown[]>;
        getRankedSeasons: () => Promise<unknown[]>;
        getMatchScoreboard: (matchId: number) => Promise<unknown>;
        getSeasonRankDistribution: () => Promise<unknown[]>;
        getHeroes: () => Promise<unknown[]>;
        getRanks: () => Promise<unknown[]>;
        getPlayerHeroStats: (accountId: number) => Promise<unknown>;
        getPlayerMatchHistory: (accountId: number, limit?: number, minMatchId?: number) => Promise<unknown>;
        getPlayerSteamProfiles: (accountIds: number[]) => Promise<unknown[]>;
        refreshTrackedProfiles: (maxAgeSeconds?: number) => Promise<unknown[]>;

        // Local Database
        getLocalMMRHistory: (accountId: number, limit?: number) => Promise<unknown[]>;
        getLocalMatchHistory: (accountId: number, limit?: number, offset?: number) => Promise<unknown[]>;
        getLocalMatchCount: (accountId: number) => Promise<number>;
        recordMatches: (accountId: number, matches: unknown[]) => Promise<void>;
        getLocalHeroStats: (accountId: number, heroId?: number) => Promise<unknown[]>;
        getAggregatedStats: (accountId: number) => Promise<unknown | null>;

        // Match Data (API)
        getMatchMetadata: (matchId: number) => Promise<unknown>;
        getActiveMatches: () => Promise<unknown[]>;

        // Leaderboards
        getLeaderboard: (region: string, leaderboardId?: number) => Promise<unknown[]>;
        getHeroLeaderboard: (region: string, heroId: number) => Promise<unknown[]>;

        // Analytics
        getHeroAnalytics: (params?: unknown) => Promise<unknown[]>;
        getHeroCounters: (heroId?: number) => Promise<unknown[]>;
        getHeroSynergies: (heroId?: number) => Promise<unknown[]>;
        getItemAnalytics: () => Promise<unknown[]>;
        getBadgeDistribution: () => Promise<unknown[]>;

        // Player Social Stats
        getEnemyStats: (accountId: number, filters?: unknown) => Promise<unknown[]>;
        getMateStats: (accountId: number, filters?: unknown) => Promise<unknown[]>;
        searchSteamProfiles: (query: string) => Promise<unknown[]>;

        // Advanced Analytics
        getAbilityOrderStats: (heroId: number, filters?: unknown) => Promise<unknown[]>;
        getItemPermutationStats: (heroId?: number, combSize?: number, filters?: unknown) => Promise<unknown[]>;
        getHeroCombStats: (combSize?: number, filters?: unknown) => Promise<unknown[]>;
        getKillDeathStats: (filters?: unknown) => Promise<unknown[]>;
        getHeroScoreboard: (sortBy: string, sortDirection?: string, filters?: unknown) => Promise<unknown[]>;
        getPlayerScoreboard: (sortBy: string, heroId?: number, sortDirection?: string, filters?: unknown) => Promise<unknown[]>;
        getPlayerStatsMetrics: (filters?: unknown) => Promise<unknown>;
        getBuildItemStats: (heroId?: number, filters?: unknown) => Promise<unknown[]>;

        // Match Replay
        getMatchSalts: (matchId: number) => Promise<unknown>;
        getMatchLiveUrl: (matchId: number) => Promise<unknown>;
        getRecentlyFetchedMatches: (playerIngestedOnly?: boolean) => Promise<unknown[]>;

        // Patches
        getPatchNotes: () => Promise<unknown>;
        getMajorPatchDates: () => Promise<unknown[]>;

        // SQL Access - REMOVED FOR SECURITY
        // executeSQLQuery, listSQLTables, getTableSchema removed

        // Builds
        searchBuilds: (params: unknown) => Promise<unknown[]>;

        // Settings
        getSetting: (key: string) => Promise<string | null>;
        setSetting: (key: string, value: string) => Promise<void>;
        getAllSettings: () => Promise<Record<string, string>>;

        // Data Sync
        syncPlayerData: (accountId: number) => Promise<unknown>;

        // Utility
        checkApiHealth: () => Promise<unknown>;
        getApiInfo: () => Promise<unknown>;
    };

    // Deadworks custom-server browser
    deadworksGetRelayUrl: () => Promise<string>;
    deadworksListServers: () => Promise<DeadworksServer[]>;
    deadworksServerContent: (serverId: string) => Promise<DeadworksContentItem[]>;
    deadworksRelayStats: () => Promise<DeadworksRelayStats | null>;
    deadworksPingServer: (addr: string) => Promise<number>;
    deadworksConnect: (serverId: string, addr: string, serverName: string) => Promise<DeadworksConnectResult>;
    onDeadworksDownloadProgress: (callback: (p: DeadworksConnectProgress) => void) => () => void;
}

export interface ProfileMod {
    /** Filename when the profile was saved. NOT stable across reorders or
     *  collision-renames; use `gameBananaId` + `gameBananaFileId` +
     *  `vpkIndex` as the primary identifier when present, and fall back to
     *  `fileName` only for pre-stable-id profiles or custom mods that lack
     *  GameBanana ids. */
    fileName: string;
    enabled: boolean;
    /** Position in the complete saved load order, across all addon folders. */
    priority: number;
    /** Stable identity pair. Populated from metadata at save time so apply
     *  can find the mod even if its fileName has changed since. */
    gameBananaId?: number;
    gameBananaFileId?: number;
    /** Zero-based VPK index within a multi-VPK GameBanana file, assigned by
     *  ascending VPK size at install time. Omitted for normal single-VPK files. */
    vpkIndex?: number;
    /** Canonical pre-imprint content hash of the mod's `_dir.vpk`. The primary
     *  stable identifier for local (non-GameBanana) mods, which have no id pair
     *  and whose fileName changes on every reorder. Optional: legacy profiles
     *  and pre-backfill installs lack it. */
    sha256?: string;
}

/** Profiles embed the same crosshair model the Crosshair tab edits. Saved
 *  profiles from older builds carry the legacy 10-field shape; normalize
 *  with normalizeCrosshairSettings before use. */
export type ProfileCrosshairSettings = CrosshairSettings;

/** The Locker effect picks a profile carries: ability colors and trippy skins.
 *  Both are stored as parameters and rebuilt from the base game, so they don't
 *  depend on any installed mod. Hero cards and ability sounds are not included. */
export interface ProfileLocker {
    colors: LockerColorSelection[];
    trippySkins: LockerTrippySkinSelection[];
}

export interface Profile {
    id: string;
    name: string;
    mods: ProfileMod[];
    crosshair?: ProfileCrosshairSettings;
    autoexecCommands?: string[];
    shuffle?: ProfileShuffle;
    /** Absent on profiles saved before profiles carried Locker effects, and on
     *  imported ones. Applying such a profile leaves the Locker as it is. */
    locker?: ProfileLocker;
    createdAt: string;
    updatedAt: string;
}

/** Result of applying a profile. `failures` holds per-mod enable/disable ops
 *  that could not complete (e.g. a VPK locked by the running game); the apply
 *  is otherwise best-effort and does not rethrow, so the renderer surfaces this
 *  count instead of silently launching with missing mods. */
export interface ApplyProfileResult {
    profile: Profile;
    failures: string[];
    /** Set when the profile's Locker effects could not be rebuilt. The mods,
     *  autoexec and crosshair are applied regardless. */
    lockerError?: string;
}

declare global {
    interface Window {
        electronAPI: ElectronAPI;
    }
}

export { };
