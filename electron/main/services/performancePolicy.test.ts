import { describe, expect, it } from 'vitest';
import { CLASSIFICATION } from './performanceConfigData';
import { resolveHardwareProfile } from './performanceHardware';
import { classifyPerformanceOperation, performanceLayer } from './performancePolicy';
import { generateVideoBody, normalizeConvarValue } from './performancePresetGen';

const profile = (vendorId: number, vramMB: number, physicalCores: number, launchOptions: string) =>
    resolveHardwareProfile({
        platform: 'win32', physicalCores, launchOptions,
        adapters: [{ source: 'windows-registry', vendorId, deviceId: 1, vramMB }],
    });
const intel = profile(0x8086, 4096, 4, '-dx11');
const amd = profile(0x1002, 16384, 8, '-dx11');
const nvidia = profile(0x10de, 12288, 6, '-vulkan');
const op = (key: string, value: string, section = 'ConVars') => ({ path: section.split('/'), key, value });
const outsideShield = { safetyShield: false, allowDisplayOverrides: true, layers: { 'textures-memory': true } };

describe('normalized guardrails', () => {
    it('grants a scoped engine exception without unlocking another key, a different path or a hard block', () => {
        const policy = { allowedKeys: ['ConVars/thread_pool_option', 'ConVars/r_frame_sync_enable', 'video.txt/fps_max'] };
        expect(classifyPerformanceOperation(op('THREAD_POOL_OPTION', '1'), intel, policy)).toBeNull();
        expect(classifyPerformanceOperation(op('thread_pool_option', '1', 'Engine'), intel, policy)?.tier).toBe('engine');
        expect(classifyPerformanceOperation(op('threadpool_thread_limit', '1'), intel, policy)?.tier).toBe('engine');
        expect(classifyPerformanceOperation(op('r_frame_sync_enable', '0'), intel, policy)?.tier).toBe('blocked');
        expect(classifyPerformanceOperation(op('fps_max', '120', 'video.txt'), intel, policy)?.tier).toBe('display');
    });

    it.each([
        ['TRUE', '1'], ['false', '0'], ['1.000000', '1'], ['-0.0', '0'], ['+.5', '0.5'],
        ['1e-2', '0.01'], [' 1 ', '1'], ['00123abc', '00123abc'], ['0x10', '0x10'], ['', ''],
    ])('normalizes %s without coercing text', (raw, canonical) => {
        expect(normalizeConvarValue(raw)).toBe(canonical);
    });

    it.each([
        op('Game', '1', 'FileSystem/SearchPaths'), op('Game', '1', 'GameInfo/filesystem/SearchPaths'),
        op('Game', '1', 'SearchPaths'), op('Game', '1', 'GameInfo/RenderModes'),
        op('game', 'FrontDepth', 'MaterialSystem2/RenderModes'), op('PGIVersion', '1', 'GameInfo'),
        op('DistanceField', 'false', 'Engine2/RenderingPipeline'), op('r_lightmap_size', '64', 'video.txt'),
        op('SV_CHEATS', '0'), op('Timescale', '1'), op('host_timescale', '0.5'),
        op('anim_disable', 'TRUE'), op('anim_disable', '1.000000'), op('cl_phys_enabled', 'false'),
        op('r_frame_sync_enable', '0.000'), op('tv_enable_delta_frames', 'false'),
        op('ExecuteQueuedCommandBuffers', '0', 'RenderSystem'),
        op('ExecuteQueuedCommandBuffers', 'FALSE', 'rendersystem'), op('bad name', '1'),
        op('r_texture_pool_size', '128mb'), op('cl_fasttempentcollision', 'invalid'),
        op('max', '1', 'ConVars/rate'), op('r_ssao', '0', 'GameInfo/ConVars'),
        op('r_ssao', '0"\nsv_cheats "1'), op('r_ssao', '// grimoire-perf added'),
    ])('hard-blocks $key with all permissions enabled', (operation) => {
        expect(classifyPerformanceOperation(operation, intel, outsideShield)).toMatchObject({ tier: 'blocked' });
    });

    it.each([
        'thread_pool_option', 'threadpool_thread_limit', 'fs_async_threads', 'snd_steamaudio_num_threads',
        'dsp_slow_cpu', 'dsd_slow_cpu', 'r_dx11_software_cmd_lists', 'cl_async_usercmd_send',
        'cl_tickpacket_desired_queuelength', 'r_particle_min_timestep', 'r_extra_render_frames', 'subtick_any',
    ])('quarantines %s only with Shield on for a small CPU', (key) => {
        expect(classifyPerformanceOperation(op(key, '1'), intel)?.tier).toBe('engine');
        expect(classifyPerformanceOperation(op(key, '1'), intel, outsideShield)).toBeNull();
    });

    it('checks the exact timing and simulation boundaries', () => {
        for (const value of ['-1', '16', '16.1', '512']) {
            expect(classifyPerformanceOperation(op('engine_max_ticks_to_simulate', value))).toBeNull();
        }
        for (const value of ['2', '15.999', '0', '-2']) {
            expect(classifyPerformanceOperation(op('engine_max_ticks_to_simulate', value))?.tier).toBe('engine');
        }
        expect(classifyPerformanceOperation(op('cl_fasttempentcollision', '5.0'))).toBeNull();
        expect(classifyPerformanceOperation(op('cl_fasttempentcollision', '5.01'))?.tier).toBe('engine');
        expect(classifyPerformanceOperation(op('tv_enable_delta_frames', 'true'))).toBeNull();
    });

    it.each([
        ['r_texture_pool_size', '256', '1024', 'ConVars'],
        ['MinStreamingPoolSizeMB', '500', '1024', 'RenderSystem'],
        ['r_texture_stream_max_resolution', '128', '512', 'ConVars'],
        ['r_texture_stream_resolution_bias', '0.01', '0.5', 'ConVars'],
        ['r_texture_stream_mip_bias', '8', '2', 'video.txt'],
        ['r_character_decal_resolution', '4', '64', 'ConVars'],
    ])('gates %s using actual VRAM and deliberate texture consent', (key, bad, good, path) => {
        const entry = op(key, bad, path);
        expect(performanceLayer(entry)).toBe('textures-memory');
        expect(classifyPerformanceOperation(entry, intel)).toBeNull();
        for (const gpu of [amd, nvidia, profile(0x1002, 8192, 6, '-dx11')]) {
            expect(classifyPerformanceOperation(entry, gpu)).toMatchObject({ tier: 'hardware', reason: 'textureBudget' });
            expect(classifyPerformanceOperation(op(key, good, path), gpu)).toBeNull();
            expect(classifyPerformanceOperation(entry, gpu, { safetyShield: false })?.tier).toBe('hardware');
            expect(classifyPerformanceOperation(entry, gpu, { layers: { 'textures-memory': true } })).toBeNull();
            expect(classifyPerformanceOperation(entry, gpu, { allowedKeys: [path + '/' + key] })).toBeNull();
        }
        expect(classifyPerformanceOperation(entry)?.reason).toBe('unknownMemory');
    });

    it('separates incompatible APIs from optional tweaks', () => {
        for (const gpu of [amd, intel]) {
            expect(classifyPerformanceOperation(op('SupportsDLSS', '1', 'NVNGX'), gpu, outsideShield)?.reason).toBe('vendor');
            expect(classifyPerformanceOperation(op('VulkanOnly_Linux', '1', 'RenderSystem'), gpu)?.reason).toBe('platform');
            expect(classifyPerformanceOperation(op('vulkan_queue', '1'), gpu)?.reason).toBe('renderer');
            expect(classifyPerformanceOperation(op('r_vma_defrag_algorithm', '0'), gpu)?.reason).toBe('renderer');
            expect(classifyPerformanceOperation(op('r_citadel_enable_pano_world_blur', 'false'), gpu)).toBeNull();
        }
        expect(classifyPerformanceOperation(op('r_dx11_software_cmd_lists', '1'), nvidia)?.reason).toBe('renderer');
        expect(classifyPerformanceOperation(op('r_citadel_enable_pano_world_blur', 'false'), nvidia)?.reason).toBe('vulkanBlur');
        for (const k of ['dsp_slow_cpu', 'dsd_slow_cpu']) {
            expect(classifyPerformanceOperation(op(k, '1'), nvidia, { safetyShield: false })?.tier).toBe('hardware');
        }
    });

    it('protects display keys even on a verbatim source with Shield disabled', () => {
        const keys = ['defaultres', 'defaultresheight', 'monitor_index', 'refreshrate_numerator',
            'refreshrate_denominator', 'fullscreen', 'nowindowborder', 'mat_vsync', 'fps_max', 'r_low_latency'];
        const values = keys.map((key) => [key, '0'] as const);
        expect(generateVideoBody(values, CLASSIFICATION, true).settings).toEqual([]);
        expect(generateVideoBody(values, CLASSIFICATION, true, { allowDisplayOverrides: true }).settings).toEqual(values);
        for (const key of keys) {
            const item = op(key, '0', 'video.txt');
            expect(classifyPerformanceOperation(item, intel, { safetyShield: false, allowedKeys: ['video.txt/' + key] })?.tier)
                .toBe('display');
            expect(classifyPerformanceOperation(item, intel, outsideShield)).toBeNull();
        }
    });
});
