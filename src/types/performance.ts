/** Only these choices cross the renderer boundary. Operation sources, file
 *  paths and hardware evidence belong to the main process. */
export type PerformanceLayer =
    | 'cpu-engine' | 'shadows-fog' | 'particles-physics' | 'textures-memory'
    | 'draw-distance' | 'audio' | 'visibility-camera' | 'experimental';

export type PerformanceTier = 'blocked' | 'engine' | 'hardware' | 'display';
export type PerformanceGuardrailReason =
    | 'protectedSection' | 'protectedKey' | 'unsafeValue' | 'invalidEntry'
    | 'queuedBuffers' | 'frameSync' | 'spectator' | 'physics' | 'lighting'
    | 'threading' | 'simulation' | 'timing' | 'unreviewed' | 'slowCpu'
    | 'textureBudget' | 'unknownMemory' | 'vendor' | 'platform' | 'renderer'
    | 'vulkanBlur' | 'display';

export interface PerformanceHardwareProfile {
    platform: string;
    cpu: { model: string | null; physicalCores: number | null; logicalCores: number | null };
    ramMB: number | null;
    gpu: {
        vendor: 'amd' | 'nvidia' | 'intel' | 'unknown';
        model: string | null;
        vramMB: number | null;
        vendorId: number | null;
        deviceId: number | null;
        hybrid: boolean;
    };
    display: { width: number; height: number; refreshHz: number | null } | null;
    renderer: 'dx11' | 'vulkan' | 'unknown';
    fpsMax: number | null;
    vsync: boolean | null;
    provenance: {
        cpu: string[];
        gpu: string[];
        ram: 'os.totalmem' | 'unknown';
        fpsMax: 'video.txt' | 'unknown';
        vsync: 'video.txt' | 'unknown';
        renderer: 'launchOptions' | 'video.txt' | 'platform' | 'unknown';
        display: 'electron' | 'unknown';
    };
    confidence: 'high' | 'medium' | 'low';
    /** An estimate from hardware capacity, never a measured benchmark. */
    recommendedProfile: 'cpu-bound' | 'balanced' | 'gpu-limited' | 'unknown';
}

export interface PerformancePolicyOptions {
    safetyShield?: boolean;
    allowDisplayOverrides?: boolean;
    /** Explicit true enables a layer's optional cuts. An absent layer
     *  follows the preset subject to the safety policy. */
    layers?: Partial<Record<PerformanceLayer, boolean>>;
    /** Qualified operation ids. This cannot bypass hard blocks, incompatible
     *  hardware or display consent. */
    allowedKeys?: string[];
}

export interface PerformancePlanRequest extends PerformancePolicyOptions {
    presetId?: string;
    /** 'latest' previews the checked revision. Only committing that preview
     *  accepts it over an already installed revision. */
    version?: string | null;
    optIns?: string[];
    resetOverrides?: boolean;
    restoreVideo?: boolean;
    videoVariant?: string | null;
    pinnedUpdates?: Record<string, { value?: string | null; enabled?: boolean }>;
}

export interface PerformanceOperation {
    /** ConVars, video.txt, or the full section path under GameInfo. */
    path: string[];
    key: string;
    value?: string;
    remove?: boolean;
}

export interface HeldBackEntry extends PerformanceOperation {
    id: string;
    layer: PerformanceLayer;
    tier: PerformanceTier;
    reason: PerformanceGuardrailReason;
}

export interface PerformanceLayerSummary {
    layer: PerformanceLayer;
    enabled: boolean;
    applied: number;
    heldBack: number;
    skipped: number;
}

export type PerformancePlanWarning =
    | 'missingSection' | 'videoMissing' | 'videoInvalid' | 'videoEdited'
    | 'dependency' | 'conflict' | 'vulkanBlur' | 'unknownMemory' | 'shieldOff';

export interface PerformancePlanPreview {
    planId: string;
    presetId: string;
    version: string;
    revision: string;
    sourceDigest: string;
    effectiveSectionOps: PerformanceOperation[];
    effectiveConvars: Array<[string, string]>;
    effectiveVideo: Array<[string, string]>;
    heldBack: HeldBackEntry[];
    /** Non-policy omissions, including disabled layers and local file drift. */
    skipped: Array<{ id: string; reason: 'disabled' | 'omitted' | PerformancePlanWarning }>;
    warnings: PerformancePlanWarning[];
    layerSummaries: PerformanceLayerSummary[];
    counts: { sectionOps: number; convars: number; video: number; heldBack: number; skipped: number };
}

export interface PerformanceUpstreamDiff {
    hasUpdate: boolean;
    currentVersion: string;
    latestVersion: string | null;
    addedCount: number;
    changedCount: number;
    removedCount: number;
    riskHighlights: HeldBackEntry[];
    preview: PerformancePlanPreview | null;
}

export interface PerformanceHistoryEntry {
    id: string;
    createdAt: string;
    action: 'apply' | 'remove' | 'repair' | 'undo' | 'restore' | 'backup';
    presetId: string | null;
    version: string | null;
    approvedDigest: string | null;
    working: boolean;
}
