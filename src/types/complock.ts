import type { ModSafetyFinding, ModSafetyReport } from './modSafety';
import type { PerformancePlanPreview, PerformancePlanRequest } from './performance';

export type PatchFragility = 'resilient' | 'moderate' | 'fragile';
export type PatchPolicy = 'protective' | 'warn-only' | 'strict';
export interface GameBuild {
    buildId: string | null;
    lastUpdated: number | null;
    stateFlags: number | null;
    clientVersion: string | null;
    updating: boolean;
}
export interface StockFingerprint {
    crc32: number;
    size: number;
    sha256?: string;
}

export interface CompLockBenchmark {
    avgPct: number | null;
    onePercentLowPct: number | null;
    hardware: string | null;
    renderer: string | null;
    gameBuild: string | null;
    baseline: string | null;
    methodologyUrl: string | null;
}

export interface CompLockVisual {
    area?: string;
    title?: string;
    alt?: string;
    caption?: string;
    src?: string;
    w?: number;
    h?: number;
    clip?: { webm?: string; mp4?: string; poster?: string };
}

export interface CompLockArtifact {
    file: string;
    crc32: number;
    sha256: string;
    size: number;
    compressedSize: number;
    urls: string[];
}

export interface CompLockVariant {
    id: string;
    title: string;
    artifact?: CompLockArtifact;
    convars: Record<string, string>;
    benchmark: CompLockBenchmark;
    visuals: CompLockVisual[];
    description?: string;
}

export interface CompLockComponent {
    id: string;
    title: string;
    by?: string;
    credits: string[];
    group?: string;
    base: boolean;
    defaultEnabled: boolean;
    defaultVariant: string;
    variants: CompLockVariant[];
    choiceLabel?: string;
    description?: string;
    details?: string;
    warning?: string;
    points?: string[];
    patchFragility: PatchFragility;
    benchmark: CompLockBenchmark;
    visuals: CompLockVisual[];
    before?: string;
    after?: string;
    alt?: string;
    diagram?: string;
    builderUrl?: string;
    builderLabel?: string;
    toggles?: string;
    togglesLabel?: string;
    updated?: { date: string; text: string; long: string; new: boolean; href: string };
    fov?: { cvar: string; default: string; from: number; to: number; by: number; previewAt?: number };
    unsupportedWith: string[];
    /** Only explicit upstream compatibility declarations can establish these. */
    validatedBuildId?: string;
    validatedClientVersion?: string;
}

export interface CompLockCatalog {
    revision: number;
    digest: string;
    /** Upstream's pack label. Never compared with either local version. */
    game: string;
    credits: string[];
    components: CompLockComponent[];
    groups: { id: string; title: string; text?: string }[];
    offline: boolean;
    checkedAt: number;
}

export interface CompLockSelection {
    componentId: string;
    variantId?: string;
    fov?: string;
}

export type PatchPauseReason = 'resource-changed' | 'unvalidated-build' | 'stock-unreadable';
export interface CompLockModuleMeta {
    componentId: string;
    variantId: string;
    catalogRevision: number;
    catalogDigest?: string;
    publishedArtifactSha256?: string;
    installedByteSha256?: string;
    configDigest: string;
    patchFragility: PatchFragility;
    wantedEnabled: boolean;
    pauseState: 'active' | 'disabled' | 'paused-patch';
    pausedAtBuild?: string;
    pausedReason?: PatchPauseReason;
    pausedPaths?: string[];
    /** Last mount is a restoration preference only. */
    previousMount?: { root: string; fileName: string; priority: number };
    pinnedRevision?: number;
    validatedBuildId?: string;
    validatedClientVersion?: string;
    validatedStockFingerprints?: Record<string, StockFingerprint | null>;
    customVariant?: boolean;
    externallyManaged?: boolean;
    fov?: string;
    safetyProfile?: ModSafetyReport;
}

export interface CompLockInstalled extends CompLockModuleMeta {
    name: string;
    /** Display only, resolved from the verified local catalog for Installed. */
    variantTitle?: string;
    enabled: boolean;
    canonicalSha256?: string;
    modId?: string;
    priority?: number;
    locallyModified?: boolean;
    detected?: 'published' | 'embedded' | 'external';
}
export interface CompLockSetup {
    /** Derived from the last verified local catalog, without a network check. */
    cachedUpdates?: CompLockUpdate[];
    build: GameBuild;
    installed: CompLockInstalled[];
    externallyManaged: boolean;
    /** Bound to the installation and exact installer file the user saw. */
    externalLedger?: {
        token: string;
        state: 'ready' | 'empty' | 'changed' | 'unrecognized';
    };
    builderLink?: string;
    policy: PatchPolicy;
    canRestoreHud: boolean;
    canRollback: boolean;
    /** Binds a one-click Undo to this transaction and its position in setup history. */
    rollbackId?: string;
    rollbackHistoryId?: string | null;
}

export type ModCompatibilityKind = 'none' | 'identical' | 'shadowed' | 'asset-overlap' | 'coupled-hud'
    | 'documented-unsupported' | 'game-changed' | 'unreadable';
export interface ModCompatibilityFinding {
    kind: ModCompatibilityKind;
    componentId: string;
    modId?: string;
    name?: string;
    winner?: 'existing' | 'candidate';
    locker?: boolean;
    paths: string[];
}
export interface CompLockSafetyReview {
    componentId: string;
    /** False if we are retaining a locally imprinted copy of a signed release. */
    signed: boolean;
    publishedArtifactSha256: string;
    installedByteSha256: string;
    revision: number;
    report: ModSafetyReport;
    trusted: boolean;
    unchangedProfile: boolean;
    added: ModSafetyFinding[];
    removed: ModSafetyFinding[];
}
export type HudOwnership = 'keep-existing' | 'switch-to-complock';
export interface CompLockInstallRequest {
    selections: CompLockSelection[];
    /** Recheck a disabled managed VPK without fetching or changing its revision. */
    installedOnly?: boolean;
    /** Existing managed components to turn off in this same transaction. */
    disable?: string[];
    performance?: PerformancePlanRequest;
    hudOwnership?: HudOwnership;
}
export interface CompLockPreview {
    id: string;
    selections: CompLockSelection[];
    builderLink?: string;
    /** Only an explicit adoption review can archive the external ledger. */
    adoption?: { revision?: number };
    changes: {
        componentId: string;
        action: 'install' | 'enable' | 'disable' | 'update' | 'already-installed' | 'keep-existing' | 'adopt' | 'replace';
        fileName?: string;
    }[];
    compatibility: ModCompatibilityFinding[];
    safety: CompLockSafetyReview[];
    performance?: PerformancePlanPreview;
    blockers: string[];
}
export interface CompLockUpdate {
    componentId: string;
    variantId: string;
    state: 'current' | 'available' | 'pinned' | 'custom' | 'modified' | 'external' | 'unavailable' | 'incompatible';
    artifactChanged: boolean;
    configChanged: boolean;
    revision: number;
}
export interface PatchGuardFinding {
    componentId: string;
    reason: PatchPauseReason;
    paths: string[];
    paused: boolean;
}
export interface PatchGuardResult {
    build: GameBuild;
    policy: PatchPolicy;
    deferred?: 'game-running' | 'steam-updating' | 'vanilla-session';
    findings: PatchGuardFinding[];
}
