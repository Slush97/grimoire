import { isLocalMod } from '../../../src/lib/localVariantEligibility';
import { ipcMain, shell } from 'electron';
import { modSafetySnapshot } from '../services/modSafety';
import { checkOutdatedVdata, outdatedVdataSnapshot, staleModelsSnapshot } from '../services/vdataCheck';
import { healModAttachments } from '../services/attachmentHeal';
import { repairModCompatibility, reviewModCompatibility } from '../services/compatibilityHeal';
import { importDisabledVpk, prepareLocalImport, getPreparedLocalImport, withPreparedLocalImport, releaseLocalImport } from '../services/importDisabledVpk';
import { getLocalModGallery, hasLocalModGallery, localModGalleryThumbnail, setLocalModGallery } from '../services/lockerModImages';
import { randomUUID } from 'node:crypto';
import { promises as fs, existsSync } from 'fs';
import { extname, basename, join, resolve, sep } from 'path';
import { tmpdir } from 'os';
import { loadSettings, saveSettings, getActiveDeadlockPath } from '../services/settings';
import {
    scanMods,
    scanModsAfterMutations,
    ensureMetadataRecoveryResolved,
    hasPendingMetadataRecovery,
    healModFolders,
    enableMod,
    enableModUnlocked,
    disableMod,
    deleteMods,
    deleteModsUnlocked,
    setModPriority,
    reorderMods,
    reorderPriorityMods,
    swapModPriority,
    setModsEnabledBatch,
    swapEnabledMods,
    setModPriorityFolder,
    setModsPriorityFolder,
    installEnabledVpk,
    runExclusiveModMutation,
    type Mod,
} from '../services/mods';
import { metaKeyFor } from '../services/deadlock';
import { getModMetadata, loadMetadata, setModMetadata, setModMetadataWithHash, removeModMetadata, type ModMetadata } from '../services/metadata';
import { parseVpkDirectory, parseVpkDirectoryCached, parseVpkDirectoriesAsync } from '../services/vpk';
import { bodyModelHeroes } from '../services/heroPoseModels';
import { resolveModClassification, needsModHeroDetection } from '../services/modHeroDetection';
import { fetchCategoryTreeCached, readCachedCategoryPaths, observeCategoryTreeChanges } from '../services/gamebanana';
import { baseTagGlobalType, categoryModelForSection, GLOBAL_MOD_TYPE_LABELS, normalizeCategoryLabel, resolveCategoryPath, type CategoryPaths } from '../../../src/lib/categoryPaths';
import { canonicalSupportedHeroName } from '../services/heroCodenames';
import { notifyModChanges } from '../services/modChangeObservation';
import { classifyAbilitySoundsFromVpk } from '../services/abilitySounds';
import { migrateIgnoredConflictKeysForMods } from '../services/conflicts';
import { isLockerManaged } from '../services/lockerVpk';
import { retargetProfileModSha } from '../services/profiles';
import {
    detectUnknownModCacheMatches,
    detectUnknownModFilters,
    emptyCrcMatch,
    type UnknownModCacheMatchInput,
    type UnknownModFilterGuess,
} from '../services/unknownModDetection';
import { downloadMod } from '../services/download';
import { fetchAdoptedThumbnail, type AdoptedThumbnailTarget } from '../services/adoptedThumbnail';
import { getModById } from '../services/modDatabase';
import { extractArchive, isArchive, type ExtractedVpk } from '../services/extract';
import {
    meaningfulArchiveFolder,
    normalizeArchiveFolderKey,
    resolveDistinguishingFolders,
} from '../services/archiveVariantLabel';
import {
    resolveImportVariantGroupIds,
    resolvePersistedImportVariantGroupIds,
} from '../services/importVariantGroups';
import { rollbackLocalImport, type LocalImportTransactionWrite } from '../services/localImportTransaction';
import {
    mergeMods,
    unmergeMod,
    extractMergeSource,
    addMergeSources,
    replaceMergeSources,
} from '../services/modMerger';
import {
    imprintOneMod,
    imprintAllInstalled,
    imprintPreflight,
    classifyEmbedFreshnessAt,
    computeAdoptionPatchAt,
    hasAdoptionFields,
    hasAnyImprint,
} from '../services/imprintMods';
import { parseAddonInfo, readEmbeddedAddonInfoText, readEmbeddedAddonInfo, carryForwardOriginalIdentity } from '../services/vpkIdentity';
import { readEmbeddedModinfo, readLegacyGrimoireMergeMeta, hasLegacyGrimoireMergeMetaEntry } from '../services/modinfoFormat';
import { buildHeroSoundSwapVpk, cleanupHeroSoundSwapBuild } from '../services/foundryCatalog';
import { buildSoulContainerVpk, cleanupSoulContainerBuild, previewSoulContainerGlb } from '../services/soulContainerImport';
import { buildSpiritUrnVpk, cleanupSpiritUrnBuild, previewSpiritUrnGlb } from '../services/spiritUrnImport';
import { resolveModVpk, clearSoulModelCache } from '../services/soulContainerModels';
import { exportVpkViaDialog, exportVpkFileName } from '../services/foundryExport';
import { getMainWindow } from '../index';
import { planLocalVariantGroup, resolveLocalVariantGroupProfile, type LocalVariantGroupProfile } from '../services/localVariantGroup';
import { refreshEmbedAfterMetadataChange, toLocalVariantGroupMember } from '../services/modReplacement';
import { planLocalImport } from '../../../src/lib/customModImport';
import type { PreparedLocalModImport, ImportCustomModArgs, ImportCustomModsBatchArgs, ImportCustomModsBatchResult, ImportCustomModResult, ImportCustomModsProgress, ImportSoulContainerGlbArgs, LocalVariantGroupTarget, PreviewSoulContainerGlbArgs, SetLocalVariantGroupResult, SoulContainerPreview, ImportSpiritUrnGlbArgs, PreviewSpiritUrnGlbArgs, SpiritUrnPreview } from '../../../src/types/electron';
import type { VpkExportResult, HeroSoundSwapRequest } from '../../../src/types/foundry';
import type { AbilitySoundClassification, AddMergeSourcesResult, DeleteModEntry, ModSwapPlacement, DeleteModsResult, MergeSourceReplacement, ReplaceMergeSourcesResult, ApplyUnknownCustomModArgs, ApplyUnknownModMatchArgs, AssociateUnknownModArgs, EditLocalModArgs, GlobalModType, LockerHeroSource, MergeModsArgs, Mod as WireMod, SoulContainerImportInfo, SoundSwapInfo, UrnImportInfo, UnmergeModResult, ExtractMergeSourceResult, UnknownModFileList, ImprintPreflightResult, ImprintDetails, PeekImprintResult } from '../../../src/types/mod';

const unknownDetectionControllers = new Map<string, AbortController>();

observeCategoryTreeChanges(model => {
    getMainWindow()?.webContents.send('gamebanana-categories-changed', model);
});

function assertActiveModInstallation(deadlockPath: string, devMode: boolean): void {
    if (getActiveDeadlockPath() !== deadlockPath || loadSettings().devMode !== devMode) {
        throw new Error('The active installation changed before the mod could be updated.');
    }
}

interface UnknownCacheBulkRequest {
    modId: string;
    requestId?: string;
}

const BODY_MODEL_DETECTION_VERSION = 1;

function hasBodyModelDetection(mod: Mod, metadata: ModMetadata | undefined): boolean {
    const previous = metadata?.bodyModelDetection;
    return previous?.version === BODY_MODEL_DETECTION_VERSION && previous.size === mod.size
        && previous.modifiedAt === mod.installedAt && previous.sha256 === metadata?.sha256;
}

function enrichMod(mod: Mod, categoryPaths = new Map<string, CategoryPaths | undefined>(), sharedNsfw?: ReadonlySet<string>): WireMod {
    const metadata = getModMetadata(mod.metaKey) ?? {};
    const galleryOwned = isLocalMod(metadata) && !!metadata.localGroupId && hasLocalModGallery(metadata.localGroupId);
    const nsfw = metadata.nsfw || galleryOwned && (sharedNsfw
        ? sharedNsfw.has(metadata.localGroupId!)
        : Object.values(loadMetadata()).some(peer => peer.localGroupId === metadata.localGroupId && peer.nsfw));
    const isUnknown =
        !metadata?.gameBananaId &&
        !(typeof metadata?.modName === 'string' && metadata.modName.trim().length > 0);
    const model = categoryModelForSection(metadata.sourceSection);
    if (!categoryPaths.has(model)) categoryPaths.set(model, readCachedCategoryPaths(model));
    const { lockerHero, lockerHeroSource, lockerHeroes, globalType, propTypes, metadataPatch, detectedTags } =
        resolveModClassification(mod, metadata, categoryPaths.get(model));
    const patch: ModMetadata = { ...metadataPatch };
    // Ability-slot analysis shares the warmed VPK directory with hero
    // detection. Null records a successful check with no recognized audio.
    let abilitySounds = metadata.abilitySounds;
    if (abilitySounds === undefined) {
        let classified: AbilitySoundClassification | null = null;
        try {
            const result = classifyAbilitySoundsFromVpk(mod.path);
            // Store null ("checked, none") unless a recognized hero matched,
            // so skins and non-sound mods skip the re-parse on later scans.
            classified = result && result.dominantHero ? result : null;
        } catch (err) {
            console.warn(`[enrichMod] VPK ability-sound classification failed for ${mod.fileName}:`, err);
        }
        patch.abilitySounds = classified;
        abilitySounds = classified;
    }
    let bodyModels = metadata.bodyModelDetection;
    if (!hasBodyModelDetection(mod, metadata)) {
        const paths = parseVpkDirectoryCached(mod.path);
        bodyModels = paths ? { version: BODY_MODEL_DETECTION_VERSION, size: mod.size, modifiedAt: mod.installedAt,
            sha256: metadata.sha256, heroes: bodyModelHeroes(paths) } : undefined;
        if (bodyModels) patch.bodyModelDetection = bodyModels;
    }
    if (Object.keys(patch).length > 0) setModMetadata(mod.metaKey, patch);
    return {
        ...mod,
        safety: modSafetySnapshot(mod.path),
        outdatedVdata: outdatedVdataSnapshot(mod.path),
        staleModels: staleModelsSnapshot(mod.path),
        // Use the stored mod name from GameBanana if available
        name: metadata.modName || mod.name,
        thumbnailUrl: galleryOwned ? localModGalleryThumbnail(metadata.localGroupId!) : metadata.thumbnailUrl,
        ...(galleryOwned ? { hasLocalGallery: true } : {}),
        audioUrl: metadata.audioUrl,
        gameBananaId: metadata.gameBananaId,
        gameBananaFileId: metadata.gameBananaFileId,
        vpkIndex: metadata.vpkIndex,
        archiveVpkPath: metadata.archiveVpkPath,
        categoryId: metadata.categoryId,
        categoryName: metadata.categoryName,
        sourceSection: metadata.sourceSection,
        nsfw,
        isArchived: metadata.isArchived,
        sha256: metadata.sha256,
        isUnknown,
        variantLabel: metadata.variantLabel,
        fileDescription: metadata.fileDescription,
        sourceFileName: metadata.sourceFileName,
        localGroupId: metadata.localGroupId,
        localImport: metadata.localImport,
        lockerHero,
        lockerHeroSource,
        lockerHeroes,
        tagOverrides: metadata.tagOverrides,
        detectedTags,
        globalTypeSource: metadata.globalTypeSource,
        globalType: globalType ?? undefined,
        propTypes,
        bodyModelHeroes: bodyModels?.heroes,
        merged: metadata.merged,
        forgeInstall: metadata.forgeInstall,
        lockerCosmetics: metadata.lockerCosmetics,
        lockerSounds: metadata.lockerSounds,
        abilitySounds: abilitySounds ?? undefined,
        soulImport: metadata.soulImport,
        urnImport: metadata.urnImport,
        skinEdit: metadata.skinEdit,
        movementFx: metadata.movementFx,
        ignoreUpdates: metadata.ignoreUpdates,
        priorityMod: metadata.priorityMod,
        imprinted: metadata.imprinted,
        imprintStale: metadata.imprintStale,
    };
}

function enrichMods(mods: readonly Mod[], categoryPaths = new Map<string, CategoryPaths | undefined>()): WireMod[] {
    const sharedNsfw = new Set(Object.values(loadMetadata()).filter(meta => meta.localGroupId && meta.nsfw).map(meta => meta.localGroupId!));
    return mods.map(mod => enrichMod(mod, categoryPaths, sharedNsfw));
}

/**
 * Will enrichMod crack open this mod's VPK? Mirrors (conservatively
 * over-approximates) the detection predicates above: ability sounds or body
 * models never checked (or stale), Sound/WiP/HUD hero detection missing or
 * stale, or a local mod whose tree has not been hero-checked. The worker pool
 * keeps cold parsing off the main thread.
 */
function needsVpkParseForEnrich(mod: Mod, categoryPaths: Map<string, CategoryPaths | undefined>): boolean {
    const metadata = getModMetadata(mod.metaKey);
    if (metadata?.abilitySounds === undefined || !hasBodyModelDetection(mod, metadata)) return true;
    const model = categoryModelForSection(metadata.sourceSection);
    if (!categoryPaths.has(model)) categoryPaths.set(model, readCachedCategoryPaths(model));
    return needsModHeroDetection(mod, metadata, categoryPaths.get(model));
}

function sameKeys(a: string[], b: string[]): boolean {
    return a.length === b.length && a.every((key, index) => key === b[index]);
}

async function migrateIgnoredConflictKeysBeforeRenames(deadlockPath: string): Promise<void> {
    // Most libraries have nothing to migrate. Avoid a full inventory read in
    // that case, but reload settings after the scan before saving any changes.
    if (!loadSettings().ignoredConflicts?.length) return;
    if (hasPendingMetadataRecovery(deadlockPath)) return;
    const mods = await scanMods(deadlockPath);
    const settings = loadSettings();
    const current = settings.ignoredConflicts ?? [];
    if (current.length === 0) return;

    const migrated = migrateIgnoredConflictKeysForMods(current, mods);
    if (!sameKeys(migrated, current)) {
        saveSettings({ ...settings, ignoredConflicts: migrated });
    }
}

// get-mods
ipcMain.handle('get-mods', async (): Promise<Mod[]> => {
    const settings = loadSettings();
    const devMode = settings.devMode;
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        return [];
    }
    // Wait behind any in-flight mutation and resolve pending metadata recovery
    // inside the mutation queue before loading or publishing an enriched
    // inventory, so reads never race ahead of queued mutations or expose
    // mismatched mod identities.
    let mods = await scanModsAfterMutations(deadlockPath);
    assertActiveModInstallation(deadlockPath, devMode);
    const categoryPaths = new Map<string, CategoryPaths | undefined>();
    const categoriesByMod = new Map<string, { id: number; name: string } | undefined>();
    // Repair saved categories using existing catalog data. Unchanged entries
    // need no write; library loads never fetch individual mod details.
    loadMetadata(metadata => {
        const section = metadata.sourceSection ?? 'Mod';
        const key = `${section}:${metadata.gameBananaId}`;
        if (categoriesByMod.has(key)) return categoriesByMod.get(key);
        const cached = getModById(metadata.gameBananaId!, section);
        const model = categoryModelForSection(section);
        if (!categoryPaths.has(model)) categoryPaths.set(model, readCachedCategoryPaths(model));
        const id = cached?.subCategoryId ?? cached?.categoryId;
        const leaf = id == null ? undefined : categoryPaths.get(model)?.get(id)?.at(-1);
        const category = leaf?.id !== undefined && leaf.name ? { id: leaf.id, name: leaf.name } : undefined;
        categoriesByMod.set(key, category);
        return category;
    });
    // Hide Grimoire-managed Locker VPKs (hero cards + ability sounds). They're
    // driven solely through the Locker pickers and are auto-enabled + pinned to
    // the front of the load order (services/lockerVpk.ts), so surfacing them in
    // the Installed list would only let the user disable or reorder them and
    // silently break their applied cosmetics.
    const isVisible = (m: Mod): boolean => !isLockerManaged(m.metaKey);
    let visible = mods.filter(isVisible);
    const categoryModels = new Set(visible.flatMap((mod) => {
        const metadata = getModMetadata(mod.metaKey);
        return metadata?.categoryId !== undefined || metadata?.gameBananaId
            ? [categoryModelForSection(metadata.sourceSection)] : [];
    }));
    // Cold/offline trees must not delay the library. A changed cached tree
    // notifies the renderer to refresh these derived identities when ready.
    void Promise.allSettled([...categoryModels].map(model => fetchCategoryTreeCached(model)));
    // Pre-warm the VPK parse cache across the worker pool for mods whose lazy
    // classifications will parse inside enrichMod below. enrichMod stays sync;
    // its parseVpkDirectoryCached calls hit the warmed cache instead of
    // sequentially pinning the main process (worst case: first scan after
    // importing a large collection).
    // A cold tree may have completed while scanning the inventory.
    categoryPaths.clear();
    const warmPaths = visible.filter(mod => needsVpkParseForEnrich(mod, categoryPaths)).map((m) => m.path);
    if (warmPaths.length > 0) {
        await parseVpkDirectoriesAsync(warmPaths);
        // A mutation can rename slots during the parse. enrichMod persists
        // classifications by metaKey, so rescan and enrich with no await between.
        assertActiveModInstallation(deadlockPath, devMode);
        mods = await scanModsAfterMutations(deadlockPath);
        assertActiveModInstallation(deadlockPath, devMode);
        visible = mods.filter(isVisible);
        categoryPaths.clear();
    }
    ensureMetadataRecoveryResolved(deadlockPath);
    const enriched = enrichMods(visible, categoryPaths);
    notifyModChanges();
    void checkOutdatedVdata(deadlockPath, visible.map((m) => m.path));
    if (settings.verboseModTrace) {
        const hidden = mods.length - visible.length;
        // The renderer (Installed.tsx visibleMods) also hides disabled source
        // VPKs that are folded into a merged mod. Replicate its identity checks
        // here so the boundary line is honest about end-user visibility.
        const absorbedSources = enriched.flatMap((m) => m.merged?.sources ?? []);
        const matchesAbsorbedSource = (
            mod: WireMod,
            source: NonNullable<WireMod['merged']>['sources'][number]
        ): boolean => {
            if (mod.enabled || mod.fileName !== source.fileName) return false;

            const sourceSha = source.sha256AtMergeTime?.toLowerCase();
            const modSha = mod.sha256?.toLowerCase();
            if (sourceSha && modSha) return sourceSha === modSha;

            if (typeof source.gameBananaId === 'number' && typeof mod.gameBananaId === 'number') {
                if (source.gameBananaId !== mod.gameBananaId) return false;
                if (
                    typeof source.gameBananaFileId === 'number' &&
                    typeof mod.gameBananaFileId === 'number'
                ) {
                    return source.gameBananaFileId === mod.gameBananaFileId;
                }
            }

            // Mirror Installed.tsx: a disabled VPK at the exact recorded source
            // filename is the absorbed source (enabled mods already excluded), so
            // fold it in unless sha/gbId proved a different mod.
            return true;
        };
        const rendererHidden = enriched.filter((m) =>
            absorbedSources.some((source) => matchesAbsorbedSource(m, source))
        );
        console.log(
            `[modTrace] get-mods: scanned ${mods.length}, returning ${visible.length} to renderer ` +
                `(${hidden} locker-managed hidden; ${rendererHidden.length} more will be hidden by the renderer as merge sources)`
        );
        for (const m of rendererHidden) {
            console.log(
                `[modTrace]   RENDERER-HIDDEN disabled key=${m.metaKey} name="${m.name}" (identity matches a merged mod source -> absent from Installed list)`
            );
        }
    }
    return enriched;
});

// enable-mod
ipcMain.handle('enable-mod', async (_, modId: string): Promise<Mod> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    const mod = await enableMod(deadlockPath, modId);
    return enrichMod(mod);
});

// disable-mod
ipcMain.handle('disable-mod', async (_, modId: string): Promise<Mod> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    const mod = await disableMod(deadlockPath, modId);
    return enrichMod(mod);
});

// reveal-mod-in-folder
ipcMain.handle('reveal-mod-in-folder', async (_, modId: string): Promise<void> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    const mods = await scanMods(deadlockPath);
    const mod = mods.find((m) => m.id === modId);
    if (!mod) {
        throw new Error(`Mod not found: ${modId}`);
    }
    shell.showItemInFolder(mod.path);
});

// heal-mod-attachments: rewrite a mod's stale hero models with the game's
// camera and aim attachments (see staleModelsSnapshot). Resolves to how many
// models were healed.
ipcMain.handle('heal-mod-attachments', async (_, modId: string): Promise<number> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    return healModAttachments(deadlockPath, modId);
});

// delete-mod
ipcMain.handle('delete-mod', async (_, entry: DeleteModEntry): Promise<DeleteModsResult> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    return deleteMods(deadlockPath, [entry]);
});

// delete-mods: the Installed delete dialog's entries as one locked batch. Streams a
// tick per entry to the requesting renderer via 'delete-mods-progress'.
ipcMain.handle('delete-mods', async (event, entries: DeleteModEntry[]): Promise<DeleteModsResult> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    return deleteMods(deadlockPath, entries, (progress) => event.sender.send('delete-mods-progress', progress));
});

// detect-unknown-mod-filters
ipcMain.handle('detect-unknown-mod-filters', async (event, modId: string, requestId?: string): Promise<UnknownModFilterGuess> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    const mods = await scanMods(deadlockPath);
    const mod = mods.find((m) => m.id === modId);
    if (!mod) {
        throw new Error(`Mod not found: ${modId}`);
    }
    unknownDetectionControllers.get(modId)?.abort();
    const controller = new AbortController();
    unknownDetectionControllers.set(modId, controller);
    try {
        return await detectUnknownModFilters(mod.id, mod.fileName, mod.path, {
            signal: controller.signal,
            requestId,
            onProgress: (progress) => event.sender.send('unknown-mod-detection-progress', progress),
        });
    } finally {
        if (unknownDetectionControllers.get(modId) === controller) {
            unknownDetectionControllers.delete(modId);
        }
    }
});

// detect-unknown-mod-cache-bulk
ipcMain.handle(
    'detect-unknown-mod-cache-bulk',
    async (event, requests: UnknownCacheBulkRequest[]): Promise<UnknownModFilterGuess[]> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const mods = await scanMods(deadlockPath);
        const byId = new Map(mods.map((mod) => [mod.id, mod]));
        const inputs: UnknownModCacheMatchInput[] = [];
        const missing: UnknownModFilterGuess[] = [];

        for (const request of requests) {
            const mod = byId.get(request.modId);
            if (!mod) {
                missing.push({
                    modId: request.modId,
                    fileName: '',
                    fileCount: 0,
                    section: 'Mod',
                    search: null,
                    confidence: 'low',
                    contentHints: [],
                    reasons: [`Mod not found: ${request.modId}`],
                    detectedHeroes: [],
                    samplePaths: [],
                    crcMatch: emptyCrcMatch('not-found', `Mod not found: ${request.modId}`),
                });
                continue;
            }
            inputs.push({
                modId: mod.id,
                fileName: mod.fileName,
                vpkPath: mod.path,
                requestId: request.requestId,
            });
        }

        const results = await detectUnknownModCacheMatches(inputs, {
            onProgress: (progress) => event.sender.send('unknown-mod-detection-progress', progress),
        });
        return [...results, ...missing];
    }
);

// cancel-unknown-mod-detection
ipcMain.handle('cancel-unknown-mod-detection', async (_, modId: string): Promise<void> => {
    const controller = unknownDetectionControllers.get(modId);
    if (controller) {
        controller.abort();
        unknownDetectionControllers.delete(modId);
    }
});

// apply-unknown-mod-match
ipcMain.handle(
    'apply-unknown-mod-match',
    async (_, modId: string, match: ApplyUnknownModMatchArgs): Promise<Mod> => {
        const deadlockPath = getActiveDeadlockPath();
        const devMode = loadSettings().devMode;
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        if (!match || !Number.isFinite(match.gameBananaId) || !match.modName?.trim()) {
            throw new Error('Invalid GameBanana match');
        }
        const matchFileId = match.gameBananaFileId;
        const matchFileName = match.sourceFileName?.trim();
        if (matchFileId === undefined || !Number.isFinite(matchFileId) || !matchFileName) {
            throw new Error('The matched GameBanana file is missing download information');
        }

        unknownDetectionControllers.get(modId)?.abort();
        unknownDetectionControllers.delete(modId);

        const mods = await scanMods(deadlockPath);
        const target = mods.find((m) => m.id === modId);
        if (!target) {
            throw new Error(`Mod not found: ${modId}`);
        }

        const wasEnabled = target.enabled;
        assertActiveModInstallation(deadlockPath, devMode);
        const downloadResult = await downloadMod(deadlockPath, {
            modId: match.gameBananaId,
            fileId: matchFileId,
            fileName: matchFileName,
            modName: match.modName,
            section: match.sourceSection ?? 'Mod',
        }, getMainWindow());
        const installedFileNames = new Set(downloadResult.installedVpks);
        assertActiveModInstallation(deadlockPath, devMode);
        return runExclusiveModMutation(async () => {
            assertActiveModInstallation(deadlockPath, devMode);
            await healModFolders(deadlockPath);
            const afterDownload = await scanMods(deadlockPath);
            const downloaded = afterDownload
                .filter((candidate) => {
                    if (candidate.id === target.id) return false;
                    return installedFileNames.has(candidate.fileName);
                })
                .sort((a, b) => downloadResult.installedVpks.indexOf(a.fileName) - downloadResult.installedVpks.indexOf(b.fileName));

            if (downloaded.length === 0) {
                throw new Error('Download completed, but the installed replacement VPK could not be found. The unknown mod was kept.');
            }

            const { skipped } = await deleteModsUnlocked(deadlockPath, [target]);
            if (skipped.length > 0) {
                throw new Error('The unknown mod changed during the download. It was kept.');
            }

            const finalFileNames: string[] = [];
            if (wasEnabled) {
                for (const replacement of downloaded) {
                    if (!replacement.enabled) {
                        const enabled = await enableModUnlocked(deadlockPath, replacement.id);
                        finalFileNames.push(enabled.fileName);
                    } else {
                        finalFileNames.push(replacement.fileName);
                    }
                }
            } else {
                finalFileNames.push(...downloaded.map((replacement) => replacement.fileName));
            }

            const finalMods = await scanMods(deadlockPath);
            const finalReplacement =
                finalMods.find((candidate) => candidate.fileName === finalFileNames[0]) ??
                downloaded[0];
            return enrichMod(finalReplacement ?? downloaded[0]);
        });
    }
);

async function applyUnknownModMetadata(deadlockPath: string, modId: string, data: ModMetadata): Promise<WireMod> {
    const devMode = loadSettings().devMode;
    const { target, updated } = await runExclusiveModMutation(async () => {
        assertActiveModInstallation(deadlockPath, devMode);
        const mods = await scanMods(deadlockPath);
        const target = mods.find((mod) => mod.id === modId);
        if (!target) throw new Error(`Mod not found: ${modId}`);
        await setModMetadataWithHash(target.metaKey, data, target.path);
        return { target, updated: enrichMod(target) };
    });
    assertActiveModInstallation(deadlockPath, devMode);
    await refreshEmbedAfterMetadataChange(deadlockPath, target.id, target.metaKey, target.path);
    assertActiveModInstallation(deadlockPath, devMode);
    return updated;
}

// apply-unknown-custom-mod
ipcMain.handle(
    'apply-unknown-custom-mod',
    async (_, modId: string, args: ApplyUnknownCustomModArgs): Promise<Mod> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        if (!args?.name?.trim()) {
            throw new Error('A name is required');
        }

        return applyUnknownModMetadata(deadlockPath, modId, {
            modName: args.name.trim(),
            thumbnailUrl: args.thumbnailDataUrl,
            nsfw: !!args.nsfw,
        });
    }
);

// list-unknown-mod-files - read the raw file paths inside an unknown VPK so the
// user can eyeball what it touches before linking it. Pure local parse: no
// GameBanana calls, so it never trips the rate limiter.
ipcMain.handle('list-unknown-mod-files', async (_, modId: string): Promise<UnknownModFileList> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    const mods = await scanMods(deadlockPath);
    const target = mods.find((m) => m.id === modId);
    if (!target) {
        throw new Error(`Mod not found: ${modId}`);
    }
    const paths = parseVpkDirectory(target.path) ?? [];
    return { paths, fileCount: paths.length };
});

// associate-unknown-mod - manually link an unknown local VPK to a GameBanana mod
// the user picked via search. Tags the existing file in place (no download, no
// delete), so it costs zero archive fetches. Setting gameBananaId clears the
// isUnknown flag in enrichMod.
ipcMain.handle(
    'associate-unknown-mod',
    async (_, modId: string, args: AssociateUnknownModArgs): Promise<Mod> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        if (!args || !Number.isFinite(args.gameBananaId) || !args.modName?.trim()) {
            throw new Error('A GameBanana mod selection is required');
        }

        return applyUnknownModMetadata(deadlockPath, modId, {
            modName: args.modName.trim(),
            gameBananaId: args.gameBananaId,
            gameBananaFileId: args.gameBananaFileId,
            thumbnailUrl: args.thumbnailUrl,
            nsfw: !!args.nsfw,
            categoryName: args.categoryName,
            sourceSection: args.sourceSection,
        });
    }
);

// edit-local-mod - local/custom VPKs keep engine-safe pakNN filenames, so
// edits update the human-readable metadata shown in Grimoire.
ipcMain.handle(
    'edit-local-mod',
    async (_, modId: string, args: EditLocalModArgs): Promise<Mod> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const trimmed = args?.name?.trim() ?? '';
        if (!trimmed) {
            throw new Error('A name is required');
        }

        // Scan and write every sibling while holding the same mutation lock as
        // enable/disable/reorder. Embed refreshes intentionally happen after
        // release because imprintOneMod acquires this non-reentrant lock itself.
        // Keeping the whole fan-out in one critical section prevents a toggle
        // from migrating a later sibling's sidecar between this scan and write.
        const devMode = loadSettings().devMode;
        const { updated, refresh } = await runExclusiveModMutation(async () => {
            const all = await scanMods(deadlockPath);
            assertActiveModInstallation(deadlockPath, devMode);
            const target = all.find((m) => m.id === modId);
            if (!target) {
                throw new Error(`Mod not found: ${modId}`);
            }
            const existing = getModMetadata(target.metaKey) ?? {};
            if (
                !isLocalMod(existing)
            ) {
                throw new Error('Only local mods can be renamed');
            }

            const gallery = existing.localGroupId ? getLocalModGallery(existing.localGroupId) : [];
            const galleryOwned = !!existing.localGroupId && hasLocalModGallery(existing.localGroupId);
            if (existing.localGroupId && galleryOwned && args.thumbnailDataUrl !== gallery[0]) {
                await setLocalModGallery(existing.localGroupId, args.thumbnailDataUrl
                    ? [args.thumbnailDataUrl, ...gallery.slice(1)] : gallery.slice(1));
                assertActiveModInstallation(deadlockPath, devMode);
            }
            await setModMetadataWithHash(target.metaKey, {
                modName: trimmed,
                thumbnailUrl: galleryOwned ? undefined : args.thumbnailDataUrl,
                nsfw: !!args.nsfw,
            }, target.path);

            const refreshMods: Mod[] = [target];
            // A rename inside a local variant group renames the GROUP: every
            // member shares the mod name and content flag.
            const groupId = getModMetadata(target.metaKey)?.localGroupId;
            if (groupId) {
                for (const sibling of all) {
                    if (sibling.id === target.id) continue;
                    const meta = getModMetadata(sibling.metaKey);
                    if (meta?.localGroupId !== groupId) continue;
                    const renamed = meta.modName !== trimmed;
                    if (renamed || meta.nsfw !== !!args.nsfw) setModMetadata(sibling.metaKey, { modName: trimmed, nsfw: !!args.nsfw });
                    if (renamed) refreshMods.push(sibling);
                }
            }

            return { updated: enrichMod(target), refresh: refreshMods };
        }, { healPath: deadlockPath });

        for (const mod of refresh) {
            await refreshEmbedAfterMetadataChange(deadlockPath, mod.id, mod.metaKey, mod.path);
        }
        return updated;
    }
);

/**
 * set-local-variant-group - make several locally imported VPKs variants of one
 * mod, or take one back out.
 *
 * The write side of the grouping Phase 0 introduced: `localGroupId` is the
 * local analogue of a GameBanana submission id, and this is the only handler
 * that mints or clears one after import time. The plan (who is eligible, whose
 * name the group takes, which group has to be dissolved) is computed by the
 * pure planLocalVariantGroup so it can be unit tested; this handler is the
 * scan / write / refresh shell around it.
 *
 * LOCKING: the scan and the writes run as one exclusive mod mutation, so a
 * concurrent toggle cannot rename a pakNN file (and migrate its sidecar) in
 * between and leave the writes addressed to a stale metaKey. The embed refresh
 * runs AFTER the lock is released: imprintOneMod takes the same non-reentrant
 * lock itself, so calling it from inside would deadlock.
 */
ipcMain.handle(
    'set-local-variant-group',
    async (
        _,
        modIds: string[],
        target: LocalVariantGroupTarget
    ): Promise<SetLocalVariantGroupResult> => {
        const deadlockPath = getActiveDeadlockPath();
        const devMode = loadSettings().devMode;
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }

        const { groupId, renamed, snapshot } = await runExclusiveModMutation(async () => {
            const all = await scanMods(deadlockPath);
            assertActiveModInstallation(deadlockPath, devMode);
            const members = all.map(mod => toLocalVariantGroupMember(mod, undefined, false));

            const plan = planLocalVariantGroup(members, modIds ?? [], target, randomUUID);
            const renamedMods: Mod[] = [];
            for (const write of plan.writes) {
                const previous = getModMetadata(write.metaKey);
                const detachedThumbnail = write.localGroupId !== previous?.localGroupId && previous?.localGroupId && !previous.thumbnailUrl
                    ? localModGalleryThumbnail(previous.localGroupId) : undefined;
                const data = {
                    localGroupId: write.localGroupId,
                    ...(write.localImport !== undefined ? { localImport: write.localImport } : {}),
                    ...(detachedThumbnail ? { thumbnailUrl: detachedThumbnail } : {}),
                    ...(write.modName ? { modName: write.modName } : {}),
                };
                const mod = all.find((candidate) => candidate.id === write.id);
                if (write.localGroupId && mod && !getModMetadata(write.metaKey)?.sha256) {
                    // A grouped member with no stored hash would fall back to
                    // the volatile `mod:<slot>` form as its standalone
                    // preference key (see modPreferenceKey). That key is
                    // regenerated as a legacy migration edge on every startup,
                    // so if the slot were later recycled by an unrelated mod,
                    // that mod's preferences would be unioned into this group.
                    // Stamping the content hash pins the legacy key to this
                    // file instead.
                    await setModMetadataWithHash(write.metaKey, data, mod.path);
                } else {
                    setModMetadata(write.metaKey, data);
                }
                if (!write.modName) continue;
                if (mod) renamedMods.push(mod);
            }
            // Build the response inside the lock so the returned list reflects
            // exactly the state these writes were made against; a concurrent
            // toggle can no longer rename a slot between commit and scan.
            return { groupId: plan.groupId, renamed: renamedMods, snapshot: await scanMods(deadlockPath) };
        }, { healPath: deadlockPath });

        for (const mod of renamed) {
            await refreshEmbedAfterMetadataChange(deadlockPath, mod.id, mod.metaKey, mod.path);
        }

        // The embed refresh rewrites VPK bytes (and re-stamps identity), so a
        // rename invalidates the locked snapshot; only then re-scan.
        const mods = renamed.length > 0 ? await scanMods(deadlockPath) : snapshot;
        return { groupId, mods: enrichMods(mods) };
    }
);

// set-variant-label - user-facing rename of a single VPK (the "variant"
// inside a grouped mod). Stored alongside the mod's other metadata so it
// survives priority renames via migrateModMetadata. An empty string clears
// the label and falls back to the filename-derived display.
ipcMain.handle(
    'set-variant-label',
    async (_, modId: string, label: string): Promise<Mod> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const all = await scanMods(deadlockPath);
        const target = all.find((m) => m.id === modId);
        if (!target) {
            throw new Error(`Mod not found: ${modId}`);
        }
        const trimmed = label.trim();
        setModMetadata(target.metaKey, {
            variantLabel: trimmed.length > 0 ? trimmed : undefined,
            variantLabelSource: trimmed.length > 0 ? 'manual' : undefined,
        });
        return enrichMod(target);
    }
);

// set-mod-locker-hero — manual hero tag for the Locker. Pass null to clear
// the override and fall back to category paths or per-file detection. Used from
// the Locker's "unassigned" section when GameBanana left a mod under the
// generic "Skins" parent (or when an author misspelled the hero name).
ipcMain.handle(
    'set-mod-locker-hero',
    async (_, modId: string, heroName: string | null): Promise<Mod> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const all = await scanMods(deadlockPath);
        const target = all.find((m) => m.id === modId);
        if (!target) {
            throw new Error(`Mod not found: ${modId}`);
        }
        const trimmed = heroName?.trim() ?? '';
        const overrides = getModMetadata(target.metaKey)?.tagOverrides;
        setModMetadata(target.metaKey, {
            lockerHero: trimmed.length > 0 ? trimmed : undefined,
            lockerHeroSource: trimmed.length > 0 ? 'manual' : undefined,
            ...(trimmed.length > 0 ? { globalType: undefined, globalTypeSource: undefined } : {}),
            ...(overrides ? { tagOverrides: { ...overrides,
                heroes: trimmed ? [trimmed] : undefined,
                ...(trimmed && overrides.base ? { base: overrides.base.filter(label => !baseTagGlobalType(label)) } : {}),
            } } : {}),
        });
        return enrichMod(target);
    }
);

// Category metadata stays intact: null restores detection, empty arrays clear it.
ipcMain.handle('set-mod-tags', async (_, modId: string, tags: WireMod['tagOverrides'] | null): Promise<WireMod> => {
    return runExclusiveModMutation(async () => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) throw new Error('No Deadlock path configured');
        const devMode = loadSettings().devMode;
        const target = (await scanMods(deadlockPath)).find(mod => mod.id === modId);
        assertActiveModInstallation(deadlockPath, devMode);
        if (!target) throw new Error(`Mod not found: ${modId}`);
        if (tags !== null && (typeof tags !== 'object' || !tags || Array.isArray(tags))) throw new Error('Invalid tag selections');
        const normalized: NonNullable<WireMod['tagOverrides']> = {};
        for (const axis of ['base', 'heroes'] as const) {
            const values = tags?.[axis];
            if (values === undefined) continue;
            if (!Array.isArray(values) || values.length > 1000
                || values.some(value => typeof value !== 'string' || value.length > 200)) {
                throw new Error('Invalid tag selections');
            }
            normalized[axis] = [...new Set(values.map(value => value.trim()).filter(Boolean))];
        }
        setModMetadata(target.metaKey, { tagOverrides: tags === null ? undefined : {
            ...getModMetadata(target.metaKey)?.tagOverrides, ...normalized,
        } });
        return enrichMod(target);
    });
});

// Explicit General override. The manual marker preserves positive choices and
// explicit null across category refreshes, migrations, and backup restoration.
ipcMain.handle(
    'set-mod-global-type',
    async (_, modId: string, globalType: GlobalModType | null): Promise<Mod> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const all = await scanMods(deadlockPath);
        const target = all.find((m) => m.id === modId);
        if (!target) {
            throw new Error(`Mod not found: ${modId}`);
        }
        const overrides = getModMetadata(target.metaKey)?.tagOverrides;
        setModMetadata(target.metaKey, {
            globalType,
            globalTypeSource: 'manual',
            globalTypeClassifierVersion: undefined,
            // Assigning a global type moves the mod off the hero axis.
            ...(globalType ? { lockerHero: undefined, lockerHeroSource: undefined } : {}),
            ...(overrides ? { tagOverrides: { ...overrides,
                base: [...(overrides.base ?? []).filter(label => !baseTagGlobalType(label)), ...(globalType ? [GLOBAL_MOD_TYPE_LABELS[globalType]] : [])],
                ...(globalType ? { heroes: undefined } : {}),
            } } : {}),
        });
        return enrichMod(target);
    }
);

// set-mod-ignore-updates — manual opt-out from the update-available flag.
// Pass false to clear and resume normal update detection. Stored alongside
// other per-mod metadata so it survives priority renames.
ipcMain.handle(
    'set-mod-ignore-updates',
    async (_, modId: string, ignore: boolean): Promise<Mod> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const all = await scanMods(deadlockPath);
        const target = all.find((m) => m.id === modId);
        if (!target) {
            throw new Error(`Mod not found: ${modId}`);
        }
        setModMetadata(target.metaKey, {
            ignoreUpdates: ignore ? true : undefined,
        });
        return enrichMod(target);
    }
);

// set-mod-priority-folder: mark a mod Global (or clear it). Global mods move to
// the priority root citadel/grimoire, which gameinfo.gi lists ahead of
// citadel/addons, so they win every file collision and the launch shuffle leaves
// them alone. Moving a mod is a folder mutation, so setModPriorityFolder takes
// the mutation lock.
ipcMain.handle(
    'set-mod-priority-folder',
    async (_, modId: string, priority: boolean): Promise<Mod> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        await migrateIgnoredConflictKeysBeforeRenames(deadlockPath);
        const mod = await setModPriorityFolder(deadlockPath, modId, priority);
        return enrichMod(mod);
    }
);

ipcMain.handle(
    'set-mods-priority-folder',
    async (_, modIds: string[], priority: boolean): Promise<Mod[]> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        await migrateIgnoredConflictKeysBeforeRenames(deadlockPath);
        const mods = await setModsPriorityFolder(deadlockPath, modIds, priority);
        return enrichMods(mods);
    }
);

// backfill-gamebanana-file-id — heal legacy 1-click installs that were saved
// before we recovered the file id from the archive URL. The renderer matches
// a local variant to a GameBanana file row (by sourceFileName/fileName or by
// sole-file fallback) and asks us to persist the resolved id plus the file's
// canonical label fields, so both the per-file install state in
// ModDetailsModal and the variant picker's title flip to the right values on
// the next render. Label fields are only written when no existing value is
// present so a user's variantLabel rename never gets clobbered (the picker
// already prefers variantLabel over fileDescription, but we belt-and-brace
// against fileDescription/sourceFileName too).
interface BackfillPayload {
    gameBananaFileId: number;
    fileDescription?: string;
    sourceFileName?: string;
}
ipcMain.handle(
    'backfill-gamebanana-file-id',
    async (_, modId: string, payload: BackfillPayload): Promise<Mod> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const all = await scanMods(deadlockPath);
        const target = all.find((m) => m.id === modId);
        if (!target) {
            throw new Error(`Mod not found: ${modId}`);
        }
        const existing = getModMetadata(target.metaKey) ?? {};
        const patch: Record<string, unknown> = { gameBananaFileId: payload.gameBananaFileId };
        if (payload.fileDescription && !existing.fileDescription) {
            patch.fileDescription = payload.fileDescription;
        }
        // Overwrite sourceFileName only when missing or when it's the old
        // placeholder (gamebanana-mod-{timestamp}) — a real GB stem from a
        // working enrichment path is kept as-is.
        const placeholderName = existing.sourceFileName?.match(/^gamebanana-mod-\d+$/);
        if (payload.sourceFileName && (!existing.sourceFileName || placeholderName)) {
            patch.sourceFileName = payload.sourceFileName;
        }
        setModMetadata(target.metaKey, patch);
        return enrichMod(target);
    }
);

// set-mod-priority
ipcMain.handle(
    'set-mod-priority',
    async (_, modId: string, priority: number): Promise<Mod> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        await migrateIgnoredConflictKeysBeforeRenames(deadlockPath);
        const mod = await setModPriority(deadlockPath, modId, priority);
        return enrichMod(mod);
    }
);

// reorder-mods
ipcMain.handle(
    'reorder-mods',
    async (_, orderedIds: string[]): Promise<Mod[]> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        await migrateIgnoredConflictKeysBeforeRenames(deadlockPath);
        await reorderMods(deadlockPath, orderedIds);
        const mods = await scanModsAfterMutations(deadlockPath);
        return enrichMods(mods);
    }
);

ipcMain.handle(
    'reorder-priority-mods',
    async (_, orderedIds: string[]): Promise<Mod[]> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        await migrateIgnoredConflictKeysBeforeRenames(deadlockPath);
        await reorderPriorityMods(deadlockPath, orderedIds);
        const mods = await scanModsAfterMutations(deadlockPath);
        return enrichMods(mods);
    }
);



// apply-mod-toggle-batch: disable a set then enable a set as one atomic
// mutation, returning the fresh mod list AND the per-mod failures. Backs the
// Locker skin randomizer. setModsEnabledBatch never rethrows a per-mod lock so
// one stuck VPK can't abort the batch; we surface the failure count instead of
// dropping it, so the renderer can warn that the shuffle only half-applied
// (otherwise a hero silently launches skinless and the call still looks green).
ipcMain.handle(
    'apply-mod-toggle-batch',
    async (_, enableIds: string[], disableIds: string[]): Promise<{ mods: Mod[]; failures: string[] }> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const result = await setModsEnabledBatch(deadlockPath, { enable: enableIds, disable: disableIds });
        const mods = await scanModsAfterMutations(deadlockPath);
        return { mods: enrichMods(mods), failures: result.failures };
    }
);

// swap-mods: enable replacements before releasing the outgoing loadout.
ipcMain.handle('swap-mods', async (_, enableIds: string[], disableIds: string[], placement: ModSwapPlacement): Promise<Mod[]> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) throw new Error('No Deadlock path configured');
    await swapEnabledMods(deadlockPath, enableIds, disableIds, placement);
    return enrichMods(await scanModsAfterMutations(deadlockPath));
});

// swap-mod-priority
ipcMain.handle(
    'swap-mod-priority',
    async (_, modIdA: string, modIdB: string): Promise<Mod[]> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        await migrateIgnoredConflictKeysBeforeRenames(deadlockPath);
        await swapModPriority(deadlockPath, modIdA, modIdB);
        const mods = await scanModsAfterMutations(deadlockPath);
        return enrichMods(mods);
    }
);

const IMAGE_MIME_BY_EXT: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
};

async function readImageAsDataUrl(imagePath: string): Promise<string> {
    const ext = extname(imagePath).toLowerCase();
    const mime = IMAGE_MIME_BY_EXT[ext];
    if (!mime) {
        throw new Error(`Unsupported image type: ${ext}`);
    }
    const buf = await fs.readFile(imagePath);
    return `data:${mime};base64,${buf.toString('base64')}`;
}

// read-glb-file
// Used by the soul-container import modal to render the selected local GLB
// directly in Three.js. The renderer cannot fetch arbitrary file:// paths under
// webSecurity, so main validates the extension and returns the bytes as base64.
ipcMain.handle('read-glb-file', async (_, glbPath: string): Promise<string> => {
    if (!glbPath || !existsSync(glbPath)) {
        throw new Error('GLB file not found');
    }
    if (extname(glbPath).toLowerCase() !== '.glb') {
        throw new Error('Selected file is not a .glb');
    }
    const buf = await fs.readFile(glbPath);
    return buf.toString('base64');
});

// read-image-data-url
// Used by the custom-mod import modal to preview a local image file. The renderer can't
// fetch file:// URLs under webSecurity; main reads and hands back a base64 data URL.
ipcMain.handle('read-image-data-url', async (_, imagePath: string): Promise<string> => {
    if (!imagePath || !existsSync(imagePath)) {
        throw new Error('Image file not found');
    }
    return readImageAsDataUrl(imagePath);
});

// read-renderer-asset
// Reads a BUNDLED renderer asset (e.g. built-in launcher art, a hero render) as a
// data URL. The Appearance crop editor needs the bytes to bake/frame a built-in
// image, but a packaged renderer is served from file:// where fetch() of a file://
// asset is blocked and a file:// <img> taints the canvas. Main reads it instead.
// Confined to the renderer output dir, traversal guarded.
const RENDERER_ASSET_ROOT = resolve(join(__dirname, '../renderer'));
ipcMain.handle('read-renderer-asset', async (_, relPath: string): Promise<string> => {
    if (typeof relPath !== 'string' || !relPath) {
        throw new Error('Invalid asset path');
    }
    // Drop any query/hash, then strip leading ./ or / so it resolves under the root.
    const clean = relPath.split(/[?#]/)[0].replace(/^[./]+/, '');
    const resolved = resolve(RENDERER_ASSET_ROOT, clean);
    if (resolved !== RENDERER_ASSET_ROOT && !resolved.startsWith(RENDERER_ASSET_ROOT + sep)) {
        throw new Error('Asset path escapes the renderer root');
    }
    if (!existsSync(resolved)) {
        throw new Error('Asset not found');
    }
    return readImageAsDataUrl(resolved);
});

/**
 * Import ONE local source (a bare `.vpk`, or an archive whose every contained
 * `.vpk` becomes its own slot) as tracked local mods. Returns how many mod slots
 * it wrote.
 *
 * The Deadlock engine requires strict `pakXX_dir.vpk` naming (see
 * apply-mina-variant), so custom imports always get a naked `pakNN_dir.vpk`
 * filename - no slug. The human-readable name lives in metadata.modName and is
 * shown in the UI instead.
 *
 * Archives are extracted to a temp dir and every contained `.vpk` is imported as
 * its own slot. This lets users drag the whole zip in (the reliable path) instead
 * of dragging a `.vpk` out of Windows' built-in zip viewer, which hands over a
 * virtual shell file with no on-disk path and locks the window while the OS
 * materializes it.
 *
 * LOCKING: the caller must run ONE call to this inside runExclusiveModMutation.
 * It allocates pakNN slots through the unlocked allocator, so without the lock a
 * concurrent Locker/Installed toggle can pick the same free slot and clobber the
 * copy (the same race the mutation queue exists to kill). One call is also a
 * source transaction: if any archive member fails, every earlier destination,
 * sidecar write, and queued thumbnail fetch from that source is rolled back.
 * Separate batch sources still commit independently, so a batch caller takes
 * the lock per source rather than stalling every mod mutation for the duration
 * of a large batch. Adopted-thumbnail network work happens after lock release.
 */
/** Filename stem of a source VPK, used as the honest `sourceFileName` fallback
 *  for locally imported mods (GameBanana downloads get theirs from the file
 *  record). Empty stems collapse to undefined so the label chain skips them. */
function localSourceFileStem(fileName: string): string | undefined {
    const stem = fileName.replace(/\.vpk$/i, '').trim();
    return stem.length > 0 ? stem : undefined;
}

async function installedLocalVariantGroupProfile(
    deadlockPath: string,
    groupId: string,
    requireExisting: boolean
): Promise<LocalVariantGroupProfile | undefined> {
    const all = await scanMods(deadlockPath);
    const members = all
        .filter(mod => getModMetadata(mod.metaKey)?.localGroupId === groupId)
        .map(mod => toLocalVariantGroupMember(mod, undefined, false));
    if (members.length === 0) {
        if (requireExisting) throw new Error('The local variant group no longer exists');
        return undefined;
    }
    return resolveLocalVariantGroupProfile(members);
}

function localImportTags(path: string, metadata: ModMetadata, stat: { size: number; mtime: Date }) {
    const paths = readCachedCategoryPaths(categoryModelForSection(metadata.sourceSection));
    const classification = resolveModClassification({ path, size: stat.size, installedAt: stat.mtime.toISOString() }, metadata, paths);
    const categories = resolveCategoryPath(paths, { id: metadata.categoryId, name: metadata.categoryName ?? '' });
    const baseTags = metadata.tagOverrides?.base ?? [...new Set([
        ...categories.map(category => category.name).filter(label => !canonicalSupportedHeroName(label)),
        ...(metadata.sourceSection === 'Sound' ? ['Sounds'] : metadata.sourceSection === 'Wip' ? ['Wip'] : []),
        ...(!categories.length && classification.globalType ? [GLOBAL_MOD_TYPE_LABELS[classification.globalType]] : []),
    ])];
    return { heroes: classification.lockerHeroes,
        baseTags: [...new Map(baseTags.map(raw => normalizeCategoryLabel(raw)).filter(Boolean).map(tag => [tag.toLowerCase(), tag])).values()] };
}

const importPreparationOwners = new WeakSet<Electron.WebContents>();
ipcMain.handle('prepare-local-mod-import', async (event, path: string, requestId: string): Promise<PreparedLocalModImport> => {
    if (typeof path !== 'string' || !path || typeof requestId !== 'string' || !requestId) throw new Error('Invalid import source');
    const owner = event.sender;
    if (!importPreparationOwners.has(owner)) {
        importPreparationOwners.add(owner);
        const ownerId = owner.id;
        owner.once('destroyed', () => { void releaseLocalImport(ownerId).catch(error => console.warn('[import] Temporary cleanup failed:', error)); });
    }
    const preparation = await prepareLocalImport(path, owner.id, requestId);
    try {
        const members = [];
        for (const source of preparation.sources) {
            const metadata = computeAdoptionPatchAt(source.path, undefined);
            const stat = await fs.stat(source.path);
            const imprint = readImprintSummary(source.path);
            const recognized = imprint ? { ...imprint, thumbnailUrl: imprint.kind === 'mod'
                ? catalogThumbnailUrl(imprint.gamebananaId, imprint.section) : undefined } : null;
            members.push({ fileName: source.fileName, recognized, ...localImportTags(source.path, {
                ...metadata, sourceFileName: localSourceFileStem(source.fileName),
            }, stat) });
        }
        if (owner.isDestroyed()) throw new Error('Import inspection cancelled');
        return { id: preparation.id, size: preparation.size, members };
    } catch (error) {
        await releaseLocalImport(owner.id, requestId);
        throw error;
    }
});

ipcMain.handle('release-local-mod-import', (event, requestId: string) => releaseLocalImport(event.sender.id, requestId));
ipcMain.handle('get-local-mod-gallery', (_, groupId: string) => {
    if (!Object.values(loadMetadata()).some(metadata => metadata.localGroupId === groupId)) return [];
    return getLocalModGallery(groupId);
});
ipcMain.handle('set-mods-nsfw', async (_, modIds: string[], nsfw: boolean): Promise<WireMod[]> => {
    const deadlockPath = getActiveDeadlockPath();
    const devMode = loadSettings().devMode;
    if (!deadlockPath) throw new Error('No Deadlock path configured');
    if (!Array.isArray(modIds) || !modIds.length || modIds.some(id => typeof id !== 'string') || typeof nsfw !== 'boolean') {
        throw new Error('Invalid NSFW selection');
    }
    return runExclusiveModMutation(async () => {
        if (deadlockPath !== getActiveDeadlockPath()) throw new Error('The active installation changed');
        const all = await scanMods(deadlockPath);
        assertActiveModInstallation(deadlockPath, devMode);
        const ids = new Set(modIds);
        const members = all.filter(mod => ids.has(mod.id));
        if (members.length !== ids.size) throw new Error('Mod not found');
        for (const mod of members) setModMetadata(mod.metaKey, { nsfw });
        return enrichMods(all);
    }, { healPath: deadlockPath });
});
ipcMain.handle('set-local-mod-gallery', async (_, groupId: string, images: string[]): Promise<WireMod[]> => {
    const deadlockPath = getActiveDeadlockPath();
    const devMode = loadSettings().devMode;
    if (!deadlockPath) throw new Error('No Deadlock path configured');
    return runExclusiveModMutation(async () => {
        if (deadlockPath !== getActiveDeadlockPath()) throw new Error('The active installation changed');
        const all = await scanMods(deadlockPath);
        assertActiveModInstallation(deadlockPath, devMode);
        const members = all.filter(mod => getModMetadata(mod.metaKey)?.localGroupId === groupId && !mod.merged);
        if (!members.length) throw new Error('Local mod group not found');
        const existing = new Set([...getLocalModGallery(groupId), ...members.map(mod => getModMetadata(mod.metaKey)?.thumbnailUrl)]);
        if (!Array.isArray(images) || images.some(image => typeof image !== 'string'
            || !image.startsWith('data:') && !existing.has(image))) throw new Error('Invalid local artwork');
        await setLocalModGallery(groupId, images);
        assertActiveModInstallation(deadlockPath, devMode);
        // The gallery owns shared artwork, including an explicitly empty gallery.
        for (const mod of members) setModMetadata(mod.metaKey, { thumbnailUrl: undefined });
        return enrichMods(all);
    }, { healPath: deadlockPath });
});

async function importCustomModSource(
    deadlockPath: string,
    args: ImportCustomModArgs,
    thumbnailFetchTargets: AdoptedThumbnailTarget[],
    requireExistingGroup = false,
    preparedSources?: ExtractedVpk[],
    writtenGalleries = new Set<string>(),
): Promise<{ imported: number; needsReview: boolean; metaKeys: string[] }> {
    const {
        vpkPath,
        name,
        variantLabel: requestedVariantLabel,
        thumbnailDataUrl,
        nsfw,
        localGroupId: joinGroupId,
    } = args;

    if (!vpkPath || !existsSync(vpkPath)) {
        throw new Error('File not found');
    }
    if (!name?.trim()) {
        throw new Error('A name is required');
    }
    const trimmedName = name.trim();

    const lower = vpkPath.toLowerCase();
    const isVpk = lower.endsWith('.vpk');
    if (!isVpk && !isArchive(vpkPath)) {
        throw new Error('Selected file is not a .vpk or supported archive (.zip, .7z, .rar)');
    }

    // Resolve the list of source VPKs to import. A bare .vpk is a single
    // source; an archive is extracted to a temp dir first and every VPK it
    // contains becomes its own import (extractArchive already filters to .vpk).
    let sourceVpks: ExtractedVpk[];
    let tempDir: string | undefined;
    if (preparedSources) {
        sourceVpks = preparedSources;
    } else if (isVpk) {
        sourceVpks = [{ path: vpkPath, fileName: basename(vpkPath) }];
    } else {
        tempDir = await fs.mkdtemp(join(tmpdir(), 'grimoire-import-'));
        try {
            sourceVpks = await extractArchive(vpkPath, tempDir);
        } catch (err) {
            await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
            throw err;
        }
        if (sourceVpks.length === 0) {
            await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
            throw new Error('No .vpk file was found inside the archive.');
        }
    }

    // A multi-VPK archive is one mod shipped as several interchangeable files,
    // so its members share a freshly minted local group id: the Installed page
    // collapses them into one variant card exactly like a multi-file GameBanana
    // submission. The id is grouping state only (no provenance, no meaning
    // outside this install). A single-VPK import stays standalone, and an
    // archive whose imprints name different mods is imported as those mods.
    //
    // An import addressed to an existing group ("Add variant") overrides all
    // of that: every VPK joins that group, INCLUDING a lone one, which is the
    // whole point of the affordance. The caller passes the group's name as
    // `name`, so the members stay name-unified without a second write.
    // planLocalImport holds these rules.
    const joinId = joinGroupId?.trim() || undefined;
    let groupProfile: LocalVariantGroupProfile | undefined;
    const importWrites: LocalImportTransactionWrite[] = [];
    const finalMetaKeys: string[] = [];
    const thumbnailStart = thumbnailFetchTargets.length;
    let needsReview = false;
    const passedReview = new Set<string>();

    try {
        const distinguishingFolders = resolveDistinguishingFolders(sourceVpks);
        const archiveFileStem = !isVpk
            ? basename(vpkPath).replace(/\.(zip|7z|rar|vpk)$/i, '').trim()
            : '';
        const plan = planLocalImport(
            sourceVpks.map((source, index) => {
                // Label seed: the author's meaningful folder inside the archive
                // (never Deadlock install-path boilerplate like `addons/`),
                // falling back to the archive stem (for single-VPK archives) or
                // the VPK filename stem.
                const rawSingleFolder = meaningfulArchiveFolder(source.archiveDir ?? source.archiveFolder);
                const singleFolderSeed = rawSingleFolder && normalizeArchiveFolderKey(rawSingleFolder) !== normalizeArchiveFolderKey(trimmedName)
                    ? rawSingleFolder
                    : undefined;
                const folderSeed = sourceVpks.length > 1
                    ? distinguishingFolders[index].join(' ')
                    : singleFolderSeed;
                return {
                    seed: folderSeed || (
                        !isVpk && sourceVpks.length === 1 && archiveFileStem
                            ? archiveFileStem
                            : localSourceFileStem(source.fileName)
                    ),
                    // The dialog already read a bare VPK's imprint and sends the
                    // label the user saw, so only archive members are read here.
                    imprint: isVpk ? null : readImprintSummary(source.path),
                };
            }),
            trimmedName,
            requestedVariantLabel,
            joinId,
            randomUUID
        );
        groupProfile = joinId
            ? await installedLocalVariantGroupProfile(deadlockPath, joinId, requireExistingGroup)
            : undefined;
        // Complete the whole source while disabled. Review is a separate
        // activation step after the batch and import dialog have finished.
        for (let i = 0; i < sourceVpks.length; i++) {
            const destPath = await importDisabledVpk(deadlockPath, sourceVpks[i].path);
            const destMetaKey = metaKeyFor(destPath);
            // Record only committed files owned by this import for rollback.
            importWrites.push({ destPath, metaKey: destMetaKey });
            const trusted = modSafetySnapshot(destPath)?.trusted;
            needsReview ||= trusted === false;
            if (trusted) passedReview.add(destPath);

            // Scrub any orphan metadata at this slot before writing.
            // setModMetadata merges into the existing entry, so stale fields
            // (gameBananaId, categoryName, etc.) from a prior occupant would
            // otherwise stick to the new local mod and visually merge it with
            // unrelated mods.
            removeModMetadata(destMetaKey);
            // Grouped members all carry the SAME name (the card title comes from
            // the group's primary) and are told apart by their variant label
            // instead of the old "(N)" suffix.
            const { modName: stampedName, localGroupId, variantLabel } = plan[i];
            await setModMetadataWithHash(destMetaKey, {
                modName: stampedName,
                thumbnailUrl: args.galleryImages === undefined ? thumbnailDataUrl : undefined,
                localImport: true,
                nsfw: !!nsfw,
                sourceFileName: localSourceFileStem(sourceVpks[i].fileName),
                localGroupId,
                priorityMod: groupProfile?.priorityMod ? true : undefined,
                variantLabel,
            }, destPath);

            // ADOPTION: the just-copied VPK may already carry a Grimoire
            // imprint (the user re-imported an already-imprinted file, or
            // extracted one from an archive). Fill in whatever the embed
            // knows that the freshly-stamped sidecar above doesn't -
            // gamebananaId/author/category/etc. - so a later bulk imprint
            // classifies against a sidecar that already agrees with the
            // embed instead of one that looks impoverished by comparison
            // (the live bug this build fixes: without this, the next bulk
            // run would re-imprint FROM the impoverished sidecar and wipe
            // the embed's real identity). The user-typed name always wins
            // (setModMetadataWithHash already wrote it above; adoption's
            // own modName fill-in only fires when the sidecar has none,
            // which never happens here since stampedName is always set).
            const adoptionPatch = computeAdoptionPatchAt(destPath, getModMetadata(destMetaKey));
            if (hasAdoptionFields(adoptionPatch)) {
                setModMetadata(destMetaKey, adoptionPatch);
            }

            if (args.tagChanges) {
                const current = getModMetadata(destMetaKey) ?? {};
                const detected = localImportTags(destPath, current, await fs.stat(destPath));
                const overrides = { ...current.tagOverrides };
                for (const axis of ['base', 'heroes'] as const) {
                    const normalize = (tag: string) => axis === 'base' ? normalizeCategoryLabel(tag) : canonicalSupportedHeroName(tag) ?? tag.trim();
                    const added = (args.tagChanges.add[axis] ?? []).map(normalize).filter(Boolean);
                    const removed = new Set((args.tagChanges.remove[axis] ?? []).map(tag => normalize(tag).toLowerCase()));
                    if (!added.length && !removed.size) continue;
                    const initial = axis === 'base' ? detected.baseTags : detected.heroes;
                    overrides[axis] = [...new Map([...initial.map(normalize).filter(tag => !removed.has(tag.toLowerCase())), ...added]
                        .map(tag => [tag.toLowerCase(), tag])).values()];
                }
                if (Object.keys(overrides).length) setModMetadata(destMetaKey, { tagOverrides: overrides });
            }
            finalMetaKeys.push(destMetaKey);

            // Membership is organizational. Adopted identity, manual tags, and
            // payload detection stay on this file and never inherit a peer's
            // Locker classification. Placement was set from the group above.

            // Stamp imprinted/imprintStale from the embed truth immediately,
            // so the toolbar button's pending count is honest without
            // waiting for a restart (backfillImprintedFlags would otherwise
            // be the only thing to notice). Classify AFTER adoption so a
            // richer embed that adoption just caught the sidecar up to
            // reads fresh, not stale. hasAnyImprint (not
            // readAdoptionEmbedFields) is the right "is this file imprinted
            // at all" check: it also counts a re-imported merge embed,
            // which adoption itself deliberately never reads fields from.
            const finalMeta = getModMetadata(destMetaKey);
            if (hasAnyImprint(destPath)) {
                setModMetadata(destMetaKey, {
                    imprinted: true,
                    imprintStale: classifyEmbedFreshnessAt(destPath, stampedName, finalMeta) === 'stale',
                });
            }

            // THUMBNAIL FETCH: adoption may have just learned a gamebananaId
            // for a mod whose sidecar has no thumbnail (a local import of an
            // already-imprinted file never had a chance to fetch one). Queue
            // it; the actual network fetch runs after this handler returns
            // (best-effort, never blocks or fails the import).
            const adoptedGbId = finalMeta?.gameBananaId;
            const needsThumbnail = !finalMeta?.thumbnailUrl && !args.galleryImages?.length
                && !(localGroupId && hasLocalModGallery(localGroupId));
            const needsAudio = finalMeta?.sourceSection === 'Sound' && !finalMeta.audioUrl;
            if (adoptedGbId && (needsThumbnail || needsAudio)) {
                thumbnailFetchTargets.push({
                    metaKey: destMetaKey,
                    gameBananaId: adoptedGbId,
                    section: finalMeta?.sourceSection || 'Mod',
                    // The hash setModMetadataWithHash just stamped: pins the
                    // fetch to THIS file, so a recycled slot is never stamped.
                    expectedSha256: finalMeta?.sha256,
                });
            }
        }
        if (joinId && args.galleryImages !== undefined && !writtenGalleries.has(joinId)) {
            if (args.galleryImages.length || hasLocalModGallery(joinId)) await setLocalModGallery(joinId, args.galleryImages);
            writtenGalleries.add(joinId);
        }
    } catch (err) {
        const rollbackFailures = await rollbackLocalImport(
            importWrites,
            thumbnailFetchTargets,
            thumbnailStart,
            {
                removeFile: (path) => fs.unlink(path),
                clearMetadata: (metaKey) => removeModMetadata(metaKey),
            }
        );
        if (rollbackFailures.length > 0) {
            const reason = err instanceof Error ? err.message : String(err);
            throw new Error(`${reason} (rollback incomplete: ${rollbackFailures.join('; ')})`, { cause: err });
        }
        throw err;
    } finally {
        if (tempDir) {
            await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
        }
    }

    // Imports land disabled to wait for the safety review. With the review off
    // they go live like any install; one that can't get a slot stays disabled.
    // With it on, "Enable mods after download" turns on the files that already
    // passed. One that needs a decision stays disabled for the Mod safety page:
    // enabling it here would raise the prompt under the mutation lock, behind
    // the still-open import dialog.
    const settings = loadSettings();
    const goesLive = (destPath: string): boolean => !settings.experimentalModSafety
        || (settings.autoEnableDownloads === true && passedReview.has(destPath));
    if (importWrites.some(({ destPath }) => goesLive(destPath))) {
        const mods = await scanMods(deadlockPath);
        for (const { destPath, metaKey } of importWrites) {
            if (!goesLive(destPath)) continue;
            try {
                const enabled = await enableModUnlocked(deadlockPath, mods.find((m) => m.path === destPath)!.id);
                const keyIndex = finalMetaKeys.indexOf(metaKey);
                if (keyIndex >= 0) finalMetaKeys[keyIndex] = enabled.metaKey;
                for (const target of thumbnailFetchTargets) {
                    if (target.metaKey === metaKey) target.metaKey = enabled.metaKey;
                }
            } catch (err) {
                console.warn(`[import] ${basename(destPath)} stays disabled:`, err);
            }
        }
    }

    return { imported: sourceVpks.length, needsReview, metaKeys: finalMetaKeys };
}

/**
 * Fire the adopted-thumbnail fetches a just-finished import queued up.
 * Fire-and-forget: never awaited, so a network failure can't affect the import
 * result already being returned to the renderer. Each fetch re-verifies slot
 * identity before writing (see services/adoptedThumbnail.ts).
 */
function fireAdoptedThumbnailFetches(targets: AdoptedThumbnailTarget[]): void {
    for (const target of targets) {
        void fetchAdoptedThumbnail(target);
    }
}

// import-custom-mods - batch local import.
//
// LOCK SCOPE: each source takes the exclusive mod mutation on its own, NOT the
// batch as a whole. Each source (including all VPKs inside one archive) commits
// or rolls back under one lock. Each disabled file gets its own unique path.
// Holding the queue for the whole batch would block every other mod mutation
// in the app for the minutes a 30-archive batch can take.
//
// Per-source failures are collected, never thrown: one corrupt archive (or
// hitting the 99-active cap partway) must not discard the sources that already
// landed, and the renderer needs to know which rows survived. Progress is
// streamed to the requesting renderer via 'import-custom-mods-progress' so long
// copies aren't a frozen dialog.
ipcMain.handle(
    'import-custom-mods',
    async (event, args: ImportCustomModsBatchArgs): Promise<ImportCustomModsBatchResult> => {
        const deadlockPath = getActiveDeadlockPath();
        const devMode = loadSettings().devMode;
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const items = args?.items ?? [];
        if (items.length === 0) {
            // Do NOT end this message with the bare word "import": electron-vite's
            // CJS-shim plugin scans the bundled chunk with an ESM-import regex, and
            // `import"` (word + closing quote) makes it match on through to the next
            // quote, splicing the shim into whatever string literal follows.
            throw new Error('No files were selected');
        }

        const thumbnailFetchTargets: AdoptedThumbnailTarget[] = [];
        const results: ImportCustomModResult[] = [];
        // Inspect every prepared source before the first installation write.
        // A stale selection must not silently install only part of the batch.
        await Promise.all(items.map(item => item.preparationId
            ? getPreparedLocalImport(item.preparationId, event.sender.id, item.vpkPath) : undefined));
        for (const item of items) {
            if (item.galleryImages !== undefined && (!Array.isArray(item.galleryImages)
                || item.galleryImages.some(image => typeof image !== 'string' || !image.startsWith('data:image/') && !/^https?:\/\//.test(image)))) {
                throw new Error('Invalid gallery images');
            }
            if (item.tagChanges) {
                for (const action of ['add', 'remove'] as const) for (const axis of ['base', 'heroes'] as const) {
                    const values = item.tagChanges[action]?.[axis];
                    if (values !== undefined && (!Array.isArray(values) || values.length > 1000
                        || values.some(value => typeof value !== 'string' || value.length > 200))) throw new Error('Invalid tag selections');
                }
            }
        }
        const sourceMetaKeys: string[][] = [];
        const writtenGalleries = new Set<string>();
        const total = items.length;
        // Batch keys are renderer-local handles, never persistent identity.
        // Resolve them once before the loop so every selected source shares a
        // main-minted UUID, and echo it in results for partial-failure retries.
        const localGroupIds = resolveImportVariantGroupIds(items, randomUUID);
        const galleryByGroup = new Map<string, string[]>();
        items.forEach((item, index) => {
            const group = localGroupIds[index];
            if (group && item.galleryImages !== undefined && (!galleryByGroup.has(group) || item.galleryImages.length > 0)) {
                galleryByGroup.set(group, item.galleryImages);
            }
        });
        const report = (progress: ImportCustomModsProgress): void => {
            if (!event.sender.isDestroyed()) event.sender.send('import-custom-mods-progress', progress);
        };

        for (let index = 0; index < total; index++) {
            const item = items[index];
            const localGroupId = localGroupIds[index];
            const resolvedItem = { ...item, localGroupId,
                ...(localGroupId && galleryByGroup.has(localGroupId) ? { galleryImages: galleryByGroup.get(localGroupId) } : {}),
            };
            report({ index, total, vpkPath: item.vpkPath, phase: 'importing' });
            try {
                const { imported, needsReview, metaKeys } = await runExclusiveModMutation(async () => {
                    assertActiveModInstallation(deadlockPath, devMode);
                    const install = (sources?: ExtractedVpk[]) => importCustomModSource(
                        deadlockPath,
                        resolvedItem,
                        thumbnailFetchTargets,
                        !!item.localGroupId?.trim(),
                        sources,
                        writtenGalleries,
                    );
                    return item.preparationId
                        ? withPreparedLocalImport(item.preparationId, event.sender.id, item.vpkPath, preparation => install(preparation.sources))
                        : install();
                },
                    { healPath: deadlockPath }
                );
                sourceMetaKeys[index] = metaKeys;
                results.push({ vpkPath: item.vpkPath, ok: true, imported, localGroupId, needsReview });
                report({ index, total, vpkPath: item.vpkPath, phase: 'done', imported });
            } catch (err) {
                const error = err instanceof Error ? err.message : String(err);
                results.push({
                    vpkPath: item.vpkPath,
                    ok: false,
                    imported: 0,
                    error,
                });
                console.warn(`[mods] Batch import failed for ${item.vpkPath}: ${error}`);
                report({ index, total, vpkPath: item.vpkPath, phase: 'failed', error });
            }
        }

        const mods = await scanMods(deadlockPath);
        const persistedGroupIds = new Set(
            mods
                .map((mod) => getModMetadata(mod.metaKey)?.localGroupId)
                .filter((groupId): groupId is string => !!groupId)
        );
        const retryGroupIds = resolvePersistedImportVariantGroupIds(
            localGroupIds,
            persistedGroupIds
        );
        for (let index = 0; index < results.length; index++) {
            if (!results[index].ok) results[index].localGroupId = retryGroupIds[index];
        }
        const result = enrichMods(mods);
        results.forEach((entry, index) => {
            if (entry.ok) entry.importedModIds = mods.filter(mod => sourceMetaKeys[index]?.includes(mod.metaKey)).map(mod => mod.id);
        });
        fireAdoptedThumbnailFetches(thumbnailFetchTargets);
        return { mods: result, results };
    }
);

// foundry:swapSound
// Build a hero sound-swap addon VPK (drop your own MP3 onto a hero gameplay
// sound event) and install it as a tracked local mod, mirroring
// import-soul-container-glb's build -> allocate -> copy -> metadata flow. Event
// mode with --pool all: every clip in the event's randomizer pool is overridden
// with the user audio, so the swapped sound always plays. Tagged with lockerHero
// so it groups under the hero in the Locker. v1 takes MP3 only (the mint path
// parses the rate/channels from MP3 frame headers, no ffmpeg).
ipcMain.handle(
    'foundry:swapSound',
    async (_, args: HeroSoundSwapRequest): Promise<WireMod[]> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const {
            heroCodename,
            heroName,
            event,
            clipPaths,
            audioPath,
            name,
            loop,
            thumbnailDataUrl,
            nsfw,
            trimStartMs,
            trimEndMs,
            gainDb,
        } = args;
        const hasClips = Array.isArray(clipPaths) && clipPaths.length > 0;
        if (!name?.trim()) {
            throw new Error('A name is required');
        }
        if (!event?.trim() && !hasClips) {
            throw new Error('A sound event or clip is required');
        }
        if (!audioPath || !existsSync(audioPath)) {
            throw new Error('Audio file not found');
        }
        if (!audioPath.toLowerCase().endsWith('.mp3')) {
            throw new Error('Audio must be an MP3 file (other formats are not supported yet).');
        }

        // 1. Build the swap VPK to a temp staging path. Gameplay rows pass an
        //    event (event mode); voice lines pass clipPaths (clip mode), which
        //    win when both are present.
        const built = await buildHeroSoundSwapVpk(deadlockPath, {
            heroCodename,
            event: event?.trim(),
            clipPaths: hasClips ? clipPaths : undefined,
            audioPath,
            loop: loop ?? 'auto',
            trimStartMs,
            trimEndMs,
            gainDb,
        });

        try {
            // 2. Install into the next free ENABLED slot.
            const destPath = await installEnabledVpk(deadlockPath, built.vpkPath);
            const destMetaKey = metaKeyFor(destPath);

            const soundSwap: SoundSwapInfo = {
                heroCodename: built.soundCodename,
                event: event?.trim() || clipPaths?.[0] || '',
                audioFileName: basename(audioPath),
                loop: loop ?? 'auto',
                pool: 'all',
            };

            // 3. Scrub orphan metadata, then write the local-import entry. Tag it
            //    with lockerHero (display name) so it groups under the hero in the
            //    Locker; sourceSection marks it a Foundry sound swap.
            removeModMetadata(destMetaKey);
            await setModMetadataWithHash(
                destMetaKey,
                {
                    modName: name.trim(),
                    thumbnailUrl: thumbnailDataUrl,
                    nsfw: !!nsfw,
                    // 'Sound' routes the mod through the Locker's Sounds bucket
                    // (isLockerManagedSound) instead of the hero-skin pile
                    // (isLockerManagedMod treats any non-'Sound' + lockerHero mod
                    // as a skin card). The lockerHero tag makes it hero-specific,
                    // which short-circuits the global-sound-category drop. The
                    // Foundry-swap provenance lives in `soundSwap`, not the section.
                    sourceSection: 'Sound',
                    categoryName: 'Sounds',
                    ...(heroName?.trim()
                        ? { lockerHero: heroName.trim(), lockerHeroSource: 'manual' as LockerHeroSource }
                        : {}),
                    soundSwap,
                },
                destPath
            );

            const mods = await scanMods(deadlockPath);
            return enrichMods(mods);
        } finally {
            // 4. Always remove the temp staging dir (the installed copy is
            //    byte-identical, so nothing is lost).
            await cleanupHeroSoundSwapBuild(built.vpkPath);
        }
    }
);

// preview-soul-container-glb
// Build the override VPK for the current orientation and export its model back
// to a GLB so the import modal can render EXACTLY what will load in-game (the
// preview can't drift from the build). Temp artifacts are cleaned up by the
// service. Geometry depends only on orient/rotate, so the modal calls this
// (debounced) on orientation changes, not on every keystroke.
ipcMain.handle(
    'preview-soul-container-glb',
    async (_, args: PreviewSoulContainerGlbArgs): Promise<SoulContainerPreview> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const preview = await previewSoulContainerGlb(deadlockPath, {
            glbPath: args.glbPath,
            name: 'preview',
            orient: args.orient,
            rotate: args.rotate,
            yaw: args.yaw,
            upright: args.upright,
            glow: args.glow,
        });
        return {
            glbBase64: preview.glbBase64,
            orient: preview.orient,
            fitScale: preview.report.fitScale,
            sourceSpan: preview.report.sourceSpan,
            targetSpan: preview.report.targetSpan,
        };
    }
);

// import-soul-container-glb
// Build a soul-container override VPK from a user GLB (bundled `vpkmerge
// soul-container import`) and install it as a tracked local mod, mirroring
// import-custom-mod's allocate -> copy -> metadata flow. Soul-container imports
// all override the same canonical model path, so two enabled at once would
// fight: when `replaceMetaKey` is given we reuse that slot in place instead of
// allocating a new one (the UI offers this when another import is already
// enabled).
ipcMain.handle(
    'import-soul-container-glb',
    async (_, args: ImportSoulContainerGlbArgs): Promise<Mod[]> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const { glbPath, name, orient, rotate, yaw, upright, glow, status, notes, nsfw, thumbnailDataUrl, replaceMetaKey } = args;
        if (!name?.trim()) {
            throw new Error('A name is required');
        }

        // 1. Build the override VPK to a temp staging path.
        const built = await buildSoulContainerVpk(deadlockPath, {
            glbPath,
            name: name.trim(),
            orient,
            rotate,
            yaw,
            upright,
            glow,
        });

        try {
            // 2. Resolve the destination slot: reuse the previous import's slot
            //    when replacing (never stack two soul containers), else install
            //    into the next free ENABLED slot.
            const replacePath = replaceMetaKey ? await resolveModVpk(deadlockPath, replaceMetaKey) : null;

            // Captured before the copy replaces it: a REUSED slot keeps its
            // fileName and metaKey but gets new bytes, so saved profile entries
            // have to be moved onto the new hash below. A fresh slot is skipped
            // deliberately: any sidecar entry still sitting there is an orphan
            // of a deleted mod, and retargeting it would hand this import that
            // dead mod's profile entries.
            const previousSha = replacePath ? getModMetadata(metaKeyFor(replacePath))?.sha256 : undefined;

            const destPath = await installEnabledVpk(deadlockPath, built.vpkPath, replacePath ?? undefined);
            const destMetaKey = metaKeyFor(destPath);
            // A reused slot may have a stale exported-GLB cache; drop it so the
            // Locker tile re-exports the new model.
            await clearSoulModelCache(destMetaKey);

            const soulImport: SoulContainerImportInfo = {
                glbFileName: basename(glbPath),
                orient,
                glow,
                ...(rotate && (rotate[0] || rotate[1] || rotate[2]) ? { rotate } : {}),
                ...(yaw ? { yaw } : {}),
                ...(upright === false ? { upright } : {}),
                vpkmergeVersion: built.report.version,
                fitScale: built.report.fitScale,
                sourceSpan: built.report.sourceSpan,
                targetSpan: built.report.targetSpan,
                status: status ?? 'untested',
            };

            // 3. Scrub orphan metadata, then write the local-import entry. We set
            //    globalType explicitly (it always classifies as soul-container) so
            //    it lands in the Locker's Global soul-container group immediately.
            removeModMetadata(destMetaKey);
            await setModMetadataWithHash(
                destMetaKey,
                {
                    modName: name.trim(),
                    thumbnailUrl: thumbnailDataUrl,
                    nsfw: !!nsfw,
                    sourceSection: 'SoulContainerImport',
                    globalType: 'soul-container',
                    soulImport,
                    ...(notes?.trim() ? { variantLabel: notes.trim() } : {}),
                },
                destPath
            );
            retargetProfileModSha(previousSha, getModMetadata(destMetaKey)?.sha256);

            const mods = await scanMods(deadlockPath);
            return enrichMods(mods);
        } finally {
            // 4. Always remove the temp staging dir (the installed copy is
            //    byte-identical, so nothing is lost).
            await cleanupSoulContainerBuild(built.vpkPath);
        }
    }
);

// export-soul-container-glb
// Build the same soul-container override VPK import-soul-container-glb builds, but
// save it to disk via a native dialog instead of installing it into the mod list
// (the export half of the Foundry output layer). Returns { exported: false } if
// the user cancels the save dialog.
ipcMain.handle(
    'export-soul-container-glb',
    async (_, args: ImportSoulContainerGlbArgs): Promise<VpkExportResult> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const { glbPath, name, orient, rotate, yaw, upright, glow } = args;
        if (!name?.trim()) {
            throw new Error('A name is required');
        }

        const built = await buildSoulContainerVpk(deadlockPath, {
            glbPath,
            name: name.trim(),
            orient,
            rotate,
            yaw,
            upright,
            glow,
        });
        try {
            return await exportVpkViaDialog(built.vpkPath, exportVpkFileName(name));
        } finally {
            await cleanupSoulContainerBuild(built.vpkPath);
        }
    }
);

// preview-spirit-urn-glb
// Build the urn override VPK for the current orientation/span and export its
// model back to a GLB so the import modal renders EXACTLY what loads in-game.
// Mirrors preview-soul-container-glb.
ipcMain.handle(
    'preview-spirit-urn-glb',
    async (_, args: PreviewSpiritUrnGlbArgs): Promise<SpiritUrnPreview> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const preview = await previewSpiritUrnGlb(deadlockPath, {
            glbPath: args.glbPath,
            name: 'preview',
            orient: args.orient,
            rotate: args.rotate,
            ground: args.ground,
            span: args.span,
        });
        return {
            glbBase64: preview.glbBase64,
            orient: preview.orient,
            fitScale: preview.report.fitScale,
            sourceSpan: preview.report.sourceSpan,
            targetSpan: preview.report.targetSpan,
        };
    }
);

// import-spirit-urn-glb
// Build a Spirit Urn override VPK from a user GLB (bundled `vpkmerge
// soul-container import-urn`) and install it as a tracked local mod, mirroring
// import-soul-container-glb. Urn imports all override the same model path
// (idol_urn.vmdl_c), so two enabled at once would fight: when `replaceMetaKey`
// is given we reuse that slot in place instead of allocating a new one.
ipcMain.handle(
    'import-spirit-urn-glb',
    async (_, args: ImportSpiritUrnGlbArgs): Promise<Mod[]> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const { glbPath, name, orient, rotate, ground, span, status, notes, nsfw, thumbnailDataUrl, replaceMetaKey } = args;
        if (!name?.trim()) {
            throw new Error('A name is required');
        }

        // 1. Build the override VPK to a temp staging path.
        const built = await buildSpiritUrnVpk(deadlockPath, {
            glbPath,
            name: name.trim(),
            orient,
            rotate,
            ground,
            span,
        });

        try {
            // 2. Resolve the destination slot: reuse the previous import's slot
            //    when replacing (never stack two urns), else install into the
            //    next free ENABLED slot the same way import-soul-container-glb does.
            const replacePath = replaceMetaKey ? await resolveModVpk(deadlockPath, replaceMetaKey) : null;

            // Same capture as import-soul-container-glb: a reused slot keeps
            // its fileName and metaKey but gets new bytes, a fresh one carries
            // only orphan metadata worth ignoring.
            const previousSha = replacePath ? getModMetadata(metaKeyFor(replacePath))?.sha256 : undefined;

            const destPath = await installEnabledVpk(deadlockPath, built.vpkPath, replacePath ?? undefined);
            const destMetaKey = metaKeyFor(destPath);
            // A reused slot may have a stale exported-GLB cache; drop it so the
            // Locker tile re-exports the new model.
            await clearSoulModelCache(destMetaKey);

            const urnImport: UrnImportInfo = {
                glbFileName: basename(glbPath),
                orient,
                ...(rotate && (rotate[0] || rotate[1] || rotate[2]) ? { rotate } : {}),
                ...(ground ? { ground } : {}),
                span,
                vpkmergeVersion: built.report.version,
                fitScale: built.report.fitScale,
                sourceSpan: built.report.sourceSpan,
                targetSpan: built.report.targetSpan,
                status: status ?? 'untested',
            };

            // 3. Scrub orphan metadata, then write the local-import entry. We set
            //    globalType explicitly (always 'spirit-urn') so it lands in the
            //    Locker's Global spirit-urn group immediately.
            removeModMetadata(destMetaKey);
            await setModMetadataWithHash(
                destMetaKey,
                {
                    modName: name.trim(),
                    thumbnailUrl: thumbnailDataUrl,
                    nsfw: !!nsfw,
                    sourceSection: 'SpiritUrnImport',
                    globalType: 'spirit-urn',
                    urnImport,
                    ...(notes?.trim() ? { variantLabel: notes.trim() } : {}),
                },
                destPath
            );
            retargetProfileModSha(previousSha, getModMetadata(destMetaKey)?.sha256);

            const mods = await scanMods(deadlockPath);
            return enrichMods(mods);
        } finally {
            // 4. Always remove the temp staging dir (the installed copy is
            //    byte-identical, so nothing is lost).
            await cleanupSpiritUrnBuild(built.vpkPath);
        }
    }
);

// export-spirit-urn-glb
// Disk-export counterpart of import-spirit-urn-glb: build the same urn override
// VPK, then save it to disk via a native dialog instead of installing it.
ipcMain.handle(
    'export-spirit-urn-glb',
    async (_, args: ImportSpiritUrnGlbArgs): Promise<VpkExportResult> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const { glbPath, name, orient, rotate, ground, span } = args;
        if (!name?.trim()) {
            throw new Error('A name is required');
        }

        const built = await buildSpiritUrnVpk(deadlockPath, {
            glbPath,
            name: name.trim(),
            orient,
            rotate,
            ground,
            span,
        });
        try {
            return await exportVpkViaDialog(built.vpkPath, exportVpkFileName(name));
        } finally {
            await cleanupSpiritUrnBuild(built.vpkPath);
        }
    }
);

// merge-mods — combine multiple installed VPKs into one via vpkmerge. Sources
// are disabled (moved to .disabled/) so their priority slots free up; the
// merged mod takes the next available pakNN slot. Manifest (source list +
// portable-profile share code) is stored in the merged mod's metadata so
// unmerge can either re-enable the originals or fall back to the share code.
ipcMain.handle('merge-mods', async (_, args: MergeModsArgs): Promise<Mod> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    const result = await mergeMods(deadlockPath, args.modIds, {
        name: args.name,
        thumbnailDataUrl: args.thumbnailDataUrl,
        strict: args.strict,
    });
    return enrichMod(result.mod);
});

// unmerge-mod — reverse a merge by re-enabling sources still on disk and
// deleting the merged VPK. Returns missing-source filenames + the share code
// so the renderer can offer the portable-profile import flow for recovery.
ipcMain.handle(
    'unmerge-mod',
    async (_, mergedModId: string): Promise<UnmergeModResult> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const result = await unmergeMod(deadlockPath, mergedModId);
        return {
            ...result,
            recovered: enrichMods(result.recovered),
        };
    }
);

// extract-merge-source — pull one source out of a merged VPK and restore it as
// a standalone mod. The remaining sources are re-merged in place (or the merge
// dissolves when fewer than two would remain).
ipcMain.handle(
    'extract-merge-source',
    async (
        _,
        mergedModId: string,
        sourceFileName: string
    ): Promise<ExtractMergeSourceResult> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        const result = await extractMergeSource(deadlockPath, mergedModId, sourceFileName);
        return {
            ...result,
            merged: result.merged ? enrichMod(result.merged) : null,
            restored: enrichMods(result.restored),
        };
    }
);

// add-merge-sources - rebuild an existing merged VPK in its current slot with
// additional standalone source mods. Strict failures leave the original merge
// untouched because the service builds and embeds to a dotfile before swap.
ipcMain.handle(
    'add-merge-sources',
    async (
        _,
        mergedModId: string,
        addModIds: string[],
        strict = false
    ): Promise<AddMergeSourcesResult> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        return addMergeSources(deadlockPath, mergedModId, addModIds, { strict });
    }
);

// replace-merge-sources - swap absorbed sources for freshly downloaded
// replacements and rebuild the merge in its current slot. Each replacement
// inherits the retired source's merge-time priority, so collision order
// survives. Old source VPKs are deleted only after the swap lands.
ipcMain.handle(
    'replace-merge-sources',
    async (
        _,
        mergedModId: string,
        replacements: MergeSourceReplacement[],
        strict = false
    ): Promise<ReplaceMergeSourcesResult> => {
        const deadlockPath = getActiveDeadlockPath();
        if (!deadlockPath) {
            throw new Error('No Deadlock path configured');
        }
        return replaceMergeSources(deadlockPath, mergedModId, replacements, { strict });
    }
);

// imprint-one-mod: re-pack a single installed VPK in place with a self-identifying
// addoninfo.txt embed (path B). Refuses if the running game has the mod loaded.
// Canonical identity (metadata.sha256) is unchanged; the embed carries it.
ipcMain.handle('imprint-one-mod', async (_, modId: string): Promise<Mod> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    const imprinted = await imprintOneMod(deadlockPath, modId);
    return enrichMod(imprinted);
});

// imprint-all-installed: retroactively imprint the whole installed library in place.
// Loaded mods are skipped and reported; per-mod failures are collected. Streams
// progress to the requesting renderer via 'imprint-all-installed-progress'.
ipcMain.handle('imprint-all-installed', async (event) => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    return imprintAllInstalled(deadlockPath, (progress) =>
        event.sender.send('imprint-all-installed-progress', progress)
    );
});

// imprint-preflight: no-network dry-run that classifies every installed mod into
// imprint buckets (eligible / already-imprinted / blocked-loaded / merged /
// locker-managed / anomalous) WITHOUT mutating any file. Drives the pre-commit
// confirmation UI. Never re-records any canonical identity (KEYSTONE).
ipcMain.handle('imprint-preflight', async (): Promise<ImprintPreflightResult> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    return imprintPreflight(deadlockPath);
});

// read-imprint-details: read back the FULL embedded imprint of one installed VPK
// for the "View imprint" modal. Strictly read-only: reuses the existing embed
// readers (readEmbeddedAddonInfoText/parseAddonInfo + readEmbeddedModinfo),
// takes no lock, writes no metadata, mutates no file. Returns null (not an
// error) when the file carries no addoninfo.txt or a foreign embed without a
// recoverable original identity, so a stale `imprinted` flag degrades to the
// modal's empty state. A legacy (pre-redo) imprint returns its carried
// identity + addoninfo fields with modinfo: null. fs/scan errors propagate as
// normal IPC errors.
ipcMain.handle('read-imprint-details', async (_, modId: string): Promise<ImprintDetails | null> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    const mods = await scanMods(deadlockPath);
    const mod = mods.find((m) => m.id === modId);
    if (!mod) {
        throw new Error(`Mod not found: ${modId}`);
    }

    // One entry read serves both the raw view and the parsed projection.
    const rawAddonInfo = readEmbeddedAddonInfoText(mod.path);
    if (rawAddonInfo === null) return null;
    const embedded = parseAddonInfo(rawAddonInfo);
    // Reuse the embed-validity rule (a recoverable original sha256, current
    // keys or legacy shim, is what makes an embed a Grimoire imprint); a
    // foreign embed reads as "none".
    const original = carryForwardOriginalIdentity(embedded, readLegacyGrimoireMergeMeta(mod.path));
    if (!original) return null;

    return {
        title: embedded.title,
        author: embedded.author,
        gamebananaId: embedded.gamebananaId,
        gamebananaFileId: embedded.gamebananaFileId,
        sourceUrl: embedded.sourceUrl,
        buildDate: embedded.buildDate,
        originalSha256: original.sha256,
        originalCrc32: original.crc32,
        originalSize: original.size,
        rawAddonInfo,
        modinfo: readEmbeddedModinfo(mod.path),
    };
});

// peek-imprint: read-only recognition check for the import dialog. Takes an
// absolute file path directly (the user's picked source .vpk, BEFORE it is
// copied/imported anywhere), not a modId - there is no installed Mod yet at
// this point. No lock, no writes, no scanMods: same read-only contract as
// read-imprint-details, just against an arbitrary path instead of an
// installed slot. Returns null when the path isn't a readable .vpk or carries
// no recoverable Grimoire embed, so the dialog's recognition note simply
// doesn't show rather than erroring.
ipcMain.handle('peek-imprint', async (_, filePath: string): Promise<PeekImprintResult | null> => {
    const summary = readImprintSummary(filePath);
    if (!summary) return null;
    const { section, ...imprint } = summary;
    return {
        ...imprint,
        thumbnailUrl:
            imprint.kind === 'mod' ? catalogThumbnailUrl(imprint.gamebananaId, section) : undefined,
    };
});

/** What a VPK's embed says about itself: the import dialog's recognition note,
 *  and the names an imported archive member gets. Read-only. */
function readImprintSummary(
    filePath: string
): (Omit<PeekImprintResult, 'thumbnailUrl'> & { section?: string }) | null {
    if (!filePath || !filePath.toLowerCase().endsWith('.vpk') || !existsSync(filePath)) {
        return null;
    }

    const modinfo = readEmbeddedModinfo(filePath);
    if (modinfo) {
        if (modinfo.kind === 'merge') {
            return { title: modinfo.merge.title || modinfo.title, kind: 'merge' };
        }
        return {
            title: modinfo.title,
            author: modinfo.author,
            gamebananaId: modinfo.source?.gamebananaId,
            gamebananaFileId: modinfo.source?.gamebananaFileId,
            variantLabel: modinfo.packaging?.variantLabel,
            section: modinfo.source?.section,
            kind: 'mod',
        };
    }

    // No current-format record: fall back to the legacy addoninfo.txt keys
    // (mirrors read-imprint-details' embed-validity rule).
    const embedded = readEmbeddedAddonInfo(filePath);
    if (!embedded) return null;
    const original = carryForwardOriginalIdentity(embedded, readLegacyGrimoireMergeMeta(filePath));
    if (!original) return null;

    const legacyGbId = embedded.gamebananaId ? Number(embedded.gamebananaId) : undefined;
    const legacyFileId = embedded.gamebananaFileId ? Number(embedded.gamebananaFileId) : undefined;
    // A legacy merge companion is the only way a legacy embed could be a
    // merge; readLegacyGrimoireMergeMeta's presence with a readable source
    // list is the same signal classifyMissingMergeManifest uses elsewhere.
    return {
        title: embedded.title,
        author: embedded.author,
        gamebananaId: legacyGbId !== undefined && Number.isFinite(legacyGbId) ? legacyGbId : undefined,
        gamebananaFileId:
            legacyFileId !== undefined && Number.isFinite(legacyFileId) ? legacyFileId : undefined,
        kind: hasLegacyGrimoireMergeMetaEntry(filePath) ? 'merge' : 'mod',
    };
}

// Read from the local catalog mirror only, so peeking never touches the
// network. A mod the catalog hasn't synced still gets its art from the
// post-import fetch (fireAdoptedThumbnailFetches).
function catalogThumbnailUrl(gamebananaId: number | undefined, section = 'Mod'): string | undefined {
    if (!gamebananaId) return undefined;
    return getModById(gamebananaId, section)?.thumbnailUrl ?? undefined;
}

ipcMain.handle('review-mod-compatibility', async () => {
    const path = getActiveDeadlockPath();
    if (!path) throw new Error('No Deadlock path configured');
    return reviewModCompatibility(path);
});

ipcMain.handle('repair-mod-compatibility', async (_, modId: string) => {
    if (typeof modId !== 'string' || !modId) throw new Error('Invalid mod ID');
    const path = getActiveDeadlockPath();
    if (!path) throw new Error('No Deadlock path configured');
    return repairModCompatibility(path, modId);
});
