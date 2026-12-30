import type {
    HeldBackEntry, PerformanceGuardrailReason, PerformanceHardwareProfile, PerformanceLayer,
    PerformanceOperation, PerformancePolicyOptions, PerformanceTier,
} from '../../../src/types/performance';
import { CLASSIFICATION, PRESETS } from './performanceConfigData';
import { isUnreviewedRisk, keyExcluded, normalizeConvarValue, pathExcluded } from './performancePresetGen';

export const PERFORMANCE_LAYERS = [
    'cpu-engine', 'shadows-fog', 'particles-physics', 'textures-memory',
    'draw-distance', 'audio', 'visibility-camera', 'experimental',
] as const satisfies readonly PerformanceLayer[];

const display = CLASSIFICATION.videoExcludePatterns.map((source) => new RegExp(source, 'i'));
const engineKeys = new Set([
    'thread_pool_option', 'threadpool_thread_limit', 'fs_async_threads', 'snd_steamaudio_num_threads',
    'r_dx11_software_cmd_lists', 'cl_async_usercmd_send', 'cl_tickpacket_desired_queuelength',
    'r_particle_min_timestep', 'r_extra_render_frames',
]);

export const operationId = (op: PerformanceOperation) => [...op.path, op.key].join('/');

/** Keys with explicit value-dependent rules here or a reviewed bundled
 *  occurrence in this exact location. New scheduling keys fail closed. */
export const reviewedOperations: ReadonlySet<string> = new Set([
    ...[...engineKeys, 'engine_max_ticks_to_simulate', 'cl_fasttempentcollision',
        'dsd_slow_cpu', 'dsp_slow_cpu', 'r_frame_sync_enable'].map((key) => 'convars/' + key),
    'rendersystem/executequeuedcommandbuffers',
    ...PRESETS.flatMap((p) => p.releases.flatMap((release) => [
        ...release.sectionOps.map((op) => operationId(op).toLowerCase()),
        ...release.convars.map(([key]) => 'convars/' + key.toLowerCase()),
        ...release.video.map(([key]) => 'video.txt/' + key.toLowerCase()),
    ])),
]);

export function performanceLayer(op: PerformanceOperation): PerformanceLayer {
    const key = op.key.toLowerCase();
    if (/^snd_|^dsp_|^dsd_|audio|sound/.test(key)) return 'audio';
    if (/texture|streamingpool|mip_bias|decal_resolution|mem_level|vram/.test(key)) return 'textures-memory';
    if (/particle|ragdoll|cloth|clutter|phys_|tempentcollision/.test(key) || op.path[0] === 'Particles') {
        return 'particles-physics';
    }
    if (/shadow|csm|fog|ssao|bloom|depth_of_field|panorama|pano_world|grass/.test(key)) return 'shadows-fog';
    if (/farz|mapextents|fade_distance|draw_distance|cull|lod_|_lod|view_distance/.test(key)) return 'draw-distance';
    if (/aspect|outline|glow|camera|fov|tracer|unit_status|see_through|visibility/.test(key) ||
        display.some((pattern) => pattern.test(key))) return 'visibility-camera';
    if (/^vulkan|^r_(?:dx11|vma)_|debug|^dev_|^subtick_/.test(key) || /^nvngx$/i.test(op.path[0])) {
        return 'experimental';
    }
    return 'cpu-engine';
}

const safeName = (name: string) => /^[a-z_][\w.]*$/i.test(name) && name !== '__proto__';
// eslint-disable-next-line no-control-regex
const invalidValue = /["\\{}\u0000-\u001f\u007f\u2028\u2029]|\/\/|grimoire-perf|Grimoire Performance Config/i;

export function validPerformanceValue(value: unknown): value is string {
    return typeof value === 'string' && !!value.trim() && !invalidValue.test(value);
}

function textureStarved(key: string, value: number): boolean {
    switch (key) {
        case 'minstreamingpoolsizemb':
        case 'r_texture_pool_size': return value < 1024;
        case 'r_texture_stream_max_resolution': return value < 512;
        case 'r_texture_stream_resolution_bias': return value < 0.5;
        case 'r_texture_stream_mip_bias': return value > 2;
        case 'r_character_decal_resolution': return value < 64;
        default: return false;
    }
}

/** Null means the final operation may be written. Always run this after
 *  overrides and pins, including on cached, restored and custom sources. */
export function classifyPerformanceOperation(
    op: PerformanceOperation,
    hardware?: PerformanceHardwareProfile,
    options: PerformancePolicyOptions = {},
    tracked = false
): HeldBackEntry | null {
    const id = operationId(op);
    const hold = (tier: PerformanceTier, reason: PerformanceGuardrailReason): HeldBackEntry =>
        ({ ...op, id, layer: performanceLayer(op), tier, reason });
    if (!op.path.length || !op.path.every(safeName) || !safeName(op.key) ||
        (op.remove ? op.value !== undefined : !validPerformanceValue(op.value))) {
        return hold('blocked', 'invalidEntry');
    }
    const path = op.path.map((segment) => segment.toLowerCase());
    const key = op.key.toLowerCase();
    const value = normalizeConvarValue(op.value ?? '');
    const n = value === '' ? NaN : Number(value);
    const shield = options.safetyShield !== false;
    const allowed = options.allowedKeys?.some((entry) => entry.toLowerCase() === id.toLowerCase()) === true;

    if (path.some((segment, i) => ['searchpaths', 'rendermodes'].includes(segment) ||
        pathExcluded(path.slice(i), CLASSIFICATION.excludeSections)) ||
        ['filesystem', 'searchpaths', 'rendermodes'].includes(key)) return hold('blocked', 'protectedSection');
    if (path.length > 1 && (path.includes('convars') || path.includes('video.txt'))) {
        return hold('blocked', 'protectedSection');
    }
    if (!op.remove && !Number.isFinite(n) &&
        /^(?:engine_max_ticks_to_simulate|cl_fasttempentcollision|minstreamingpoolsizemb|r_texture_pool_size|r_texture_stream_(?:max_resolution|resolution_bias|mip_bias)|r_character_decal_resolution)$/.test(key)) {
        return hold('blocked', 'unsafeValue');
    }
    if (key === 'r_lightmap_size' || (key === 'distancefield' && value !== '1')) return hold('blocked', 'lighting');
    if (key !== 'distancefield' && keyExcluded(key, CLASSIFICATION)) return hold('blocked', 'protectedKey');
    if (key === 'executequeuedcommandbuffers' && value !== '1') return hold('blocked', 'queuedBuffers');
    if (key === 'r_frame_sync_enable' && value !== '1') return hold('blocked', 'frameSync');
    if (key === 'tv_enable_delta_frames' && value !== '1') return hold('blocked', 'spectator');
    if ((key === 'anim_disable' && value !== '0') || (key === 'cl_phys_enabled' && value !== '1')) {
        return hold('blocked', 'physics');
    }

    if (display.some((pattern) => pattern.test(key)) && options.allowDisplayOverrides !== true) {
        return hold('display', 'display');
    }

    const vendor = hardware?.gpu.vendor;
    const api = hardware?.renderer;
    if (path.includes('nvngx') && (vendor === 'amd' || vendor === 'intel')) return hold('hardware', 'vendor');
    if (key === 'vulkanonly_linux' && hardware?.platform === 'win32') {
        return hold('hardware', 'platform');
    }
    if ((api === 'dx11' && /^(vulkan|r_vma_)/.test(key)) || (api === 'vulkan' && key.startsWith('r_dx11_'))) {
        return hold('hardware', 'renderer');
    }
    if (!allowed && api === 'vulkan' && vendor === 'nvidia' && key === 'r_citadel_enable_pano_world_blur' && n === 0) {
        return hold('hardware', 'vulkanBlur');
    }
    const vram = hardware?.gpu.vramMB;
    if (!allowed && options.layers?.['textures-memory'] !== true && (vram == null || vram >= 8192) &&
        textureStarved(key, n)) {
        return hold('hardware', vram == null ? 'unknownMemory' : 'textureBudget');
    }

    if (/^ds[dp]_slow_cpu$/.test(key)) {
        if (!allowed && (hardware?.cpu.physicalCores ?? 0) >= 6) return hold('hardware', 'slowCpu');
        if (shield && !allowed) return hold('engine', 'slowCpu');
    }
    if (shield && !allowed) {
        if (engineKeys.has(key)) return hold('engine', /thread/.test(key) ? 'threading' : 'timing');
        if ((key === 'engine_max_ticks_to_simulate' && (n !== -1 && !(n >= 16))) ||
            (key === 'cl_fasttempentcollision' && !(n <= 5))) return hold('engine', 'simulation');
        if (/^subtick_/.test(key)) return hold('engine', 'timing');
    }
    if (shield && tracked && isUnreviewedRisk(op.path.join('/'), op.key, CLASSIFICATION, reviewedOperations)) {
        return hold('engine', 'unreviewed');
    }
    return null;
}
