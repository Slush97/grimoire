import type {
  CompLockCatalog, CompLockComponent, CompLockInstalled, CompLockPreview, CompLockSetup, CompLockUpdate,
  PerformanceConfigStatus, PerformanceHardwareProfile, PerformanceHistoryEntry, PerformanceLatestInfo, PerformanceOptIn,
  PerformancePlanPreview, PerformancePresetSummary,
} from '../../types/electron';

export const OPT_INS: PerformanceOptIn[] = [
  { key: 'citadel_trooper_glow_disabled', value: '1', group: 'visibility' },
  { key: 'citadel_boss_glow_disabled', value: '1', group: 'visibility' },
  { key: 'citadel_camera_fov', value: '100', group: 'camera' },
  { key: 'sv_cheats', value: '1', group: 'devtools' },
];
export const CREATOR_DEFAULTS = ['citadel_trooper_glow_disabled', 'citadel_boss_glow_disabled', 'citadel_camera_fov'];

function preset(
  id: string,
  name: string,
  tier: PerformancePresetSummary['tier'],
  author: string,
  extra: Partial<PerformancePresetSummary> = {},
  versions = ['2.9', '2.8']
): PerformancePresetSummary {
  const releases = versions.map((version) => ({
    version,
    ref: `v${version}`,
    refKind: 'tag' as const,
    commit: `c${version}`,
    date: '2026-08-17',
    settingCount: 100,
    videoSettingCount: 0,
    optIn: OPT_INS,
  }));
  return {
    id,
    name,
    version: versions[0],
    tier,
    author,
    unstable: false,
    isDefault: false,
    settingCount: 100,
    upstream: {
      url: `https://github.com/${author}/configs`,
      repo: author === 'Sqooky' ? 'Sqooky/OptimizationLock' : `${author}/configs`,
      ref: releases[0].ref,
      refKind: 'tag',
      commit: releases[0].commit,
      license: 'GPL-3.0',
      credit: `${name} credit`,
    },
    optIn: OPT_INS,
    versions: releases,
    ...extra,
  };
}

// The newest release ships two video.txt variants, the older one a single file.
const ULTRA = preset('optilock-ultra-potato', 'OptiLock Ultra Potato', 'ultraPotato', 'dacooder');
ULTRA.versions[0] = { ...ULTRA.versions[0], videoSettingCount: 50, videoVariants: ['noShadows', 'shadows'] };
ULTRA.versions[1] = { ...ULTRA.versions[1], videoSettingCount: 50 };

// Deliberately out of order: the card sorts mildest to strongest.
export const PRESETS = [
  preset('sqooky-testing', "Sqooky's Testing", 'preview', 'Sqooky', { unstable: true }),
  ULTRA,
  preset('grimoire-clean', 'Clean FPS', 'clean', 'Grimoire', { isDefault: true }),
  preset('complock-only', 'Internal preset', 'clean', 'CompLock'),
  preset('eskay', "Eskay's Config", 'light', 'Eskay'),
  preset('optilock-max', 'OptiLock Max FPS', 'maximum', 'dacooder'),
  preset('sqooky-default', "Sqooky's Default", 'balanced', 'Sqooky'),
  preset('kaizu-min-spec', 'kaizuchanerus Minimum Spec', 'potato', 'kaizuchanerus'),
  preset('optilock-fps', 'OptiLock FPS', 'competitive', 'dacooder'),
  preset('boot-max-fps', "boot's Max FPS", 'aggressive', 'boot'),
];

export const NO_LATEST: PerformanceLatestInfo = {
  presetId: '',
  version: null,
  ref: null,
  refKind: null,
  commit: null,
  date: null,
  fetchedAt: null,
  withheldCount: 0,
  matchesBundled: null,
  error: null,
};

export function applied(presetId: string, version = '2.9', extra: Partial<PerformanceConfigStatus> = {}): PerformanceConfigStatus {
  return {
    state: 'applied',
    appliedPresetId: presetId,
    appliedVersion: version,
    bundledVersion: '2.9',
    appliedOptIns: CREATOR_DEFAULTS,
    message: '',
    ...extra,
  };
}

export const NOT_APPLIED: PerformanceConfigStatus = {
  state: 'not-applied',
  appliedVersion: null,
  bundledVersion: '2.9',
  message: '',
};


export const hardware: PerformanceHardwareProfile = {
  platform: 'win32', ramMB: 32768, renderer: 'dx11', vsync: false, fpsMax: 360,
  cpu: { model: 'AMD Ryzen 7 7800X3D 8-Core Processor', physicalCores: 8, logicalCores: 16 },
  gpu: { model: 'AMD Radeon RX 9070 XT', vendor: 'amd', vramMB: 16384, hybrid: false, vendorId: null, deviceId: null },
  display: { width: 2560, height: 1440, refreshHz: 360 },
  confidence: 'high', recommendedProfile: 'cpu-bound',
  provenance: { cpu: [], gpu: [], ram: 'os.totalmem', fpsMax: 'video.txt', vsync: 'video.txt',
    renderer: 'platform', display: 'electron' },
};

export function plan(extra: Partial<PerformancePlanPreview> = {}): PerformancePlanPreview {
  const layers = ['cpu-engine', 'shadows-fog', 'particles-physics', 'textures-memory',
    'draw-distance', 'audio', 'visibility-camera', 'experimental'] as const;
  return {
    planId: 'reviewed-engine', presetId: 'grimoire-clean', version: '2.9', revision: 'abc123', sourceDigest: 'digest',
    sourceSummary: [], conflicts: [{
      id: 'ConVars/cloth_update', winningSourceId: 'no-cloth', winningSourceKind: 'complock', winningValue: 'false',
      overridden: [{ sourceId: 'sqooky-default', sourceKind: 'bundled', value: 'true' }],
    }],
    effectiveConvars: [['cloth_update', 'false']], effectiveSectionOps: [{ path: ['Engine'], key: 'Threads', value: '4' }],
    effectiveVideo: [], operationLayers: { 'ConVars/cloth_update': 'particles-physics', 'Engine/Threads': 'cpu-engine' },
    heldBack: [
      { id: 'ConVars/r_queue', path: ['ConVars'], key: 'r_queue', value: '0', layer: 'cpu-engine', tier: 'engine', reason: 'timing' },
      { id: 'video.txt/width', path: ['video.txt'], key: 'width', value: '800', layer: 'textures-memory', tier: 'display', reason: 'display' },
    ],
    skipped: [], warnings: ['conflict'],
    layerSummaries: layers.map((layer, i) => ({
      layer, enabled: true, applied: [0, 2].includes(i) ? 1 : 0, heldBack: [0, 3].includes(i) ? 1 : 0, skipped: 0,
    })),
    counts: { sectionOps: 1, convars: 1, video: 0, heldBack: 2, skipped: 0 },
    ...extra,
  };
}

export function entry(extra: Partial<PerformanceHistoryEntry> = {}): PerformanceHistoryEntry {
  return { id: 'approval', createdAt: '2026-10-12T14:03:45Z', presetId: 'grimoire-clean', action: 'apply',
    version: '2.9', approvedDigest: 'active-digest', working: true, canUndo: true, revision: 'abc123', ...extra };
}

const benchmark = {
  avgPct: 5.25, onePercentLowPct: null, baseline: 'Stock with shadows', gameBuild: '1734',
  hardware: 'Ryzen 5 5600X', renderer: 'DX11', methodologyUrl: 'https://deadlockconfig.com/docs/benchmarks/',
};

export function component(id: string, title: string, variants = ['stock'],
  extra: Partial<CompLockComponent> = {}): CompLockComponent {
  return {
    id, title, credits: ['BreadRollius', 'HoppCX'], by: 'HoppCX', base: false, defaultEnabled: false,
    defaultVariant: variants[0], patchFragility: 'moderate', benchmark, visuals: [], unsupportedWith: [],
    variants: variants.map(variant => ({
      id: variant, title: variant === 'stock' ? 'Stock' : 'Reduced tracers', convars: {}, visuals: [], benchmark,
    })),
    ...extra,
  };
}

export const catalog: CompLockCatalog = {
  checkedAt: 1780000000000, revision: 17, credits: ['HoppCX', 'jcStani', 'BreadRollius'], offline: true,
  digest: 'catalog-digest', game: 'Deadlock', groups: [], components: [
    component('particles', 'Particle Pruning', ['stock', 'reduced'], {
      before: 'https://deadlockconfig.com/before.webp', after: 'https://deadlockconfig.com/after.webp',
    }),
    component('hud', 'HUD++', ['stock', 'small'], { patchFragility: 'fragile' }),
    component('gameinfo', 'CompLock config', ['stock'], {
      fov: { cvar: 'r_aspectratio', default: '2.15', from: 1.85, to: 2.6, by: 0.05 },
    }),
    component('soundcap', 'Sound stack update cap'),
    component('cloth', 'No Cloth', ['stock'], {
      variants: [{ id: 'stock', title: 'Default', convars: { cloth_update: 'false' }, visuals: [], benchmark }],
    }),
    component('hpbars', 'HP Bars', ['stock'], { builderUrl: 'https://deadlockconfig.com/docs/hpbars/' }),
    component('ragdolls', 'No Ragdolls'),
    component('brighterlighting', 'Brighter Lighting'),
    component('lowdetailmap', 'Low Detail Map'),
    component('hitsounds', 'Hit Sounds'),
  ],
};

export function installed(extra: Partial<CompLockInstalled> = {}): CompLockInstalled {
  return {
    componentId: 'particles', modId: 'particles-mod', variantId: 'reduced', name: 'Particle Pruning',
    enabled: true, wantedEnabled: true, patchFragility: 'moderate', pauseState: 'active',
    configDigest: 'config', catalogRevision: 16, ...extra,
  };
}
export function setup(extra: Partial<CompLockSetup> = {}): CompLockSetup {
  return {
    build: { buildId: '1734', lastUpdated: null, stateFlags: null, clientVersion: null, updating: false },
    installed: [], policy: 'protective', canRollback: false, canRestoreHud: false, externallyManaged: false, ...extra,
  };
}
export const update: CompLockUpdate = {
  componentId: 'particles', variantId: 'reduced', state: 'available', artifactChanged: true, configChanged: false, revision: 17,
};
export function batch(extra: Partial<CompLockPreview> = {}): CompLockPreview {
  return {
    id: 'reviewed-pack', changes: [{ componentId: 'particles', action: 'install' }],
    selections: [{ componentId: 'particles', variantId: 'reduced' }], blockers: [], compatibility: [], safety: [], ...extra,
  };
}
export const hudConflict = batch({
  id: 'ownership', blockers: ['COMPLOCK_HUD_CHOICE'],
  compatibility: [{ kind: 'coupled-hud', componentId: 'hud', name: 'QOL Lock', modId: 'qol',
    paths: ['panorama/layout/hud.xml_c'], winner: 'existing' }],
});
export const safety = {
  componentId: 'hud', signed: true, publishedArtifactSha256: 'a'.repeat(64), installedByteSha256: 'b'.repeat(64),
  revision: 17, trusted: false, unchangedProfile: true, added: [], removed: [],
  report: { policyVersion: 3, fingerprint: 'c'.repeat(64), verdict: 'requires-trust' as const,
    findings: [{ entry: 'panorama/scripts/hud.js_c', reason: 'browser' as const }] },
};
