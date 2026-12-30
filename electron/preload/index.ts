import type { ProfileShuffle } from '../../src/lib/profileShuffle';
import { themeFromArguments } from '../../src/lib/theme';
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { ChooseModUpdateReplacementArgs, ModUpdateState, StartModUpdatesArgs } from '../../src/types/modUpdates';
import type {
    PortableProfile,
    PortableResolvedMod,
} from '../../src/types/portableProfile';
import type { SnapshotTrigger } from '../../src/types/snapshot';
import type { SocialSessionStatus } from '../../src/types/social';
import type {
    HeroEffectExportRequest,
    HeroSoundFilters,
    HeroSoundSwapRequest,
    TextureCategory,
    TextureFilters,
    VoicelineFilters,
} from '../../src/types/foundry';
import type {
    AbilitySlot,
    AbilitySoundParams,
    ActiveTrippySkin,
    AppSettings,
    ApplyUnknownCustomModArgs,
    ApplyUnknownModMatchArgs,
    AssociateUnknownModArgs,
    DeleteModEntry,
    ModSwapPlacement,
    DeleteModsProgress,
    GlobalModType,
    EditLocalModArgs,
    LockerClearScope,
    MergeModsArgs,
    MergeSourceReplacement,
    ImprintInstalledProgress,
    TrippySpriteOptions,
    TrippyVfxChoice,
    UnknownModDetectionProgress,
} from '../../src/types/mod';
// The single source of truth for the renderer-facing API surface. The api
// object below is checked against it via `satisfies ElectronAPI`; the
// renderer's Window augmentation lives in the same file, so the bridge and
// the renderer can no longer drift apart.
import type {
    ElectronAPI,
    BrowseModsArgs,
    GetModDetailsArgs,
    GetModCommentsArgs,
    GetModUpdatesArgs,
    DownloadModArgs,
    GetCategoriesArgs,
    OpenDialogOptions,
    SaveDialogOptions,
    ImportCustomModsBatchArgs,
    ImportCustomModsProgress,
    LocalVariantGroupTarget,
    ImportSoulContainerGlbArgs,
    PreviewSoulContainerGlbArgs,
    ImportSpiritUrnGlbArgs,
    PreviewSpiritUrnGlbArgs,
    SearchLocalModsOptions,
    CrosshairSettings,
    VanillaRestoreResult,
    ProfileCrosshairSettings,
    DownloadProgressData,
    DownloadServerStatusData,
    DownloadEventData,
    DownloadErrorData,
    ModsAutoDisabledData,
    DownloadQueueData,
    DownloadQueueItem,
    OneClickInstallData,
    OneClickSuspiciousFilesData,
    MultiVpkPickData,
    ForgeInstallRequestData,
    ForgeBridgeStatus,
    SyncProgressData,
    UpdateStatus,
    LockerImageVariant,
    CropRect,
} from '../../src/types/electron';
import type { AppearanceSurface, AppearanceImageKey } from '../../src/types/mod';
import type { DeadworksConnectProgress } from '../../src/types/deadworks';
import type {
    InterchangeDocument,
    InterchangeExportSelection,
    InterchangeImportSelection,
    InterchangeProgress,
    InterchangeSourceRequest,
} from '../../src/lib/modInterchange';
import type {
    AuthProvider,
    ProfileSort,
    ProfileTag,
    PublishRequest,
    ReportRequest,
    UpdateProfileRequest,
    UpdateProfileContentsRequest,
} from '@grimoire/social-types';

// Expose the API to the renderer process
contextBridge.exposeInMainWorld('electronAPI', {
    platform: process.platform,

    // Saved theme, forwarded by main via additionalArguments so the renderer
    // can theme itself before the settings IPC round-trip resolves.
    initialTheme: themeFromArguments(process.argv),

    // Settings
    detectDeadlock: () => ipcRenderer.invoke('detect-deadlock'),
    validateDeadlockPath: (path: string) => ipcRenderer.invoke('validate-deadlock-path', path),
    createDevDeadlockPath: () => ipcRenderer.invoke('create-dev-deadlock-path'),
    copyModsToDev: () => ipcRenderer.invoke('copy-mods-to-dev'),
    onCopyModsToDevProgress: (callback: (percent: number) => void) => {
        const listener = (_: unknown, percent: number) => callback(percent);
        ipcRenderer.on('copy-mods-to-dev-progress', listener);
        return () => ipcRenderer.removeListener('copy-mods-to-dev-progress', listener);
    },
    getSettings: () => ipcRenderer.invoke('get-settings'),
    setSettings: (patch: Partial<AppSettings>) => ipcRenderer.invoke('set-settings', patch),

    // Mod transfer between mod managers (neutral interchange format; no cloud)
    interchange: {
        sources: () => ipcRenderer.invoke('interchange:sources'),
        read: (req: InterchangeSourceRequest) => ipcRenderer.invoke('interchange:read', req),
        import: (req: { document: InterchangeDocument; selection: InterchangeImportSelection }) =>
            ipcRenderer.invoke('interchange:import', req),
        export: (req: { destinationDir: string; selection: InterchangeExportSelection }) =>
            ipcRenderer.invoke('interchange:export', req),
        onProgress: (callback: (progress: InterchangeProgress) => void) => {
            const listener = (_: unknown, progress: InterchangeProgress) => callback(progress);
            ipcRenderer.on('interchange:progress', listener);
            return () => ipcRenderer.removeListener('interchange:progress', listener);
        },
    },

    // Discord Rich Presence (opt-in; talks only to the local Discord client)
    discord: {
        update: (ctx: { surface: string; count?: number; hero?: string }) =>
            ipcRenderer.invoke('discord:update', ctx),
        clear: () => ipcRenderer.invoke('discord:clear'),
    },

    // Match-salt contribution to deadlock-api.com (opt-in)
    saltIngest: {
        setEnabled: (enabled: boolean) => ipcRenderer.invoke('salt-ingest:set-enabled', enabled),
        getStatus: () => ipcRenderer.invoke('salt-ingest:get-status'),
    },

    // Mods
    listModBackups: () => ipcRenderer.invoke('list-mod-backups'),
    restoreModBackup: (backupId: string) => ipcRenderer.invoke('restore-mod-backup', backupId),
    deleteModBackup: (backupId: string) => ipcRenderer.invoke('delete-mod-backup', backupId),
    onModBackupsChanged: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on('mod-backups-changed', listener);
        return () => ipcRenderer.removeListener('mod-backups-changed', listener);
    },
    getCrashAdvisories: () => ipcRenderer.invoke('get-crash-advisories'),
    dismissCrashAdvisory: (id: string) => ipcRenderer.invoke('dismiss-crash-advisory', id),
    onCrashAdvisoriesChanged: (callback: (findings: import('../../src/types/crashAdvisory').CrashAdvisory[]) => void) => {
        const listener = (_event: Electron.IpcRendererEvent, findings: import('../../src/types/crashAdvisory').CrashAdvisory[]) => callback(findings);
        ipcRenderer.on('crash-advisories-changed', listener);
        return () => ipcRenderer.removeListener('crash-advisories-changed', listener);
    },
    getModSafetyPrompts: () => ipcRenderer.invoke('get-mod-safety-prompts'),
    respondModSafety: (id: string, accepted: boolean) => ipcRenderer.invoke('respond-mod-safety', id, accepted),
    getInstalledModSafety: () => ipcRenderer.invoke('get-installed-mod-safety'),
    rescanModSafety: () => ipcRenderer.invoke('rescan-mod-safety'),
    reviewModSafety: (id: string, fingerprint: string) => ipcRenderer.invoke('review-mod-safety', id, fingerprint),
    disallowModSafety: (id: string) => ipcRenderer.invoke('disallow-mod-safety', id),
    onModSafetyChanged: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on('mod-safety-changed', listener);
        return () => ipcRenderer.removeListener('mod-safety-changed', listener);
    },
    onModVdataChecked: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on('mod-vdata-checked', listener);
        return () => ipcRenderer.removeListener('mod-vdata-checked', listener);
    },
    getMods: () => ipcRenderer.invoke('get-mods'),
    enableMod: (modId: string) => ipcRenderer.invoke('enable-mod', modId),
    disableMod: (modId: string) => ipcRenderer.invoke('disable-mod', modId),
    swapMods: (enableIds: string[], disableIds: string[], placement: ModSwapPlacement) => ipcRenderer.invoke('swap-mods', enableIds, disableIds, placement),
    deleteMod: (entry: DeleteModEntry) => ipcRenderer.invoke('delete-mod', entry),
    deleteMods: (entries: DeleteModEntry[]) => ipcRenderer.invoke('delete-mods', entries),
    onDeleteModsProgress: (callback: (progress: DeleteModsProgress) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, progress: DeleteModsProgress) => callback(progress);
        ipcRenderer.on('delete-mods-progress', handler);
        return () => ipcRenderer.removeListener('delete-mods-progress', handler);
    },
    revealModInFolder: (modId: string) => ipcRenderer.invoke('reveal-mod-in-folder', modId),
    healModAttachments: (modId: string) => ipcRenderer.invoke('heal-mod-attachments', modId),
    reviewModCompatibility: () => ipcRenderer.invoke('review-mod-compatibility'),
    repairModCompatibility: (modId: string) => ipcRenderer.invoke('repair-mod-compatibility', modId),
    detectUnknownModFilters: (modId: string, requestId?: string) =>
        ipcRenderer.invoke('detect-unknown-mod-filters', modId, requestId),
    detectUnknownModCacheBulk: (requests: Array<{ modId: string; requestId?: string }>) =>
        ipcRenderer.invoke('detect-unknown-mod-cache-bulk', requests),
    cancelUnknownModDetection: (modId: string) =>
        ipcRenderer.invoke('cancel-unknown-mod-detection', modId),
    onUnknownModDetectionProgress: (callback: (progress: UnknownModDetectionProgress) => void) => {
        const listener = (_event: Electron.IpcRendererEvent, progress: UnknownModDetectionProgress) => callback(progress);
        ipcRenderer.on('unknown-mod-detection-progress', listener);
        return () => ipcRenderer.removeListener('unknown-mod-detection-progress', listener);
    },
    applyUnknownModMatch: (modId: string, args: ApplyUnknownModMatchArgs) =>
        ipcRenderer.invoke('apply-unknown-mod-match', modId, args),
    applyUnknownCustomMod: (modId: string, args: ApplyUnknownCustomModArgs) =>
        ipcRenderer.invoke('apply-unknown-custom-mod', modId, args),
    associateUnknownMod: (modId: string, args: AssociateUnknownModArgs) =>
        ipcRenderer.invoke('associate-unknown-mod', modId, args),
    listUnknownModFiles: (modId: string) =>
        ipcRenderer.invoke('list-unknown-mod-files', modId),
    editLocalMod: (modId: string, args: EditLocalModArgs) =>
        ipcRenderer.invoke('edit-local-mod', modId, args),
    setLocalVariantGroup: (modIds: string[], target: LocalVariantGroupTarget) =>
        ipcRenderer.invoke('set-local-variant-group', modIds, target),
    setVariantLabel: (modId: string, label: string) =>
        ipcRenderer.invoke('set-variant-label', modId, label),
    setModLockerHero: (modId: string, heroName: string | null) =>
        ipcRenderer.invoke('set-mod-locker-hero', modId, heroName),
    getHeroPortraits: (heroName: string) =>
        ipcRenderer.invoke('get-hero-portraits', heroName),
    getHeroAbilitySlots: (heroName: string) =>
        ipcRenderer.invoke('get-hero-ability-slots', heroName),
    applyHeroCard: (heroName: string, sourceFileName: string) =>
        ipcRenderer.invoke('apply-hero-card', heroName, sourceFileName),
    revertHeroCard: (heroName: string) =>
        ipcRenderer.invoke('revert-hero-card', heroName),
    getActiveHeroCard: (heroName: string) =>
        ipcRenderer.invoke('get-active-hero-card', heroName),
    getCustomCardSlots: (heroName: string) =>
        ipcRenderer.invoke('get-custom-card-slots', heroName),
    applyCustomHeroCard: (heroName: string, uploads: { variant: string; dataUrl: string }[]) =>
        ipcRenderer.invoke('apply-custom-hero-card', heroName, uploads),
    exportCustomHeroCard: (
        heroName: string,
        uploads: { variant: string; dataUrl: string }[],
        destPath: string
    ) => ipcRenderer.invoke('export-custom-hero-card', heroName, uploads, destPath),
    getAppliedCustomCard: (heroName: string) =>
        ipcRenderer.invoke('get-applied-custom-card', heroName),
    getSoulPreviewThumbnail: (key) => ipcRenderer.invoke('get-soul-preview-thumbnail', key),
    saveSoulPreviewThumbnail: (key, capture) => ipcRenderer.invoke('save-soul-preview-thumbnail', key, capture),
    getSoulModelInfo: (key: string) =>
        ipcRenderer.invoke('get-soul-model-info', key),
    exportSoulModel: (metaKey: string, cacheKey: string, entry?: string, options?: { animated?: boolean }) =>
        ipcRenderer.invoke('export-soul-model', metaKey, cacheKey, entry, options),
    exportAnimationModPreview: (metaKey: string) => ipcRenderer.invoke('export-animation-mod-preview', metaKey),
    getHeroShaderNoise: () => ipcRenderer.invoke('get-hero-shader-noise'),
    getHeroPoseInfo: (heroName: string, skinSources?: unknown[]) =>
        ipcRenderer.invoke('get-hero-pose-info', heroName, skinSources),
    getSkinEditInfo: (source) => ipcRenderer.invoke('foundry:skinEditInfo', source),
    previewMovementFx: (request) => ipcRenderer.invoke('foundry:previewMovementFx', request),
    previewMovementEngine: (request) => ipcRenderer.invoke('foundry:previewMovementEngine', request),
    exportMovementFx: (choice) => ipcRenderer.invoke('foundry:exportMovementFx', choice),
    saveMovementFx: (request) => ipcRenderer.invoke('foundry:saveMovementFx', request),
    resumeSkinEdit: (source) => ipcRenderer.invoke('foundry:resumeSkinEdit', source),
    exportSkinEdits: (request) => ipcRenderer.invoke('foundry:exportSkinEdits', request),
    saveSkinEdits: (request) => ipcRenderer.invoke('foundry:saveSkinEdits', request),
    onSkinEditProgress: (callback) => {
        const handler = (_event: Electron.IpcRendererEvent, progress: import('../../src/types/skinEditor').SkinEditProgress) => callback(progress);
        ipcRenderer.on('foundry:skinEditProgress', handler);
        return () => ipcRenderer.removeListener('foundry:skinEditProgress', handler);
    },
    loadHideoutScene: () => ipcRenderer.invoke('viewer:hideout'),
    isHideoutSceneReady: () => ipcRenderer.invoke('viewer:hideoutReady'),
    getHideoutBuildProgress: () => ipcRenderer.invoke('viewer:hideoutProgress'),
    saveHideoutSnapshot: (key, name, bytes) => ipcRenderer.invoke('viewer:hideoutSnapshot', key, name, bytes),
    exportHeroPose: (heroName: string, skinSources?: unknown[], fallbackSkinMetaKey?: string) =>
        ipcRenderer.invoke('export-hero-pose', heroName, skinSources, fallbackSkinMetaKey),
    getRiggedHeroPose: (heroName: string, skinSources?: unknown[], meshGroup?: string) =>
        ipcRenderer.invoke('get-rigged-hero-pose', heroName, skinSources, meshGroup),
    exportRiggedHeroPose: (heroName: string, skinSources?: unknown[], fallbackSkinMetaKey?: string, meshGroup?: string) =>
        ipcRenderer.invoke('export-rigged-hero-pose', heroName, skinSources, fallbackSkinMetaKey, meshGroup),
    getHeroEffectInfo: (heroName: string, skinSources?: unknown[]) =>
        ipcRenderer.invoke('get-hero-effect-info', heroName, skinSources),
    exportHeroEffect: (heroName: string, skinSources?: unknown[]) =>
        ipcRenderer.invoke('export-hero-effect', heroName, skinSources),
    exportHeroParticles: (heroName: string, skinSources?: unknown[], clips?: string[]) =>
        ipcRenderer.invoke('export-hero-particles', heroName, skinSources, clips),
    getPreviewCacheSize: () =>
        ipcRenderer.invoke('get-preview-cache-size'),
    clearPreviewCache: () =>
        ipcRenderer.invoke('clear-preview-cache'),
    onPreviewCacheCleared: (callback: () => void) => {
        const listener = () => callback();
        ipcRenderer.on('preview-cache-cleared', listener);
        return () => ipcRenderer.removeListener('preview-cache-cleared', listener);
    },
    getGameBananaFileServerDiagnostics: () =>
        ipcRenderer.invoke('gamebanana-fileservers:getDiagnostics'),
    getGameBananaDownloadProxy: () => ipcRenderer.invoke('gamebanana-download-proxy:get'),
    setGameBananaDownloadProxy: (config) => ipcRenderer.invoke('gamebanana-download-proxy:set', config),
    refreshGameBananaFileServerCache: () =>
        ipcRenderer.invoke('gamebanana-fileservers:refreshCache'),
    testGameBananaFileServers: () =>
        ipcRenderer.invoke('gamebanana-fileservers:testServers'),
    applyHeroSound: (heroName: string, slot: AbilitySlot, sourceFileName: string, params?: AbilitySoundParams) =>
        ipcRenderer.invoke('apply-hero-sound', heroName, slot, sourceFileName, params),
    revertHeroSound: (heroName: string, slot: AbilitySlot) =>
        ipcRenderer.invoke('revert-hero-sound', heroName, slot),
    getActiveHeroSounds: (heroName: string) =>
        ipcRenderer.invoke('get-active-hero-sounds', heroName),
    getHeroColorSupport: (heroName: string) =>
        ipcRenderer.invoke('get-hero-color-support', heroName),
    applyHeroColor: (heroName: string, hue: number, saturation: number, brightness: number) =>
        ipcRenderer.invoke('apply-hero-color', heroName, hue, saturation, brightness),
    applyHeroPrism: (
        heroName: string,
        hue: number,
        saturation: number,
        brightness: number,
        animated: boolean,
        gradient: string | null,
    ) =>
        ipcRenderer.invoke(
            'apply-hero-prism',
            heroName,
            hue,
            saturation,
            brightness,
            animated,
            gradient,
        ),
    previewHeroColor: (heroName: string, hue: number, saturation: number, brightness: number) =>
        ipcRenderer.invoke('preview-hero-color', heroName, hue, saturation, brightness),
    revertHeroColor: (heroName: string) =>
        ipcRenderer.invoke('revert-hero-color', heroName),
    getActiveHeroColor: (heroName: string) =>
        ipcRenderer.invoke('get-active-hero-color', heroName),
    previewTrippySprite: (opts: TrippySpriteOptions) =>
        ipcRenderer.invoke('preview-trippy-sprite', opts),
    applyTrippySkin: (heroName: string, paint: Partial<ActiveTrippySkin>) =>
        ipcRenderer.invoke('apply-trippy-skin', heroName, paint),
    revertTrippySkin: (heroName: string) =>
        ipcRenderer.invoke('revert-trippy-skin', heroName),
    getActiveTrippySkin: (heroName: string) =>
        ipcRenderer.invoke('get-active-trippy-skin', heroName),
    applyTrippyVfx: (heroName: string, choice: Partial<TrippyVfxChoice>) =>
        ipcRenderer.invoke('apply-trippy-vfx', heroName, choice),
    getLockerOverview: () =>
        ipcRenderer.invoke('get-locker-overview'),
    getLockerCardThumbnails: () =>
        ipcRenderer.invoke('get-locker-card-thumbnails'),
    clearLockerOverrides: (scope: LockerClearScope) =>
        ipcRenderer.invoke('clear-locker-overrides', scope),
    setModGlobalType: (modId: string, globalType: GlobalModType | null) =>
        ipcRenderer.invoke('set-mod-global-type', modId, globalType),
    setModTags: (modId, tags) => ipcRenderer.invoke('set-mod-tags', modId, tags),
    setModIgnoreUpdates: (modId: string, ignore: boolean) =>
        ipcRenderer.invoke('set-mod-ignore-updates', modId, ignore),
    setModPriorityFolder: (modId: string, priority: boolean) =>
        ipcRenderer.invoke('set-mod-priority-folder', modId, priority),
    setModsPriorityFolder: (modIds: string[], priority: boolean) =>
        ipcRenderer.invoke('set-mods-priority-folder', modIds, priority),
    backfillGameBananaFileId: (
        modId: string,
        payload: { gameBananaFileId: number; fileDescription?: string; sourceFileName?: string }
    ) => ipcRenderer.invoke('backfill-gamebanana-file-id', modId, payload),
    setModPriority: (modId: string, priority: number) =>
        ipcRenderer.invoke('set-mod-priority', modId, priority),
    reorderMods: (orderedIds: string[]) =>
        ipcRenderer.invoke('reorder-mods', orderedIds),
    reorderPriorityMods: (orderedIds: string[]) =>
        ipcRenderer.invoke('reorder-priority-mods', orderedIds),
    applyModToggleBatch: (enableIds: string[], disableIds: string[]) =>
        ipcRenderer.invoke('apply-mod-toggle-batch', enableIds, disableIds),
    swapModPriority: (modIdA: string, modIdB: string) =>
        ipcRenderer.invoke('swap-mod-priority', modIdA, modIdB),
    importCustomMods: (args: ImportCustomModsBatchArgs) =>
        ipcRenderer.invoke('import-custom-mods', args),
    prepareLocalModImport: (path: string, requestId: string) => ipcRenderer.invoke('prepare-local-mod-import', path, requestId),
    releaseLocalModImport: (requestId: string) => ipcRenderer.invoke('release-local-mod-import', requestId),
    getLocalModGallery: (groupId: string) => ipcRenderer.invoke('get-local-mod-gallery', groupId),
    setLocalModGallery: (groupId: string, images: string[]) => ipcRenderer.invoke('set-local-mod-gallery', groupId, images),
    setModsNsfw: (modIds: string[], nsfw: boolean) => ipcRenderer.invoke('set-mods-nsfw', modIds, nsfw),
    onImportCustomModsProgress: (callback: (progress: ImportCustomModsProgress) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, progress: ImportCustomModsProgress) =>
            callback(progress);
        ipcRenderer.on('import-custom-mods-progress', handler);
        return () => ipcRenderer.removeListener('import-custom-mods-progress', handler);
    },
    importSoulContainerGlb: (args: ImportSoulContainerGlbArgs) =>
        ipcRenderer.invoke('import-soul-container-glb', args),
    exportSoulContainerGlb: (args: ImportSoulContainerGlbArgs) =>
        ipcRenderer.invoke('export-soul-container-glb', args),
    previewSoulContainerGlb: (args: PreviewSoulContainerGlbArgs) =>
        ipcRenderer.invoke('preview-soul-container-glb', args),
    importSpiritUrnGlb: (args: ImportSpiritUrnGlbArgs) =>
        ipcRenderer.invoke('import-spirit-urn-glb', args),
    exportSpiritUrnGlb: (args: ImportSpiritUrnGlbArgs) =>
        ipcRenderer.invoke('export-spirit-urn-glb', args),
    previewSpiritUrnGlb: (args: PreviewSpiritUrnGlbArgs) =>
        ipcRenderer.invoke('preview-spirit-urn-glb', args),
    readGlbFile: (glbPath: string) =>
        ipcRenderer.invoke('read-glb-file', glbPath),
    readImageDataUrl: (imagePath: string) =>
        ipcRenderer.invoke('read-image-data-url', imagePath),
    readRendererAsset: (relPath: string) =>
        ipcRenderer.invoke('read-renderer-asset', relPath),
    getLockerModImages: () => ipcRenderer.invoke('get-locker-mod-images'),
    setLockerModImage: (skinKey: string, source: string) =>
        ipcRenderer.invoke('set-locker-mod-image', skinKey, source),
    removeLockerModImage: (skinKey: string) =>
        ipcRenderer.invoke('remove-locker-mod-image', skinKey),
    getLockerModImageFlags: () => ipcRenderer.invoke('get-locker-mod-image-flags'),
    setLockerModImageHideName: (skinKey: string, hide: boolean) =>
        ipcRenderer.invoke('set-locker-mod-image-hide-name', skinKey, hide),
    fetchLockerImageDataUrl: (url: string) =>
        ipcRenderer.invoke('fetch-locker-image-data-url', url),
    getLockerModBackgrounds: () => ipcRenderer.invoke('get-locker-mod-backgrounds'),
    setLockerModBackground: (skinKey: string, source: string) =>
        ipcRenderer.invoke('set-locker-mod-background', skinKey, source),
    removeLockerModBackground: (skinKey: string) =>
        ipcRenderer.invoke('remove-locker-mod-background', skinKey),
    getLockerModBackgroundFlags: () => ipcRenderer.invoke('get-locker-mod-background-flags'),
    setLockerModBackgroundHideName: (skinKey: string, hide: boolean) =>
        ipcRenderer.invoke('set-locker-mod-background-hide-name', skinKey, hide),
    getLockerModThumbnails: () => ipcRenderer.invoke('get-locker-mod-thumbnails'),
    setLockerModThumbnail: (skinKey: string, source: string) =>
        ipcRenderer.invoke('set-locker-mod-thumbnail', skinKey, source),
    removeLockerModThumbnail: (skinKey: string) =>
        ipcRenderer.invoke('remove-locker-mod-thumbnail', skinKey),
    getLockerModThumbnailFlags: () => ipcRenderer.invoke('get-locker-mod-thumbnail-flags'),
    setLockerModThumbnailHideName: (skinKey: string, hide: boolean) =>
        ipcRenderer.invoke('set-locker-mod-thumbnail-hide-name', skinKey, hide),
    getLockerModImageEdit: (variant: LockerImageVariant, skinKey: string) =>
        ipcRenderer.invoke('get-locker-mod-image-edit', variant, skinKey),
    setLockerModImageEdit: (
        variant: LockerImageVariant,
        skinKey: string,
        source: string,
        crop: CropRect
    ) => ipcRenderer.invoke('set-locker-mod-image-edit', variant, skinKey, source, crop),
    getAppearanceImages: () => ipcRenderer.invoke('get-appearance-images'),
    setAppearanceImage: (surface: AppearanceImageKey, source: string) =>
        ipcRenderer.invoke('set-appearance-image', surface, source),
    setAppearanceWallpaperFromFile: (filePath: string) =>
        ipcRenderer.invoke('set-appearance-wallpaper-from-file', filePath),
    removeAppearanceImage: (surface: AppearanceImageKey) =>
        ipcRenderer.invoke('remove-appearance-image', surface),
    setAppearanceImageEdit: (surface: AppearanceSurface, source: string, crop: CropRect) =>
        ipcRenderer.invoke('set-appearance-image-edit', surface, source, crop),
    getAppearanceImageEdit: (surface: AppearanceSurface) =>
        ipcRenderer.invoke('get-appearance-image-edit', surface),
    mergeMods: (args: MergeModsArgs) => ipcRenderer.invoke('merge-mods', args),
    unmergeMod: (mergedModId: string) => ipcRenderer.invoke('unmerge-mod', mergedModId),
    extractMergeSource: (mergedModId: string, sourceFileName: string) =>
        ipcRenderer.invoke('extract-merge-source', mergedModId, sourceFileName),
    addMergeSources: (mergedModId: string, addModIds: string[], strict = false) =>
        ipcRenderer.invoke('add-merge-sources', mergedModId, addModIds, strict),
    replaceMergeSources: (
        mergedModId: string,
        replacements: MergeSourceReplacement[],
        strict = false
    ) => ipcRenderer.invoke('replace-merge-sources', mergedModId, replacements, strict),
    imprintOneMod: (modId: string) => ipcRenderer.invoke('imprint-one-mod', modId),
    imprintAllInstalled: () => ipcRenderer.invoke('imprint-all-installed'),
    imprintPreflight: () => ipcRenderer.invoke('imprint-preflight'),
    readImprintDetails: (modId: string) => ipcRenderer.invoke('read-imprint-details', modId),
    peekImprint: (filePath: string) => ipcRenderer.invoke('peek-imprint', filePath),
    onImprintAllInstalledProgress: (callback: (progress: ImprintInstalledProgress) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, progress: ImprintInstalledProgress) =>
            callback(progress);
        ipcRenderer.on('imprint-all-installed-progress', handler);
        return () => ipcRenderer.removeListener('imprint-all-installed-progress', handler);
    },

    // Launch
    launchModded: () => ipcRenderer.invoke('launch-modded'),
    launchWithoutPerformance: () => ipcRenderer.invoke('launch-modded', true),
    launchVanilla: () => ipcRenderer.invoke('launch-vanilla'),
    getGameRunningStatus: () => ipcRenderer.invoke('get-game-running-status'),
    stopGame: () => ipcRenderer.invoke('stop-game'),
    getVanillaStashStatus: () => ipcRenderer.invoke('get-vanilla-stash-status'),
    restoreVanillaStash: () => ipcRenderer.invoke('restore-vanilla-stash'),
    onVanillaRestoreComplete: (callback: (result: VanillaRestoreResult) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, result: VanillaRestoreResult) =>
            callback(result);
        ipcRenderer.on('vanilla-restore-complete', handler);
        return () => ipcRenderer.removeListener('vanilla-restore-complete', handler);
    },
    getSteamLaunchOptionsStatus: () => ipcRenderer.invoke('get-steam-launch-options-status'),

    // GameBanana
    browseMods: (args: BrowseModsArgs) => ipcRenderer.invoke('browse-mods', args),
    getModDetails: (args: GetModDetailsArgs) => ipcRenderer.invoke('get-mod-details', args),
    getModRequirements: (targets, refresh) => ipcRenderer.invoke('get-mod-requirements', targets, refresh),
    onRequirementInstallCheck: (callback) => {
        const listener = (_: Electron.IpcRendererEvent, request: Parameters<typeof callback>[0]) => callback(request);
        ipcRenderer.on('requirement-install-check', listener);
        return () => ipcRenderer.removeListener('requirement-install-check', listener);
    },
    respondToRequirementInstallCheck: (requestId, accepted) => ipcRenderer.invoke('requirement-install-check:respond', requestId, accepted),
    getModFileList: (args: GetModDetailsArgs) => ipcRenderer.invoke('get-mod-file-list', args),
    getModComments: (args: GetModCommentsArgs) => ipcRenderer.invoke('get-mod-comments', args),
    getModUpdates: (args: GetModUpdatesArgs) => ipcRenderer.invoke('get-mod-updates', args),
    getSubmitterLinks: (memberId: number) => ipcRenderer.invoke('get-submitter-links', memberId),
    downloadMod: (args: DownloadModArgs) => ipcRenderer.invoke('download-mod', args),
    startModUpdates: (args: StartModUpdatesArgs) => ipcRenderer.invoke('start-mod-updates', args),
    getModUpdateState: () => ipcRenderer.invoke('get-mod-update-state'),
    onModUpdateStateUpdated: (callback: (state: ModUpdateState) => void) => {
        const listener = (_: unknown, state: ModUpdateState) => callback(state);
        ipcRenderer.on('mod-update-state-updated', listener);
        return () => ipcRenderer.removeListener('mod-update-state-updated', listener);
    },
    chooseModUpdateReplacement: (args: ChooseModUpdateReplacementArgs) => ipcRenderer.invoke('choose-mod-update-replacement', args),
    removeModUpdateRequest: (requestId: string) => ipcRenderer.invoke('remove-mod-update-request', requestId),
    getGameBananaSections: () => ipcRenderer.invoke('get-gamebanana-sections'),
    getGameBananaCategories: (args: GetCategoriesArgs) =>
        ipcRenderer.invoke('get-gamebanana-categories', args),
    onGamebananaCategoriesChanged: (callback: (model: string) => void) => {
        const listener = (_: unknown, model: string) => callback(model);
        ipcRenderer.on('gamebanana-categories-changed', listener);
        return () => ipcRenderer.removeListener('gamebanana-categories-changed', listener);
    },
    getCollection: (args: { collectionId: number }) =>
        ipcRenderer.invoke('get-collection', args),
    getCollectionItems: (args: { collectionId: number; page?: number }) =>
        ipcRenderer.invoke('get-collection-items', args),

    // Maintenance
    copyImageToClipboard: (source: string) =>
        ipcRenderer.invoke('copy-image-to-clipboard', source),
    cleanupAddons: () => ipcRenderer.invoke('cleanup-addons'),
    getGameinfoStatus: () => ipcRenderer.invoke('get-gameinfo-status'),
    fixGameinfo: () => ipcRenderer.invoke('fix-gameinfo'),
    getPerformanceConfigStatus: () => ipcRenderer.invoke('get-performance-config-status'),
    getHardwareProfile: () => ipcRenderer.invoke('get-hardware-profile'),
    diagnosePerformanceSetup: () => ipcRenderer.invoke('diagnose-performance-setup'),
    exportPerformanceSetupCode: () => ipcRenderer.invoke('export-performance-setup-code'),
    previewPerformanceSetupImport: (code) => ipcRenderer.invoke('preview-performance-setup-import', code),
    getComplockCatalog: (force) => ipcRenderer.invoke('get-complock-catalog', force),
    getComplockSetup: () => ipcRenderer.invoke('get-complock-setup'),
    previewComplockInstall: (request) => ipcRenderer.invoke('preview-complock-install', request),
    previewPausedComplockModules: (componentIds) => ipcRenderer.invoke('preview-paused-complock-modules', componentIds),
    commitComplockPlan: (id, approvedFingerprints) =>
        ipcRenderer.invoke('commit-complock-plan', id, approvedFingerprints),
    cancelComplockPlan: (id) => ipcRenderer.invoke('cancel-complock-plan', id),
    chooseComplockHud: (id, ownership) => ipcRenderer.invoke('choose-complock-hud', id, ownership),
    adoptComplockInstall: (hudOwnership, replaceChangedToken) => ipcRenderer.invoke('adopt-complock-install', hudOwnership, replaceChangedToken),
    archiveExternalComplockLedger: (token) => ipcRenderer.invoke('archive-external-complock-ledger', token),
    importComplockPackZip: (hudOwnership) => ipcRenderer.invoke('import-complock-pack-zip', hudOwnership),
    setComplockEnabled: (componentId, enabled) => ipcRenderer.invoke('set-complock-enabled', componentId, enabled),
    resolveHudOwnership: (ownership, variantId, approvedFingerprints) =>
        ipcRenderer.invoke('resolve-hud-ownership', ownership, variantId, approvedFingerprints),
    pinComplockRevision: (componentId, pinned) => ipcRenderer.invoke('pin-complock-revision', componentId, pinned),
    rollbackComplockUpdate: (expectedId) => ipcRenderer.invoke('rollback-complock-update', expectedId),
    checkComplockUpdates: (force) => ipcRenderer.invoke('check-complock-updates', force),
    previewComplockUpdates: (componentIds, restore) =>
        ipcRenderer.invoke('preview-complock-updates', componentIds, restore),
    updateComplockComponents: (componentIds) => ipcRenderer.invoke('update-complock-components', componentIds),
    updateAndRestorePatchPausedModules: (componentIds) =>
        ipcRenderer.invoke('update-and-restore-patch-paused-modules', componentIds),
    runPatchGuard: () => ipcRenderer.invoke('run-patch-guard'),
    setPatchGuardPolicy: (policy) => ipcRenderer.invoke('set-patch-guard-policy', policy),
    previewPerformancePlan: (request) => ipcRenderer.invoke('preview-performance-plan', request),
    previewExactPerformancePlan: (planId) => ipcRenderer.invoke('preview-exact-performance-plan', planId),
    commitPerformancePlan: (planId) => ipcRenderer.invoke('commit-performance-plan', planId),
    getPerformanceUpstreamDiff: (presetId, bundledOnly, draft) =>
        ipcRenderer.invoke('get-performance-upstream-diff', presetId, bundledOnly, draft),
    getPerformanceHistory: () => ipcRenderer.invoke('get-performance-history'),
    undoLastPerformanceChange: (id) => ipcRenderer.invoke('undo-last-performance-change', id),
    restoreLastWorkingPerformanceSetup: () => ipcRenderer.invoke('restore-last-working-performance-setup'),
    restorePerformanceHistoryEntry: (id) => ipcRenderer.invoke('restore-performance-history-entry', id),
    repairPerformanceWithShield: () => ipcRenderer.invoke('repair-performance-with-shield'),
    listPerformancePresets: () => ipcRenderer.invoke('list-performance-presets'),
    applyPerformanceConfig: (
        presetId?: string,
        optIns?: string[],
        version?: string | null,
        restoreVideo?: boolean,
        videoVariant?: string | null
    ) =>
        ipcRenderer.invoke('apply-performance-config', presetId, optIns, version, restoreVideo, videoVariant),
    removePerformanceConfig: () => ipcRenderer.invoke('remove-performance-config'),
    resetPerformanceConfigOverrides: (
        presetId?: string,
        optIns?: string[],
        version?: string | null,
        videoVariant?: string | null
    ) => ipcRenderer.invoke('reset-performance-config-overrides', presetId, optIns, version, videoVariant),
    setPerformanceConvarOverride: (key: string, value: string | null) =>
        ipcRenderer.invoke('set-performance-convar-override', key, value),
    setPerformanceConvarOverrideEnabled: (key: string, enabled: boolean) =>
        ipcRenderer.invoke('set-performance-convar-override-enabled', key, enabled),
    reapplyWipedPerformanceConfig: () => ipcRenderer.invoke('reapply-wiped-performance-config'),
    restorePerformanceConfigBackup: () => ipcRenderer.invoke('restore-performance-config-backup'),
    getPerformanceLatestInfo: (presetId: string) =>
        ipcRenderer.invoke('get-performance-latest-info', presetId),
    checkPerformanceLatest: (presetId: string, force?: boolean) =>
        ipcRenderer.invoke('check-performance-latest', presetId, force),
    openPerformanceConfigFile: () => ipcRenderer.invoke('open-performance-config-file'),
    listEditorCandidates: () => ipcRenderer.invoke('list-editor-candidates'),
    openModsFolder: () => ipcRenderer.invoke('open-mods-folder'),
    openGameFolder: () => ipcRenderer.invoke('open-game-folder'),

    // Window control
    setAlwaysOnTop: (enabled: boolean) => ipcRenderer.invoke('set-always-on-top', enabled),
    getAlwaysOnTop: () => ipcRenderer.invoke('get-always-on-top'),

    // Dialogs
    showOpenDialog: (options: OpenDialogOptions) => ipcRenderer.invoke('show-open-dialog', options),
    showOpenDialogMulti: (options: OpenDialogOptions) =>
        ipcRenderer.invoke('show-open-dialog-multi', options),
    showSaveDialog: (options: SaveDialogOptions) => ipcRenderer.invoke('show-save-dialog', options),
    revealPath: (targetPath: string) => ipcRenderer.invoke('reveal-path', targetPath),

    // Drag & drop
    getDroppedFilePath: (file: File) => webUtils.getPathForFile(file),

    // Events - return unsubscribe function
    onGameBananaRateLimited: (callback: () => void) => {
        const handler = () => callback();
        ipcRenderer.on('gamebanana:rate-limited', handler);
        return () => ipcRenderer.removeListener('gamebanana:rate-limited', handler);
    },
    onDownloadProgress: (callback: (data: DownloadProgressData) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, data: DownloadProgressData) =>
            callback(data);
        ipcRenderer.on('download-progress', handler);
        return () => ipcRenderer.removeListener('download-progress', handler);
    },
    onDownloadServerStatus: (callback: (data: DownloadServerStatusData) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, data: DownloadServerStatusData) =>
            callback(data);
        ipcRenderer.on('download-server-status', handler);
        return () => ipcRenderer.removeListener('download-server-status', handler);
    },
    onDownloadExtracting: (callback: (data: DownloadEventData) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, data: DownloadEventData) => callback(data);
        ipcRenderer.on('download-extracting', handler);
        return () => ipcRenderer.removeListener('download-extracting', handler);
    },
    onDownloadComplete: (callback: (data: DownloadEventData) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, data: DownloadEventData) => callback(data);
        ipcRenderer.on('download-complete', handler);
        return () => ipcRenderer.removeListener('download-complete', handler);
    },
    onDownloadError: (callback: (data: DownloadErrorData) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, data: DownloadErrorData) => callback(data);
        ipcRenderer.on('download-error', handler);
        return () => ipcRenderer.removeListener('download-error', handler);
    },
    onModsAutoDisabled: (callback: (data: ModsAutoDisabledData) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, data: ModsAutoDisabledData) => callback(data);
        ipcRenderer.on('mods-auto-disabled', handler);
        return () => ipcRenderer.removeListener('mods-auto-disabled', handler);
    },

    // Download Queue
    getDownloadQueue: () => ipcRenderer.invoke('get-download-queue'),
    moveQueuedDownload: (jobId: string, beforeJobId: string | null) =>
        ipcRenderer.invoke('move-queued-download', jobId, beforeJobId),
    prioritizeQueuedDownload: (jobId: string) => ipcRenderer.invoke('prioritize-queued-download', jobId),
    getCurrentDownload: () => ipcRenderer.invoke('get-current-download'),
    removeFromQueue: (modId: number, fileId?: number) =>
        ipcRenderer.invoke('remove-from-queue', modId, fileId),
    cancelActiveDownload: () => ipcRenderer.invoke('cancel-active-download'),
    cancelDownloadTarget: (modId: number, fileId: number, jobId?: string) =>
        ipcRenderer.invoke('cancel-download-target', modId, fileId, jobId),
    cancelQueuedDownloads: (pendingTargets: Pick<DownloadQueueItem, 'modId' | 'fileId'>[] = []) =>
        ipcRenderer.invoke('cancel-queued-downloads', pendingTargets),
    onDownloadQueueUpdated: (callback: (data: DownloadQueueData) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, data: DownloadQueueData) => callback(data);
        ipcRenderer.on('download-queue-updated', handler);
        return () => ipcRenderer.removeListener('download-queue-updated', handler);
    },

    onOneClickInstall: (callback: (data: OneClickInstallData) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, data: OneClickInstallData) => callback(data);
        ipcRenderer.on('one-click-install', handler);
        return () => ipcRenderer.removeListener('one-click-install', handler);
    },

    onOneClickSuspiciousFiles: (callback: (data: OneClickSuspiciousFilesData) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, data: OneClickSuspiciousFilesData) => callback(data);
        ipcRenderer.on('one-click-suspicious-files', handler);
        return () => ipcRenderer.removeListener('one-click-suspicious-files', handler);
    },

    respondToOneClickSuspiciousFiles: (requestId: string, accepted: boolean) =>
        ipcRenderer.invoke('one-click-suspicious-response', { requestId, accepted }),

    // DeadlockForge local install bridge. The renderer only ever sees the
    // sanitized description of a pending install and hands back a yes/no; the
    // VPK bytes and temp path never leave the main process.
    onForgeInstallRequest: (callback: (data: ForgeInstallRequestData) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, data: ForgeInstallRequestData) => callback(data);
        ipcRenderer.on('forge-install-request', handler);
        return () => ipcRenderer.removeListener('forge-install-request', handler);
    },

    respondToForgeInstall: (requestId: string, accepted: boolean) =>
        ipcRenderer.invoke('forge-install-response', { requestId, accepted }),

    onForgeEnableRequest: (callback: () => void) => {
        const handler = () => callback();
        ipcRenderer.on('forge-enable-request', handler);
        return () => ipcRenderer.removeListener('forge-enable-request', handler);
    },

    respondToForgeEnable: (accepted: boolean) =>
        ipcRenderer.invoke('forge-enable-response', { accepted }),

    getForgeBridgeStatus: (): Promise<ForgeBridgeStatus> =>
        ipcRenderer.invoke('forge-bridge-status'),

    onMultiVpkPick: (callback: (data: MultiVpkPickData) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, data: MultiVpkPickData) => callback(data);
        ipcRenderer.on('multi-vpk-pick', handler);
        return () => ipcRenderer.removeListener('multi-vpk-pick', handler);
    },

    respondToMultiVpkPick: (requestId: string, selected: string[] | null) =>
        ipcRenderer.invoke('multi-vpk-pick-response', { requestId, selected }),

    // Conflicts
    getConflicts: () => ipcRenderer.invoke('get-conflicts'),
    getIgnoredConflicts: () => ipcRenderer.invoke('get-ignored-conflicts'),
    ignoreConflict: (modA: string, modB: string) =>
        ipcRenderer.invoke('ignore-conflict', modA, modB),
    unignoreConflict: (modA: string, modB: string) =>
        ipcRenderer.invoke('unignore-conflict', modA, modB),
    getIgnoredConflictFiles: () => ipcRenderer.invoke('get-ignored-conflict-files'),
    ignoreConflictFile: (ignoreKey: string, filePath: string) =>
        ipcRenderer.invoke('ignore-conflict-file', ignoreKey, filePath),
    unignoreConflictFile: (ignoreKey: string, filePath: string | null) =>
        ipcRenderer.invoke('unignore-conflict-file', ignoreKey, filePath),
    getIgnoredConflictFilesGlobal: () => ipcRenderer.invoke('get-ignored-conflict-files-global'),
    ignoreConflictFileGlobal: (filePath: string) =>
        ipcRenderer.invoke('ignore-conflict-file-global', filePath),
    unignoreConflictFileGlobal: (filePath: string) =>
        ipcRenderer.invoke('unignore-conflict-file-global', filePath),
    getIgnoredConflictMods: () => ipcRenderer.invoke('get-ignored-conflict-mods'),
    ignoreConflictMod: (identity: string) =>
        ipcRenderer.invoke('ignore-conflict-mod', identity),
    unignoreConflictMod: (identity: string) =>
        ipcRenderer.invoke('unignore-conflict-mod', identity),

    // Profiles
    getProfiles: () => ipcRenderer.invoke('get-profiles'),
    createProfile: (name: string, crosshairSettings?: ProfileCrosshairSettings, shuffle?: ProfileShuffle) => ipcRenderer.invoke('create-profile', name, crosshairSettings, shuffle),
    createProfileFromGameBananaIds: (args: { name: string; gameBananaIds: number[] }) =>
        ipcRenderer.invoke('create-profile-from-gamebanana-ids', args),
    updateProfile: (profileId: string, crosshairSettings?: ProfileCrosshairSettings, shuffle?: ProfileShuffle) => ipcRenderer.invoke('update-profile', profileId, crosshairSettings, shuffle),
    applyProfile: (profileId: string) => ipcRenderer.invoke('apply-profile', profileId),
    deleteProfile: (profileId: string) => ipcRenderer.invoke('delete-profile', profileId),
    renameProfile: (profileId: string, newName: string) => ipcRenderer.invoke('rename-profile', profileId, newName),
    reorderProfiles: (orderedIds: string[]) => ipcRenderer.invoke('reorder-profiles', orderedIds),
    removeProfileCrosshair: (profileId: string) => ipcRenderer.invoke('remove-profile-crosshair', profileId),
    exportPortableProfile: (profileId: string) => ipcRenderer.invoke('export-portable-profile', profileId),
    parsePortableProfile: (input: string) => ipcRenderer.invoke('parse-portable-profile', input),
    resolvePortableProfile: (profile: PortableProfile) => ipcRenderer.invoke('resolve-portable-profile', profile),
    finalizePortableImport: (args: { profile: PortableProfile; resolved: PortableResolvedMod[] }) =>
        ipcRenderer.invoke('finalize-portable-import', args),

    // Snapshots
    snapshots: {
        create: (trigger: SnapshotTrigger) => ipcRenderer.invoke('snapshot-create', trigger),
        list: () => ipcRenderer.invoke('snapshot-list'),
        load: (snapshotId: string) => ipcRenderer.invoke('snapshot-load', snapshotId),
        delete: (snapshotId: string) => ipcRenderer.invoke('snapshot-delete', snapshotId),
    },

    // Mod Database (Local Cache)
    syncAllMods: () => ipcRenderer.invoke('sync-all-mods'),
    syncSection: (section: string) => ipcRenderer.invoke('sync-section', section),
    refreshCatalogHead: (sections?: string[]) => ipcRenderer.invoke('refresh-catalog-head', sections),
    wipeModCache: () => ipcRenderer.invoke('wipe-mod-cache'),
    getSyncStatus: () => ipcRenderer.invoke('get-sync-status'),
    needsSync: () => ipcRenderer.invoke('needs-sync'),
    isSyncInProgress: () => ipcRenderer.invoke('is-sync-in-progress'),
    searchLocalMods: (options: SearchLocalModsOptions) => ipcRenderer.invoke('search-local-mods', options),
    getCachedMod: (id: number, section?: string) => ipcRenderer.invoke('get-cached-mod', id, section),
    getHiddenContentPreviews: (creatorIds: number[], mods: Array<{ id: number; section: string }>) =>
        ipcRenderer.invoke('get-hidden-content-previews', creatorIds, mods),
    getLocalModCount: (section?: string) => ipcRenderer.invoke('get-local-mod-count', section),
    getLocalCategories: (section?: string) => ipcRenderer.invoke('get-local-categories', section),
    getSectionStats: () => ipcRenderer.invoke('get-section-stats'),
    getModsNsfwStatus: (ids: number[], section?: string) => ipcRenderer.invoke('get-mods-nsfw-status', ids, section),
    updateModNsfw: (modId: number, isNsfw: boolean, section?: string) => ipcRenderer.invoke('update-mod-nsfw', modId, isNsfw, section),
    getModsDownloadCounts: (ids: number[], section?: string) => ipcRenderer.invoke('get-mods-download-counts', ids, section),
    updateModDownloadCount: (modId: number, downloadCount: number, section?: string) => ipcRenderer.invoke('update-mod-download-count', modId, downloadCount, section),
    onSyncProgress: (callback: (data: SyncProgressData) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, data: SyncProgressData) => callback(data);
        ipcRenderer.on('sync-progress', handler);
        return () => ipcRenderer.removeListener('sync-progress', handler);
    },

    // Write a renderer-side trace line into main.log so it reaches diagnostic
    // reports. Deliberately one-way and unawaited; see ipc/diagnostics.ts.
    traceDiagnostic: (scope: string, message: string) => ipcRenderer.send('diagnostics:trace', scope, message),

    // Crosshair Presets
    getCrosshairPresets: () => ipcRenderer.invoke('crosshair:getPresets'),
    saveCrosshairPreset: (name: string, settings: CrosshairSettings, thumbnail: string) =>
        ipcRenderer.invoke('crosshair:savePreset', name, settings, thumbnail),
    deleteCrosshairPreset: (id: string) => ipcRenderer.invoke('crosshair:deletePreset', id),
    applyCrosshairPreset: (presetId: string, gamePath: string) =>
        ipcRenderer.invoke('crosshair:applyPreset', presetId, gamePath),
    clearCrosshairAutoexec: (gamePath: string) => ipcRenderer.invoke('crosshair:clearAutoexec', gamePath),
    getAutoexecStatus: (gamePath: string) => ipcRenderer.invoke('crosshair:getAutoexecStatus', gamePath),
    createAutoexec: (gamePath: string) => ipcRenderer.invoke('crosshair:createAutoexec', gamePath),
    importCrosshairFromGame: (gamePath: string) => ipcRenderer.invoke('crosshair:importFromGame', gamePath),
    copyCrosshairShareCode: (settings: CrosshairSettings) => ipcRenderer.invoke('crosshair:copyShareCode', settings),
    pasteCrosshairShareCode: (current: CrosshairSettings) => ipcRenderer.invoke('crosshair:pasteShareCode', current),
    getAutoexecCommands: (gamePath: string) => ipcRenderer.invoke('autoexec:getCommands', gamePath),
    saveAutoexecCommands: (gamePath: string, commands: string[]) => ipcRenderer.invoke('autoexec:saveCommands', gamePath, commands),

    // Cursor packs
    getCursorPacks: () => ipcRenderer.invoke('cursors:get'),
    setActiveCursorPack: (id: string | null) => ipcRenderer.invoke('cursors:set-active', id),
    deleteCursorPack: (id: string) => ipcRenderer.invoke('cursors:delete', id),
    getCursorPreview: (id: string | null) => ipcRenderer.invoke('cursors:preview', id),
    importCursorPack: (paths: string[]) => ipcRenderer.invoke('cursors:import-files', paths),

    // Updater
    updater: {
        setChannel: (channel) => ipcRenderer.invoke('updater:setChannel', channel),
        getVersion: () => ipcRenderer.invoke('updater:getVersion'),
        getStatus: () => ipcRenderer.invoke('updater:getStatus'),
        getInstallSource: () => ipcRenderer.invoke('updater:getInstallSource'),
        checkForUpdates: () => ipcRenderer.invoke('updater:check'),
        downloadUpdate: () => ipcRenderer.invoke('updater:download'),
        installUpdate: () => ipcRenderer.invoke('updater:install'),
        onStatus: (callback: (status: UpdateStatus) => void) => {
            const handler = (_event: Electron.IpcRendererEvent, status: UpdateStatus) => callback(status);
            ipcRenderer.on('updater:status', handler);
            return () => ipcRenderer.removeListener('updater:status', handler);
        },
    },

    // Diagnostics
    diagnostics: {
        buildReport: (description: string, options?: { includeFullLog?: boolean }) =>
            ipcRenderer.invoke('diagnostics:buildReport', description, options),
        listCrashes: (offset) => ipcRenderer.invoke('diagnostics:listCrashes', offset),
        crashDetail: (id) => ipcRenderer.invoke('diagnostics:crashDetail', id),
        revealCrash: (id) => ipcRenderer.invoke('diagnostics:revealCrash', id),
        saveCrashDump: (id) => ipcRenderer.invoke('diagnostics:saveCrashDump', id),
    },

    // Grimoire Social
    social: {
        getSessionStatus: () => ipcRenderer.invoke('social:getSessionStatus'),
        getAuthProviders: () => ipcRenderer.invoke('social:getAuthProviders'),
        login: (provider?: AuthProvider) => ipcRenderer.invoke('social:login', provider),
        linkProvider: (provider: AuthProvider) => ipcRenderer.invoke('social:linkProvider', provider),
        unlinkProvider: (provider: AuthProvider) => ipcRenderer.invoke('social:unlinkProvider', provider),
        cancelLogin: () => ipcRenderer.invoke('social:cancelLogin'),
        logout: () => ipcRenderer.invoke('social:logout'),
        me: () => ipcRenderer.invoke('social:me'),
        listProfiles: (args?: {
            sort?: ProfileSort;
            hero?: string;
            tags?: ProfileTag[];
            q?: string;
            hideNsfw?: boolean;
            page?: number;
        }) => ipcRenderer.invoke('social:listProfiles', args ?? {}),
        getProfile: (id: string) => ipcRenderer.invoke('social:getProfile', id),
        publish: (body: PublishRequest) => ipcRenderer.invoke('social:publish', body),
        updateProfile: (id: string, body: UpdateProfileRequest) =>
            ipcRenderer.invoke('social:updateProfile', { id, body }),
        updateProfileContents: (id: string, body: UpdateProfileContentsRequest) =>
            ipcRenderer.invoke('social:updateProfileContents', { id, body }),
        like: (id: string) => ipcRenderer.invoke('social:like', id),
        unlike: (id: string) => ipcRenderer.invoke('social:unlike', id),
        report: (id: string, body: ReportRequest) =>
            ipcRenderer.invoke('social:report', { id, body }),
        deleteProfile: (id: string) => ipcRenderer.invoke('social:deleteProfile', id),
        deleteAccount: () => ipcRenderer.invoke('social:deleteAccount'),
        onSessionChanged: (callback: (status: SocialSessionStatus) => void) => {
            const handler = (_event: Electron.IpcRendererEvent, status: SocialSessionStatus) =>
                callback(status);
            ipcRenderer.on('social:session-changed', handler);
            return () => ipcRenderer.removeListener('social:session-changed', handler);
        },
    },

    // Foundry: catalog browse backed by the bundled vpkmerge sidecar.
    foundry: {
        heroes: () => ipcRenderer.invoke('foundry:heroes'),
        textures: (filters?: TextureFilters) =>
            ipcRenderer.invoke('foundry:textures', filters ?? {}),
        voicelines: (filters?: VoicelineFilters) =>
            ipcRenderer.invoke('foundry:voicelines', filters ?? {}),
        heroSounds: (filters?: HeroSoundFilters) =>
            ipcRenderer.invoke('foundry:heroSounds', filters ?? {}),
        ensureThumbnails: (category: TextureCategory) =>
            ipcRenderer.invoke('foundry:ensureThumbnails', category),
        fullImage: (category: TextureCategory, entryPath: string) =>
            ipcRenderer.invoke('foundry:fullImage', category, entryPath),
        voiceclip: (vsndPath: string) => ipcRenderer.invoke('foundry:voiceclip', vsndPath),
        exportAsset: (request: import('../../src/types/foundry').FoundryAssetExportRequest) =>
            ipcRenderer.invoke('foundry:exportAsset', request),
        warmCache: () => ipcRenderer.invoke('foundry:warmCache'),
        exportHeroEffect: (req: HeroEffectExportRequest) =>
            ipcRenderer.invoke('foundry:exportHeroEffect', req),
        swapSound: (req: HeroSoundSwapRequest) =>
            ipcRenderer.invoke('foundry:swapSound', req),
    },

    // Language packs (downloaded on demand from GitHub)
    locales: {
        getManifest: () => ipcRenderer.invoke('locales:getManifest'),
        listDownloaded: () => ipcRenderer.invoke('locales:listDownloaded'),
        download: (languageCode: string) =>
            ipcRenderer.invoke('locales:download', languageCode),
        refresh: () => ipcRenderer.invoke('locales:refresh'),
    },

    // Stats
    stats: {
        // Steam Detection
        detectSteamUsers: () => ipcRenderer.invoke('stats:detectSteamUsers'),
        getMostRecentSteamUser: () => ipcRenderer.invoke('stats:getMostRecentSteamUser'),
        parseSteamId: (input: string) => ipcRenderer.invoke('stats:parseSteamId', input),

        // Player Management
        addTrackedPlayer: (accountId: number, isPrimary?: boolean) =>
            ipcRenderer.invoke('stats:addTrackedPlayer', accountId, isPrimary),
        removeTrackedPlayer: (accountId: number) =>
            ipcRenderer.invoke('stats:removeTrackedPlayer', accountId),
        getTrackedPlayers: () => ipcRenderer.invoke('stats:getTrackedPlayers'),
        getPrimaryPlayer: () => ipcRenderer.invoke('stats:getPrimaryPlayer'),
        setPrimaryPlayer: (accountId: number) =>
            ipcRenderer.invoke('stats:setPrimaryPlayer', accountId),

        // Player Data (API)
        getPlayerRank: (accountIds: number[]) =>
            ipcRenderer.invoke('stats:getPlayerRank', accountIds),
        getRankedSeasons: () => ipcRenderer.invoke('stats:getRankedSeasons'),
        getMatchScoreboard: (matchId: number) => ipcRenderer.invoke('stats:getMatchScoreboard', matchId),
        getSeasonRankDistribution: () => ipcRenderer.invoke('stats:getSeasonRankDistribution'),
        getHeroes: () => ipcRenderer.invoke('stats:getHeroes'),
        getRanks: () => ipcRenderer.invoke('stats:getRanks'),
        getPlayerHeroStats: (accountId: number) =>
            ipcRenderer.invoke('stats:getPlayerHeroStats', accountId),
        getPlayerMatchHistory: (accountId: number, limit?: number, minMatchId?: number) =>
            ipcRenderer.invoke('stats:getPlayerMatchHistory', accountId, limit, minMatchId),
        getPlayerSteamProfiles: (accountIds: number[]) =>
            ipcRenderer.invoke('stats:getPlayerSteamProfiles', accountIds),
        refreshTrackedProfiles: (maxAgeSeconds?: number) =>
            ipcRenderer.invoke('stats:refreshTrackedProfiles', maxAgeSeconds),

        // Local Database
        getLocalMMRHistory: (accountId: number, limit?: number) =>
            ipcRenderer.invoke('stats:getLocalMMRHistory', accountId, limit),
        getLocalMatchHistory: (accountId: number, limit?: number, offset?: number) =>
            ipcRenderer.invoke('stats:getLocalMatchHistory', accountId, limit, offset),
        getLocalMatchCount: (accountId: number) =>
            ipcRenderer.invoke('stats:getLocalMatchCount', accountId),
        recordMatches: (accountId: number, matches: unknown[]) =>
            ipcRenderer.invoke('stats:recordMatches', accountId, matches),
        getLocalHeroStats: (accountId: number, heroId?: number) =>
            ipcRenderer.invoke('stats:getLocalHeroStats', accountId, heroId),
        getAggregatedStats: (accountId: number) =>
            ipcRenderer.invoke('stats:getAggregatedStats', accountId),

        // Match Data
        getMatchMetadata: (matchId: number) =>
            ipcRenderer.invoke('stats:getMatchMetadata', matchId),
        getActiveMatches: () => ipcRenderer.invoke('stats:getActiveMatches'),

        // Leaderboards
        getLeaderboard: (region: string, leaderboardId?: number) =>
            ipcRenderer.invoke('stats:getLeaderboard', region, leaderboardId),
        getHeroLeaderboard: (region: string, heroId: number) =>
            ipcRenderer.invoke('stats:getHeroLeaderboard', region, heroId),

        // Analytics
        getHeroAnalytics: (params?: unknown) =>
            ipcRenderer.invoke('stats:getHeroAnalytics', params),
        getHeroCounters: (heroId?: number) =>
            ipcRenderer.invoke('stats:getHeroCounters', heroId),
        getHeroSynergies: (heroId?: number) =>
            ipcRenderer.invoke('stats:getHeroSynergies', heroId),
        getItemAnalytics: () => ipcRenderer.invoke('stats:getItemAnalytics'),
        getBadgeDistribution: () => ipcRenderer.invoke('stats:getBadgeDistribution'),

        // Player Social Stats
        getEnemyStats: (accountId: number, filters?: unknown) =>
            ipcRenderer.invoke('stats:getEnemyStats', accountId, filters),
        getMateStats: (accountId: number, filters?: unknown) =>
            ipcRenderer.invoke('stats:getMateStats', accountId, filters),
        searchSteamProfiles: (query: string) =>
            ipcRenderer.invoke('stats:searchSteamProfiles', query),

        // Advanced Analytics
        getAbilityOrderStats: (heroId: number, filters?: unknown) =>
            ipcRenderer.invoke('stats:getAbilityOrderStats', heroId, filters),
        getItemPermutationStats: (heroId?: number, combSize?: number, filters?: unknown) =>
            ipcRenderer.invoke('stats:getItemPermutationStats', heroId, combSize, filters),
        getHeroCombStats: (combSize?: number, filters?: unknown) =>
            ipcRenderer.invoke('stats:getHeroCombStats', combSize, filters),
        getKillDeathStats: (filters?: unknown) =>
            ipcRenderer.invoke('stats:getKillDeathStats', filters),
        getHeroScoreboard: (sortBy: string, sortDirection?: string, filters?: unknown) =>
            ipcRenderer.invoke('stats:getHeroScoreboard', sortBy, sortDirection, filters),
        getPlayerScoreboard: (sortBy: string, heroId?: number, sortDirection?: string, filters?: unknown) =>
            ipcRenderer.invoke('stats:getPlayerScoreboard', sortBy, heroId, sortDirection, filters),
        getPlayerStatsMetrics: (filters?: unknown) =>
            ipcRenderer.invoke('stats:getPlayerStatsMetrics', filters),
        getBuildItemStats: (heroId?: number, filters?: unknown) =>
            ipcRenderer.invoke('stats:getBuildItemStats', heroId, filters),

        // Match Replay
        getMatchSalts: (matchId: number) =>
            ipcRenderer.invoke('stats:getMatchSalts', matchId),
        getMatchLiveUrl: (matchId: number) =>
            ipcRenderer.invoke('stats:getMatchLiveUrl', matchId),
        getRecentlyFetchedMatches: (playerIngestedOnly?: boolean) =>
            ipcRenderer.invoke('stats:getRecentlyFetchedMatches', playerIngestedOnly),

        // Patches
        getPatchNotes: () => ipcRenderer.invoke('stats:getPatchNotes'),
        getMajorPatchDates: () => ipcRenderer.invoke('stats:getMajorPatchDates'),

        // SQL Access - REMOVED FOR SECURITY
        // executeSQLQuery, listSQLTables, getTableSchema removed

        // Builds
        searchBuilds: (params: unknown) =>
            ipcRenderer.invoke('stats:searchBuilds', params),

        // Settings
        getSetting: (key: string) => ipcRenderer.invoke('stats:getSetting', key),
        setSetting: (key: string, value: string) =>
            ipcRenderer.invoke('stats:setSetting', key, value),
        getAllSettings: () => ipcRenderer.invoke('stats:getAllSettings'),

        // Sync
        syncPlayerData: (accountId: number) =>
            ipcRenderer.invoke('stats:syncPlayerData', accountId),

        // Utility
        checkApiHealth: () => ipcRenderer.invoke('stats:checkApiHealth'),
        getApiInfo: () => ipcRenderer.invoke('stats:getApiInfo'),
    },

    // Deadworks custom-server browser
    deadworksGetRelayUrl: () => ipcRenderer.invoke('deadworks-get-relay-url'),
    deadworksListServers: () => ipcRenderer.invoke('deadworks-list-servers'),
    deadworksServerContent: (serverId: string) => ipcRenderer.invoke('deadworks-server-content', serverId),
    deadworksRelayStats: () => ipcRenderer.invoke('deadworks-relay-stats'),
    deadworksPingServer: (addr: string) => ipcRenderer.invoke('deadworks-ping-server', addr),
    deadworksConnect: (serverId: string, addr: string, serverName: string) => ipcRenderer.invoke('deadworks-connect', serverId, addr, serverName),
    onDeadworksDownloadProgress: (callback: (p: DeadworksConnectProgress) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, p: DeadworksConnectProgress) => callback(p);
        ipcRenderer.on('deadworks-download-progress', handler);
        return () => ipcRenderer.removeListener('deadworks-download-progress', handler);
    },
} satisfies ElectronAPI);
