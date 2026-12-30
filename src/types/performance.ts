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
    /** Clear any previous layer choices before applying the requested ones. */
    replaceLayers?: boolean;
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
    | 'dependency' | 'conflict' | 'vulkanBlur' | 'unknownMemory' | 'shieldOff'
    | 'resetOverrides' | 'restoreVideo';

export type PerformanceSourceKind = 'bundled' | 'tracked' | 'complock' | 'custom' | 'override' | 'pin';

export interface PerformancePlanConflict {
    id: string;
    winningSourceId: string;
    winningSourceKind: PerformanceSourceKind;
    /** Null is a section removal. */
    winningValue: string | null;
    overridden: Array<{ sourceId: string; sourceKind: PerformanceSourceKind; value: string | null }>;
}

export interface PerformanceSourceSummary {
    sourceId: string;
    sourceKind: PerformanceSourceKind;
    version?: string;
    revision?: string;
    applied: string[];
    overridden: string[];
}

export interface PerformancePlanPreview {
    /** Use the planner's classification instead of guessing from ConVar names in the renderer. */
    operationLayers?: Record<string, PerformanceLayer>;
    allowDisplayOverrides?: boolean;
    blockers?: 'clothConflict'[];
    planId: string;
    presetId: string;
    version: string;
    revision: string;
    sourceDigest: string;
    conflicts: PerformancePlanConflict[];
    sourceSummary: PerformanceSourceSummary[];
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
    revision?: string;
    canUndo?: boolean;
}

export type PerformanceDiagnosticSource = 'gameinfo.gi' | 'video.txt' | 'autoexec.cfg' | 'launchOptions' | 'mods';
export type PerformanceDiagnosticKey =
    | 'frameCaps' | 'textureStarvation' | 'rendererMismatch' | 'vendorMismatch'
    | 'riskyEngine' | 'shadowedModule' | 'sinnersLights' | 'unreadable';

export interface PerformanceDiagnostic {
    reasonKey: `performance.diagnostics.${PerformanceDiagnosticKey}`;
    severity: 'warning' | 'info';
    evidence: Array<{ source: PerformanceDiagnosticSource; key?: string; value?: string }>;
    componentId?: string;
    modId?: string;
    action?: 'review-frame-cap' | 'review-setting' | 'review-companion' | 'inspect-overlap';
}

export interface PerformanceSharedSetup {
    presetId: string;
    revision: string | null;
    layers: Partial<Record<PerformanceLayer, boolean>>;
    optIns: string[];
    pins: Record<string, { value: string; enabled: boolean }>;
    modules: Array<{ componentId: string; variantId: string; catalogRevision: number; fov?: string }>;
}

export interface PerformanceSetupImport {
    setup: PerformanceSharedSetup;
    revisionChanged: boolean;
    localPinsKept: string[];
    existingHud: Array<{ modId: string; name: string }>;
    modules: Array<{
        componentId: string;
        state: 'already-installed' | 'disabled' | 'available' | 'different-variant' | 'unavailable' | 'incompatible'
            | 'custom' | 'external' | 'modified' | 'paused' | 'pinned';
        revisionChanged: boolean;
    }>;
    /** Read-only. Re-preview a selected setup before committing it. */
    performance: PerformancePlanPreview;
    hardwareMismatches: HeldBackEntry[];
}
