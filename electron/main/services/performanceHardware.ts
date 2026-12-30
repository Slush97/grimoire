// Capacity estimates only. No benchmark or hardware identifier leaves this
// process except for the local renderer's explicit profile request.
import { execFile } from 'child_process';
import { cpus, totalmem } from 'os';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import type { PerformanceHardwareProfile } from '../../../src/types/performance';
import { readLaunchOptions } from './launchOptions';
import { getVideoPath } from './performanceVideo';
import { normalizeConvarValue, parseVideoConfig } from './performancePresetGen';

const MB = 1024 * 1024;
type Profile = PerformanceHardwareProfile;
interface Adapter {
    vendorId: number | null;
    deviceId: number | null;
    model?: string | null;
    vramMB?: number | null;
    active?: boolean;
    source: 'windows-cim' | 'windows-registry' | 'linux-drm' | 'electron' | 'video.txt';
}

export interface HardwareEvidence {
    platform: string;
    cpuModel?: string;
    logicalCores?: number;
    physicalCores?: number | null;
    ramMB?: number;
    adapters?: Adapter[];
    display?: Profile['display'];
    videoText?: string;
    launchOptions?: string;
}

const positive = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;

function pciId(value: unknown): number | null {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const raw = String(value).trim();
    const n = /^[a-f0-9]*[a-f][a-f0-9]*$/i.test(raw) ? parseInt(raw, 16) : Number(raw);
    return Number.isInteger(n) && n > 0 && n < 0xffff ? n : null;
}

function gpuVendor(id: number | null, model?: string | null): Profile['gpu']['vendor'] {
    if (id === 0x1002) return 'amd';
    if (id === 0x10de) return 'nvidia';
    if (id === 0x8086) return 'intel';
    if (/amd|radeon/i.test(model ?? '')) return 'amd';
    if (/nvidia|geforce/i.test(model ?? '')) return 'nvidia';
    if (/intel/i.test(model ?? '')) return 'intel';
    return 'unknown';
}

function selectAdapter(adapters: Adapter[], vendorId: number | null, deviceId: number | null) {
    // Electron may run on the integrated GPU while the game runs on the
    // discrete GPU. Merge only matching PCI ids. Ambiguity costs confidence,
    // never permission to assume a tiny texture budget.
    const groups = new Map<string, Adapter[]>();
    for (const adapter of adapters) {
        if (!adapter.vendorId || adapter.vendorId === 0x1414) continue;
        const key = [adapter.vendorId, adapter.deviceId ?? adapter.model].join('/');
        const group = groups.get(key) ?? [];
        group.push(adapter);
        groups.set(key, group);
    }
    const all = [...groups.values()];
    const matching = all.filter(([a]) =>
        (!vendorId || a.vendorId === vendorId) && (!deviceId || a.deviceId === deviceId));
    const selected = matching.length === 1 ? matching[0] : [];
    const exact = !!vendorId && !!deviceId && selected.length > 0;
    const hybrid = all.length > 1;
    const sources = new Set<string>(selected.map((a) => a.source));
    if (vendorId || deviceId) sources.add('video.txt');
    if (hybrid && !selected.length) sources.add('ambiguous');
    const model = selected.find((a) => a.model)?.model ?? null;
    const vendor = vendorId ?? selected[0]?.vendorId ?? null;
    const memory = new Set(selected.map((a) => positive(a.vramMB)).filter((v) => v !== null));
    // A 32-bit Win32_VideoController.AdapterRAM is often truncated on
    // modern cards. Only trust dedicated VRAM reported by a 64-bit source.
    const vramMB = memory.size === 1 ? [...memory][0] : null;
    const gpu: Profile['gpu'] = {
        vendor: gpuVendor(vendor, model), model, vramMB,
        vendorId: vendor, deviceId: deviceId ?? selected[0]?.deviceId ?? null, hybrid,
    };
    const confidence: Profile['confidence'] = exact && vramMB ? 'high' :
        (selected.length && gpu.vendor !== 'unknown' && (!hybrid || exact)) ? 'medium' : 'low';
    return { gpu, confidence, sources: [...sources] };
}

export function resolveHardwareProfile(evidence: HardwareEvidence): Profile {
    const text = evidence.videoText ?? '';
    const settings = new Map(parseVideoConfig(text).map(([key, value]) => [key.toLowerCase(), value]));
    const rawVendor = /^\s*"?VendorID"?\s+"?([\da-fx]+)/im.exec(text)?.[1];
    const vendor = pciId(rawVendor === '1002' || rawVendor === '8086' ? '0x' + rawVendor : rawVendor);
    const device = pciId(/^\s*"?DeviceID"?\s+"?([\da-fx]+)/im.exec(text)?.[1]);
    const { gpu, confidence, sources } = selectAdapter(evidence.adapters ?? [], vendor, device);

    const args = (evidence.launchOptions ?? '').toLowerCase().split(/\s+/).map((word) => word.replace(/^"|"$/g, ''));
    const flag = args.findLast((word) => word === '-vulkan' || word === '-dx11');
    const videoRenderer = settings.get('renderer') ?? settings.get('render_api') ??
        /^\s*"?Renderer"?\s+"?(\w+)/im.exec(text)?.[1];
    const vulkan = normalizeConvarValue(settings.get('vulkan') ?? settings.get('use_vulkan') ?? '');
    const configured = /vulkan/i.test(videoRenderer ?? '') || vulkan === '1' ? 'vulkan' :
        /d(?:3d|x)11/i.test(videoRenderer ?? '') || vulkan === '0' ? 'dx11' : null;
    const renderer = flag === '-vulkan' ? 'vulkan' : flag === '-dx11' ? 'dx11' :
        configured ?? (evidence.platform === 'win32' ? 'dx11' : evidence.platform === 'linux' ? 'vulkan' : 'unknown');
    const fps = Number(settings.get('fps_max') ?? NaN);
    const vsync = normalizeConvarValue(settings.get('mat_vsync') ?? '');
    const physicalCores = positive(evidence.physicalCores);
    const logicalCores = positive(evidence.logicalCores);
    const cpuSources = logicalCores ? ['os.cpus'] : [];
    if (physicalCores) cpuSources.push(evidence.platform === 'win32' ? 'windows-cim' :
        evidence.platform === 'linux' ? 'linux-cpuinfo' : 'sysctl');
    return {
        platform: evidence.platform,
        cpu: { model: evidence.cpuModel || null, physicalCores, logicalCores },
        ramMB: positive(evidence.ramMB), gpu, display: evidence.display ?? null,
        renderer, fpsMax: Number.isFinite(fps) && fps >= 0 ? fps : null,
        vsync: vsync === '1' ? true : vsync === '0' ? false : null,
        provenance: {
            cpu: cpuSources, gpu: sources,
            ram: positive(evidence.ramMB) ? 'os.totalmem' : 'unknown',
            fpsMax: Number.isFinite(fps) && fps >= 0 ? 'video.txt' : 'unknown',
            vsync: vsync === '0' || vsync === '1' ? 'video.txt' : 'unknown',
            renderer: flag ? 'launchOptions' : configured ? 'video.txt' : renderer === 'unknown' ? 'unknown' : 'platform',
            display: evidence.display ? 'electron' : 'unknown',
        },
        confidence,
        recommendedProfile: !gpu.vramMB || !physicalCores ? 'unknown' :
            gpu.vramMB <= 4096 ? 'gpu-limited' :
            physicalCores < 6 && gpu.vramMB >= 8192 ? 'cpu-bound' : 'balanced',
    };
}

function tryRead(path: string): string {
    try { return readFileSync(path, 'utf8').trim(); } catch { return ''; }
}

function linuxEvidence(): Pick<HardwareEvidence, 'physicalCores' | 'adapters'> {
    const cores = new Set<string>();
    for (const record of tryRead('/proc/cpuinfo').split(/\n\n+/)) {
        const socket = /^physical id\s*:\s*(\d+)/m.exec(record)?.[1];
        const core = /^core id\s*:\s*(\d+)/m.exec(record)?.[1];
        if (socket && core) cores.add(socket + '/' + core);
    }
    const adapters: Adapter[] = [];
    try {
        for (const card of readdirSync('/sys/class/drm').filter((name) => /^card\d+$/.test(name))) {
            const read = (file: string) => tryRead(join('/sys/class/drm', card, 'device', file));
            adapters.push({
                source: 'linux-drm', vendorId: pciId(read('vendor')), deviceId: pciId(read('device')),
                model: read('product_name') || null, vramMB: positive(Math.round(Number(read('mem_info_vram_total')) / MB)),
            });
        }
    } catch { /* No DRM device in this sandbox. */ }
    return { physicalCores: positive(cores.size), adapters };
}

const windowsProbe = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$cores = (Get-CimInstance Win32_Processor | Measure-Object -Property NumberOfCores -Sum).Sum
$cards = @(Get-CimInstance Win32_VideoController | ForEach-Object {
    if ($_.PNPDeviceID -match 'VEN_([0-9A-F]{4})&DEV_([0-9A-F]{4})') {
        $ven = $Matches[1]
        $dev = $Matches[2]
        $name = $_.Name
        $driver = (Get-ItemProperty -LiteralPath ("HKLM:\SYSTEM\CurrentControlSet\Enum\" + $_.PNPDeviceID)).Driver
        $size = (Get-ItemProperty -LiteralPath ("HKLM:\SYSTEM\CurrentControlSet\Control\Class\" + $driver)).'HardwareInformation.qwMemorySize'
        if ($size -is [byte[]] -and $size.Length -eq 8) { $size = [BitConverter]::ToUInt64($size, 0) }
        @{ vendorId = "0x$ven"; deviceId = "0x$dev"; model = $name; bytes = [double]$size }
    }
})
@{ cores = $cores; cards = $cards } | ConvertTo-Json -Depth 4 -Compress
`;

function command(exe: string, args: string[]): Promise<string> {
    return new Promise((resolve) => execFile(exe, args, { windowsHide: true, timeout: 4500 },
        (error, stdout) => resolve(error ? '' : stdout)));
}

async function nativeEvidence(): Promise<Pick<HardwareEvidence, 'physicalCores' | 'adapters'>> {
    if (process.platform === 'linux') return linuxEvidence();
    if (process.platform === 'darwin') {
        return { physicalCores: positive(Number(await command('sysctl', ['-n', 'hw.physicalcpu']))) };
    }
    if (process.platform !== 'win32') return {};
    const output = await command('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', windowsProbe]);
    if (!output) return {};
    const raw = JSON.parse(output) as { cores: number; cards: Array<Record<string, unknown>> };
    const adapters = raw.cards.flatMap((card): Adapter[] => {
        const vendorId = pciId(card.vendorId);
        const deviceId = pciId(card.deviceId);
        const result: Adapter[] = [{
            vendorId, deviceId, source: 'windows-cim', model: typeof card.model === 'string' ? card.model : null,
        }];
        const bytes = positive(card.bytes);
        if (bytes) result.push({ vendorId, deviceId, source: 'windows-registry', vramMB: Math.round(bytes / MB) });
        return result;
    });
    return { physicalCores: positive(raw.cores), adapters };
}

async function electronEvidence(): Promise<Pick<HardwareEvidence, 'display' | 'adapters'>> {
    const { app, screen } = await import('electron');
    if (!app?.isReady()) return {};
    let display: Profile['display'] = null;
    try {
        const d = screen.getPrimaryDisplay();
        display = {
            width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor),
            refreshHz: positive(d.displayFrequency),
        };
    } catch { /* No display service. */ }
    const adapters: Adapter[] = [];
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
        const result = await Promise.race([
            app.getGPUInfo('complete'),
            new Promise((resolve) => { timeout = setTimeout(() => resolve({}), 4500); }),
        ]) as { gpuDevice?: Array<Record<string, unknown>> };
        for (const row of result.gpuDevice ?? []) {
            adapters.push({
                source: 'electron', vendorId: pciId(row.vendorId), deviceId: pciId(row.deviceId),
                model: typeof row.deviceString === 'string' ? row.deviceString : null, active: row.active === true,
            });
        }
    } catch { /* Electron may be running with GPU acceleration disabled. */ } finally {
        clearTimeout(timeout);
    }
    return { adapters, display };
}

let sessionEvidence: Promise<HardwareEvidence> | undefined;
const current = new Map<string, Profile>();

async function probeOnce(): Promise<HardwareEvidence> {
    const [native, electron] = await Promise.all([
        nativeEvidence().catch((): HardwareEvidence => ({ platform: process.platform })),
        electronEvidence().catch((): HardwareEvidence => ({ platform: process.platform })),
    ]);
    const evidence: HardwareEvidence = {
        platform: process.platform, physicalCores: native.physicalCores, display: electron.display,
        adapters: [...(native.adapters ?? []), ...(electron.adapters ?? [])],
    };
    try {
        const logical = cpus();
        evidence.cpuModel = logical[0]?.model;
        evidence.logicalCores = logical.length;
        evidence.ramMB = Math.round(totalmem() / MB);
    } catch { /* Keep independent adapter and display evidence. */ }
    return evidence;
}

/** Probe the machine once. Launch options and the selected Steam account's
 *  video file are mutable and are re-read before each IPC plan or commit. */
export async function getHardwareProfile(deadlockPath: string | null): Promise<Profile> {
    const evidence = await (sessionEvidence ??= probeOnce());
    let videoText = '';
    let launchOptions: string | undefined;
    if (deadlockPath) {
        try { videoText = tryRead(getVideoPath(deadlockPath)); } catch { /* Unknown account. */ }
        try { launchOptions = (await readLaunchOptions())?.currentValue ?? undefined; } catch { /* No Steam. */ }
    }
    const profile = resolveHardwareProfile({ ...evidence, videoText, launchOptions });
    if (deadlockPath) current.set(deadlockPath, profile);
    return profile;
}

export function currentHardwareProfile(deadlockPath: string): Profile {
    return current.get(deadlockPath) ?? resolveHardwareProfile({ platform: process.platform });
}
