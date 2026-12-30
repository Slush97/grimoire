import { basename, dirname } from 'path';
import { z } from 'zod';
import type {
    PerformanceHardwareProfile, PerformanceSharedSetup, PerformanceSetupImport,
} from '../../../src/types/performance';
import type { VerifiedCatalog } from './complockCatalog';
import { readComplockLibrary, type CompLockLibrary } from './complockLibrary';
import { resolveComplockComponent } from './complockResolver';
import { getGameinfoPath } from './deadlock';
import { gameSearchPaths } from './gameinfoSearchPaths';
import { compatibleBuild } from './patchGuard';
import { approvedPerformanceSetup, reviewSharedPerformanceSetup } from './performanceConfig';
import { CLASSIFICATION, PRESETS } from './performanceConfigData';
import { getHardwareProfile } from './performanceHardware';
import { readPerformanceFile } from './performanceHistory';
import { PERFORMANCE_LAYERS } from './performancePolicy';
import { parseVpkEntryStats } from './vpk';

const PREFIX = 'GRIM-PERF-1:';
const MAX_CODE = 24 * 1024;
const gameplay = new Set(CLASSIFICATION.optInKeys.filter(k => ['camera', 'visibility'].includes(k.group)).map(k => k.key));
const control = z.string().refine(key => gameplay.has(key));
const scalar = z.string().regex(/^(?:true|false|-?\d{1,6}(?:\.\d{1,6})?)$/i);
const identifier = z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/i).refine(s => !/\d{9}|[.]{2}/.test(s));
const schema = z.object({
    presetId: z.string().refine(id => id === 'complock-only' || PRESETS.some(p => p.id === id)),
    revision: z.string().regex(/^[0-9a-f]{6,64}$/i).nullable(),
    layers: z.record(z.enum(PERFORMANCE_LAYERS), z.boolean()),
    optIns: z.array(control).max(64),
    pins: z.record(control, z.object({ value: scalar, enabled: z.boolean() }).strict()),
    modules: z.array(z.object({
        componentId: identifier, variantId: identifier, catalogRevision: z.number().int().safe().positive(),
        fov: z.string().regex(/^\d(?:\.\d{1,4})?$/).optional(),
    }).strict()).max(128),
}).strict().refine(s => new Set(s.modules.map(m => m.componentId)).size === s.modules.length &&
    new Set(s.optIns).size === s.optIns.length);

function parseCode(code: string): PerformanceSharedSetup {
    if (typeof code !== 'string' || code.length > MAX_CODE || !code.startsWith(PREFIX)) throw new Error('PERFORMANCE_INVALID_CODE');
    try {
        const encoded = code.slice(PREFIX.length);
        const bytes = Buffer.from(encoded, 'base64url');
        if (bytes.toString('base64url') !== encoded) throw new Error();
        return schema.parse(JSON.parse(bytes.toString('utf8')));
    } catch { throw new Error('PERFORMANCE_INVALID_CODE'); }
}

/** Project onto a closed set of portable controls. Never copy a sidecar,
 * hardware snapshot, display variant, local override bank, or Steam account. */
export async function exportPerformanceSetupCode(root: string, catalog?: VerifiedCatalog): Promise<string> {
    const current = approvedPerformanceSetup(root);
    const { components } = await readComplockLibrary(root, catalog);
    const modules = components.flatMap(({ info }) => {
        if (!info.enabled || info.customVariant || info.externallyManaged || info.locallyModified) return [];
        const { componentId, variantId, catalogRevision, fov } = info;
        return [{ componentId, variantId, catalogRevision, fov }];
    }).sort((a, b) => a.componentId.localeCompare(b.componentId, 'en'));
    if (!current.presetId && !modules.length) throw new Error('PERFORMANCE_NOT_CONFIGURED');
    const pins = Object.fromEntries(Object.entries(current.pins)
        .filter(([key, pin]) => gameplay.has(key) && scalar.safeParse(pin.value).success)
        .map(([key, { value, enabled }]) => [key, { value, enabled }]));
    const portable = schema.parse({
        presetId: current.presetId ?? 'complock-only', revision: current.revision ?? null,
        layers: Object.fromEntries(PERFORMANCE_LAYERS.flatMap(layer =>
            current.policy?.layers?.[layer] === undefined ? [] : [[layer, current.policy.layers[layer]]])),
        optIns: current.optIns.filter(key => gameplay.has(key)), pins, modules,
    });
    const code = PREFIX + Buffer.from(JSON.stringify(portable)).toString('base64url');
    if (code.length > MAX_CODE) throw new Error('PERFORMANCE_INVALID_CODE');
    return code;
}

function mountedHuds(library: CompLockLibrary) {
    const mounts = gameSearchPaths(readPerformanceFile(getGameinfoPath(library.root)) ?? '');
    return library.mods.flatMap(mod => {
        if (!mod.enabled || (mounts && !mounts.includes('citadel/' + basename(dirname(mod.path)).toLowerCase()))) return [];
        const meta = library.metadata[mod.metaKey];
        const name = meta?.modName ?? mod.name;
        if (meta?.complock && meta.complock.componentId !== 'hud') return [];
        if (meta?.complock?.componentId === 'hud' || /\bqol[\s_-]*lock\b/i.test(name) ||
            parseVpkEntryStats(mod.path)?.some(e => /^panorama[\\/]layout[\\/].*hud/i.test(e.path))) {
            return [{ modId: mod.id, name }];
        }
        return [];
    });
}

export async function previewPerformanceSetupImport(root: string, code: string, catalog?: VerifiedCatalog,
    hardware?: PerformanceHardwareProfile): Promise<PerformanceSetupImport> {
    const setup = parseCode(code);
    const local = approvedPerformanceSetup(root);
    const library = await readComplockLibrary(root, catalog);
    const family = PRESETS.find(p => p.id === setup.presetId);
    const bundled = family?.releases.find(r => r.commit === setup.revision);
    const useLocal = local.presetId === setup.presetId && local.revision === setup.revision;
    const version = useLocal ? local.version : bundled?.version ?? family?.releases[0].version;
    const localPinsKept = Object.keys(setup.pins).filter(key => Object.hasOwn(local.pins, key));
    const pinnedUpdates = Object.fromEntries(Object.entries(setup.pins).filter(([key]) => !localPinsKept.includes(key)));
    const sources = new Map(local.additionalSources.map(s => [s.id, s]));
    const modules = setup.modules.map((selection): PerformanceSetupImport['modules'][number] => {
        const { componentId, variantId } = selection;
        const matches = library.components.map(c => c.info).filter(m => m.componentId === componentId);
        const existing = matches.find(m => m.customVariant || m.locallyModified) ?? matches[0];
        const result = (state: PerformanceSetupImport['modules'][number]['state']) => ({
            componentId, state, revisionChanged: catalog?.revision !== selection.catalogRevision,
        });
        if (library.externallyManaged || existing?.externallyManaged) return result('external');
        if (existing?.customVariant) return result('custom');
        if (existing?.locallyModified) return result('modified');
        if (existing?.pauseState === 'paused-patch') return result('paused');
        if (existing?.pinnedRevision && existing.pinnedRevision !== selection.catalogRevision) return result('pinned');
        if (!catalog) return result('unavailable');
        let resolved;
        try { resolved = resolveComplockComponent(catalog, selection); }
        catch { return result('unavailable'); }
        if (!compatibleBuild(resolved.component, library.build, false)) return result('incompatible');
        if (resolved.source) sources.set(resolved.source.id, resolved.source);
        if (!existing) return result('available');
        if (existing.variantId !== variantId || existing.fov !== selection.fov) return result('different-variant');
        return result(existing.enabled ? 'already-installed' : 'disabled');
    });
    const additionalSources = [...sources.values()].sort((a, b) => Number(b.id === 'complock-gameinfo') -
        Number(a.id === 'complock-gameinfo') || a.id.localeCompare(b.id, 'en'));
    const performance = reviewSharedPerformanceSetup(root, {
        presetId: setup.presetId, version, optIns: setup.optIns, layers: setup.layers, additionalSources, pinnedUpdates,
        hardware: hardware ?? await getHardwareProfile(root), videoVariant: local.videoVariant,
    });
    return {
        setup, performance, modules, localPinsKept, existingHud: mountedHuds(library),
        revisionChanged: !!setup.revision && performance.revision !== setup.revision,
        hardwareMismatches: performance.heldBack.filter(h => h.tier === 'hardware'),
    };
}
