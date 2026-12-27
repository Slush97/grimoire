import { profileShuffleSchema, type ProfileShuffle } from '../lib/profileShuffle';
import { create } from 'zustand';
import type { BrowseSortOption } from '../lib/browseSections';
import type { Mod, AppSettings, AppearanceImageKey, DeleteModEntry, DeleteModsProgress, EditLocalModArgs, GlobalModType } from '../types/mod';
import type { ImportCustomModArgs, ImportCustomModResult, LocalVariantGroupTarget, SetAppearanceWallpaperResult } from '../types/electron';
import { getActiveDeadlockPath, getInstallationScope } from '../lib/appSettings';
import { useInstalledTagsStore } from './installedTagsStore';
import { setDateFormat } from '../lib/dateFormat';
import i18n, { applyLanguagePreference } from '../i18n';
import * as api from '../lib/api';
import { isGameRunningModLockError, isModLoadedInGame } from '../lib/modLocks';
import { showToast } from './toastStore';
import { buildHeroList, getLockerSkinKey, modLoadOrder, type HeroCategory } from '../lib/lockerUtils';
import { modPreferenceKey } from '../lib/disabledModPrefs';
import { pathDedupeKey } from '../lib/customModImport';
import { acknowledgeDownloadCompletions, getPendingDownloadCompletions } from '../lib/downloadActivity';
import { modRestoreKey, planSoloByKeys, planRestore } from '../lib/soloRestore';
import { reconcileMods } from '../lib/reconcileMods';
import { enqueueModMutation } from '../lib/modMutationQueue';
import { visibleInstalledMods } from '../lib/visibleMods';
import { installedModRequirements, modRequirementRefs, requiredModClosure } from '../lib/modRequirements';
import { requestRequirementToggle, useRequirementsStore, type RequirementToggleChoice, type RequirementToggleSession } from './requirementsStore';
import { useConflictsStore } from './conflictsStore';
import { useCursorPackStore } from './cursorPackStore';
import { useLockerOverviewStore } from './lockerOverviewStore';
import {
  SHUFFLE_ON_LAUNCH_KEY,
  planLaunchShuffle,
  prunePoolKeysForMod,
  readStoredShuffleIncluded,
  readStoredShuffleOnLaunch,
  readStoredShuffleVariants,
  shufflePoolKey,
  writeStoredShuffleIncluded,
  writeStoredShuffleVariants,
  type VariantChoice,
} from '../lib/lockerRandomizer';
import {
  createStableKeyMigrationPlan,
  migrateStoredStableKeyPreferences,
  type StableKeyMigrationPlan,
} from '../lib/stableKeyMigration';
import { migrateLockerImageSurface } from '../lib/lockerImageMigration';
import type { BrowseSections } from '../lib/browseSections';

// Cache entry with timestamp for TTL support
interface CacheEntry<T> {
  value: T;
  timestamp: number;
}

// TTL for download counts cache (1 hour in ms)
const DOWNLOAD_COUNTS_TTL = 60 * 60 * 1000;

// Monotonic generation guard for the mods list. loadMods claims a generation
// before its (async) scan and only writes if it's still current; mutations that
// replace the list (e.g. custom-mod import) bump it. This stops a slow silent
// reload — notably the focus refresh fired when the OS file picker closes — from
// resolving late and clobbering a just-completed mutation with a stale scan
// (the "added a custom mod but can't act on it until I refresh" bug).
let modsGeneration = 0;

/** Retire reads taken before a successful mod write, including writes published
 * by another store. A late scan must not restore old filename/slot identities. */
export function invalidateModsReads(): void {
  modsGeneration++;
}

// A download completion event and the renderer action that awaited that same
// download can both request a rescan in the same instant. Share the scan while
// it is current so one install does not publish the same library state twice.
// Mutations bump modsGeneration, which deliberately makes an older in-flight
// scan ineligible for reuse.
let modsLoadInFlight: { generation: number; promise: Promise<void> } | null = null;

// Serialize mod enable/disable toggles, reorders, and Global placement moves
// through the shared renderer mutation queue so consecutive actions observe
// each previous rename before resolving live mod ids.
const enqueueToggle = enqueueModMutation;

/** Review outside the mutation queue so dependency checkboxes can still write. */
async function reviewModToggle(mod: Mod, enabled: boolean, readMods: () => Mod[], session?: RequirementToggleSession): Promise<{
  choice: RequirementToggleChoice; changes: { key: string; enabled: boolean }[];
}> {
  const key = modRestoreKey(mod);
  const cancelled = { choice: 'cancel' as const, changes: [] };
  if (typeof window !== 'undefined' && typeof window.electronAPI?.getModRequirements === 'function') {
    await useRequirementsStore.getState().load(readMods().flatMap(modRequirementRefs));
  }
  const reviewMods = readMods();
  const current = reviewMods.find(mod => modRestoreKey(mod) === key);
  if (!current) return cancelled;
  const direction = enabled ? 'dependencies' : 'dependents';
  const relatedKeys = requiredModClosure(current.id, reviewMods, useRequirementsStore.getState().snapshots, direction)
    .map(id => reviewMods.find(mod => mod.id === id)!).map(modRestoreKey);
  const choice = await requestRequirementToggle(current, enabled, reviewMods, useAppStore.getState().settings?.promptOptionalRequirements ?? false, session);
  if (choice === 'cancel') return cancelled;
  const mods = readMods();
  const target = mods.find(mod => modRestoreKey(mod) === key);
  if (!target) return cancelled;
  const keys = new Set([key]);
  if (choice === 'all') {
    for (const related of relatedKeys) keys.add(related);
    for (const id of requiredModClosure(target.id, mods, useRequirementsStore.getState().snapshots, direction)) {
      const related = mods.find(mod => mod.id === id);
      if (related) keys.add(modRestoreKey(related));
    }
  }
  const changes = new Map([...keys].map(key => [key, enabled]));
  if (choice === 'all' && enabled) {
    for (const owner of mods.filter(mod => keys.has(modRestoreKey(mod)))) {
      for (const { item, matches } of installedModRequirements(owner, mods, useRequirementsStore.getState().snapshots)) {
        if (item.importance !== 'required' || item.state !== 'off') continue;
        for (const match of matches) {
          const incompatible = mods.find(mod => mod.id === match.modId);
          if (incompatible && !keys.has(modRestoreKey(incompatible))) changes.set(modRestoreKey(incompatible), false);
        }
      }
    }
  }
  return { choice, changes: [...changes].map(([key, enabled]) => ({ key, enabled })) };
}

function formerStandalonePreferenceKey(mod: Mod): string[] {
  return mod.localGroupId ? [modPreferenceKey({ ...mod, localGroupId: undefined })] : [];
}

function formerStandaloneLockerKey(mod: Mod): string[] {
  return mod.localGroupId ? [getLockerSkinKey({ ...mod, localGroupId: undefined })] : [];
}

function stablePreferencePlans(before: readonly Mod[], after: readonly Mod[]) {
  const preferencePlan = createStableKeyMigrationPlan({
    before,
    after,
    keyOf: modPreferenceKey,
    legacyKeysOf: formerStandalonePreferenceKey,
  });
  const shufflePlan = createStableKeyMigrationPlan({
    before,
    after,
    keyOf: shufflePoolKey,
    legacyKeysOf: (mod) =>
      mod.localGroupId
        ? [shufflePoolKey({ ...mod, localGroupId: undefined })]
        : [],
  });
  return { preferencePlan, shufflePlan };
}

function lockerImagePlan(before: readonly Mod[], after: readonly Mod[]) {
  return createStableKeyMigrationPlan({
    before,
    after,
    keyOf: getLockerSkinKey,
    legacyKeysOf: formerStandaloneLockerKey,
  });
}

function hasKeyMoves(plan: StableKeyMigrationPlan): boolean {
  return [...plan.destinationsBySource].some(([source, destinations]) =>
    destinations.some((destination) => destination !== source)
  );
}

async function migrateLockerImagePreferences(
  plan: StableKeyMigrationPlan,
  options: { preserveSource?: (source: string) => boolean } = {}
): Promise<void> {
  if (!hasKeyMoves(plan)) return;
  await migrateLockerImageSurface(
    'card',
    plan,
    {
      loadImages: api.getLockerModImages,
      loadFlags: api.getLockerModImageFlags,
      loadEdit: api.getLockerModImageEdit,
      storeImage: api.setLockerModImage,
      storeFlag: api.setLockerModImageHideName,
      storeEdit: api.setLockerModImageEdit,
      removeImage: api.removeLockerModImage,
    },
    options
  );
  await migrateLockerImageSurface(
    'thumbnail',
    plan,
    {
      loadImages: api.getLockerModThumbnails,
      loadFlags: api.getLockerModThumbnailFlags,
      loadEdit: api.getLockerModImageEdit,
      storeImage: api.setLockerModThumbnail,
      storeFlag: api.setLockerModThumbnailHideName,
      storeEdit: api.setLockerModImageEdit,
      removeImage: api.removeLockerModThumbnail,
    },
    options
  );
  await migrateLockerImageSurface(
    'background',
    plan,
    {
      loadImages: api.getLockerModBackgrounds,
      loadFlags: api.getLockerModBackgroundFlags,
      loadEdit: api.getLockerModImageEdit,
      storeImage: api.setLockerModBackground,
      storeFlag: api.setLockerModBackgroundHideName,
      storeEdit: api.setLockerModImageEdit,
      removeImage: api.removeLockerModBackground,
    },
    options
  );
}

// Browse-page UI state. Kept in the store (not local component state) so it
// survives navigation away from /browse and back — user complaint: search
// query, view mode, and filters all reset when switching pages.
export type { BrowseSortOption } from '../lib/browseSections';

export type BrowseTimeRange = 'all' | 'today' | 'week' | 'month' | 'custom';
export interface BrowseUiState {
  search: string;
  sort: BrowseSortOption;
  section: string;
  selectedSections: BrowseSections;
  // Recency window. Routes browsing through the local catalog mirror (see
  // useLocalSearch in Browse.tsx). addedFrom/addedTo are 'YYYY-MM-DD' inputs
  // used only when addedWithin === 'custom'.
  addedWithin: BrowseTimeRange;
  addedFrom: string;
  addedTo: string;
  // Only narrows Browse; Show, Blur and Hide remain app-wide preferences.
  onlyNsfw: boolean;
  // 'none' is a Sound-only pseudo-hero: "show me sound mods whose title
  // doesn't resolve to any known hero" (item sounds, UI, music, etc.).
  // For Mod section it collapses to 'all' since every Skin lives under a hero.
  heroCategoryId: number | 'all' | 'none';
  // Matching preference, independent of active filters and Clear all.
  extendedHeroMatching: boolean;
  categoryId: number | 'all';
  // Category ids belong to their section. Remember them for this session only.
  categoryIdsBySection: Partial<Record<string, number | 'all'>>;
  soundNoHero: boolean;
  // Artist mode: when set, the grid lists only this submitter's mods
  // (GameBanana Generic_Submitter filter) and Browse shows an artist banner.
  // Session-only; carries display fields so the banner needs no extra fetch.
  submitter?: BrowseArtistRef;
  /** Narrow exception for a trusted navigation that deliberately opens an
   *  artist even when they are hidden. It must equal `submitter.id`; ordinary
   *  artist navigation clears it automatically in `setBrowseUi`. */
  hiddenCreatorOverrideId?: number;
}

export interface BrowseArtistRef {
  id: number;
  name: string;
  avatarUrl?: string;
  profileUrl?: string;
  kofiUrl?: string;
}

// layout + sort behave like preferences. Cache them in localStorage so they
// survive app restarts. The rest of BrowseUiState is session-only: search
// queries and filters shouldn't follow across launches.
const SORT_KEY = 'browseSort';
const SOUND_VOLUME_KEY = 'grimoire:sound-preview-volume';
const SORT_OPTIONS: BrowseSortOption[] = ['default', 'popular', 'recent', 'updated', 'views', 'name'];

function readPersistedSort(): BrowseSortOption {
  try {
    const stored = localStorage.getItem(SORT_KEY);
    if (stored && (SORT_OPTIONS as string[]).includes(stored)) {
      return stored as BrowseSortOption;
    }
  } catch {
    // ignore
  }
  return 'default';
}

function readPersistedSoundVolume(): number {
  try {
    const raw = localStorage.getItem(SOUND_VOLUME_KEY);
    if (raw !== null) {
      const n = Number(raw);
      if (Number.isFinite(n)) return Math.min(1, Math.max(0, n));
    }
  } catch {
    // localStorage may be unavailable.
  }
  return 0.7;
}

const DEFAULT_BROWSE_UI: BrowseUiState = {
  search: '',
  sort: readPersistedSort(),
  section: 'Mod',
  selectedSections: ['Mod'],
  addedWithin: 'all',
  addedFrom: '',
  addedTo: '',
  onlyNsfw: false,
  heroCategoryId: 'all',
  extendedHeroMatching: false,
  categoryId: 'all',
  categoryIdsBySection: {},
  soundNoHero: false,
};

// Cached page state: lets the Browse tab resume exactly where the user left
// it (same loaded mods, same page count, same scroll position) when they
// navigate away and back. In-memory only — we don't persist this across app
// restarts because a stale list of mods could be misleading on next launch.
//
// Import shape from gamebanana types is awkward to wire here, so the cache
// stores opaque `unknown` and Browse.tsx asserts the type at the boundary.
export interface BrowseSessionCache {
  mods: unknown[];
  page: number;
  hasMore: boolean;
  totalCount: number;
  scrollTop: number;
  /** Time of the last successful query, not the time the tab was closed. */
  fetchedAt?: number;
  source?: 'local' | 'remote';
  /** Stamp of the filter state these mods belong to. If any filter changes
   *  while Browse is unmounted (impossible today, but defensive), we'll
   *  refetch instead of restoring stale results. */
  stamp: string;
}

interface AppState {
  // Settings
  settings: AppSettings | null;
  settingsLoading: boolean;
  settingsError: string | null;

  // Mods
  mods: Mod[];
  loadedGameModIds: ReadonlySet<string>;
  modsLoaded: boolean;
  modsLoading: boolean;
  modsError: string | null;
  // Non-fatal, transient message (e.g. hitting the 99-enabled cap). Shown as a
  // toast rather than replacing the page the way modsError does.
  modsNotice: string | null;

  // "Start with only this mod" solo test: identity keys of the mods that were
  // enabled before the last soloMod swap, so the Installed page can offer a
  // one-click restore. Kept as stable keys (not ids) because disabling renames
  // a VPK and churns its id. Null when no solo swap is outstanding.
  soloRestore: { keys: string[]; label: string } | null;

  // Download counts cache (mod id -> { downloadCount, timestamp })
  downloadCountsCache: Map<number, CacheEntry<number>>;

  // Global sound preview volume (0-1)
  soundVolume: number;
  previewAudioPlaying: boolean;

  // Skin shuffle: the user opts skins into a per-hero pool, then on each launch
  // (via Grimoire) one chosen skin per hero is equipped at random. Master switch
  // + the opted-in skin keys (shuffleSkinKey) + per-skin variant choices, all
  // mirrored to localStorage so the Locker and launch path share one source of truth. See
  // src/lib/lockerRandomizer.ts.
  shuffleOnLaunch: boolean;
  shuffleIncluded: Set<string>;
  shuffleVariants: Map<string, VariantChoice>;

  // Browse-page UI state (preserved across page nav)
  browseUi: BrowseUiState;

  // Cached fetched mods + scroll position so the Browse tab resumes where
  // the user left it instead of refetching + scrolling to top.
  browseSession: BrowseSessionCache | null;

  // Installed-page scroll position. Kept in memory so returning from another
  // tab can restore the page without persisting UI session state to disk.
  installedScrollTop: number;

  // Whether the batch local-import dialog is open. Lives here, and the dialog
  // is mounted by Layout, because Installed early-returns an empty state when
  // it has no mods: hosting the dialog there would unmount it (losing the rows
  // a partly-failed batch still needs to retry) the instant a first-ever import
  // made the list non-empty.
  batchImportOpen: boolean;

  // Paths handed to the batch dialog by an app-wide file drop, waiting to be
  // turned into editable rows. Short-lived: the dialog stages them and then
  // acknowledges them through consumeBatchImportPaths. Row state itself stays
  // inside the dialog.
  batchImportPendingPaths: string[];

  // Whether the batch dialog is mid-submission. The app-wide drop controller
  // rejects drops while set rather than queueing files that reconciliation
  // would discard when the batch finishes.
  batchImportBusy: boolean;

  // Set by the add-variants instance of ImportCustomModsModal for its mounted
  // lifetime. While set, the app-wide drop controller yields supported mod
  // drops to that modal's own drop zone instead of opening the batch dialog.
  suppressGlobalModDrop: boolean;

  // Display name of the hero currently open in the Locker (e.g. "Abrams"), or
  // null. Published by the Locker page and read by DiscordPresence so Rich
  // Presence can show the viewed hero. Renderer-only, never persisted.
  lockerHeroName: string | null;

  // Issue #208: per-mod (per-skin) Locker view images (display override).
  // Map is { skinKey -> data URL }, loaded lazily when the Locker opens. Keyed
  // by getLockerSkinKey(mod). A skin without an entry falls back to its
  // GameBanana thumbnail; a hero card falls back to the hero render.
  lockerModImages: Record<string, string>;

  // Per-skin "hide the hero name label" flags for the Locker image override.
  // Map is { skinKey -> true } (sparse: only hidden skins are present), loaded
  // alongside lockerModImages. Used when the art already shows the hero's name.
  lockerHideHeroName: Record<string, boolean>;

  // Issue #208: per-skin hero-detail backdrop images (framed to 16:9). Map is
  // { skinKey -> data URL }. Independent of the card image; a skin without an
  // entry falls back to the hero render in the focus view.
  lockerModBackgrounds: Record<string, string>;

  // Per-skin "hide the hero name logo" flags for the focus-view backdrop, the
  // backdrop counterpart of lockerHideHeroName. Sparse { skinKey -> true }.
  lockerBgHideHeroName: Record<string, boolean>;

  // Per-skin grid thumbnail images (framed 3:4) for the main Locker hero-grid
  // card. Map is { skinKey -> data URL }. Independent of the card image; the
  // grid card falls back to the card image, then the hero render.
  lockerModThumbnails: Record<string, string>;

  // Per-skin "hide the hero name label" flags for the grid thumbnail, the
  // thumbnail counterpart of lockerHideHeroName. Sparse { skinKey -> true }.
  lockerThumbHideHeroName: Record<string, boolean>;

  // Custom launcher/sidebar images and the app-wide wallpaper. Map is
  // { image key -> data URL } of user uploads, loaded on app start. Sidebar
  // surface choices still live in settings.appearanceBackgrounds.
  appearanceImages: Partial<Record<AppearanceImageKey, string>>;

  // Actions
  loadSettings: (opts?: { force?: boolean }) => Promise<void>;
  saveSettings: (settings: AppSettings) => Promise<void>;
  setActiveProfileId: (profileId: string | null) => void;
  detectDeadlock: () => Promise<string | null>;
  /** Reload the installed-mods list from the main process.
   *  Pass `{ silent: true }` to refresh without toggling `modsLoading`,
   *  so background refreshes (e.g. on window focus) don't replace the
   *  page with the loading skeleton. Refreshes are silent by default once a
   *  library has loaded; pass `{ silent: false }` only for an explicit blocking
   *  reload. Pass `{ force: true }` after a filesystem mutation so an older
   *  in-flight scan cannot be reused. Use `{ afterCurrent: true }` for queued
   *  writes to wait for the current scan and share one fresh follow-up. */
  loadMods: (opts?: { silent?: boolean; force?: boolean; afterCurrent?: boolean }) => Promise<void>;
  setLoadedGameModIds: (ids: readonly string[]) => void;
  /** Returns false when the toggle was blocked (e.g. the 99-enabled cap), so
   *  batch callers can stop early. */
  toggleMod: (modId: string, session?: RequirementToggleSession) => Promise<boolean>;
  /** Apply explicit states after a requirements review, resolving renamed files
   *  from their stable keys once earlier mutations have completed. */
  setModEnabledStates: (changes: readonly { key: string; enabled: boolean }[]) => Promise<boolean>;
  swapMods: (replacementKey: string, outgoingKeys: readonly string[], session?: RequirementToggleSession) => Promise<'swapped' | 'blocked' | 'cancelled' | 'failed'>;
  clearModsNotice: () => void;
  deleteMod: (mod: DeleteModEntry) => Promise<void>;
  /** Deletes the ids as one locked main-process batch, with a progress tick
   *  per removed mod. Never throws. */
  deleteMods: (mods: readonly DeleteModEntry[], onProgress?: (progress: DeleteModsProgress) => void) => Promise<void>;
  setModPriority: (modId: string, priority: number) => Promise<void>;
  swapModPriority: (modIdA: string, modIdB: string) => Promise<void>;
  reorderMods: (orderedIds: string[], options?: { throwOnError?: boolean }) => Promise<void>;
  reorderPriorityMods: (orderedIds: string[], options?: { throwOnError?: boolean }) => Promise<void>;
  captureProfileShuffle: () => ProfileShuffle | undefined;
  restoreProfileShuffle: (shuffle: unknown) => void;
  setShuffleOnLaunch: (enabled: boolean) => void;
  toggleShuffleIncluded: (skinKey: string) => void;
  /** Add or remove many shuffle keys at once (bulk category action). */
  setShuffleIncluded: (skinKeys: readonly string[], included: boolean) => void;
  /** Store an explicit per-skin variant policy, or clear it back to the unset
   *  default (keep the currently loaded files) with null. */
  setShuffleVariant: (skinKey: string, choice: VariantChoice | null) => void;
  runLaunchShuffle: () => Promise<{ failures: number }>;
  /** Disable every other mod and enable only `enableKeys` (one card's file(s)),
   *  snapshotting the prior enabled set for one-click restore. `applied` is
   *  false when the target no longer resolves or the whole batch was rejected
   *  (e.g. game running), so the caller knows whether it's safe to launch.
   *  reason 'safety' means the swap applied but a target stayed off at the
   *  safety gate, so launching would not test it. */
  soloMod: (enableKeys: string[], label: string) => Promise<{ applied: boolean; failures: number; reason?: 'missing' | 'blocked' | 'gameRunning' | 'safety' }>;
  /** Re-apply the enabled set captured by the last soloMod call. */
  restoreSoloMods: () => Promise<{ failures: number }>;
  /** Drop the solo-restore snapshot without touching enablement. */
  clearSoloRestore: () => void;
  editLocalMod: (modId: string, args: EditLocalModArgs) => Promise<void>;
  setLocalModGallery: (modId: string, images: string[]) => Promise<void>;
  setModsNsfw: (modIds: string[], nsfw: boolean) => Promise<void>;
  /** Group local mods as variants of one mod, or take them back out. Resolves
   *  with the group they now share (null after a clear). */
  setLocalVariantGroup: (
    modIds: string[],
    target: LocalVariantGroupTarget
  ) => Promise<string | null>;
  setModLockerHero: (modId: string, heroName: string | null) => Promise<void>;
  setModGlobalType: (modId: string, globalType: GlobalModType | null) => Promise<void>;
  setModTags: (modId: string, tags: Mod['tagOverrides'] | null) => Promise<void>;
  setModPriorityFolder: (modId: string, priority: boolean) => Promise<void>;
  /** Atomically move a group of mods into or out of the citadel/grimoire priority root. */
  setModsPriorityFolder: (modIds: string[], priority: boolean) => Promise<void>;
  setVariantLabel: (modId: string, label: string) => Promise<void>;
  /** Batch local import. Resolves with one result per source, in request order. */
  importCustomMods: (items: ImportCustomModArgs[]) => Promise<ImportCustomModResult[]>;

  // Download counts cache actions
  getDownloadCount: (modId: number) => number | undefined;
  setDownloadCount: (modId: number, count: number) => void;
  isDownloadCountStale: (modId: number) => boolean;

  // Sound volume
  setSoundVolume: (volume: number) => void;
  setPreviewAudioPlaying: (playing: boolean) => void;

  // Browse UI state
  setBrowseUi: (partial: Partial<BrowseUiState>) => void;
  resetBrowseUi: () => void;

  // Browse session cache (loaded mods + scroll position)
  setBrowseSession: (cache: BrowseSessionCache | null) => void;
  setInstalledScrollTop: (scrollTop: number) => void;
  /** Open the batch dialog, appending any dropped paths not already queued. */
  openBatchImport: (paths?: string[]) => void;
  /** Acknowledge paths the dialog has staged as rows. */
  consumeBatchImportPaths: (paths: string[]) => void;
  setBatchImportBusy: (busy: boolean) => void;
  closeBatchImport: () => void;
  setSuppressGlobalModDrop: (suppress: boolean) => void;
  setLockerHeroName: (name: string | null) => void;
  loadLockerModImages: (opts?: { force?: boolean }) => Promise<void>;
  /** `source` is a `data:` URL (custom upload) or an `http(s)` gallery URL. */
  setLockerModImage: (skinKey: string, source: string) => Promise<void>;
  removeLockerModImage: (skinKey: string) => Promise<void>;
  /** Hide (or show) the hero name label for this skin's Locker card. */
  setLockerModImageHideName: (skinKey: string, hide: boolean) => Promise<void>;
  setLockerModBackground: (skinKey: string, source: string) => Promise<void>;
  removeLockerModBackground: (skinKey: string) => Promise<void>;
  /** Hide (or show) the hero name logo over this skin's focus-view backdrop. */
  setLockerModBackgroundHideName: (skinKey: string, hide: boolean) => Promise<void>;
  setLockerModThumbnail: (skinKey: string, source: string) => Promise<void>;
  removeLockerModThumbnail: (skinKey: string) => Promise<void>;
  /** Hide (or show) the hero name label over this skin's grid thumbnail. */
  setLockerModThumbnailHideName: (skinKey: string, hide: boolean) => Promise<void>;

  /** Load all custom launcher / sidebar background images from the main process. */
  loadAppearanceImages: () => Promise<void>;
  /** Store a custom image (baked data URL) for a surface and refresh the map. */
  setAppearanceImage: (surface: AppearanceImageKey, source: string) => Promise<void>;
  /** Copy a local image/GIF/video file into wallpaper storage and update the URL. */
  setAppearanceWallpaperFromFile: (filePath: string) => Promise<SetAppearanceWallpaperResult>;
  /** Drop the custom image for a surface (e.g. switching away from `custom`). */
  removeAppearanceImage: (surface: AppearanceImageKey) => Promise<void>;
}

// The main process throws this exact phrase from every "out of enabled slots"
// path (enable, reorder/compact, local import, merge). We surface it as a
// transient toast instead of the full-page modsError screen. Match on the
// cap-agnostic tail so a future MAX_ADDON_FOLDERS bump doesn't break detection.
const enableCapNotice = (): string => i18n.t('installed.status.enableCap');
const isEnableCapError = (err: unknown): boolean => /mods enabled at once/.test(String(err));
let settingsLoadInFlight: Promise<void> | null = null;
let lockerModImagesLoaded = false;
let lockerModImagesInFlight: Promise<void> | null = null;

function settingsShallowEqual(a: AppSettings | null, b: AppSettings): boolean {
  if (!a) return false;
  const keysA = Object.keys(a) as (keyof AppSettings)[];
  const keysB = Object.keys(b) as (keyof AppSettings)[];
  if (keysA.length !== keysB.length) return false;
  for (const key of keysB) {
    const va = a[key];
    const vb = b[key];
    if (va === vb) continue;
    if (typeof va === 'object' && typeof vb === 'object' && va !== null && vb !== null) {
      if (JSON.stringify(va) !== JSON.stringify(vb)) return false;
    } else {
      return false;
    }
  }
  return true;
}

export const useAppStore = create<AppState>((set, get) => ({
  // Initial state
  settings: null,
  settingsLoading: false,
  settingsError: null,
  mods: [],
  loadedGameModIds: new Set(),
  modsLoaded: false,
  modsLoading: false,
  modsError: null,
  modsNotice: null,
  soloRestore: null,
  downloadCountsCache: new Map(),
  soundVolume: readPersistedSoundVolume(),
  previewAudioPlaying: false,
  shuffleOnLaunch: readStoredShuffleOnLaunch(),
  shuffleIncluded: readStoredShuffleIncluded(),
  shuffleVariants: readStoredShuffleVariants(),
  browseUi: { ...DEFAULT_BROWSE_UI },
  browseSession: null,
  installedScrollTop: 0,
  batchImportOpen: false,
  batchImportPendingPaths: [],
  batchImportBusy: false,
  suppressGlobalModDrop: false,
  lockerHeroName: null,
  lockerModImages: {},
  lockerHideHeroName: {},
  lockerModBackgrounds: {},
  lockerBgHideHeroName: {},
  lockerModThumbnails: {},
  lockerThumbHideHeroName: {},
  appearanceImages: {},

  setLoadedGameModIds: (ids) => {
    const next = new Set(ids);
    const previous = get().loadedGameModIds;
    if (next.size !== previous.size || [...next].some((id) => !previous.has(id))) {
      set({ loadedGameModIds: next });
    }
  },

  // Load settings from backend
  loadSettings: async (opts) => {
    const force = opts?.force ?? false;
    const current = get().settings;
    if (!force && current !== null) return;
    if (!force && settingsLoadInFlight) return settingsLoadInFlight;

    if (current === null) {
      set({ settingsLoading: true, settingsError: null });
    }
    const promise = (async () => {
      try {
        const settings = await api.getSettings();
        setDateFormat(settings.dateFormat);
        applyLanguagePreference(settings.language);
        const latest = get().settings;
        if (!settingsShallowEqual(latest, settings) || get().settingsLoading || get().settingsError !== null) {
          if (
            latest &&
            (latest.ignoreConflictsByDefault !== settings.ignoreConflictsByDefault ||
              getActiveDeadlockPath(latest) !== getActiveDeadlockPath(settings))
          ) {
            useConflictsStore.getState().invalidate();
          }
          set({ settings, settingsLoading: false, settingsError: null });
        }
      } catch (err) {
        // settingsError is kept for any surface that wants to render it inline,
        // but toast it too: nothing rendered this field, so a failed load used to
        // leave the app looking unconfigured with no explanation.
        set({ settingsError: String(err), settingsLoading: false });
        showToast(i18n.t('settings.errors.loadFailed', { error: String(err) }), {
          tone: 'error',
          duration: 8000,
        });
      }
    })();
    settingsLoadInFlight = promise;
    void promise.finally(() => {
      if (settingsLoadInFlight === promise) settingsLoadInFlight = null;
    });
    return promise;
  },

  // Save settings to backend
  saveSettings: async (settings: AppSettings) => {
    const previous = get().settings;
    // Send this action's changes so a delayed path switch cannot undo other saves.
    const patch = Object.fromEntries(Object.entries(settings).filter(([key, value]) =>
      !previous || value !== previous[key as keyof AppSettings],
    )) as Partial<AppSettings>;
    set({ settingsLoading: true, settingsError: null });
    try {
      const saved = await api.setSettings(patch);
      setDateFormat(saved.dateFormat);
      applyLanguagePreference(saved.language);
      set({ settings: saved, settingsLoading: false });
      const pathChanged = getActiveDeadlockPath(saved) !== getActiveDeadlockPath(previous);
      const conflictSettingsChanged = saved.ignoreConflictsByDefault !== previous?.ignoreConflictsByDefault;
      if (pathChanged) {
        lockerModImagesLoaded = false;
        useCursorPackStore.getState().invalidate();
        useLockerOverviewStore.getState().invalidate();
      }
      if (pathChanged || conflictSettingsChanged) {
        useConflictsStore.getState().invalidate();
      }
      if (getActiveDeadlockPath(saved)) {
        get().loadMods({ force: true });
      }
    } catch (err) {
      // A failed write deliberately leaves `settings` untouched, so the control
      // snaps back to its old value. Without this toast that read as "the
      // toggle doesn't work" for every one of Settings' save call sites.
      set({ settingsError: String(err), settingsLoading: false });
      showToast(i18n.t('settings.errors.saveFailed', { error: String(err) }), {
        tone: 'error',
        duration: 8000,
      });
    }
  },

  setActiveProfileId: (profileId: string | null) => {
    set((state) => {
      if (!state.settings || state.settings.activeProfileId === profileId) return state;
      return { settings: { ...state.settings, activeProfileId: profileId } };
    });
  },

  // Issue #208: per-mod (per-skin) Locker view image overrides (display only).
  loadLockerModImages: async (opts) => {
    const force = opts?.force ?? false;
    if (!force && lockerModImagesLoaded && get().modsLoaded) return;
    if (!force && lockerModImagesInFlight) return lockerModImagesInFlight;
    const promise = (async () => {
      try {
        // Locker mounts its image and mod loaders in sibling effects. On a direct
        // startup the image request used to win that race, build an empty legacy
        // migration plan, and publish old keys for the whole session. Await the
        // shared initial scan so migration and the maps below use canonical mods.
        if (!get().modsLoaded) await get().loadMods();
        // Canonicalize the old GameBanana-first key used by builds predating
        // explicit local-group precedence. This also handles users who upgrade
        // without performing another grouping mutation first. With no real
        // before-topology, a legacy `gamebanana:<id>` source may belong to a
        // currently uninstalled mod, so those keys are copied but never deleted
        // here. `mod:<id>` keys name this mod's own slot and stay removable.
        await migrateLockerImagePreferences(lockerImagePlan([], get().mods), {
          preserveSource: (source) => source.startsWith('gamebanana:'),
        });
        const [images, flags, backgrounds, bgFlags, thumbnails, thumbFlags] = await Promise.all([
          api.getLockerModImages(),
          api.getLockerModImageFlags(),
          api.getLockerModBackgrounds(),
          api.getLockerModBackgroundFlags(),
          api.getLockerModThumbnails(),
          api.getLockerModThumbnailFlags(),
        ]);
        lockerModImagesLoaded = true;
        set({
          lockerModImages: images,
          lockerHideHeroName: flags,
          lockerModBackgrounds: backgrounds,
          lockerBgHideHeroName: bgFlags,
          lockerModThumbnails: thumbnails,
          lockerThumbHideHeroName: thumbFlags,
        });
      } catch {
        // Non-fatal: skins just fall back to their GameBanana thumbnail.
      }
    })();
    lockerModImagesInFlight = promise;
    void promise.finally(() => {
      if (lockerModImagesInFlight === promise) lockerModImagesInFlight = null;
    });
    return promise;
  },
  setLockerModImage: async (skinKey: string, source: string) => {
    const dataUrl = await api.setLockerModImage(skinKey, source);
    set((state) => ({
      lockerModImages: { ...state.lockerModImages, [skinKey]: dataUrl },
    }));
  },
  removeLockerModImage: async (skinKey: string) => {
    await api.removeLockerModImage(skinKey);
    set((state) => {
      const next = { ...state.lockerModImages };
      delete next[skinKey];
      // The flag is metadata about the image; removing one clears the other.
      const nextFlags = { ...state.lockerHideHeroName };
      delete nextFlags[skinKey];
      return { lockerModImages: next, lockerHideHeroName: nextFlags };
    });
  },
  setLockerModImageHideName: async (skinKey: string, hide: boolean) => {
    await api.setLockerModImageHideName(skinKey, hide);
    set((state) => {
      const nextFlags = { ...state.lockerHideHeroName };
      if (hide) nextFlags[skinKey] = true;
      else delete nextFlags[skinKey];
      return { lockerHideHeroName: nextFlags };
    });
  },
  setLockerModBackground: async (skinKey: string, source: string) => {
    const dataUrl = await api.setLockerModBackground(skinKey, source);
    set((state) => ({
      lockerModBackgrounds: { ...state.lockerModBackgrounds, [skinKey]: dataUrl },
    }));
  },
  removeLockerModBackground: async (skinKey: string) => {
    await api.removeLockerModBackground(skinKey);
    set((state) => {
      const next = { ...state.lockerModBackgrounds };
      delete next[skinKey];
      // The flag is metadata about the backdrop; removing one clears the other.
      const nextFlags = { ...state.lockerBgHideHeroName };
      delete nextFlags[skinKey];
      return { lockerModBackgrounds: next, lockerBgHideHeroName: nextFlags };
    });
  },
  setLockerModBackgroundHideName: async (skinKey: string, hide: boolean) => {
    await api.setLockerModBackgroundHideName(skinKey, hide);
    set((state) => {
      const nextFlags = { ...state.lockerBgHideHeroName };
      if (hide) nextFlags[skinKey] = true;
      else delete nextFlags[skinKey];
      return { lockerBgHideHeroName: nextFlags };
    });
  },
  setLockerModThumbnail: async (skinKey: string, source: string) => {
    const dataUrl = await api.setLockerModThumbnail(skinKey, source);
    set((state) => ({
      lockerModThumbnails: { ...state.lockerModThumbnails, [skinKey]: dataUrl },
    }));
  },
  removeLockerModThumbnail: async (skinKey: string) => {
    await api.removeLockerModThumbnail(skinKey);
    set((state) => {
      const next = { ...state.lockerModThumbnails };
      delete next[skinKey];
      // The flag is metadata about the thumbnail; removing one clears the other.
      const nextFlags = { ...state.lockerThumbHideHeroName };
      delete nextFlags[skinKey];
      return { lockerModThumbnails: next, lockerThumbHideHeroName: nextFlags };
    });
  },
  setLockerModThumbnailHideName: async (skinKey: string, hide: boolean) => {
    await api.setLockerModThumbnailHideName(skinKey, hide);
    set((state) => {
      const nextFlags = { ...state.lockerThumbHideHeroName };
      if (hide) nextFlags[skinKey] = true;
      else delete nextFlags[skinKey];
      return { lockerThumbHideHeroName: nextFlags };
    });
  },

  // Custom launcher/sidebar images and the app-wide wallpaper.
  loadAppearanceImages: async () => {
    try {
      const images = await api.getAppearanceImages();
      set({ appearanceImages: images });
    } catch {
      // Non-fatal: surfaces just fall back to their built-in art / hero render.
    }
  },
  setAppearanceImage: async (surface: AppearanceImageKey, source: string) => {
    const dataUrl = await api.setAppearanceImage(surface, source);
    set((state) => ({
      appearanceImages: { ...state.appearanceImages, [surface]: dataUrl },
    }));
  },
  setAppearanceWallpaperFromFile: async (filePath: string) => {
    const result = await api.setAppearanceWallpaperFromFile(filePath);
    if (result.ok) {
      set((state) => ({
        appearanceImages: { ...state.appearanceImages, wallpaper: result.url },
      }));
    }
    return result;
  },
  removeAppearanceImage: async (surface: AppearanceImageKey) => {
    await api.removeAppearanceImage(surface);
    set((state) => {
      const next = { ...state.appearanceImages };
      delete next[surface];
      return { appearanceImages: next };
    });
  },

  // Auto-detect Deadlock installation
  detectDeadlock: async () => {
    try {
      return await api.detectDeadlock();
    } catch {
      return null;
    }
  },

  // Load mods from backend.
  // Silent refreshes (window focus, etc.) skip the loading flag so the UI
  // doesn't flash the skeleton over already-rendered content. A forced refresh
  // supersedes an older scan when a mutation or path change makes reuse unsafe.
  loadMods: (opts) => {
    const existing = modsLoadInFlight;
    // Update completions need a scan that starts after their write. Wait for
    // older reads, then let concurrent completion requests share one new scan.
    if (opts?.afterCurrent && existing && existing.generation === modsGeneration) {
      return existing.promise.then(() => get().loadMods({ silent: opts.silent }));
    }
    if (!opts?.force && existing && existing.generation === modsGeneration) {
      return existing.promise;
    }

    const silent = opts?.silent ?? get().modsLoaded;
    const gen = ++modsGeneration;
    const completedDownloads = getPendingDownloadCompletions();
    if (!silent) set({ modsLoading: true, modsError: null });
    const promise = (async () => {
      try {
        const scanned = await api.getMods();
        if (gen === modsGeneration) {
          const state = get();
          const mods = reconcileMods(state.mods, scanned);
          const plans = stablePreferencePlans([], scanned);
          const migrated = migrateStoredStableKeyPreferences(
            plans.preferencePlan,
            plans.shufflePlan
          );
          if (silent) {
            // Zustand notifies whole-store subscribers on every set(), even if
            // every field value is unchanged. Avoid that no-op publication:
            // it used to redraw the Installed grid after every duplicate
            // completion/focus refresh.
            if (
              mods !== state.mods ||
              !state.modsLoaded ||
              state.modsError !== null ||
              migrated.changed
            ) {
              set({
                mods,
                modsLoaded: true,
                modsError: null,
                shuffleIncluded: migrated.shuffleIncluded,
                shuffleVariants: migrated.shuffleVariants,
              });
            }
          } else {
            set({
              mods,
              modsLoaded: true,
              modsLoading: false,
              shuffleIncluded: migrated.shuffleIncluded,
              shuffleVariants: migrated.shuffleVariants,
            });
          }
          acknowledgeDownloadCompletions(completedDownloads);
        } else if (!silent) {
          // Superseded by a newer load/mutation: drop the stale list, but still
          // clear our own spinner so the page doesn't hang on it.
          set({ modsLoading: false });
        }
      } catch (err) {
        if (gen === modsGeneration) {
          set(silent ? { modsError: String(err) } : { modsError: String(err), modsLoading: false });
        } else if (!silent) {
          set({ modsLoading: false });
        }
      }
    })();

    modsLoadInFlight = { generation: gen, promise };
    void promise.finally(() => {
      if (modsLoadInFlight?.promise === promise) modsLoadInFlight = null;
    });
    return promise;
  },

  // Toggle mod enabled/disabled. Runs through enqueueToggle so concurrent
  // clicks resolve in order and each sees the previous one's renamed id.
  toggleMod: async (modId: string, session) => {
    const initial = get().mods.find(mod => mod.id === modId);
    if (!initial) return false;
    const key = modRestoreKey(initial);
    const review = await reviewModToggle(initial, !initial.enabled, () => get().mods, session);
    if (review.choice === 'cancel') return false;
    if (review.choice === 'all' || review.choice === 'only') return get().setModEnabledStates(review.changes);
    return enqueueToggle(async () => {
      const mod = get().mods.find(candidate => modRestoreKey(candidate) === key);
      if (!mod) return false;
      const modId = mod.id;

      try {
        const updatedMod = mod.enabled
          ? await api.disableMod(modId)
          : await api.enableMod(modId);

        invalidateModsReads();
        set({
          mods: get().mods.map((m) => (m.id === modId ? updatedMod : m)),
        });
        const outdated = updatedMod.enabled ? updatedMod.outdatedVdata?.[0] : undefined;
        if (outdated) {
          showToast(
            i18n.t('installed.outdatedData.enabledToast', { name: updatedMod.name, count: outdated.missing, file: outdated.entry }),
            { tone: 'warning', duration: 10000 }
          );
        }
        return true;
      } catch (err) {
        // The 99-enabled cap is an expected, recoverable outcome - surface it as
        // a transient notice (toast) instead of the full-page modsError screen.
        if (isEnableCapError(err)) {
          set({ modsNotice: enableCapNotice() });
          return false;
        }
        if (isGameRunningModLockError(err)) {
          return false;
        }
        // Stale id: a mod's id is its filename, which an enable/disable changes.
        // When toggles for the same card fire faster than the store resyncs (the
        // main process now serializes mutations, so the second runs after the file
        // already moved), the second carries a dead id and the move throws "Mod not
        // found". The desired state is whatever the folder already reflects, so
        // resync silently instead of dropping the whole page to the error screen.
        if (/Mod not found|MOD_SAFETY_/.test(String(err))) {
          get().loadMods({ silent: true, force: true });
          return false;
        }
        set({ modsError: String(err) });
        return false;
      }
    });
  },

  setModEnabledStates: changes => enqueueToggle(async () => {
    const desired = new Map(changes.map(change => [change.key, change.enabled]));
    const mods = get().mods;
    const matches = mods.filter(mod => desired.has(modRestoreKey(mod)));
    const missing = [...desired.keys()].some(key => !matches.some(mod => modRestoreKey(mod) === key));
    const enable = matches.filter(mod => !mod.enabled && desired.get(modRestoreKey(mod))).map(mod => mod.id);
    const disable = matches.filter(mod => mod.enabled && !desired.get(modRestoreKey(mod))).map(mod => mod.id);
    if (!enable.length && !disable.length) return !missing;
    try {
      const { mods: updated, failures } = await api.applyModToggleBatch(enable, disable);
      invalidateModsReads();
      set(state => {
        const mods = reconcileMods(state.mods, updated);
        return mods === state.mods ? state : { mods };
      });
      const enabledKeys = new Set(matches.filter(mod => !mod.enabled && desired.get(modRestoreKey(mod))).map(modRestoreKey));
      for (const mod of updated) {
        const outdated = mod.enabled && enabledKeys.has(modRestoreKey(mod)) ? mod.outdatedVdata?.[0] : undefined;
        if (outdated) showToast(i18n.t('installed.outdatedData.enabledToast', { name: mod.name, count: outdated.missing, file: outdated.entry }),
          { tone: 'warning', duration: 10000 });
      }
      if (failures.length) showToast(failures.join('\n'), { tone: 'error' });
      return !missing && failures.length === 0;
    } catch (error) {
      if (isEnableCapError(error)) set({ modsNotice: enableCapNotice() });
      else if (!isGameRunningModLockError(error)) showToast(String(error), { tone: 'error' });
      void get().loadMods({ silent: true, force: true });
      return false;
    }
  }),

  swapMods: async (replacementKey, outgoingKeys, session) => {
    const stale = () => {
      showToast(i18n.t('installed.swap.unavailable'), { tone: 'warning' });
      return 'failed' as const;
    };
    const mods = get().mods;
    const replacement = mods.find(mod => modRestoreKey(mod) === replacementKey && !mod.enabled);
    const outgoing = mods.filter(mod => outgoingKeys.includes(modRestoreKey(mod)) && mod.enabled);
    if (!replacement || !outgoing.length || outgoingKeys.includes(replacementKey)) return stale();
    const locked = () => get().mods.some(mod => outgoingKeys.includes(modRestoreKey(mod)) && isModLoadedInGame(mod, get().loadedGameModIds));
    if (locked()) {
      showToast(i18n.t('common.gameRunningWarning'), { tone: 'warning' });
      return 'blocked';
    }
    const incomingReview = await reviewModToggle(replacement, true, () => get().mods, session);
    if (incomingReview.choice === 'cancel') return 'cancelled';
    const changes = new Map(incomingReview.changes.map(change => [change.key, change.enabled]));
    for (const source of outgoing) {
      const review = await reviewModToggle(source, false, () => get().mods);
      if (review.choice === 'cancel') return 'cancelled';
      for (const change of review.changes) {
        if (changes.has(change.key) && changes.get(change.key) !== change.enabled) {
          showToast(i18n.t('installed.swap.requirementConflict'), { tone: 'warning' });
          return 'cancelled';
        }
        changes.set(change.key, change.enabled);
      }
    }
    return enqueueToggle(async () => {
      if (locked()) {
        showToast(i18n.t('common.gameRunningWarning'), { tone: 'warning' });
        return 'blocked';
      }
      const mods = get().mods;
      if ([...changes.keys()].some(key => !mods.some(mod => modRestoreKey(mod) === key))) return stale();
      const replacement = mods.find(mod => modRestoreKey(mod) === replacementKey && !mod.enabled);
      const anchor = mods.filter(mod => mod.enabled && outgoingKeys.includes(modRestoreKey(mod)))
        .sort((a, b) => modLoadOrder(a) - modLoadOrder(b))[0];
      if (!replacement || !anchor) return stale();
      const enable = mods.filter(mod => changes.get(modRestoreKey(mod)) === true).map(mod => mod.id);
      const disable = mods.filter(mod => changes.get(modRestoreKey(mod)) === false).map(mod => mod.id);
      try {
        const updated = await api.swapMods(enable, disable, { incomingId: replacement.id, outgoingId: anchor.id });
        invalidateModsReads();
        set(state => ({ mods: reconcileMods(state.mods, updated) }));
        for (const mod of updated) {
          if (!mod.enabled || !mod.outdatedVdata?.[0] || mods.some(previous => previous.enabled && modRestoreKey(previous) === modRestoreKey(mod))) continue;
          const outdated = mod.outdatedVdata[0];
          showToast(i18n.t('installed.outdatedData.enabledToast', { name: mod.name, count: outdated.missing, file: outdated.entry }), { tone: 'warning', duration: 10000 });
        }
        return 'swapped';
      } catch (error) {
        invalidateModsReads();
        await get().loadMods({ silent: true, force: true });
        if (isGameRunningModLockError(error)) return 'blocked';
        if (String(error).includes('MOD_SWAP_STALE')) return stale();
        if (isEnableCapError(error)) set({ modsNotice: enableCapNotice() });
        else showToast(String(error), { tone: 'error' });
        return 'failed';
      }
    });
  },

  clearModsNotice: () => set({ modsNotice: null }),

  // Delete a mod. Main skips it when it is gone or changed since it was
  // picked, so the local list is resynced instead of guessed.
  deleteMod: async (mod) => {
    try {
      const { skipped } = await api.deleteMod(mod);
      if (skipped.length > 0) {
        await get().loadMods({ silent: true, force: true });
        return;
      }
      invalidateModsReads();
      set({ mods: get().mods.filter((m) => m.id !== mod.id) });
    } catch (err) {
      if (isGameRunningModLockError(err)) {
        return;
      }
      set({ modsError: String(err) });
    }
  },

  // A failed batch may have deleted some files before stopping, so resync
  // instead of guessing which ids are gone. The same goes for skipped entries.
  deleteMods: async (mods, onProgress) => {
    try {
      const { skipped } = await api.deleteMods(mods, onProgress);
      const removed = new Set(mods.map((m) => m.id));
      for (const id of skipped) removed.delete(id);
      invalidateModsReads();
      set({ mods: get().mods.filter((m) => !removed.has(m.id)) });
      if (skipped.length > 0) await get().loadMods({ silent: true, force: true });
    } catch (err) {
      await get().loadMods({ silent: true, force: true });
      if (isGameRunningModLockError(err)) return;
      set({ modsError: String(err) });
    }
  },

  // Set mod priority
  setModPriority: async (modId: string, priority: number) => {
    try {
      const updatedMod = await api.setModPriority(modId, priority);
      invalidateModsReads();
      set({
        mods: get()
          .mods.map((m) => (m.id === modId ? updatedMod : m))
          .sort((a, b) => a.priority - b.priority),
      });
    } catch (err) {
      if (isGameRunningModLockError(err)) return;
      set({ modsError: String(err) });
    }
  },

  // Swap the priority of two mods (mod IDs change after rename, so we replace the full list)
  swapModPriority: async (modIdA: string, modIdB: string) => {
    try {
      const updated = await api.swapModPriority(modIdA, modIdB);
      invalidateModsReads();
      set((state) => {
        const mods = reconcileMods(state.mods, updated);
        return mods === state.mods ? state : { mods };
      });
    } catch (err) {
      if (isEnableCapError(err)) { set({ modsNotice: enableCapNotice() }); return; }
      if (isGameRunningModLockError(err)) return;
      set({ modsError: String(err) });
    }
  },

  // Reorder mods via drag-and-drop. Accepts the target enabled-list order as mod ids.
  // Queued with toggles and priority moves so slot renames cannot race; snapshots
  // stable identities before entering the queue and rejects stale snapshots.
  reorderMods: async (orderedIds: string[], options?: { throwOnError?: boolean }) => {
    const initialMods = get().mods;
    const byId = new Map(initialMods.map((mod) => [mod.id, mod]));
    const snapshot = orderedIds.map((id) => {
      const mod = byId.get(id);
      return { id, key: mod ? modRestoreKey(mod) : null, enabled: mod?.enabled ?? null };
    });
    await enqueueToggle(async () => {
      const liveMods = get().mods;
      const used = new Set<string>();
      const resolvedIds: string[] = [];
      for (const entry of snapshot) {
        if (!entry.key) {
          resolvedIds.push(entry.id);
          continue;
        }
        const exact = liveMods.find((m) => !used.has(m.id) && m.id === entry.id && modRestoreKey(m) === entry.key);
        const match = exact ?? liveMods.find((m) => !used.has(m.id) && modRestoreKey(m) === entry.key);
        if (!match || (entry.enabled !== null && match.enabled !== entry.enabled)) {
          await get().loadMods({ silent: true, force: true });
          if (options?.throwOnError) throw new Error('Mod list changed. Try again.');
          return;
        }
        used.add(match.id);
        resolvedIds.push(match.id);
      }
      try {
        const updated = await api.reorderMods(resolvedIds);
        invalidateModsReads();
        set((state) => {
          const mods = reconcileMods(state.mods, updated);
          return mods === state.mods ? state : { mods };
        });
      } catch (err) {
        if (options?.throwOnError) {
          await get().loadMods({ silent: true, force: true });
          throw err;
        }
        if (isEnableCapError(err)) { set({ modsNotice: enableCapNotice() }); }
        else if (!isGameRunningModLockError(err)) { set({ modsError: String(err) }); }
        await get().loadMods({ force: true });
      }
    });
  },

  reorderPriorityMods: async (orderedIds: string[], options?: { throwOnError?: boolean }) => {
    const initialMods = get().mods;
    const byId = new Map(initialMods.map((mod) => [mod.id, mod]));
    const snapshot = orderedIds.map((id) => {
      const mod = byId.get(id);
      return { id, key: mod ? modRestoreKey(mod) : null };
    });
    await enqueueToggle(async () => {
      const liveMods = get().mods;
      const used = new Set<string>();
      const resolvedIds: string[] = [];
      for (const entry of snapshot) {
        if (!entry.key) {
          await get().loadMods({ silent: true, force: true });
          if (options?.throwOnError) throw new Error('Mod list changed. Try again.');
          return;
        }
        const exact = liveMods.find((m) => !used.has(m.id) && m.id === entry.id && modRestoreKey(m) === entry.key);
        const match = exact ?? liveMods.find((m) => !used.has(m.id) && modRestoreKey(m) === entry.key);
        if (!match || !match.enabled || (!match.priorityMod && !match.metaKey.startsWith('grimoire/'))) {
          await get().loadMods({ silent: true, force: true });
          if (options?.throwOnError) throw new Error('Mod list changed. Try again.');
          return;
        }
        used.add(match.id);
        resolvedIds.push(match.id);
      }
      try {
        const updated = await api.reorderPriorityMods(resolvedIds);
        invalidateModsReads();
        set((state) => {
          const mods = reconcileMods(state.mods, updated);
          return mods === state.mods ? state : { mods };
        });
      } catch (err) {
        if (options?.throwOnError) {
          await get().loadMods({ silent: true, force: true });
          throw err;
        }
        if (!isGameRunningModLockError(err)) set({ modsError: String(err) });
        await get().loadMods({ force: true });
      }
    });
  },

  // An empty pool with shuffle off is "never used shuffle", not a choice worth
  // saving: applying that snapshot later would wipe a pool built since, with no
  // undo. Returning undefined stores nothing, so the profile acts like a legacy
  // one and leaves the live pool alone.
  captureProfileShuffle: () => {
    const { shuffleOnLaunch, shuffleIncluded, shuffleVariants } = get();
    if (!shuffleOnLaunch && shuffleIncluded.size === 0) return undefined;
    return {
      onLaunch: shuffleOnLaunch,
      included: [...shuffleIncluded],
      variants: [...shuffleVariants],
    };
  },

  restoreProfileShuffle: (value) => {
    const result = profileShuffleSchema.safeParse(value);
    if (!result.success) return;
    const shuffle = result.data;
    // A snapshot can include legacy priority-root mods. Those mods have no
    // shuffle opt-in, so their keys must not
    // come back through here.
    const visibleMods = visibleInstalledMods(get().mods);
    let included = new Set(shuffle.included);
    for (const mod of visibleMods) {
      if (mod.priorityMod) included = prunePoolKeysForMod(included, mod, visibleMods) ?? included;
    }
    const variants = new Map(shuffle.variants);
    try { localStorage.setItem(SHUFFLE_ON_LAUNCH_KEY, String(shuffle.onLaunch)); } catch { /* ignore */ }
    writeStoredShuffleIncluded(included);
    writeStoredShuffleVariants(variants);
    set({ shuffleOnLaunch: shuffle.onLaunch, shuffleIncluded: included, shuffleVariants: variants });
  },

  setShuffleOnLaunch: (enabled: boolean) => {
    try { localStorage.setItem(SHUFFLE_ON_LAUNCH_KEY, enabled ? 'true' : 'false'); } catch { /* ignore */ }
    set({ shuffleOnLaunch: enabled });
  },

  // Add/remove a skin from the launch-shuffle pool, keyed by shuffleSkinKey so
  // the opt-in survives the id churn enable/disable causes for local imports.
  toggleShuffleIncluded: (skinKey: string) => {
    const next = new Set(get().shuffleIncluded);
    if (next.has(skinKey)) next.delete(skinKey);
    else next.add(skinKey);
    writeStoredShuffleIncluded(next);
    set({ shuffleIncluded: next });
  },

  // Bulk include/exclude for a whole card set (the Locker's per-category
  // "Shuffle all" / "Remove all"). One state update and one storage write for
  // the batch, through the same writer the single-card toggle uses.
  setShuffleIncluded: (skinKeys: readonly string[], included: boolean) => {
    if (skinKeys.length === 0) return;
    const current = get().shuffleIncluded;
    const next = new Set(current);
    for (const key of skinKeys) {
      if (included) next.add(key);
      else next.delete(key);
    }
    // Nothing moved: skip the write so an already-satisfied bulk click does not
    // churn storage or re-render every card that reads the pool.
    if (next.size === current.size) return;
    writeStoredShuffleIncluded(next);
    set({ shuffleIncluded: next });
  },

  setShuffleVariant: (skinKey: string, choice: VariantChoice | null) => {
    const next = new Map(get().shuffleVariants);
    // An absent entry IS the default (keep the loaded files), so clearing means
    // deleting the key rather than storing a sentinel.
    if (choice === null) next.delete(skinKey);
    else next.set(skinKey, choice);
    writeStoredShuffleVariants(next);
    set({ shuffleVariants: next });
  },

  // Re-roll skins for the launch. No-op unless the master switch is on and at
  // least one skin is in the pool. Groups the live mod list by hero (cached
  // categories, the same grouping the Locker shows), picks one opted-in skin per
  // hero, and applies the whole swap as one atomic batch. Called from the
  // Sidebar just before launchModded. Returns the count of per-mod failures so
  // the caller can warn that the shuffle only half-applied; a stuck shuffle
  // never blocks the launch (the Sidebar swallows a thrown error).
  runLaunchShuffle: async (): Promise<{ failures: number }> => {
    const { shuffleOnLaunch, shuffleIncluded } = get();
    if (!shuffleOnLaunch || shuffleIncluded.size === 0) return { failures: 0 };
    let heroList: HeroCategory[] = [];
    try {
      heroList = buildHeroList(await api.getGamebananaCategories('ModCategory'));
    } catch {
      // Cold category cache only (a fresh install that never opened Browse or
      // the Locker): getGamebananaCategories is SQLite-backed, so it serves the
      // warm cache even offline. With heroList=[] groupModsByCategory can route
      // only mods carrying an author categoryId; lockerHero- and title-matched
      // skins fall to `unassigned` and won't shuffle. Near-unreachable in
      // practice since pooling a skin requires the Locker to have already
      // grouped it from this same cache.
    }
    // Build AND apply the plan inside the mutation queue so the plan's ids are
    // derived from the mods state after any in-flight manual toggle has settled,
    // not from a pre-launch snapshot that a concurrent rename could invalidate.
    return enqueueToggle(async () => {
      const { mods, shuffleIncluded: included, shuffleVariants: variants } = get();
      const plan = planLaunchShuffle({ mods: visibleInstalledMods(mods), heroList, included, variants });
      if (plan.enableIds.length === 0 && plan.disableIds.length === 0) return { failures: 0 };
      try {
        const { mods: updated, failures } = await api.applyModToggleBatch(plan.enableIds, plan.disableIds);
        invalidateModsReads();
        set((state) => {
          const mods = reconcileMods(state.mods, updated);
          return mods === state.mods ? state : { mods };
        });
        return { failures: failures.length };
      } catch (err) {
        if (isEnableCapError(err)) { set({ modsNotice: enableCapNotice() }); }
        else if (!isGameRunningModLockError(err)) { set({ modsError: String(err) }); }
        get().loadMods({ force: true });
        return { failures: plan.enableIds.length + plan.disableIds.length };
      }
    });
  },

  // "Start with only this mod enabled." The UI passes stable keys, not current
  // ids, because queued toggles may rename the target before this plan runs.
  // The plan is resolved inside enqueueToggle against the post-toggle mod list.
  soloMod: (enableKeys, label) => enqueueToggle(async () => {
    const mods = get().mods;
    const plan = planSoloByKeys(mods, enableKeys);
    if (!plan) return { applied: false, failures: 0, reason: 'missing' };
    const { enable, disable } = plan;
    // Already solo (target is the only thing enabled): nothing to swap, and no
    // meaningful state to restore to, so skip the snapshot but let the caller
    // launch.
    if (enable.length === 0 && disable.length === 0) return { applied: true, failures: 0 };
    const keys = get().soloRestore?.keys ?? mods.filter((m) => m.enabled).map(modRestoreKey);
    try {
      const { mods: updated, failures } = await api.applyModToggleBatch(enable, disable);
      invalidateModsReads();
      set((state) => ({ mods: reconcileMods(state.mods, updated), soloRestore: { keys, label } }));
      // Only enables pass the safety gate, so any safety failure is a target.
      if (failures.some((failure) => failure.includes('MOD_SAFETY_'))) {
        return { applied: true, failures: failures.length, reason: 'safety' };
      }
      return { applied: true, failures: failures.length };
    } catch (err) {
      if (isEnableCapError(err)) { set({ modsNotice: enableCapNotice() }); }
      else if (!isGameRunningModLockError(err)) { set({ modsError: String(err) }); }
      get().loadMods({ force: true });
      // The game-running lock is swallowed silently everywhere else (background
      // toggles), but a solo *launch* that does nothing needs a reason, so the
      // caller can surface it. Enable-cap already auto-toasts via modsNotice and
      // a generic error drops the full-page modsError screen, so both stay 'blocked'.
      return {
        applied: false,
        failures: 0,
        reason: isGameRunningModLockError(err) ? 'gameRunning' : 'blocked',
      };
    }
  }),

  restoreSoloMods: () => enqueueToggle(async () => {
    const snap = get().soloRestore;
    if (!snap) return { failures: 0 };
    const { enable, disable } = planRestore(get().mods, snap.keys);
    if (enable.length === 0 && disable.length === 0) {
      set({ soloRestore: null });
      return { failures: 0 };
    }
    try {
      const { mods: updated, failures } = await api.applyModToggleBatch(enable, disable);
      invalidateModsReads();
      set((state) => ({
        mods: reconcileMods(state.mods, updated),
        soloRestore: failures.length === 0 ? null : snap,
      }));
      return { failures: failures.length };
    } catch (err) {
      if (isEnableCapError(err)) { set({ modsNotice: enableCapNotice() }); }
      else if (!isGameRunningModLockError(err)) { set({ modsError: String(err) }); }
      get().loadMods({ force: true });
      return { failures: enable.length + disable.length };
    }
  }),

  clearSoloRestore: () => set({ soloRestore: null }),

  editLocalMod: async (modId: string, args: EditLocalModArgs) => {
    const scope = getInstallationScope(get().settings);
    const updated = await api.editLocalMod(modId, args);
    if (scope !== getInstallationScope(get().settings)) return;
    // Renaming a member of a local variant group renames the whole group in
    // main, so mirror that here instead of leaving the siblings on their old
    // name until the next scan (the group card title reads from whichever
    // member is primary).
    const groupId = updated.localGroupId;
    const sharedArtwork = updated.hasLocalGallery || get().mods.find(mod => mod.id === modId)?.hasLocalGallery;
    invalidateModsReads();
    set({
      mods: get().mods.map((m) => {
        if (m.id === modId) return updated;
        if (!groupId || m.localGroupId !== groupId) return m;
        return { ...m, name: updated.name, nsfw: updated.nsfw, ...(sharedArtwork ? {
          thumbnailUrl: updated.thumbnailUrl, hasLocalGallery: updated.hasLocalGallery,
        } : {}) };
      }),
    });
  },

  setModsNsfw: async (modIds, nsfw) => {
    const scope = getInstallationScope(get().settings);
    const mods = await api.setModsNsfw(modIds, nsfw);
    if (scope !== getInstallationScope(get().settings)) return;
    invalidateModsReads();
    set({ mods });
  },

  setLocalModGallery: async (modId, images) => {
    const target = get().mods.find(mod => mod.id === modId);
    if (!target) throw new Error('Local mod not found');
    const scope = getInstallationScope(get().settings);
    const groupId = target.localGroupId ?? await get().setLocalVariantGroup([modId], { mode: 'mint' });
    if (!groupId || scope !== getInstallationScope(get().settings)) throw new Error('The active installation changed');
    let mods: Mod[];
    try { mods = await api.setLocalModGallery(groupId, images); }
    catch (error) {
      const members = get().mods.filter(mod => mod.localGroupId === groupId);
      if (!target.localGroupId && scope === getInstallationScope(get().settings)
        && members.length === 1 && members[0].id === modId && !members[0].hasLocalGallery) {
        await get().setLocalVariantGroup([modId], { mode: 'clear' }).catch(rollbackError =>
          console.error('Failed to undo artwork grouping', rollbackError));
      }
      throw error;
    }
    if (scope !== getInstallationScope(get().settings)) return;
    invalidateModsReads();
    set({ mods });
  },

  setLocalVariantGroup: async (modIds, target) => {
    const tagScope = getInstallationScope(get().settings);
    try {
      const before = get().mods;
      const { groupId, mods } = await api.setLocalVariantGroup(modIds, target);
      if (tagScope !== getInstallationScope(get().settings)) return groupId;
      if (tagScope) useInstalledTagsStore.getState().regroup(tagScope, before, mods);
      const plans = stablePreferencePlans(before, mods);
      const migrated = migrateStoredStableKeyPreferences(
        plans.preferencePlan,
        plans.shufflePlan
      );
      // The handler returns the full list (memberships and the unified name can
      // touch mods outside `modIds`), so adopt it wholesale and bump the
      // generation like every other whole-list mutation.
      invalidateModsReads();
      set({
        mods,
        shuffleIncluded: migrated.shuffleIncluded,
        shuffleVariants: migrated.shuffleVariants,
      });
      try {
        await migrateLockerImagePreferences(lockerImagePlan(before, mods));
        if (tagScope !== getInstallationScope(get().settings)) return groupId;
        // The maps may already be loaded when grouping is invoked from Locker.
        // Refreshing is cheap compared with the image copies and keeps all
        // mounted surfaces on the canonical key immediately.
        if (
          Object.keys(get().lockerModImages).length > 0 ||
          Object.keys(get().lockerModBackgrounds).length > 0 ||
          Object.keys(get().lockerModThumbnails).length > 0
        ) {
          await get().loadLockerModImages({ force: true });
        }
      } catch (imageError) {
        // Group membership already committed in main. Image migration is
        // auxiliary-first and source-last, so failure leaves the old preference
        // recoverable; do not reject an otherwise successful grouping action.
        console.error('Failed to migrate Locker image preferences', imageError);
      }
      return groupId;
    } catch (err) {
      if (tagScope === getInstallationScope(get().settings)) set({ modsError: String(err) });
      throw err;
    }
  },

  setModLockerHero: async (modId: string, heroName: string | null) => {
    const updated = await api.setModLockerHero(modId, heroName);
    invalidateModsReads();
    set({
      mods: get().mods.map((m) => (m.id === modId ? updated : m)),
    });
  },

  setModTags: async (modId, tags) => {
    const updated = await api.setModTags(modId, tags);
    invalidateModsReads();
    set({ mods: get().mods.map(mod => mod.id === modId ? updated : mod) });
  },

  setModGlobalType: async (modId: string, globalType: GlobalModType | null) => {
    const updated = await api.setModGlobalType(modId, globalType);
    invalidateModsReads();
    set({
      mods: get().mods.map((m) => (m.id === modId ? updated : m)),
    });
  },

  // Marking mods Global renames their VPKs into citadel/grimoire, which changes
  // their ids (ids derive from the filename). Snapshot stable identities before
  // entering enqueueToggle so an earlier queued reorder or toggle cannot cause
  // a reused slot id to target the wrong mod.
  setModsPriorityFolder: async (modIds: string[], priority: boolean) => {
    const uniqueIds = [...new Set(modIds)];
    if (uniqueIds.length === 0) return;
    const initialById = new Map(get().mods.map((mod) => [mod.id, mod]));
    const snapshot = uniqueIds.map((id) => {
      const mod = initialById.get(id);
      return { id, key: mod ? modRestoreKey(mod) : null };
    });
    if (snapshot.some((entry) => !entry.key)) {
      await get().loadMods({ silent: true, force: true });
      throw new Error('Mod list changed. Try again.');
    }
    await enqueueToggle(async () => {
      const liveMods = get().mods;
      const used = new Set<string>();
      const liveIds: string[] = [];
      for (const entry of snapshot) {
        const exact = liveMods.find((m) => !used.has(m.id) && m.id === entry.id && modRestoreKey(m) === entry.key);
        const match = exact ?? liveMods.find((m) => !used.has(m.id) && modRestoreKey(m) === entry.key);
        if (!match) {
          await get().loadMods({ silent: true, force: true });
          throw new Error('Mod list changed. Try again.');
        }
        used.add(match.id);
        liveIds.push(match.id);
      }
      try {
        const updated = await api.setModsPriorityFolder(liveIds, priority);
        const mods = reconcileMods(get().mods, updated);
        invalidateModsReads();
        let nextIncluded = get().shuffleIncluded;
        let pruned = false;
        if (priority) {
          const visible = visibleInstalledMods(mods);
          for (const entry of snapshot) {
            const moved = visible.find((m) => modRestoreKey(m) === entry.key);
            if (!moved) continue;
            const candidate = prunePoolKeysForMod(nextIncluded, moved, visible);
            if (candidate) {
              nextIncluded = candidate;
              pruned = true;
            }
          }
        }
        if (pruned) {
          writeStoredShuffleIncluded(nextIncluded);
          set({ mods, shuffleIncluded: nextIncluded });
        } else {
          set({ mods });
        }
      } catch (err) {
        await get().loadMods({ silent: true, force: true });
        throw err;
      }
    });
  },

  setModPriorityFolder: async (modId: string, priority: boolean) => {
    await get().setModsPriorityFolder([modId], priority);
  },

  setVariantLabel: async (modId: string, label: string) => {
    try {
      const updated = await api.setVariantLabel(modId, label);
      invalidateModsReads();
      set({
        mods: get().mods.map((m) => (m.id === modId ? updated : m)),
      });
    } catch (err) {
      set({ modsError: String(err) });
    }
  },

  importCustomMods: async (items) => {
    const tagScope = getInstallationScope(get().settings);
    try {
      const { mods, results } = await api.importCustomMods(items.map(({ customTagIds: _tags, ...item }) => item));
      // Same generation bump as the single import: whatever landed must not be
      // overwritten by a scan taken before the copies finished.
      const sameInstallation = tagScope === getInstallationScope(get().settings);
      if (!sameInstallation) return results;
      invalidateModsReads();
      set({ mods });
      if (tagScope && sameInstallation) {
        results.forEach((result, index) => {
          if (!result.ok) return;
          const imported = mods.filter(mod => result.importedModIds?.includes(mod.id));
          for (const tagId of items[index]?.customTagIds ?? []) {
            useInstalledTagsStore.getState().setForMods(tagScope, tagId, imported, true);
          }
        });
      }
      // Per-source failures come back in `results`, not as a throw, so the cap
      // check runs over them. The dialog shows each failed row inline; the
      // notice is what explains the cap itself (which no row-level message can).
      if (results.some((r) => !r.ok && isEnableCapError(r.error))) {
        set({ modsNotice: enableCapNotice() });
      }
      return results;
    } catch (err) {
      // A throw here means the whole batch never ran (no game path, empty list).
      if (tagScope === getInstallationScope(get().settings)) {
        if (isEnableCapError(err)) set({ modsNotice: enableCapNotice() });
        else set({ modsError: String(err) });
      }
      throw err;
    }
  },

  // Get download count from cache (returns undefined if not cached or stale)
  getDownloadCount: (modId: number) => {
    const entry = get().downloadCountsCache.get(modId);
    if (!entry) return undefined;
    // Return undefined if stale (will trigger refetch)
    if (Date.now() - entry.timestamp > DOWNLOAD_COUNTS_TTL) return undefined;
    return entry.value;
  },

  // Set download count in cache with current timestamp
  setDownloadCount: (modId: number, count: number) => {
    const newCache = new Map(get().downloadCountsCache);
    newCache.set(modId, { value: count, timestamp: Date.now() });
    set({ downloadCountsCache: newCache });
  },

  // Check if a cached download count is stale
  isDownloadCountStale: (modId: number) => {
    const entry = get().downloadCountsCache.get(modId);
    if (!entry) return true;
    return Date.now() - entry.timestamp > DOWNLOAD_COUNTS_TTL;
  },

  // Set global sound preview volume
  setSoundVolume: (volume: number) => {
    const next = Math.max(0, Math.min(1, volume));
    set({ soundVolume: next });
    try {
      localStorage.setItem(SOUND_VOLUME_KEY, String(next));
    } catch {
      // localStorage may be unavailable.
    }
  },

  setPreviewAudioPlaying: (playing: boolean) => {
    set({ previewAudioPlaying: playing });
  },

  // Patch Browse UI state. Use a partial so callers can update one field at
  // a time without restating the rest. layout + sort also mirror to
  // localStorage so they persist across app restarts.
  setBrowseUi: (partial: Partial<BrowseUiState>) => {
    const current = get().browseUi;
    const next = { ...current, ...partial };
    if (partial.selectedSections) {
      next.section = partial.selectedSections[0];
    } else if (partial.section !== undefined || partial.submitter) {
      next.selectedSections = [next.section];
    }
    if (current.selectedSections.length === 1 && (
      next.section !== current.section || next.selectedSections.length > 1
    )) {
      next.categoryIdsBySection = {
        ...current.categoryIdsBySection,
        [current.section]: current.categoryId,
      };
    }
    if (next.section !== current.section || (
      current.selectedSections.length > 1 && next.selectedSections.length === 1
    )) {
      next.categoryId = partial.categoryId ?? next.categoryIdsBySection[next.section] ?? 'all';
      next.heroCategoryId = partial.heroCategoryId ?? (
        next.section === 'Sound' && current.soundNoHero
          ? 'none'
          : current.heroCategoryId === 'none' ? 'all' : current.heroCategoryId
      );
    }
    if (partial.heroCategoryId !== undefined) {
      next.soundNoHero = next.section === 'Sound' && partial.heroCategoryId === 'none';
    }
    if (next.section !== 'Sound' && next.heroCategoryId === 'none') {
      next.heroCategoryId = 'all';
    }
    if (next.selectedSections.length > 1) {
      next.categoryId = 'all';
      if (next.heroCategoryId === 'none') next.heroCategoryId = 'all';
    }
    // An override belongs to the exact navigation that supplied it. Any
    // ordinary submitter change must drop it so a later Installed/Browse link
    // cannot accidentally reveal a creator the user chose to hide.
    if (
      Object.prototype.hasOwnProperty.call(partial, 'submitter') &&
      !Object.prototype.hasOwnProperty.call(partial, 'hiddenCreatorOverrideId')
    ) {
      next.hiddenCreatorOverrideId = undefined;
    }
    set({ browseUi: next });
    try {
      if (partial.sort !== undefined) {
        localStorage.setItem(SORT_KEY, partial.sort);
      }
    } catch {
      // localStorage write may fail (quota, restricted context); state still
      // updates in memory so the user's current session works.
    }
  },

  resetBrowseUi: () => {
    set({ browseUi: { ...DEFAULT_BROWSE_UI } });
  },

  setBrowseSession: (cache: BrowseSessionCache | null) => {
    set({ browseSession: cache });
  },

  setInstalledScrollTop: (scrollTop: number) => {
    set({ installedScrollTop: Math.max(0, scrollTop) });
  },

  openBatchImport: (paths?: string[]) => {
    if (!paths?.length) {
      set({ batchImportOpen: true });
      return;
    }
    set((state) => {
      const platform = window.electronAPI.platform;
      const seen = new Set(state.batchImportPendingPaths.map((p) => pathDedupeKey(p, platform)));
      const added = paths.filter((p) => {
        const key = pathDedupeKey(p, platform);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      return {
        batchImportOpen: true,
        batchImportPendingPaths: added.length
          ? [...state.batchImportPendingPaths, ...added]
          : state.batchImportPendingPaths,
      };
    });
  },

  // Functional so a drop that lands between the dialog reading pending paths
  // and acknowledging them survives: only the named paths are removed.
  consumeBatchImportPaths: (paths: string[]) => {
    if (!paths.length) return;
    set((state) => {
      const platform = window.electronAPI.platform;
      const consumed = new Set(paths.map((p) => pathDedupeKey(p, platform)));
      return {
        batchImportPendingPaths: state.batchImportPendingPaths.filter(
          (p) => !consumed.has(pathDedupeKey(p, platform)),
        ),
      };
    });
  },

  setBatchImportBusy: (busy: boolean) => {
    set({ batchImportBusy: busy });
  },

  closeBatchImport: () => {
    set({ batchImportOpen: false, batchImportPendingPaths: [], batchImportBusy: false });
  },

  setSuppressGlobalModDrop: (suppress: boolean) => {
    set({ suppressGlobalModDrop: suppress });
  },

  setLockerHeroName: (name: string | null) => {
    set({ lockerHeroName: name });
  },
}));
