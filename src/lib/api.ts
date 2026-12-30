import type { Mod, AppSettings, DeleteModEntry, ModSwapPlacement, DeleteModsProgress, DeleteModsResult, GlobalModType, UnknownModFilterGuess, UnknownModDetectionProgress, ApplyUnknownModMatchArgs, ApplyUnknownCustomModArgs, AssociateUnknownModArgs, UnknownModFileList, EditLocalModArgs, MergeModsArgs, UnmergeModResult, ExtractMergeSourceResult, AddMergeSourcesResult, MergeSourceReplacement, ReplaceMergeSourcesResult, ImprintAllInstalledResult, ImprintInstalledProgress, ImprintPreflightResult, ImprintDetails, PeekImprintResult, ApplyHeroCardResult, HeroAbilitySlot, AbilitySlot, AbilitySoundParams, ActiveHeroSound, ApplyHeroSoundResult, ActiveHeroColor, ApplyHeroColorResult, ApplyHeroPrismResult, ActiveTrippySkin, ApplyTrippySkinResult, ApplyTrippyVfxResult, TrippySpriteOptions, TrippySpriteResult, TrippyVfxChoice, LockerOverview, LockerCardThumbnail, LockerClearScope, AppearanceSurface, AppearanceImageKey } from '../types/mod';
import type { CompLockInstallRequest, HudOwnership, PatchPolicy } from '../types/complock';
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
} from './modInterchange';
import type {
  HeroPortrait,
  CustomCardSlot,
  HeroPoseInfo,
  HeroPoseSkinSource,
  HeroEffectInfo,
  HeroParticleBundleInfo,
  SoulModelInfo,
} from '../types/portrait';
import type {
  GameBananaModsResponse,
  GameBananaModDetails,
  GameBananaModFileList,
  GameBananaSection,
  GameBananaCategoryNode,
  GameBananaMod,
  GameBananaCommentsResponse,
  GameBananaModUpdatesResponse,
  GameBananaCollection,
  GameBananaCollectionItemsResponse,
  GameBananaArtistLink,
} from '../types/gamebanana';
import type { DownloadedLocale, LocaleManifest } from '../types/locales';
import type {
  GameRunningStatus,
  ImportCustomModArgs,
  ImportCustomModResult,
  ImportCustomModsBatchResult,
  ImportCustomModsProgress,
  LocalVariantGroupTarget,
  SetAppearanceWallpaperResult,
  SetLocalVariantGroupResult,
} from '../types/electron';
import { showToast } from '../stores/toastStore';
import { useLockerOverviewStore } from '../stores/lockerOverviewStore';
import { useProfilesStore } from '../stores/profilesStore';
import type { ChooseModUpdateReplacementArgs, ModUpdateState, StartModUpdatesArgs } from '../types/modUpdates';
import i18n from '../i18n';
import { isGameRunningModLockError, VANILLA_WINDOW_LOCK_MESSAGE } from './modLocks';

export { isGameRunningModLockError };

async function withGameRunningWarning<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (err) {
    if (isGameRunningModLockError(err)) {
      showToast(
        String(err).includes(VANILLA_WINDOW_LOCK_MESSAGE)
          ? i18n.t('common.vanillaLaunchWarning')
          : i18n.t('common.gameRunningWarning'),
        { tone: 'warning' },
      );
    }
    throw err;
  }
}

// Re-export types for convenience
export type {
  GameBananaModsResponse,
  GameBananaModDetails,
  GameBananaModFileList,
  GameBananaSection,
  GameBananaCategoryNode,
  GameBananaMod,
  GameBananaModUpdatesResponse,
  GameBananaCollection,
  GameBananaCollectionItemsResponse,
};

// Settings
export async function detectDeadlock(): Promise<string | null> {
  return window.electronAPI.detectDeadlock();
}

export async function validateDeadlockPath(path: string): Promise<boolean> {
  return window.electronAPI.validateDeadlockPath(path);
}

export async function createDevDeadlockPath(): Promise<string> {
  return window.electronAPI.createDevDeadlockPath();
}

export async function copyModsToDev(onProgress?: (percent: number) => void): Promise<void> {
  const unsubscribe = onProgress ? window.electronAPI.onCopyModsToDevProgress(onProgress) : undefined;
  try {
    await window.electronAPI.copyModsToDev();
  } finally {
    unsubscribe?.();
  }
}

export async function getSettings(): Promise<AppSettings> {
  return window.electronAPI.getSettings();
}

export async function setSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  return window.electronAPI.setSettings(patch);
}

// Mod transfer between mod managers (neutral interchange format; no cloud)
export async function listInterchangeSources(): Promise<InterchangeSourceInfo[]> {
  return window.electronAPI.interchange.sources();
}

export function onInterchangeProgress(callback: (progress: InterchangeProgress) => void): () => void {
  return window.electronAPI.interchange.onProgress(callback);
}

export async function readInterchangeSource(req: InterchangeSourceRequest): Promise<InterchangePreview> {
  return window.electronAPI.interchange.read(req);
}

export async function importInterchangeSelection(
  document: InterchangeDocument,
  selection: InterchangeImportSelection
): Promise<InterchangeImportReport> {
  return withGameRunningWarning(() => window.electronAPI.interchange.import({ document, selection }));
}

export async function exportModsForOtherManagers(
  destinationDir: string,
  selection: InterchangeExportSelection
): Promise<InterchangeExportReport> {
  return window.electronAPI.interchange.export({ destinationDir, selection });
}

// Mods
export async function getMods(): Promise<Mod[]> {
  return window.electronAPI.getMods();
}

export async function enableMod(modId: string): Promise<Mod> {
  return withGameRunningWarning(() => window.electronAPI.enableMod(modId));
}

export async function disableMod(modId: string): Promise<Mod> {
  return withGameRunningWarning(() => window.electronAPI.disableMod(modId));
}

export async function swapMods(enableIds: string[], disableIds: string[], placement: ModSwapPlacement): Promise<Mod[]> {
  return withGameRunningWarning(() => window.electronAPI.swapMods(enableIds, disableIds, placement));
}

function toDeleteEntry({ id, size, installedAt }: DeleteModEntry): DeleteModEntry {
  return { id, size, installedAt };
}

function warnSkippedDeletes(result: DeleteModsResult): DeleteModsResult {
  if (result.skipped.length > 0) {
    showToast(i18n.t('installed.delete.skipped', { count: result.skipped.length }), { tone: 'warning' });
  }
  return result;
}

export async function deleteMod(mod: DeleteModEntry): Promise<DeleteModsResult> {
  return warnSkippedDeletes(await withGameRunningWarning(() => window.electronAPI.deleteMod(toDeleteEntry(mod))));
}

export function listModBackups(): Promise<import('../types/modBackup').ModBackupSummary[]> {
  return window.electronAPI.listModBackups();
}

export async function restoreModBackup(backupId: string): Promise<void> {
  try {
    await window.electronAPI.restoreModBackup(backupId);
  } catch (error) {
    if (String(error).includes('MOD_BACKUP_INSTALL_CHANGED')) {
      throw new Error(i18n.t('installed.backups.installChanged'), { cause: error });
    }
    throw error;
  }
}

export function deleteModBackup(backupId: string): Promise<void> {
  return window.electronAPI.deleteModBackup(backupId);
}

export async function deleteMods(
  mods: readonly DeleteModEntry[],
  onProgress?: (progress: DeleteModsProgress) => void
): Promise<DeleteModsResult> {
  const unsubscribe = onProgress ? window.electronAPI.onDeleteModsProgress(onProgress) : undefined;
  try {
    return warnSkippedDeletes(
      await withGameRunningWarning(() => window.electronAPI.deleteMods(mods.map(toDeleteEntry)))
    );
  } finally {
    unsubscribe?.();
  }
}

export async function revealModInFolder(modId: string): Promise<void> {
  return window.electronAPI.revealModInFolder(modId);
}

export async function detectUnknownModFilters(modId: string, requestId?: string): Promise<UnknownModFilterGuess> {
  return window.electronAPI.detectUnknownModFilters(modId, requestId);
}

export async function detectUnknownModCacheBulk(
  requests: Array<{ modId: string; requestId?: string }>
): Promise<UnknownModFilterGuess[]> {
  return window.electronAPI.detectUnknownModCacheBulk(requests);
}

export async function cancelUnknownModDetection(modId: string): Promise<void> {
  return window.electronAPI.cancelUnknownModDetection(modId);
}

export function onUnknownModDetectionProgress(
  callback: (progress: UnknownModDetectionProgress) => void
): () => void {
  return window.electronAPI.onUnknownModDetectionProgress(callback);
}

export async function applyUnknownModMatch(modId: string, args: ApplyUnknownModMatchArgs): Promise<Mod> {
  return window.electronAPI.applyUnknownModMatch(modId, args);
}

export async function applyUnknownCustomMod(modId: string, args: ApplyUnknownCustomModArgs): Promise<Mod> {
  return window.electronAPI.applyUnknownCustomMod(modId, args);
}

export async function associateUnknownMod(modId: string, args: AssociateUnknownModArgs): Promise<Mod> {
  return window.electronAPI.associateUnknownMod(modId, args);
}

export async function listUnknownModFiles(modId: string): Promise<UnknownModFileList> {
  return window.electronAPI.listUnknownModFiles(modId);
}

export async function editLocalMod(modId: string, args: EditLocalModArgs): Promise<Mod> {
  return withGameRunningWarning(() => window.electronAPI.editLocalMod(modId, args));
}

/** Group locally imported VPKs as variants of one mod, or take them back out.
 *  `{ mode: 'mint' }` returns the freshly minted group id, which is what the
 *  "add a variant to a standalone local mod" flow feeds to the import. */
export async function setLocalVariantGroup(
  modIds: string[],
  target: LocalVariantGroupTarget
): Promise<SetLocalVariantGroupResult> {
  return withGameRunningWarning(() => window.electronAPI.setLocalVariantGroup(modIds, target));
}

export async function setVariantLabel(modId: string, label: string): Promise<Mod> {
  return withGameRunningWarning(() => window.electronAPI.setVariantLabel(modId, label));
}

export async function setModLockerHero(
  modId: string,
  heroName: string | null
): Promise<Mod> {
  return window.electronAPI.setModLockerHero(modId, heroName);
}

export async function getHeroPortraits(heroName: string): Promise<HeroPortrait[]> {
  return window.electronAPI.getHeroPortraits(heroName);
}

export async function getHeroAbilitySlots(heroName: string): Promise<HeroAbilitySlot[]> {
  return window.electronAPI.getHeroAbilitySlots(heroName);
}

export async function applyHeroCard(
  heroName: string,
  sourceFileName: string
): Promise<ApplyHeroCardResult> {
  const result = await window.electronAPI.applyHeroCard(heroName, sourceFileName);
  useLockerOverviewStore.getState().invalidate();
  return result;
}

export async function revertHeroCard(heroName: string): Promise<ApplyHeroCardResult> {
  const result = await window.electronAPI.revertHeroCard(heroName);
  useLockerOverviewStore.getState().invalidate();
  return result;
}

export async function getActiveHeroCard(
  heroName: string
): Promise<{ sourceFileName: string; variants: string[] } | null> {
  return window.electronAPI.getActiveHeroCard(heroName);
}

/** Uploadable card-variant slots for a hero, derived from the base game art. */
export async function getCustomCardSlots(heroName: string): Promise<CustomCardSlot[]> {
  return window.electronAPI.getCustomCardSlots(heroName);
}

/** Build + apply a custom card from one cropped PNG (data URL) per variant. */
export async function applyCustomHeroCard(
  heroName: string,
  uploads: { variant: string; dataUrl: string }[]
): Promise<ApplyHeroCardResult> {
  const result = await window.electronAPI.applyCustomHeroCard(heroName, uploads);
  useLockerOverviewStore.getState().invalidate();
  return result;
}

/** Export the custom card as a standalone .vpk to a chosen path; returns it. */
export async function exportCustomHeroCard(
  heroName: string,
  uploads: { variant: string; dataUrl: string }[],
  destPath: string
): Promise<string> {
  return window.electronAPI.exportCustomHeroCard(heroName, uploads, destPath);
}

/** Cropped images of the currently-applied custom card (empty if none), so the
 *  picker can restore the user's uploads after an app restart. */
export async function getAppliedCustomCard(
  heroName: string
): Promise<{ variant: string; dataUrl: string }[]> {
  return window.electronAPI.getAppliedCustomCard(heroName);
}

/** Whether a soul-container mod has an exported model in the user's library (+ mtime). */
export async function getSoulPreviewThumbnail(key: string) {
  return window.electronAPI.getSoulPreviewThumbnail(key);
}

export async function saveSoulPreviewThumbnail(key: string, capture: import('../types/portrait').SoulPreviewThumbnailCapture) {
  return window.electronAPI.saveSoulPreviewThumbnail(key, capture);
}

export async function getSoulModelInfo(key: string): Promise<SoulModelInfo> {
  return window.electronAPI.getSoulModelInfo(key);
}

/** Export a soul-container mod's model via the bundled vpkmerge exporter. The
 *  SOURCE VPK is located by `metaKey` (folder-qualified for overflow mods); the
 *  cache is keyed by `cacheKey` (the mod's content-stable sha256) so an
 *  enable/disable rename can't serve a different soul's stale export. */
export async function exportSoulModel(metaKey: string, cacheKey: string, entry?: string, options?: { animated?: boolean }): Promise<SoulModelInfo> {
  return window.electronAPI.exportSoulModel(metaKey, cacheKey, entry, options);
}

/** An animation mod's clips on its hero's stock model, for the Installed preview. Null when it has none to play. */
export async function exportAnimationModPreview(metaKey: string): Promise<{ heroName: string; key: string; clips: string[]; meshGroup: string | null } | null> {
  return window.electronAPI.exportAnimationModPreview(metaKey);
}

/** Whether a hero's posed 3D still exists for the given active skin stack (+ mtime, key). */
export async function getHeroPoseInfo(
  heroName: string,
  skinSources?: HeroPoseSkinSource[]
): Promise<HeroPoseInfo> {
  return window.electronAPI.getHeroPoseInfo(heroName, skinSources);
}

/** Generate a hero's posed 3D still via the bundled vpkmerge `--pose` exporter.
 *  Pass the active skin stack to pose the current equipped look; omit for vanilla. */
export async function exportHeroPose(
  heroName: string,
  skinSources?: HeroPoseSkinSource[],
  fallbackSkinMetaKey?: string
): Promise<HeroPoseInfo> {
  return window.electronAPI.exportHeroPose(heroName, skinSources, fallbackSkinMetaKey);
}

/** Whether a hero's RIGGED (animated, skinned) glb exists for the active skin
 *  stack (+ mtime, key). Mirrors getHeroPoseInfo for the rigged variant. */
export async function getRiggedHeroPose(
  heroName: string,
  skinSources?: HeroPoseSkinSource[],
  meshGroup?: string
): Promise<HeroPoseInfo> {
  return window.electronAPI.getRiggedHeroPose(heroName, skinSources, meshGroup);
}

/** Generate a hero's RIGGED glb via the bundled vpkmerge exporter (no --pose,
 *  single idle clip; keeps skeleton + skin + idle animation). Pass the active
 *  skin stack to rig the equipped look; omit for vanilla. */
export async function exportRiggedHeroPose(
  heroName: string,
  skinSources?: HeroPoseSkinSource[],
  fallbackSkinMetaKey?: string,
  meshGroup?: string
): Promise<HeroPoseInfo> {
  return window.electronAPI.exportRiggedHeroPose(heroName, skinSources, fallbackSkinMetaKey, meshGroup);
}

/** Whether a hero's ambient FX descriptor bundle is cached/current. */
export async function getHeroEffectInfo(heroName: string, skinSources?: HeroPoseSkinSource[]): Promise<HeroEffectInfo> {
  return window.electronAPI.getHeroEffectInfo(heroName, skinSources);
}

/** Build (or refresh) a hero's ambient FX bundle via the bundled vpkmerge. */
export async function exportHeroEffect(heroName: string, skinSources?: HeroPoseSkinSource[]): Promise<HeroEffectInfo> {
  return window.electronAPI.exportHeroEffect(heroName, skinSources);
}

export async function exportHeroParticles(heroName: string, skinSources?: HeroPoseSkinSource[], clips?: string[]): Promise<HeroParticleBundleInfo> {
  return window.electronAPI.exportHeroParticles(heroName, skinSources, clips);
}

export async function applyHeroSound(
  heroName: string,
  slot: AbilitySlot,
  sourceFileName: string,
  params?: AbilitySoundParams
): Promise<ApplyHeroSoundResult> {
  const result = await window.electronAPI.applyHeroSound(heroName, slot, sourceFileName, params);
  useLockerOverviewStore.getState().invalidate();
  return result;
}

export async function revertHeroSound(
  heroName: string,
  slot: AbilitySlot
): Promise<ApplyHeroSoundResult> {
  const result = await window.electronAPI.revertHeroSound(heroName, slot);
  useLockerOverviewStore.getState().invalidate();
  return result;
}

export async function getActiveHeroSounds(heroName: string): Promise<ActiveHeroSound[]> {
  return window.electronAPI.getActiveHeroSounds(heroName);
}

export async function getHeroColorSupport(heroName: string): Promise<boolean> {
  return window.electronAPI.getHeroColorSupport(heroName);
}

export async function applyHeroColor(
  heroName: string,
  hue: number,
  saturation: number,
  brightness: number
): Promise<ApplyHeroColorResult> {
  const result = await window.electronAPI.applyHeroColor(heroName, hue, saturation, brightness);
  useLockerOverviewStore.getState().invalidate();
  return result;
}

/** Apply the rainbow prism (or a custom gradient) to a hero's ability VFX. In
 *  prism/gradient mode `hue` is the spectrum rotation (degrees); saturation/
 *  brightness scale the spectrum. A non-null `gradient` spec (preset name or
 *  `pos:hue:sat,...` stops) switches from the full rainbow to that ramp. */
export async function applyHeroPrism(
  heroName: string,
  hue: number,
  saturation: number,
  brightness: number,
  animated: boolean,
  gradient: string | null
): Promise<ApplyHeroPrismResult> {
  const result = await window.electronAPI.applyHeroPrism(
    heroName,
    hue,
    saturation,
    brightness,
    animated,
    gradient
  );
  useLockerOverviewStore.getState().invalidate();
  return result;
}

/** Render a fast PNG swatch of the recolor target as a data URL (live preview). */
export async function previewHeroColor(
  heroName: string,
  hue: number,
  saturation: number,
  brightness: number
): Promise<string> {
  return window.electronAPI.previewHeroColor(heroName, hue, saturation, brightness);
}

export async function revertHeroColor(heroName: string): Promise<ApplyHeroColorResult> {
  const result = await window.electronAPI.revertHeroColor(heroName);
  useLockerOverviewStore.getState().invalidate();
  return result;
}

export async function getActiveHeroColor(heroName: string): Promise<ActiveHeroColor | null> {
  return window.electronAPI.getActiveHeroColor(heroName);
}

/** Render (or fetch from cache) one animated trippy preview sprite: a PNG strip
 *  of `frames` tiles played as a flipbook. Pure pattern generation in the
 *  bundled vpkmerge; hero-independent and cheap (no VPK read). */
export async function previewTrippySprite(opts: TrippySpriteOptions): Promise<TrippySpriteResult> {
  return window.electronAPI.previewTrippySprite(opts);
}

/** Paint a hero's body/weapon materials with a procedural trippy pattern. */
export async function applyTrippySkin(
  heroName: string,
  paint: Partial<ActiveTrippySkin>
): Promise<ApplyTrippySkinResult> {
  const result = await window.electronAPI.applyTrippySkin(heroName, paint);
  useLockerOverviewStore.getState().invalidate();
  return result;
}

export async function revertTrippySkin(heroName: string): Promise<ApplyTrippySkinResult> {
  const result = await window.electronAPI.revertTrippySkin(heroName);
  useLockerOverviewStore.getState().invalidate();
  return result;
}

export async function getActiveTrippySkin(heroName: string): Promise<ActiveTrippySkin | null> {
  return window.electronAPI.getActiveTrippySkin(heroName);
}

/** Paint + animate a hero's ability VFX with a procedural trippy theme. Lands
 *  in the same one-recolor-per-hero set as applyHeroColor/applyHeroPrism. */
export async function applyTrippyVfx(
  heroName: string,
  choice: Partial<TrippyVfxChoice>
): Promise<ApplyTrippyVfxResult> {
  const result = await window.electronAPI.applyTrippyVfx(heroName, choice);
  useLockerOverviewStore.getState().invalidate();
  return result;
}

export async function getLockerOverview(): Promise<LockerOverview> {
  return window.electronAPI.getLockerOverview();
}

export async function getLockerCardThumbnails(): Promise<LockerCardThumbnail[]> {
  return window.electronAPI.getLockerCardThumbnails();
}

export async function clearLockerOverrides(scope: LockerClearScope): Promise<void> {
  await window.electronAPI.clearLockerOverrides(scope);
  useLockerOverviewStore.getState().invalidate();
}

export async function setModTags(modId: string, tags: Mod['tagOverrides'] | null): Promise<Mod> {
  return window.electronAPI.setModTags(modId, tags ?? null);
}

export async function setModGlobalType(
  modId: string,
  globalType: GlobalModType | null
): Promise<Mod> {
  return window.electronAPI.setModGlobalType(modId, globalType);
}

export async function setModIgnoreUpdates(
  modId: string,
  ignore: boolean
): Promise<Mod> {
  return window.electronAPI.setModIgnoreUpdates(modId, ignore);
}

export async function setModPriorityFolder(
  modId: string,
  priority: boolean
): Promise<Mod> {
  return withGameRunningWarning(() => window.electronAPI.setModPriorityFolder(modId, priority));
}

export async function setModsPriorityFolder(
  modIds: string[],
  priority: boolean
): Promise<Mod[]> {
  return withGameRunningWarning(() => window.electronAPI.setModsPriorityFolder(modIds, priority));
}

export async function backfillGameBananaFileId(
  modId: string,
  payload: { gameBananaFileId: number; fileDescription?: string; sourceFileName?: string }
): Promise<Mod> {
  return window.electronAPI.backfillGameBananaFileId(modId, payload);
}

export async function setModPriority(modId: string, priority: number): Promise<Mod> {
  return withGameRunningWarning(() => window.electronAPI.setModPriority(modId, priority));
}

export async function reorderMods(orderedIds: string[]): Promise<Mod[]> {
  return withGameRunningWarning(() => window.electronAPI.reorderMods(orderedIds));
}

export async function reorderPriorityMods(orderedIds: string[]): Promise<Mod[]> {
  return withGameRunningWarning(() => window.electronAPI.reorderPriorityMods(orderedIds));
}

export async function applyModToggleBatch(
  enableIds: string[],
  disableIds: string[]
): Promise<{ mods: Mod[]; failures: string[] }> {
  return withGameRunningWarning(() =>
    window.electronAPI.applyModToggleBatch(enableIds, disableIds)
  );
}

export async function swapModPriority(modIdA: string, modIdB: string): Promise<Mod[]> {
  return withGameRunningWarning(() => window.electronAPI.swapModPriority(modIdA, modIdB));
}

/** Import local sources with one exclusive mutation per source. Failures
 *  come back in `results` instead of throwing, so a bad file can't discard the
 *  ones that landed. */
export async function importCustomMods(
  items: ImportCustomModArgs[]
): Promise<ImportCustomModsBatchResult> {
  const galleries = new Set<string>();
  const compactItems = items.map(item => {
    const group = item.localGroupId ? `group:${item.localGroupId}`
      : item.localGroupBatchKey ? `batch:${item.localGroupBatchKey}` : undefined;
    if (!group || item.galleryImages === undefined) return item;
    const seen = galleries.has(group);
    galleries.add(group);
    return seen ? { ...item, galleryImages: [] } : item;
  });
  return withGameRunningWarning(() => window.electronAPI.importCustomMods({ items: compactItems }));
}

export const prepareLocalModImport = (path: string, requestId: string) => window.electronAPI.prepareLocalModImport(path, requestId);
export const releaseLocalModImport = (requestId: string) => window.electronAPI.releaseLocalModImport(requestId);
export const getLocalModGallery = (groupId: string) => window.electronAPI.getLocalModGallery(groupId);
export const setLocalModGallery = (groupId: string, images: string[]) => window.electronAPI.setLocalModGallery(groupId, images);
export const setModsNsfw = (modIds: string[], nsfw: boolean) => window.electronAPI.setModsNsfw(modIds, nsfw);

/** Subscribe to batch-import progress. Returns an unsubscribe function. */
export function onImportCustomModsProgress(
  callback: (progress: ImportCustomModsProgress) => void
): () => void {
  return window.electronAPI.onImportCustomModsProgress(callback);
}

export type { ImportCustomModArgs, ImportCustomModResult, ImportCustomModsBatchResult, ImportCustomModsProgress, LocalVariantGroupTarget, SetLocalVariantGroupResult };

/** Build a soul-container override VPK from a user GLB and install it as a
 *  tracked local mod. Returns the full enriched mod list after install. */
export async function importSoulContainerGlb(
  args: import('../types/electron').ImportSoulContainerGlbArgs
): Promise<Mod[]> {
  return window.electronAPI.importSoulContainerGlb(args);
}

/** Build the same soul-container override VPK as importSoulContainerGlb, but save
 *  it to disk via a native dialog instead of installing it. Resolves with
 *  `{ exported: false }` if the save dialog is cancelled. */
export async function exportSoulContainerGlb(
  args: import('../types/electron').ImportSoulContainerGlbArgs
): Promise<import('../types/foundry').VpkExportResult> {
  return window.electronAPI.exportSoulContainerGlb(args);
}

/** Build the soul-container for the given orientation and export its model to a
 *  GLB for the import preview. Returns the GLB as an ArrayBuffer + the resolved
 *  orientation label and fitted bounds. */
export async function previewSoulContainerGlb(
  args: import('../types/electron').PreviewSoulContainerGlbArgs
): Promise<{ glb: ArrayBuffer; orient: string; fitScale?: number; sourceSpan?: number; targetSpan?: number }> {
  const res = await window.electronAPI.previewSoulContainerGlb(args);
  const binary = atob(res.glbBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { glb: bytes.buffer, orient: res.orient, fitScale: res.fitScale, sourceSpan: res.sourceSpan, targetSpan: res.targetSpan };
}

/** Build a Spirit Urn override VPK from a user GLB and install it as a tracked
 *  local mod. Returns the full enriched mod list after install. */
export async function importSpiritUrnGlb(
  args: import('../types/electron').ImportSpiritUrnGlbArgs
): Promise<Mod[]> {
  return window.electronAPI.importSpiritUrnGlb(args);
}

/** Build the same Spirit Urn override VPK as importSpiritUrnGlb, but save it to
 *  disk via a native dialog instead of installing it. Resolves with
 *  `{ exported: false }` if the save dialog is cancelled. */
export async function exportSpiritUrnGlb(
  args: import('../types/electron').ImportSpiritUrnGlbArgs
): Promise<import('../types/foundry').VpkExportResult> {
  return window.electronAPI.exportSpiritUrnGlb(args);
}

/** Build the urn for the given orientation/span and export its model to a GLB
 *  for the import preview. Returns the GLB as an ArrayBuffer + the resolved
 *  orientation label and fitted bounds. */
export async function previewSpiritUrnGlb(
  args: import('../types/electron').PreviewSpiritUrnGlbArgs
): Promise<{ glb: ArrayBuffer; orient: string; fitScale?: number; sourceSpan?: number; targetSpan?: number }> {
  const res = await window.electronAPI.previewSpiritUrnGlb(args);
  const binary = atob(res.glbBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { glb: bytes.buffer, orient: res.orient, fitScale: res.fitScale, sourceSpan: res.sourceSpan, targetSpan: res.targetSpan };
}

export async function readGlbFile(glbPath: string): Promise<ArrayBuffer> {
  const glbBase64 = await window.electronAPI.readGlbFile(glbPath);
  const binary = atob(glbBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export async function readImageDataUrl(imagePath: string): Promise<string> {
  return window.electronAPI.readImageDataUrl(imagePath);
}

export async function readRendererAsset(relPath: string): Promise<string> {
  return window.electronAPI.readRendererAsset(relPath);
}

export async function getLockerModImages(): Promise<Record<string, string>> {
  return window.electronAPI.getLockerModImages();
}

export async function setLockerModImage(skinKey: string, source: string): Promise<string> {
  return window.electronAPI.setLockerModImage(skinKey, source);
}

export async function removeLockerModImage(skinKey: string): Promise<void> {
  return window.electronAPI.removeLockerModImage(skinKey);
}

export async function getLockerModImageFlags(): Promise<Record<string, boolean>> {
  return window.electronAPI.getLockerModImageFlags();
}

export async function setLockerModImageHideName(skinKey: string, hide: boolean): Promise<void> {
  return window.electronAPI.setLockerModImageHideName(skinKey, hide);
}

export async function fetchLockerImageDataUrl(url: string): Promise<string> {
  return window.electronAPI.fetchLockerImageDataUrl(url);
}

export async function getLockerModBackgrounds(): Promise<Record<string, string>> {
  return window.electronAPI.getLockerModBackgrounds();
}

export async function setLockerModBackground(skinKey: string, source: string): Promise<string> {
  return window.electronAPI.setLockerModBackground(skinKey, source);
}

export async function removeLockerModBackground(skinKey: string): Promise<void> {
  return window.electronAPI.removeLockerModBackground(skinKey);
}

export async function getLockerModBackgroundFlags(): Promise<Record<string, boolean>> {
  return window.electronAPI.getLockerModBackgroundFlags();
}

export async function setLockerModBackgroundHideName(skinKey: string, hide: boolean): Promise<void> {
  return window.electronAPI.setLockerModBackgroundHideName(skinKey, hide);
}

export async function getLockerModThumbnails(): Promise<Record<string, string>> {
  return window.electronAPI.getLockerModThumbnails();
}

export async function setLockerModThumbnail(skinKey: string, source: string): Promise<string> {
  return window.electronAPI.setLockerModThumbnail(skinKey, source);
}

export async function removeLockerModThumbnail(skinKey: string): Promise<void> {
  return window.electronAPI.removeLockerModThumbnail(skinKey);
}

export async function getLockerModThumbnailFlags(): Promise<Record<string, boolean>> {
  return window.electronAPI.getLockerModThumbnailFlags();
}

export async function setLockerModThumbnailHideName(skinKey: string, hide: boolean): Promise<void> {
  return window.electronAPI.setLockerModThumbnailHideName(skinKey, hide);
}

export async function getLockerModImageEdit(
  variant: LockerImageVariant,
  skinKey: string
): Promise<LockerImageEdit | null> {
  return window.electronAPI.getLockerModImageEdit(variant, skinKey);
}

export async function setLockerModImageEdit(
  variant: LockerImageVariant,
  skinKey: string,
  source: string,
  crop: CropRect
): Promise<void> {
  return window.electronAPI.setLockerModImageEdit(variant, skinKey, source, crop);
}

// Custom launcher/sidebar images and the app-wide wallpaper.
export async function getAppearanceImages(): Promise<Partial<Record<AppearanceImageKey, string>>> {
  return window.electronAPI.getAppearanceImages();
}

export async function setAppearanceImage(
  surface: AppearanceImageKey,
  source: string,
): Promise<string> {
  return window.electronAPI.setAppearanceImage(surface, source);
}

export async function setAppearanceWallpaperFromFile(
  filePath: string,
): Promise<SetAppearanceWallpaperResult> {
  return window.electronAPI.setAppearanceWallpaperFromFile(filePath);
}

export async function removeAppearanceImage(surface: AppearanceImageKey): Promise<void> {
  return window.electronAPI.removeAppearanceImage(surface);
}

export async function setAppearanceImageEdit(
  surface: AppearanceSurface,
  source: string,
  crop: CropRect,
): Promise<void> {
  return window.electronAPI.setAppearanceImageEdit(surface, source, crop);
}

export async function getAppearanceImageEdit(
  surface: AppearanceSurface,
): Promise<LockerImageEdit | null> {
  return window.electronAPI.getAppearanceImageEdit(surface);
}

export async function mergeMods(args: MergeModsArgs): Promise<Mod> {
  return withGameRunningWarning(() => window.electronAPI.mergeMods(args));
}

export async function unmergeMod(mergedModId: string): Promise<UnmergeModResult> {
  return withGameRunningWarning(() => window.electronAPI.unmergeMod(mergedModId));
}

export async function extractMergeSource(
  mergedModId: string,
  sourceFileName: string,
): Promise<ExtractMergeSourceResult> {
  return withGameRunningWarning(() => window.electronAPI.extractMergeSource(mergedModId, sourceFileName));
}

export async function addMergeSources(
  mergedModId: string,
  addModIds: string[],
  strict = false,
): Promise<AddMergeSourcesResult> {
  return withGameRunningWarning(() => window.electronAPI.addMergeSources(mergedModId, addModIds, strict));
}

/** Swap absorbed merge sources for freshly downloaded replacements and rebuild
 *  the merge in one pass. Each replacement inherits the retired source's
 *  merge-time priority and enabled state. */
export async function replaceMergeSources(
  mergedModId: string,
  replacements: MergeSourceReplacement[],
  strict = false,
): Promise<ReplaceMergeSourcesResult> {
  return withGameRunningWarning(() =>
    window.electronAPI.replaceMergeSources(mergedModId, replacements, strict),
  );
}

export type {
  UnmergeModResult,
  ExtractMergeSourceResult,
  AddMergeSourcesResult,
  MergeSourceReplacement,
  ReplaceMergeSourcesResult,
};

/** Imprint a single installed VPK in place with a self-identifying addoninfo.txt
 *  embed (path B). Surfaces the game-running warning toast on a loaded-mod
 *  refusal, like the other in-place mutations. */
export async function imprintOneMod(modId: string): Promise<Mod> {
  return withGameRunningWarning(() => window.electronAPI.imprintOneMod(modId));
}

/** Rewrite a mod's stale hero models in place. Resolves to how many were healed. */
export async function healModAttachments(modId: string): Promise<number> {
  return withGameRunningWarning(() => window.electronAPI.healModAttachments(modId));
}

/** Retroactively imprint the whole installed library in place. Loaded mods are
 *  skipped and reported; per-mod failures are collected (never thrown). */
export async function imprintAllInstalled(): Promise<ImprintAllInstalledResult> {
  return withGameRunningWarning(() => window.electronAPI.imprintAllInstalled());
}

/** Subscribe to bulk-imprint progress ticks; returns an unsubscribe function. */
export function onImprintAllInstalledProgress(
  callback: (progress: ImprintInstalledProgress) => void
): () => void {
  return window.electronAPI.onImprintAllInstalledProgress(callback);
}

/** No-network dry-run: classify every installed mod into imprint buckets without
 *  mutating any file. Drives the pre-commit confirmation before a bulk imprint. */
export async function imprintPreflight(): Promise<ImprintPreflightResult> {
  return withGameRunningWarning(() => window.electronAPI.imprintPreflight());
}

/** Read the full embedded imprint (addoninfo.txt plus the grimoire_meta.json
 *  merge companion when present) of one installed VPK. Strictly read-only and
 *  offline; resolves null when the file carries no valid Grimoire imprint. */
export async function readImprintDetails(modId: string): Promise<ImprintDetails | null> {
  return window.electronAPI.readImprintDetails(modId);
}

/** Read-only recognition check for the import dialog: peek at an arbitrary
 *  absolute .vpk path (before it's imported) for a recoverable Grimoire
 *  embed. Resolves null when the path isn't a readable .vpk or carries no
 *  valid embed. */
export async function peekImprint(filePath: string): Promise<PeekImprintResult | null> {
  return window.electronAPI.peekImprint(filePath);
}

export type { ImprintAllInstalledResult, ImprintInstalledProgress, ImprintPreflightResult, ImprintDetails, PeekImprintResult };

// =====================
// Launch API
// =====================

export interface VanillaStashStatus {
  active: boolean;
  startedAt?: string;
  modCount?: number;
}

export interface VanillaRestoreResult {
  restored: number;
  skipped: number;
  failed: string[];
}

export type { GameRunningStatus };

export interface StopGameResult {
  wasRunning: boolean;
  stopped: boolean;
  restoreResult?: VanillaRestoreResult;
}

export async function launchModded(): Promise<void> {
  return window.electronAPI.launchModded();
}

export async function launchWithoutPerformance(): Promise<void> {
  return window.electronAPI.launchWithoutPerformance();
}

export async function launchVanilla(): Promise<void> {
  return window.electronAPI.launchVanilla();
}

export async function getGameRunningStatus(): Promise<GameRunningStatus> {
  return window.electronAPI.getGameRunningStatus();
}

export async function stopGame(): Promise<StopGameResult> {
  return window.electronAPI.stopGame();
}

export async function getVanillaStashStatus(): Promise<VanillaStashStatus> {
  return window.electronAPI.getVanillaStashStatus();
}

export async function restoreVanillaStash(): Promise<VanillaRestoreResult> {
  return window.electronAPI.restoreVanillaStash();
}

export function onVanillaRestoreComplete(
  callback: (result: VanillaRestoreResult) => void
): () => void {
  return window.electronAPI.onVanillaRestoreComplete(callback);
}

// GameBanana
// Tab navigation can resume a page whose original IPC request is still pending.
const pendingBrowseRequests = new Map<string, Promise<GameBananaModsResponse>>();

export async function browseMods(
  page: number,
  perPage: number,
  search?: string,
  section?: string,
  categoryId?: number,
  sort?: string,
  submitterId?: number
): Promise<GameBananaModsResponse> {
  const args = { page, perPage, search, section, categoryId, sort, submitterId };
  const key = JSON.stringify(args);
  const pending = pendingBrowseRequests.get(key);
  if (pending) return pending;
  const request = window.electronAPI.browseMods(args);
  pendingBrowseRequests.set(key, request);
  try { return await request; }
  finally { if (pendingBrowseRequests.get(key) === request) pendingBrowseRequests.delete(key); }
}

export async function getModFileList(modId: number, section?: string): Promise<GameBananaModFileList> {
  return window.electronAPI.getModFileList({ modId, section });
}

export async function getModDetails(
  modId: number,
  section?: string,
  options: { includeSubmitter?: boolean } = {}
): Promise<GameBananaModDetails> {
  const details = await window.electronAPI.getModDetails({ modId, section, ...options });
  if (details.requirements) {
    const { useRequirementsStore } = await import('../stores/requirementsStore');
    useRequirementsStore.getState().remember({ id: modId, section: section ?? 'Mod' }, details.requirements);
  }
  return details;
}

export async function getModComments(modId: number, section?: string, page = 1): Promise<GameBananaCommentsResponse> {
  return window.electronAPI.getModComments({ modId, section, page });
}

export async function getModUpdates(modId: number, section?: string, page = 1): Promise<GameBananaModUpdatesResponse> {
  return window.electronAPI.getModUpdates({ modId, section, page });
}

export async function getSubmitterLinks(memberId: number): Promise<GameBananaArtistLink[]> {
  return window.electronAPI.getSubmitterLinks(memberId);
}

export async function downloadMod(
  modId: number,
  fileId: number,
  fileName: string,
  section?: string,
  categoryId?: number,
  modName?: string,
  isReplacement?: boolean,
  replacementModIds?: string[]
): Promise<void> {
  return withGameRunningWarning(() =>
    window.electronAPI.downloadMod({ modId, fileId, fileName, section, categoryId, modName, isReplacement, replacementModIds })
  );
}

export function startModUpdates(args: StartModUpdatesArgs): Promise<void> {
  return withGameRunningWarning(() => window.electronAPI.startModUpdates(args));
}

export function getModUpdateState(): Promise<ModUpdateState> {
  return window.electronAPI.getModUpdateState();
}

export function onModUpdateStateUpdated(callback: (state: ModUpdateState) => void): () => void {
  return window.electronAPI.onModUpdateStateUpdated(callback);
}

export function chooseModUpdateReplacement(args: ChooseModUpdateReplacementArgs): Promise<void> {
  return withGameRunningWarning(() => window.electronAPI.chooseModUpdateReplacement(args));
}

export function removeModUpdateRequest(requestId: string): Promise<void> {
  return window.electronAPI.removeModUpdateRequest(requestId);
}

export async function getGamebananaSections(): Promise<GameBananaSection[]> {
  return window.electronAPI.getGameBananaSections();
}

export async function getGamebananaCategories(
  categoryModelName: string,
  options: { revalidate?: boolean } = {}
): Promise<GameBananaCategoryNode[]> {
  return window.electronAPI.getGameBananaCategories({ categoryModelName, ...options });
}

export async function getCollection(collectionId: number): Promise<GameBananaCollection> {
  return window.electronAPI.getCollection({ collectionId });
}

export async function getCollectionItems(
  collectionId: number,
  page = 1
): Promise<GameBananaCollectionItemsResponse> {
  return window.electronAPI.getCollectionItems({ collectionId, page });
}

export async function cleanupAddons(): Promise<{
  removedArchives: number;
}> {
  return window.electronAPI.cleanupAddons();
}

export async function getGameinfoStatus(): Promise<GameinfoStatus> {
  return window.electronAPI.getGameinfoStatus();
}

export async function fixGameinfo(): Promise<GameinfoStatus> {
  return window.electronAPI.fixGameinfo();
}

export async function getPerformanceConfigStatus(): Promise<PerformanceConfigStatus> {
  return window.electronAPI.getPerformanceConfigStatus();
}

export const getHardwareProfile = () => window.electronAPI.getHardwareProfile();
export const diagnosePerformanceSetup = () => window.electronAPI.diagnosePerformanceSetup();
export const exportPerformanceSetupCode = () => window.electronAPI.exportPerformanceSetupCode();
export const previewPerformanceSetupImport = (code: string) => window.electronAPI.previewPerformanceSetupImport(code);
export const getComplockCatalog = (force?: boolean) => window.electronAPI.getComplockCatalog(force);
export const getComplockSetup = () => window.electronAPI.getComplockSetup();
export const previewComplockInstall = (request: CompLockInstallRequest) =>
  window.electronAPI.previewComplockInstall(request);
export const previewPausedComplockModules = (componentIds: string[]) =>
  window.electronAPI.previewPausedComplockModules(componentIds);
export const commitComplockPlan = (id: string, approvedFingerprints?: string[]) =>
  window.electronAPI.commitComplockPlan(id, approvedFingerprints);
export const cancelComplockPlan = (id: string) => window.electronAPI.cancelComplockPlan(id);
export const chooseComplockHud = (id: string, ownership: HudOwnership) => window.electronAPI.chooseComplockHud(id, ownership);
export const adoptComplockInstall = (hudOwnership?: HudOwnership, replaceChangedToken?: string) =>
  window.electronAPI.adoptComplockInstall(hudOwnership, replaceChangedToken);
export const archiveExternalComplockLedger = (token: string) =>
  window.electronAPI.archiveExternalComplockLedger(token);
export const importComplockPackZip = (hudOwnership?: HudOwnership) =>
  window.electronAPI.importComplockPackZip(hudOwnership);
export const setComplockEnabled = (componentId: string, enabled: boolean) =>
  window.electronAPI.setComplockEnabled(componentId, enabled);
export const resolveHudOwnership = (ownership: HudOwnership, variantId?: string, approvedFingerprints?: string[]) =>
  window.electronAPI.resolveHudOwnership(ownership, variantId, approvedFingerprints);
export const pinComplockRevision = (componentId: string, pinned: boolean) =>
  window.electronAPI.pinComplockRevision(componentId, pinned);
export const rollbackComplockUpdate = (expectedId?: string) => window.electronAPI.rollbackComplockUpdate(expectedId);
export const checkComplockUpdates = (force?: boolean) => window.electronAPI.checkComplockUpdates(force);
export const previewComplockUpdates = (componentIds?: string[], restore?: boolean) =>
  window.electronAPI.previewComplockUpdates(componentIds, restore);
// A reviewed update must use its original token. The convenience IPC methods
// create a fresh plan, so reserve those for callers without an open review.
type ReviewedUpdate = { planId: string; approvedFingerprints: string[] };
export const updateComplockComponents = (selection?: string[] | ReviewedUpdate) =>
  selection && !Array.isArray(selection)
    ? commitComplockPlan(selection.planId, selection.approvedFingerprints)
    : window.electronAPI.updateComplockComponents(selection);
export const updateAndRestorePatchPausedModules = (selection?: string[] | ReviewedUpdate) =>
  selection && !Array.isArray(selection)
    ? commitComplockPlan(selection.planId, selection.approvedFingerprints)
    : window.electronAPI.updateAndRestorePatchPausedModules(selection);
export const runPatchGuard = () => window.electronAPI.runPatchGuard();
export const setPatchGuardPolicy = (policy: PatchPolicy) => window.electronAPI.setPatchGuardPolicy(policy);
export const previewPerformancePlan = (request?: import('../types/performance').PerformancePlanRequest) =>
  window.electronAPI.previewPerformancePlan(request);
export const previewExactPerformancePlan = (planId: string) => window.electronAPI.previewExactPerformancePlan(planId);
export const commitPerformancePlan = (planId: string) => window.electronAPI.commitPerformancePlan(planId);
export const getPerformanceUpstreamDiff = (presetId: string, bundledOnly = false, draft?: import('../types/performance').PerformancePlanRequest) =>
  window.electronAPI.getPerformanceUpstreamDiff(presetId, bundledOnly, draft);
export const getPerformanceHistory = () => window.electronAPI.getPerformanceHistory();
export const undoLastPerformanceChange = (id?: string) => window.electronAPI.undoLastPerformanceChange(id);
export const restoreLastWorkingPerformanceSetup = () => window.electronAPI.restoreLastWorkingPerformanceSetup();
export const restorePerformanceHistoryEntry = (id: string) => window.electronAPI.restorePerformanceHistoryEntry(id);
export const repairPerformanceWithShield = () => window.electronAPI.repairPerformanceWithShield();

export async function listPerformancePresets(): Promise<PerformancePresetSummary[]> {
  return window.electronAPI.listPerformancePresets();
}

export async function applyPerformanceConfig(
  presetId?: string,
  optIns?: string[],
  version?: string | null,
  restoreVideo?: boolean,
  videoVariant?: string | null
): Promise<PerformanceConfigStatus> {
  return window.electronAPI.applyPerformanceConfig(presetId, optIns, version, restoreVideo, videoVariant);
}

export async function removePerformanceConfig(): Promise<PerformanceConfigStatus> {
  return window.electronAPI.removePerformanceConfig();
}

export async function resetPerformanceConfigOverrides(
  presetId?: string,
  optIns?: string[],
  version?: string | null,
  videoVariant?: string | null
): Promise<PerformanceConfigStatus> {
  return window.electronAPI.resetPerformanceConfigOverrides(presetId, optIns, version, videoVariant);
}

export async function setPerformanceConvarOverride(
  key: string,
  value: string | null
): Promise<PerformanceConfigStatus> {
  return window.electronAPI.setPerformanceConvarOverride(key, value);
}

export async function setPerformanceConvarOverrideEnabled(
  key: string,
  enabled: boolean
): Promise<PerformanceConfigStatus> {
  return window.electronAPI.setPerformanceConvarOverrideEnabled(key, enabled);
}

export async function reapplyWipedPerformanceConfig(): Promise<PerformanceConfigStatus> {
  return window.electronAPI.reapplyWipedPerformanceConfig();
}

export async function restorePerformanceConfigBackup(): Promise<PerformanceConfigStatus> {
  return window.electronAPI.restorePerformanceConfigBackup();
}

export async function getPerformanceLatestInfo(presetId: string): Promise<PerformanceLatestInfo> {
  return window.electronAPI.getPerformanceLatestInfo(presetId);
}

export async function checkPerformanceLatest(
  presetId: string,
  force?: boolean
): Promise<PerformanceLatestInfo> {
  return window.electronAPI.checkPerformanceLatest(presetId, force);
}

export async function openPerformanceConfigFile(): Promise<void> {
  return window.electronAPI.openPerformanceConfigFile();
}

export async function listEditorCandidates(): Promise<EditorCandidate[]> {
  return window.electronAPI.listEditorCandidates();
}

export async function openModsFolder(): Promise<void> {
  return window.electronAPI.openModsFolder();
}

export async function openGameFolder(): Promise<void> {
  return window.electronAPI.openGameFolder();
}

// Diagnostics
export async function buildDiagnosticReport(
  description: string,
  options?: { includeFullLog?: boolean; crashReportIds?: string[] },
): Promise<string> {
  return window.electronAPI.diagnostics.buildReport(description, options);
}

// Dialog helper for Settings page
export async function showOpenDialog(options: {
  directory?: boolean;
  title?: string;
  defaultPath?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}): Promise<string | null> {
  return window.electronAPI.showOpenDialog(options);
}

/** Multi-select open dialog. Resolves to [] when the user cancels. */
export async function showOpenDialogMulti(options: {
  title?: string;
  defaultPath?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}): Promise<string[]> {
  return window.electronAPI.showOpenDialogMulti(options);
}

export async function showSaveDialog(options: {
  title?: string;
  defaultPath?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}): Promise<string | null> {
  return window.electronAPI.showSaveDialog(options);
}

export async function revealPath(targetPath: string): Promise<void> {
  return window.electronAPI.revealPath(targetPath);
}

// =====================
// Conflicts API
// =====================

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
   *  (after subtracting any individually ignored files). Undefined for
   *  `priority` conflicts. */
  files?: string[];
}

// Conflict detection re-parses every enabled VPK on the main process, so
// firing it twice for the same store update (Sidebar badge + Installed
// page) doubled the freeze window. Concurrent callers share the in-flight
// promise; mutations or fresh scans retire any pre-mutation promise so a
// post-mutation caller never reuses outdated results.
let conflictsInFlight: Promise<ModConflict[]> | null = null;

export function invalidateConflictsInFlight(): void {
  conflictsInFlight = null;
}

export async function getConflicts(opts?: { fresh?: boolean }): Promise<ModConflict[]> {
  if (!opts?.fresh && conflictsInFlight) return conflictsInFlight;
  const promise = window.electronAPI.getConflicts();
  conflictsInFlight = promise;
  promise.finally(() => {
    if (conflictsInFlight === promise) conflictsInFlight = null;
  });
  return promise;
}

export async function getIgnoredConflicts(): Promise<string[]> {
  return window.electronAPI.getIgnoredConflicts();
}

export async function ignoreConflict(modA: string, modB: string): Promise<string[]> {
  const result = await window.electronAPI.ignoreConflict(modA, modB);
  invalidateConflictsInFlight();
  return result;
}

export async function unignoreConflict(modA: string, modB: string): Promise<string[]> {
  const result = await window.electronAPI.unignoreConflict(modA, modB);
  invalidateConflictsInFlight();
  return result;
}

export async function getIgnoredConflictFiles(): Promise<Record<string, string[]>> {
  return window.electronAPI.getIgnoredConflictFiles();
}

export async function ignoreConflictFile(
  ignoreKey: string,
  filePath: string
): Promise<Record<string, string[]>> {
  const result = await window.electronAPI.ignoreConflictFile(ignoreKey, filePath);
  invalidateConflictsInFlight();
  return result;
}

// filePath === null clears the whole pair entry, not just one path.
export async function unignoreConflictFile(
  ignoreKey: string,
  filePath: string | null
): Promise<Record<string, string[]>> {
  const result = await window.electronAPI.unignoreConflictFile(ignoreKey, filePath);
  invalidateConflictsInFlight();
  return result;
}

export async function getIgnoredConflictFilesGlobal(): Promise<string[]> {
  return window.electronAPI.getIgnoredConflictFilesGlobal();
}

export async function ignoreConflictFileGlobal(filePath: string): Promise<string[]> {
  const result = await window.electronAPI.ignoreConflictFileGlobal(filePath);
  invalidateConflictsInFlight();
  return result;
}

export async function unignoreConflictFileGlobal(filePath: string): Promise<string[]> {
  const result = await window.electronAPI.unignoreConflictFileGlobal(filePath);
  invalidateConflictsInFlight();
  return result;
}

export async function getIgnoredConflictMods(): Promise<string[]> {
  return window.electronAPI.getIgnoredConflictMods();
}

export async function ignoreConflictMod(identity: string): Promise<string[]> {
  const result = await window.electronAPI.ignoreConflictMod(identity);
  invalidateConflictsInFlight();
  return result;
}

export async function unignoreConflictMod(identity: string): Promise<string[]> {
  const result = await window.electronAPI.unignoreConflictMod(identity);
  invalidateConflictsInFlight();
  return result;
}

/** Build the ignored-list key for a pair of mod ids or stable identities.
 *  Mirrors the backend helper so the renderer can match locally without an
 *  extra IPC roundtrip. */
export function conflictPairKey(a: string, b: string): string {
  return a < b ? `${a}::${b}` : `${b}::${a}`;
}

// =====================
// Profiles API
// =====================

// Profile wire types are single-sourced in types/electron.ts; re-exported
// here to preserve this module's existing import surface.
export type { Profile, ProfileMod, ProfileCrosshairSettings, ApplyProfileResult } from '../types/electron';
import type { GameinfoStatus, Profile, ProfileCrosshairSettings, ApplyProfileResult, PerformanceConfigStatus, PerformancePresetSummary, PerformanceLatestInfo, EditorCandidate, LockerImageVariant, LockerImageEdit, CropRect } from '../types/electron';

export async function getProfiles(): Promise<Profile[]> {
  return window.electronAPI.getProfiles();
}

export async function createProfile(name: string, crosshairSettings?: ProfileCrosshairSettings): Promise<Profile> {
  const { useAppStore } = await import('../stores/appStore');
  const created = await window.electronAPI.createProfile(name, crosshairSettings, useAppStore.getState().captureProfileShuffle());
  useAppStore.getState().setActiveProfileId(created.id);
  useProfilesStore.getState().invalidate();
  return created;
}

export async function createProfileFromGameBananaIds(
  name: string,
  gameBananaIds: number[]
): Promise<Profile> {
  const created = await window.electronAPI.createProfileFromGameBananaIds({ name, gameBananaIds });
  useProfilesStore.getState().invalidate();
  return created;
}

export async function updateProfile(profileId: string, crosshairSettings?: ProfileCrosshairSettings): Promise<Profile> {
  const { useAppStore } = await import('../stores/appStore');
  const updated = await window.electronAPI.updateProfile(profileId, crosshairSettings, useAppStore.getState().captureProfileShuffle());
  useProfilesStore.getState().invalidate();
  return updated;
}

export async function applyProfile(profileId: string): Promise<ApplyProfileResult> {
  const result = await withGameRunningWarning(() => window.electronAPI.applyProfile(profileId));
  const { useAppStore } = await import('../stores/appStore');
  useAppStore.getState().restoreProfileShuffle(result.profile.shuffle);
  useAppStore.getState().setActiveProfileId(profileId);
  useLockerOverviewStore.getState().invalidate();
  invalidateConflictsInFlight();
  if (result.profile.locker) {
    const { clearEffectDrafts, foundryDraftScope } = await import('./foundryDrafts');
    try { clearEffectDrafts(localStorage, foundryDraftScope(useAppStore.getState().settings)); } catch { /* Storage may be unavailable. */ }
  }
  return result;
}

export async function deleteProfile(profileId: string): Promise<void> {
  await window.electronAPI.deleteProfile(profileId);
  useProfilesStore.getState().invalidate();
}

export async function renameProfile(profileId: string, newName: string): Promise<Profile> {
  const renamed = await window.electronAPI.renameProfile(profileId, newName);
  useProfilesStore.getState().invalidate();
  return renamed;
}

export async function reorderProfiles(orderedIds: string[]): Promise<Profile[]> {
  const reordered = await window.electronAPI.reorderProfiles(orderedIds);
  useProfilesStore.getState().setProfiles(reordered);
  return reordered;
}

export async function removeProfileCrosshair(profileId: string): Promise<Profile> {
  const updated = await window.electronAPI.removeProfileCrosshair(profileId);
  useProfilesStore.getState().invalidate();
  return updated;
}

// =====================
// Portable Profile API
// =====================

import type {
  PortableProfile,
  PortableExportResult,
  PortableResolutionReport,
  PortableResolvedMod,
} from '../types/portableProfile';

export async function exportPortableProfile(profileId: string): Promise<PortableExportResult> {
  return window.electronAPI.exportPortableProfile(profileId);
}

export async function parsePortableProfile(input: string): Promise<PortableProfile> {
  return window.electronAPI.parsePortableProfile(input);
}

export async function resolvePortableProfile(profile: PortableProfile): Promise<PortableResolutionReport> {
  return window.electronAPI.resolvePortableProfile(profile);
}

export async function finalizePortableImport(args: {
  profile: PortableProfile;
  resolved: PortableResolvedMod[];
}): Promise<Profile> {
  const created = await window.electronAPI.finalizePortableImport(args);
  useProfilesStore.getState().invalidate();
  return created;
}

// =====================
// Snapshots API
// =====================

import type { SnapshotSummary, SnapshotTrigger } from '../types/snapshot';

export async function createSnapshot(trigger: SnapshotTrigger): Promise<SnapshotSummary> {
  return window.electronAPI.snapshots.create(trigger);
}

export async function listSnapshots(): Promise<SnapshotSummary[]> {
  return window.electronAPI.snapshots.list();
}

export async function loadSnapshot(snapshotId: string): Promise<string> {
  return window.electronAPI.snapshots.load(snapshotId);
}

export async function deleteSnapshot(snapshotId: string): Promise<void> {
  return window.electronAPI.snapshots.delete(snapshotId);
}

// =====================
// Grimoire Social API
// =====================

import type {
  AuthProvider as SocialAuthProvider,
  LikeResponse as SocialLikeResponse,
  ListProfilesResponse as SocialListProfilesResponse,
  MeResponse as SocialMeResponse,
  ProfileDetail as SocialProfileDetail,
  ProfileSort as SocialProfileSort,
  ProfileTag as SocialProfileTag,
  PublishRequest as SocialPublishRequest,
  PublishResponse as SocialPublishResponse,
  ReportRequest as SocialReportRequest,
  UpdateProfileRequest as SocialUpdateProfileRequest,
  UpdateProfileContentsRequest as SocialUpdateProfileContentsRequest,
  UpdateProfileResponse as SocialUpdateProfileResponse,
} from '@grimoire/social-types';
import {
  PROFILE_TAGS,
  MAX_PROFILE_TAGS,
  suggestTagsFromMods,
} from '@grimoire/social-types';
import type { SocialSessionStatus } from '../types/social';

export {
  PROFILE_TAGS,
  MAX_PROFILE_TAGS,
  suggestTagsFromMods,
};

export type {
  SocialAuthProvider,
  SocialLikeResponse,
  SocialListProfilesResponse,
  SocialMeResponse,
  SocialProfileDetail,
  SocialProfileSort,
  SocialProfileTag,
  SocialPublishRequest,
  SocialPublishResponse,
  SocialReportRequest,
  SocialUpdateProfileRequest,
  SocialUpdateProfileContentsRequest,
  SocialUpdateProfileResponse,
  SocialSessionStatus,
};

export async function getSocialSessionStatus(): Promise<SocialSessionStatus> {
  return window.electronAPI.social.getSessionStatus();
}

export async function getSocialAuthProviders(): Promise<SocialAuthProvider[]> {
  return window.electronAPI.social.getAuthProviders();
}

export async function socialLogin(provider?: SocialAuthProvider): Promise<SocialSessionStatus> {
  return window.electronAPI.social.login(provider);
}

export async function socialLinkProvider(provider: SocialAuthProvider): Promise<SocialSessionStatus> {
  return window.electronAPI.social.linkProvider(provider);
}

export async function socialUnlinkProvider(provider: SocialAuthProvider): Promise<SocialSessionStatus> {
  return window.electronAPI.social.unlinkProvider(provider);
}

export async function socialCancelLogin(): Promise<void> {
  return window.electronAPI.social.cancelLogin();
}

export async function socialLogout(): Promise<SocialSessionStatus> {
  return window.electronAPI.social.logout();
}

export async function socialMe(): Promise<SocialMeResponse> {
  return window.electronAPI.social.me();
}

export async function socialListProfiles(args?: {
  sort?: SocialProfileSort;
  hero?: string;
  tags?: SocialProfileTag[];
  q?: string;
  hideNsfw?: boolean;
  page?: number;
}): Promise<SocialListProfilesResponse> {
  return window.electronAPI.social.listProfiles(args);
}

export async function socialGetProfile(id: string): Promise<SocialProfileDetail> {
  return window.electronAPI.social.getProfile(id);
}

export async function socialPublish(body: SocialPublishRequest): Promise<SocialPublishResponse> {
  return window.electronAPI.social.publish(body);
}

export async function socialUpdateProfile(
  id: string,
  body: SocialUpdateProfileRequest
): Promise<SocialUpdateProfileResponse> {
  return window.electronAPI.social.updateProfile(id, body);
}

export async function socialLike(id: string): Promise<SocialLikeResponse> {
  return window.electronAPI.social.like(id);
}

export async function socialUpdateProfileContents(
  id: string,
  body: SocialUpdateProfileContentsRequest
): Promise<SocialUpdateProfileResponse> {
  return window.electronAPI.social.updateProfileContents(id, body);
}

export async function socialUnlike(id: string): Promise<SocialLikeResponse> {
  return window.electronAPI.social.unlike(id);
}

export async function socialReport(id: string, body: SocialReportRequest): Promise<void> {
  return window.electronAPI.social.report(id, body);
}

export async function socialDeleteProfile(id: string): Promise<void> {
  return window.electronAPI.social.deleteProfile(id);
}

export async function socialDeleteAccount(): Promise<SocialSessionStatus> {
  return window.electronAPI.social.deleteAccount();
}

export function socialOnSessionChanged(
  callback: (status: SocialSessionStatus) => void
): () => void {
  return window.electronAPI.social.onSessionChanged(callback);
}

// =====================
// Language packs API
// =====================

export type { DownloadedLocale, LocaleManifest };

/** Fetch the language index from GitHub `main` (falls back to the bundled copy). */
export async function getLocaleManifest(): Promise<LocaleManifest> {
  return window.electronAPI.locales.getManifest();
}

/** Languages already downloaded and cached to disk. */
export async function listDownloadedLocales(): Promise<DownloadedLocale[]> {
  return window.electronAPI.locales.listDownloaded();
}

/** Download a language's catalog from GitHub and cache it for offline use. */
export async function downloadLocale(languageCode: string): Promise<DownloadedLocale> {
  return window.electronAPI.locales.download(languageCode);
}

/** Re-fetch downloaded catalogs, returning only the ones whose content changed. */
export async function refreshDownloadedLocales(): Promise<DownloadedLocale[]> {
  return window.electronAPI.locales.refresh();
}

// ── Deadworks custom-server browser ──
import type {
  DeadworksServer,
  DeadworksContentItem,
  DeadworksConnectResult,
  DeadworksConnectProgress,
  DeadworksRelayStats,
} from '../types/deadworks';

export type {
  DeadworksServer,
  DeadworksContentItem,
  DeadworksConnectResult,
  DeadworksConnectProgress,
  DeadworksRelayStats,
};

export async function deadworksGetRelayUrl(): Promise<string> {
  return window.electronAPI.deadworksGetRelayUrl();
}

export async function deadworksListServers(): Promise<DeadworksServer[]> {
  return window.electronAPI.deadworksListServers();
}

export async function deadworksServerContent(serverId: string): Promise<DeadworksContentItem[]> {
  return window.electronAPI.deadworksServerContent(serverId);
}

export async function deadworksRelayStats(): Promise<DeadworksRelayStats | null> {
  return window.electronAPI.deadworksRelayStats();
}

export async function deadworksPingServer(addr: string): Promise<number> {
  return window.electronAPI.deadworksPingServer(addr);
}

export async function deadworksConnect(serverId: string, addr: string, serverName: string): Promise<DeadworksConnectResult> {
  return window.electronAPI.deadworksConnect(serverId, addr, serverName);
}

export function deadworksOnDownloadProgress(
  callback: (p: DeadworksConnectProgress) => void
): () => void {
  return window.electronAPI.onDeadworksDownloadProgress(callback);
}

// ── Foundry (asset catalog browse) ───────────────────────────────────────────
export async function foundryHeroes(): Promise<import('../types/foundry').HeroInfo[]> {
  return window.electronAPI.foundry.heroes();
}

export async function foundryTextures(
  filters?: import('../types/foundry').TextureFilters
): Promise<import('../types/foundry').TextureEntry[]> {
  return window.electronAPI.foundry.textures(filters);
}

export async function foundryThumbnails(
  category: import('../types/foundry').TextureCategory
): Promise<import('../types/foundry').TextureGridItem[]> {
  return window.electronAPI.foundry.ensureThumbnails(category);
}

export async function foundryVoicelines(
  filters?: import('../types/foundry').VoicelineFilters
): Promise<import('../types/foundry').VoiceLine[]> {
  return window.electronAPI.foundry.voicelines(filters);
}

export async function foundryHeroSounds(
  filters?: import('../types/foundry').HeroSoundFilters
): Promise<import('../types/foundry').HeroSound[]> {
  return window.electronAPI.foundry.heroSounds(filters);
}

export async function foundryFullImage(
  category: import('../types/foundry').TextureCategory,
  entryPath: string
): Promise<string | null> {
  return window.electronAPI.foundry.fullImage(category, entryPath);
}

export async function foundryVoiceclip(vsndPath: string): Promise<string | null> {
  return window.electronAPI.foundry.voiceclip(vsndPath);
}

export async function foundryExportAsset(request: import('../types/foundry').FoundryAssetExportRequest): Promise<import('../types/foundry').VpkExportResult> {
  return window.electronAPI.foundry.exportAsset(request);
}

export async function foundryWarmCache(): Promise<void> {
  return window.electronAPI.foundry.warmCache();
}

/** Bake the given hero ability-VFX effect into a standalone addon VPK and prompt
 *  the user to save it to disk (instead of applying it into the mod manager).
 *  Resolves with `{ exported: false }` if the save dialog is cancelled. */
export async function foundryExportHeroEffect(
  req: import('../types/foundry').HeroEffectExportRequest
): Promise<import('../types/foundry').VpkExportResult> {
  return window.electronAPI.foundry.exportHeroEffect(req);
}

/** Swap a hero gameplay sound event's audio with a user MP3 and install the
 *  result as a managed local mod. Resolves with the refreshed installed mod list
 *  (the new swap appears under the hero, tagged as a Foundry sound swap). */
export async function foundrySwapSound(
  req: import('../types/foundry').HeroSoundSwapRequest
): Promise<import('../types/mod').Mod[]> {
  return window.electronAPI.foundry.swapSound(req);
}

export function reviewModCompatibility(): Promise<import('./modCompatibility').CompatibilityReview[]> {
  return window.electronAPI.reviewModCompatibility();
}

export function repairModCompatibility(modId: string): Promise<import('./modCompatibility').CompatibilityRepairResult> {
  return withGameRunningWarning(() => window.electronAPI.repairModCompatibility(modId));
}
