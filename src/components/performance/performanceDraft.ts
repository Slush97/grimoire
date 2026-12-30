import type { AppSettings } from '../../types/mod';
import type {
  CompLockInstalled, CompLockPreview, CompLockSafetyReview, CompLockSelection, PerformanceConfigStatus, PerformanceConvarPins, PerformanceLayer,
  PerformancePlanRequest, PerformancePresetSummary, PerformanceSetupImport,
} from '../../types/electron';
import { savedOptIns, savedVersion, savedVideoVariant } from '../../lib/performanceSelection';

export type EngineChoice = PerformancePlanRequest & { presetId: string; version: string; optIns: string[] };
export type ModuleEdits = Record<string, CompLockSelection | null>;
export type StartingPoint = 'guided' | 'community' | 'custom';

export function requiresConsent(item: CompLockSafetyReview) {
  return !item.trusted && item.report.verdict === 'requires-trust';
}

export function reviewBlocked(preview: CompLockPreview) {
  return !!preview.blockers.length || !!preview.performance?.blockers?.length ||
    preview.safety.some(({ report }) => report.verdict === 'blocked' || report.verdict === 'incomplete');
}

/** Manual review and direct apply must agree on what needs a decision. */
export function approvedFiles(preview: CompLockPreview, approved: Set<string>) {
  if (reviewBlocked(preview)) return null;
  const required = new Set(preview.safety.filter(requiresConsent).map(item => item.report.fingerprint));
  return [...required].every(id => approved.has(id)) ? [...required] : null;
}

export const goals = {
  smoother: { preset: 'grimoire-clean', off: ['shadows-fog', 'textures-memory', 'draw-distance', 'visibility-camera', 'experimental'], module: 'soundcap' },
  higher: { preset: 'grimoire-clean', off: ['experimental'], module: 'ragdolls' },
  clearer: { preset: 'optilock-fps', off: ['draw-distance', 'textures-memory', 'experimental'], module: 'particles' },
  maximum: { preset: 'boot-max-fps', off: ['experimental'], module: 'particles' },
} as const;
export type Goal = keyof typeof goals;

export function selectedGoal(choice: EngineChoice): Goal | undefined {
  const disabled = Object.keys(choice.layers ?? {}).filter(key => choice.layers?.[key as PerformanceLayer] === false);
  if (!disabled.length && choice.presetId === goals.higher.preset) return 'higher';
  return (Object.keys(goals) as Goal[]).find(key => {
    const { preset, off } = goals[key];
    return choice.presetId === preset && disabled.length === off.length && off.every(layer => disabled.includes(layer));
  });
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

export function guidedChoice(goal: Goal, choice: EngineChoice): EngineChoice {
  const layers: Partial<Record<PerformanceLayer, boolean>> = {};
  for (const layer of goals[goal].off) layers[layer] = false;
  return {
    ...choice, layers, optIns: [], allowedKeys: [], safetyShield: true, allowDisplayOverrides: false,
    videoVariant: null,
  };
}

export function editedPins(current: PerformanceConvarPins | undefined, draft: PerformancePlanRequest) {
  const pins = { ...current };
  for (const [key, edit] of Object.entries(draft.pinnedUpdates ?? {})) {
    const pin = pins[key];
    if (edit.value === null) delete pins[key];
    else if (pin || edit.value !== undefined) {
      pins[key] = { value: edit.value ?? pin.value, enabled: edit.enabled ?? pin?.enabled ?? true };
    }
  }
  return pins;
}

export function importedDraft(result: PerformanceSetupImport) {
  const { setup, performance, localPinsKept, modules } = result;
  const layers = { ...setup.layers };
  // Turning a layer on must never import another player's consent to a texture cut.
  if (layers['textures-memory']) delete layers['textures-memory'];
  const engine: EngineChoice | null = setup.presetId === 'complock-only' ? null : {
    presetId: setup.presetId, version: performance.version, optIns: setup.optIns,
    layers, replaceLayers: true, safetyShield: true, allowDisplayOverrides: false, allowedKeys: [],
    pinnedUpdates: Object.fromEntries(Object.entries(setup.pins).filter(([key]) => !localPinsKept.includes(key))),
  };
  const edits: ModuleEdits = {};
  for (const { componentId, variantId, fov } of setup.modules) {
    const item = modules.find(m => m.componentId === componentId);
    if (item && ['available', 'different-variant', 'disabled'].includes(item.state)) {
      edits[componentId] = { componentId, variantId, ...(fov != null && { fov }) };
    }
  }
  return { engine, edits };
}

export function editModule(edits: ModuleEdits, componentId: string, selection: CompLockSelection | null,
  installed?: CompLockInstalled): ModuleEdits {
  const next = { ...edits };
  const active = installed?.wantedEnabled && !installed.detected;
  if (selection === null ? !active : active && selection.variantId === installed.variantId &&
      selection.fov === installed.fov) delete next[componentId];
  else next[componentId] = selection;
  return next;
}

export function moduleRequest(edits: ModuleEdits, engine: EngineChoice | null) {
  const disable = Object.keys(edits).filter(id => edits[id] === null);
  return {
    selections: Object.values(edits).filter((s): s is CompLockSelection => !!s),
    ...(disable.length && { disable }),
    ...(engine && { performance: engine }),
  };
}
