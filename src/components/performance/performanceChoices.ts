import type { AppSettings } from '../../types/mod';
import type {
  CompLockPreview, CompLockSafetyReview, CompLockSelection, PerformanceConfigStatus,
  PerformancePlanRequest, PerformancePresetSummary, PerformanceSetupImport,
} from '../../types/electron';
import { savedOptIns, savedVersion, savedVideoVariant } from '../../lib/performanceSelection';

export type EngineChoice = PerformancePlanRequest & { presetId: string; version: string; optIns: string[] };
export type EngineEdit = (current: EngineChoice) => EngineChoice;

export function requiresConsent(item: CompLockSafetyReview) {
  return !item.trusted && item.report.verdict === 'requires-trust';
}

export function reviewBlocked(preview: CompLockPreview) {
  return !!preview.blockers.length || !!preview.performance?.blockers?.length ||
    preview.safety.some(({ report }) => report.verdict === 'blocked' || report.verdict === 'incomplete' ||
      report.verdict === 'requires-trust' && !/^[a-f0-9]{64}$/.test(report.fingerprint));
}

/** Manual review and direct apply must agree on what needs a decision. */
export function approvedFiles(preview: CompLockPreview, approved: Set<string>) {
  if (reviewBlocked(preview)) return null;
  const required = new Set(preview.safety.filter(requiresConsent).map(item => item.report.fingerprint));
  return [...required].every(id => approved.has(id)) ? [...required] : null;
}

export function selectedPreset(presets: PerformancePresetSummary[], settings: AppSettings | null, status: PerformanceConfigStatus) {
  const active = status.state === 'applied' && status.appliedPresetId !== 'complock-only';
  return (active && presets.find(p => p.id === status.appliedPresetId))
    || presets.find(p => p.id === settings?.performanceConfigPresetId)
    || presets.find(p => p.isDefault) || presets[0];
}

export function choosePreset(preset: PerformancePresetSummary, settings: AppSettings | null,
  status: PerformanceConfigStatus | null, version?: string): EngineChoice {
  const current = status?.state === 'applied' && status.appliedPresetId === preset.id;
  const target = version ?? ((current && status.appliedVersion) || savedVersion(settings, preset));
  const installed = current && status.appliedVersion === target;
  const release = (installed && status.appliedRelease) ||
    preset.versions.find(v => v.version === target) || preset.versions[0];
  return {
    presetId: preset.id, version: target,
    optIns: installed && status.appliedOptIns ? status.appliedOptIns : savedOptIns(settings, preset, target),
    videoVariant: (installed && status.appliedVideoVariant) || savedVideoVariant(settings, preset.id, release),
    safetyShield: installed ? status.policy?.safetyShield ?? true : true,
    allowDisplayOverrides: installed && status.policy?.allowDisplayOverrides === true,
    layers: installed ? status.policy?.layers ?? {} : {},
    allowedKeys: installed ? status.policy?.allowedKeys ?? [] : [],
    replaceLayers: true,
  };
}

export function importedSetup(result: PerformanceSetupImport) {
  const { setup, performance, localPinsKept, modules } = result;
  const layers = { ...setup.layers };
  // Turning a layer on must never import another player's consent to a texture cut.
  if (layers['textures-memory']) delete layers['textures-memory'];
  const engine: EngineChoice | null = setup.presetId === 'complock-only' ? null : {
    presetId: setup.presetId, version: performance.version, optIns: setup.optIns,
    layers, replaceLayers: true, safetyShield: true, allowDisplayOverrides: false, allowedKeys: [],
    pinnedUpdates: Object.fromEntries(Object.entries(setup.pins).filter(([key]) => !localPinsKept.includes(key))),
  };
  const selections: CompLockSelection[] = [];
  for (const { componentId, variantId, fov } of setup.modules) {
    const item = modules.find(m => m.componentId === componentId);
    if (item && ['available', 'different-variant', 'disabled'].includes(item.state)) {
      selections.push({ componentId, variantId, ...(fov != null && { fov }) });
    }
  }
  return { engine, selections };
}
