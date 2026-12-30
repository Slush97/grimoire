import type { CompLockComponent, CompLockSelection, CompLockVariant } from '../../../src/types/complock';
import type { PerformancePlanSource } from './performancePlan';
import { performanceDigest } from './performancePlan';
import { generatePresetBody, parseConfig } from './performancePresetGen';
import { reviewedOperations } from './performancePolicy';
import { CLASSIFICATION } from './performanceConfigData';
import type { VerifiedCatalog } from './complockCatalog';
import stock from './__fixtures__/stock-gameinfo.gi?raw';

const baseline = parseConfig(stock);

export interface ResolvedComponent {
    component: CompLockComponent;
    variant: CompLockVariant;
    selection: CompLockSelection;
    source?: PerformancePlanSource;
    configDigest: string;
}

const ownedByOption = new Set([
    'cloth_update', 'cl_disable_ragdolls', 'citadel_unit_status_breakpoint_line_small_amt',
    'citadel_damage_text_batching_window_individual', 'r_aspectratio',
]);

/** A full upstream GameInfo is a source of candidates, never an installable
 * file. Keep only reviewed engine sections and flat ConVars. In particular
 * local mounts, voice/input preferences and camera settings stay local. */
function engineOperations(template: string) {
    const body = generatePresetBody(baseline, parseConfig(template), CLASSIFICATION, reviewedOperations);
    const sectionOps = body.sectionOps.filter(op => op.path.length === 1 &&
        /^(RenderSystem|SceneSystem|WorldRenderer|SoundSystem|Particles|Physics|AnimationSystem)$/i.test(op.path[0]));
    const convars = body.convars.filter(([key]) => !ownedByOption.has(key.toLowerCase()) &&
        !/^(?:voice_|in_|cl_joystick|panorama_joystick|sv_|fps_max|r_drawviewmodel|citadel_camera|rpg_camera|citadel_damage_text_)/i.test(key));
    return { sectionOps, convars, withheld: body.problems };
}

export function resolveComplockComponent(catalog: VerifiedCatalog, input: CompLockSelection): ResolvedComponent {
    const component = catalog.components.find(c => c.id === input.componentId);
    const variant = component?.variants.find(v => v.id === (input.variantId ?? component.defaultVariant));
    if (!component || !variant) throw new Error('COMPLOCK_UNKNOWN_VARIANT');
    const engine = component.id === 'gameinfo' && catalog.engineTemplate ? engineOperations(catalog.engineTemplate) : undefined;
    const convars = new Map<string, string>(engine?.convars);
    for (const [key, value] of Object.entries(variant.convars)) convars.set(key, value);
    const fov = component.fov;
    if (input.fov !== undefined) {
        const value = Number(input.fov);
        // The Builder's stock position is encoded as "0" outside the slider range.
        if (!fov || !/^\d+(\.\d{1,4})?$/.test(input.fov) || (input.fov !== '0' && (value < fov.from || value > fov.to ||
            Math.abs(Math.round((value - fov.from) / fov.by) * fov.by + fov.from - value) > 0.00001))) {
            throw new Error('COMPLOCK_INVALID_FOV');
        }
    }
    if (fov) convars.set(fov.cvar, input.fov ?? fov.default);
    if (component.id === 'cloth' && (!variant.artifact || !/^(false|0)$/i.test(convars.get('cloth_update') ?? ''))) {
        throw new Error('COMPLOCK_INCOMPLETE_CLOTH');
    }
    const operations = { convars: [...convars], sectionOps: engine?.sectionOps ?? [], withheld: engine?.withheld ?? [] };
    const configDigest = performanceDigest({
        convars: [...convars].sort(([a], [b]) => a.localeCompare(b, 'en')),
        sectionOps: [...operations.sectionOps].sort((a, b) => a.key.localeCompare(b.key, 'en')),
    });
    const source: PerformancePlanSource | undefined = convars.size || operations.sectionOps.length ? {
        id: 'complock-' + component.id, kind: 'complock', revision: String(catalog.revision), version: variant.id,
        ...operations,
    } : undefined;
    const selection = { componentId: component.id, variantId: variant.id, ...(input.fov ? { fov: input.fov } : {}) };
    return { component, variant, selection, source, configDigest };
}

export function resolveComplockPackCode(catalog: VerifiedCatalog, code: string): CompLockSelection[] {
    if (code.length > 2048) throw new Error('COMPLOCK_INVALID_CODE');
    const selections = new Map<string, CompLockSelection>();
    for (const component of catalog.components.filter(c => c.base)) {
        selections.set(component.id, { componentId: component.id });
    }
    const seen = new Set<string>();
    for (const token of code && code !== 'none' ? code.split(',') : []) {
        const [componentId, variantId, extra] = token.split(':');
        if (seen.has(componentId) || !componentId || extra !== undefined || variantId === '') throw new Error('COMPLOCK_INVALID_CODE');
        seen.add(componentId);
        if (componentId === 'fov') {
            const engine = selections.get('gameinfo');
            if (!engine || !variantId) throw new Error('COMPLOCK_INVALID_FOV');
            engine.fov = variantId;
            continue;
        }
        const component = catalog.components.find(c => c.id === componentId);
        if (!component) throw new Error('COMPLOCK_INVALID_CODE');
        if (variantId === 'off' || variantId === 'false') {
            if (component.base) throw new Error('COMPLOCK_INVALID_CODE');
            selections.delete(componentId);
            continue;
        }
        selections.set(componentId, { ...selections.get(componentId), componentId, variantId });
    }
    return Array.from(selections.values(), input => resolveComplockComponent(catalog, input).selection);
}

export function findPublishedVariant(catalog: VerifiedCatalog, sha256: string): ResolvedComponent | undefined {
    for (const component of catalog.components) {
        const variant = component.variants.find(v => v.artifact?.sha256 === sha256);
        if (variant) return resolveComplockComponent(catalog, { componentId: component.id, variantId: variant.id });
    }
}
