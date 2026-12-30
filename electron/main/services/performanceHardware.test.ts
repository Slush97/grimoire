import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { currentHardwareProfile, getHardwareProfile, resolveHardwareProfile, type HardwareEvidence } from './performanceHardware';

const h = vi.hoisted(() => ({
    path: '', args: '', gpu: vi.fn(), display: vi.fn(), native: vi.fn(),
}));
vi.mock('./performanceVideo', () => ({ getVideoPath: () => h.path }));
vi.mock('./launchOptions', () => ({ readLaunchOptions: () => ({ currentValue: h.args }) }));
vi.mock('electron', () => ({
    app: { isReady: () => true, getGPUInfo: h.gpu },
    screen: { getPrimaryDisplay: h.display },
}));
vi.mock('child_process', () => ({
    execFile: (_file: string, _args: string[], opts: unknown, cb: (err: unknown, stdout: string) => void) => {
        h.native(opts);
        cb(null, JSON.stringify({
            cores: 8, cards: [{ vendorId: '0x1002', deviceId: '0x73bf', model: 'Radeon', bytes: 16 * 1024 ** 3 }],
        }));
    },
}));

const intel = { vendorId: 0x8086, deviceId: 0x46a6, model: 'Intel', vramMB: 4096, source: 'linux-drm' } as const;
const amd = { vendorId: 0x1002, deviceId: 0x73bf, model: 'Radeon', source: 'windows-cim' } as const;
const memory = { ...amd, model: null, vramMB: 16384, source: 'windows-registry' } as const;
const active = { ...intel, source: 'electron', active: true } as const;
const hybrid: HardwareEvidence = {
    platform: 'win32', cpuModel: 'Local CPU', logicalCores: 16, physicalCores: 8, ramMB: 32768,
    adapters: [active, amd, memory, intel],
};
const video = [
    '"video.cfg"', '{', '"VendorID" "4098"', '"DeviceID" "0x73bf"', '"setting.fps_max" "144.000000"',
    '"setting.mat_vsync" "false"', '"setting.renderer" "vulkan"', '}',
].join('\n');

describe('local hardware evidence', () => {
    it('matches the game device on a hybrid laptop even when Electron uses the iGPU', () => {
        const result = resolveHardwareProfile({ ...hybrid, videoText: video, launchOptions: '-vulkan -novid -DX11' });
        expect(result).toMatchObject({
            cpu: { model: 'Local CPU', physicalCores: 8, logicalCores: 16 }, ramMB: 32768,
            gpu: { hybrid: true, vendor: 'amd', model: 'Radeon', vramMB: 16384, deviceId: 0x73bf },
            confidence: 'high', renderer: 'dx11', fpsMax: 144, vsync: false, recommendedProfile: 'balanced',
            provenance: {
                renderer: 'launchOptions', gpu: ['windows-cim', 'windows-registry', 'video.txt'],
                ram: 'os.totalmem', vsync: 'video.txt', fpsMax: 'video.txt',
            },
        });
        expect(resolveHardwareProfile({ ...hybrid, videoText: video })).toMatchObject({
            renderer: 'vulkan', provenance: { renderer: 'video.txt' },
        });
        expect(resolveHardwareProfile({ ...hybrid, videoText: video.replace('4098', '1002'), launchOptions: '"-dx11"' }))
            .toMatchObject({ gpu: { vendor: 'amd', vramMB: 16384 }, renderer: 'dx11' });
    });

    it('never assigns the wrong VRAM when hardware is ambiguous, conflicting or replaced', () => {
        expect(resolveHardwareProfile(hybrid)).toMatchObject({
            gpu: { hybrid: true, vramMB: null, vendor: 'unknown' },
            confidence: 'low', recommendedProfile: 'unknown', provenance: { gpu: ['ambiguous'] },
        });
        const mismatch = resolveHardwareProfile({ ...hybrid, videoText: video.replace('4098', '10DE') });
        expect(mismatch.gpu).toMatchObject({ vendor: 'nvidia', model: null, vramMB: null });
        const conflict = resolveHardwareProfile({
            ...hybrid, videoText: video, adapters: [memory, { ...memory, vramMB: 2048 }],
        });
        expect(conflict.gpu.vramMB).toBeNull();
        expect(conflict.confidence).not.toBe('high');
    });

    it('handles software adapters, absent ids, zero cores and missing display services', () => {
        const empty = resolveHardwareProfile({
            platform: 'headless', adapters: [{ source: 'electron', vendorId: 0x1414, deviceId: 1 }],
            physicalCores: 0, logicalCores: 0, ramMB: 0,
        });
        expect(empty).toMatchObject({
            confidence: 'low', renderer: 'unknown', recommendedProfile: 'unknown', fpsMax: null,
            vsync: null, ramMB: null, cpu: { physicalCores: null, logicalCores: null }, display: null,
            gpu: { vendor: 'unknown', vramMB: null },
        });
        expect(resolveHardwareProfile({ platform: 'linux', videoText: video }).gpu).toMatchObject({
            vendor: 'amd', deviceId: 0x73bf, vramMB: null,
        });
    });

    it('uses capacity heuristics only when both CPU and memory are known', () => {
        expect(resolveHardwareProfile({ ...hybrid, platform: 'linux', adapters: [intel] })).toMatchObject({
            renderer: 'vulkan', recommendedProfile: 'gpu-limited', gpu: { vendor: 'intel' },
        });
        expect(resolveHardwareProfile({ ...hybrid, physicalCores: 4, adapters: [memory] }).recommendedProfile)
            .toBe('cpu-bound');
        expect(resolveHardwareProfile({ ...hybrid, physicalCores: undefined, adapters: [memory] }).recommendedProfile)
            .toBe('unknown');
    });

    let temp: string | undefined;
    afterEach(() => {
        if (temp) rmSync(temp, { recursive: true, force: true });
        temp = undefined;
    });

    it('caches the local system probe, but re-reads display settings and launch options', async () => {
        temp = mkdtempSync(join(tmpdir(), 'performance-hardware-'));
        h.path = join(temp, 'video.txt');
        writeFileSync(h.path, video);
        h.gpu.mockResolvedValue({ gpuDevice: [active] });
        h.display.mockReturnValue({ size: { width: 1280, height: 720 }, displayFrequency: 165, scaleFactor: 1.5 });
        const first = await getHardwareProfile(temp);
        expect(first.display).toEqual({ width: 1920, height: 1080, refreshHz: 165 });
        expect(first.vsync).toBe(false);
        expect(first.renderer).toBe('vulkan');
        if (process.platform === 'win32') {
            expect(first.gpu.vramMB).toBe(16384);
            expect(h.native).toHaveBeenCalledWith(expect.objectContaining({ windowsHide: true }));
        }
        h.args = '-dx11';
        writeFileSync(h.path, video.replace('false', '1.000000').replace('144.000000', '0'));
        const second = await getHardwareProfile(temp);
        expect(second).toMatchObject({ fpsMax: 0, vsync: true, renderer: 'dx11' });
        expect(currentHardwareProfile(temp)).toEqual(second);
        expect(h.gpu).toHaveBeenCalledExactlyOnceWith('complete');
        expect(h.display).toHaveBeenCalledOnce();
        expect((await getHardwareProfile(null)).fpsMax).toBeNull();
    });
});
