// No file, clock, network or Electron access. The caller supplies the
// approved sources and the observed hardware for this installation.
import { createHash } from 'crypto';
import type { PerformanceConvarPins } from '../../../src/types/electron';
import type {
    PerformanceHardwareProfile, PerformanceLayer, PerformanceOperation, PerformancePlanPreview,
    PerformancePlanWarning, PerformancePolicyOptions, PerformancePlanConflict, PerformanceSourceSummary,
} from '../../../src/types/performance';
import type { PerformancePreset } from './performanceConfigData';
import type { GenProblem } from './performancePresetGen';
import { normalizeConvarValue } from './performancePresetGen';
import {
    classifyPerformanceOperation, operationId, PERFORMANCE_LAYERS, performanceLayer,
} from './performancePolicy';

type Pairs = ReadonlyArray<readonly [string, string]>;
export type PerformanceOverrides = Record<string, { value?: string; omit?: boolean }>;

/** Sources are resolved in order. A CompLock component can supply a small
 *  operation list without access to gameinfo.gi or a separate write path. */
export interface PerformancePlanSource {
    kind: 'bundled' | 'tracked' | 'complock' | 'custom';
    id: string;
    revision: string;
    version: string;
    sectionOps?: readonly PerformanceOperation[];
    convars?: Pairs;
    video?: Pairs;
    dependencies?: Partial<Record<PerformanceLayer, PerformanceLayer[]>>;
    withheld?: readonly GenProblem[];
    /** Includes author layout, alternate video files and disabled controls. */
    definitionDigest?: string;
    inactiveOptIns?: string[];
}

export interface PerformancePlanInput extends PerformancePolicyOptions {
    sources: readonly PerformancePlanSource[];
    hardware?: PerformanceHardwareProfile;
    overrides?: PerformanceOverrides;
    pinnedConvars?: PerformanceConvarPins;
}

export function performanceDigest(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function presetPlanSource(
    preset: PerformancePreset,
    optIns: readonly string[],
    video: Pairs = preset.video
): PerformancePlanSource {
    const selected = new Set(optIns);
    return {
        id: preset.id, version: preset.version, revision: preset.upstream.commit,
        kind: preset.tracked ? 'tracked' : 'bundled',
        definitionDigest: performanceDigest(preset),
        sectionOps: preset.sectionOps,
        convars: [...preset.convars, ...preset.optIn.filter((c) => selected.has(c.key))
            .map((c) => [c.key, c.value] as const)],
        inactiveOptIns: preset.optIn.filter((c) => !selected.has(c.key)).map((c) => c.key),
        video, withheld: preset.withheld,
    };
}

export function sourceOperations(source: PerformancePlanSource): PerformanceOperation[] {
    return [
        ...(source.sectionOps ?? []),
        ...(source.convars ?? []).map(([key, value]) => ({ path: ['ConVars'], key, value })),
        ...(source.video ?? []).map(([key, value]) => ({ path: ['video.txt'], key, value })),
    ];
}

export function resolvePerformancePlan(input: PerformancePlanInput): PerformancePlanPreview {
    const base = input.sources[0];
    if (!base) throw new Error('PERFORMANCE_SOURCE_MISSING');
    const warnings = new Set<PerformancePlanWarning>();
    const heldBack: PerformancePlanPreview['heldBack'] = [];
    const skipped: PerformancePlanPreview['skipped'] = [];
    const layerSummaries = PERFORMANCE_LAYERS.map((layer) => ({
        layer, enabled: input.layers?.[layer] !== false, applied: 0, heldBack: 0, skipped: 0,
    }));
    const summary = (layer: PerformanceLayer) => layerSummaries.find((s) => s.layer === layer)!;
    const missingDependency = (source: PerformancePlanSource, layer: PerformanceLayer, visited = new Set<PerformanceLayer>()): boolean => {
        if (visited.has(layer)) return false;
        visited.add(layer);
        return source.dependencies?.[layer]?.some((required) =>
            !summary(required).enabled || missingDependency(source, required, visited)) ?? false;
    };
    const candidates = new Map<string, { op: PerformanceOperation; source: PerformancePlanSource }>();
    const provenance = new Map<string, PerformancePlanConflict['overridden']>();
    const conflicts: PerformancePlanConflict[] = [];
    const sourceSummary: PerformanceSourceSummary[] = input.sources.map(({ id, kind, version, revision }) =>
        ({ sourceId: id, sourceKind: kind, version, revision, applied: [], overridden: [] }));
    function record(id: string, sourceId: string, sourceKind: PerformanceSourceSummary['sourceKind'], value?: string) {
        const history = provenance.get(id) ?? [];
        history.push({ sourceId, sourceKind, value: value ?? null });
        provenance.set(id, history);
        if (!sourceSummary.some((s) => s.sourceKind === sourceKind && s.sourceId === sourceId)) {
            sourceSummary.push({ sourceId, sourceKind, applied: [], overridden: [] });
        }
    }
    const inactive = new Set<string>();
    for (const source of input.sources) {
        for (const key of source.inactiveOptIns ?? []) inactive.add(key.toLowerCase());
        for (const op of sourceOperations(source)) {
            const id = operationId(op).toLowerCase();
            record(id, source.id, source.kind, op.value);
            candidates.set(id, { op, source });
        }
        for (const problem of source.withheld ?? []) {
            const op = { path: (problem.where || 'GameInfo').split('/'), key: problem.key, value: problem.value };
            const layer = performanceLayer(op);
            heldBack.push({ ...op, id: operationId(op), layer, tier: 'engine', reason: 'unreviewed' });
            summary(layer).heldBack++;
        }
    }

    const overrides = new Map(Object.entries(input.overrides ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const pins = new Map(Object.entries(input.pinnedConvars ?? {})
        .filter(([, pin]) => pin.enabled).map(([k, pin]) => [k.toLowerCase(), pin.value]));
    // A saved edit to a disabled author toggle is dormant. A global pin is
    // a distinct explicit choice, including on presets without that toggle.
    for (const [id, edit] of overrides) {
        const key = id.slice('convars/'.length);
        if (!id.startsWith('convars/') || edit.value === undefined || inactive.has(key) || candidates.has(id)) continue;
        candidates.set(id, { op: { path: ['ConVars'], key, value: edit.value }, source: base });
    }
    for (const [key, value] of pins) {
        const id = 'convars/' + key;
        if (!candidates.has(id)) candidates.set(id, { op: { path: ['ConVars'], key, value }, source: base });
    }

    const effectiveSectionOps: PerformanceOperation[] = [];
    const operationLayers: Record<string, PerformanceLayer> = {};
    const effectiveConvars: Array<[string, string]> = [];
    const effectiveVideo: Array<[string, string]> = [];
    if (input.safetyShield === false) warnings.add('shieldOff');
    for (const [index, { op, source }] of candidates) {
        const id = operationId(op);
        const layer = performanceLayer(op);
        const totals = summary(layer);
        operationLayers[id] = layer;
        const edit = overrides.get(index);
        const convar = index.startsWith('convars/') && op.path.length === 1;
        const video = index.startsWith('video.txt/') && op.path.length === 1;
        const pin = convar || video ? pins.get(op.key.toLowerCase()) : undefined;
        if (edit?.omit && pin === undefined) {
            skipped.push({ id, reason: 'omitted' });
            totals.skipped++;
            continue;
        }
        const effective = op.remove ? op : { ...op, value: pin ?? edit?.value ?? op.value };
        const held = classifyPerformanceOperation(effective, input.hardware, input,
            source.kind === 'tracked' || source.kind === 'complock');
        if (held) {
            heldBack.push(held);
            if (held.reason === 'vulkanBlur' || held.reason === 'unknownMemory') warnings.add(held.reason);
            totals.heldBack++;
            continue;
        }
        const missing = missingDependency(source, layer);
        if (pin === undefined && (!totals.enabled || missing)) {
            if (missing) warnings.add('dependency');
            skipped.push({ id, reason: missing ? 'dependency' : 'disabled' });
            totals.skipped++;
            continue;
        }
        if (convar || video) {
            if (effective.remove || effective.value === undefined) throw new Error('PERFORMANCE_INVALID_OPERATION');
            (video ? effectiveVideo : effectiveConvars).push([effective.key, effective.value]);
        } else {
            effectiveSectionOps.push(effective);
        }
        if (!op.remove && edit?.value !== undefined && !edit.omit) record(index, 'local-edits', 'override', edit.value);
        if (!op.remove && pin !== undefined) record(index, 'pinned-convars', 'pin', pin);
        const history = provenance.get(index)!;
        const winner = history[history.length - 1];
        const owner = (entry: typeof winner) => sourceSummary.find((s) =>
            s.sourceKind === entry.sourceKind && s.sourceId === entry.sourceId)!;
        owner(winner).applied.push(id);
        const overridden = history.slice(0, -1).filter((previous) =>
            normalizeConvarValue(previous.value ?? '') !== normalizeConvarValue(winner.value ?? ''));
        if (overridden.length) {
            warnings.add('conflict');
            conflicts.push({ id, winningSourceId: winner.sourceId, winningSourceKind: winner.sourceKind,
                winningValue: winner.value, overridden });
            for (const previous of overridden) owner(previous).overridden.push(id);
        }
        totals.applied++;
    }
    const sourceDigest = performanceDigest(input.sources);
    const preview: Omit<PerformancePlanPreview, 'planId'> = {
        operationLayers, allowDisplayOverrides: input.allowDisplayOverrides === true,
        blockers: input.sources.some(s => s.kind === 'complock' && s.id === 'complock-cloth') &&
            !effectiveConvars.some(([key, value]) => key.toLowerCase() === 'cloth_update' && normalizeConvarValue(value) === '0')
            ? ['clothConflict'] : [],
        presetId: base.id, version: base.version, revision: base.revision, sourceDigest,
        effectiveSectionOps, effectiveConvars, effectiveVideo, heldBack, skipped, layerSummaries,
        warnings: [...warnings], conflicts, sourceSummary,
        counts: {
            sectionOps: effectiveSectionOps.length, convars: effectiveConvars.length, video: effectiveVideo.length,
            heldBack: heldBack.length, skipped: skipped.length,
        },
    };
    return { ...preview, planId: performanceDigest(preview) };
}

/** Reconcile the pure plan with the patcher's dry run. Missing sections and
 *  video settings changed in game cannot be advertised as active. */
export function finalizePerformancePlan(
    plan: PerformancePlanPreview,
    unavailable: ReadonlyMap<string, PerformancePlanWarning>,
    fileDigest: string
): PerformancePlanPreview {
    const layerSummaries = plan.layerSummaries.map((s) => ({ ...s }));
    const skipped = [...plan.skipped];
    const warnings = new Set(plan.warnings);
    const keep = (op: PerformanceOperation) => {
        const id = operationId(op);
        const reason = unavailable.get(id);
        if (!reason) return true;
        const stats = layerSummaries.find((s) => s.layer === performanceLayer(op))!;
        stats.applied--;
        stats.skipped++;
        warnings.add(reason);
        skipped.push({ id, reason });
        return false;
    };
    const effectiveSectionOps = plan.effectiveSectionOps.filter(keep);
    const effectiveVideo = plan.effectiveVideo.filter(([key, value]) => keep({ path: ['video.txt'], key, value }));
    const available = (id: string) => !unavailable.has(id);
    const conflicts = plan.conflicts.filter(({ id }) => available(id));
    if (!conflicts.length) warnings.delete('conflict');
    const sourceSummary = plan.sourceSummary.map((s) => ({
        ...s, applied: s.applied.filter(available), overridden: s.overridden.filter(available),
    }));
    return {
        ...plan, effectiveSectionOps, effectiveVideo, skipped, warnings: [...warnings], layerSummaries, conflicts, sourceSummary,
        counts: { ...plan.counts, sectionOps: effectiveSectionOps.length, video: effectiveVideo.length, skipped: skipped.length },
        planId: performanceDigest([plan.planId, fileDigest, skipped]),
    };
}
