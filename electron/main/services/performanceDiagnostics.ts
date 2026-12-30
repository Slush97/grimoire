import type {
    PerformanceDiagnostic, PerformanceDiagnosticKey, PerformanceDiagnosticSource,
    PerformanceHardwareProfile, PerformanceOperation,
} from '../../../src/types/performance';
import { getAutoexecPath } from './autoexec';
import { readComplockLibrary } from './complockLibrary';
import type { VerifiedCatalog } from './complockCatalog';
import { gameinfoBackupPathFor, getGameinfoPath } from './deadlock';
import { readLaunchOptions } from './launchOptions';
import { modCompatibilityPlan } from './modCompatibilityPlan';
import { getHardwareProfile } from './performanceHardware';
import { readPerformanceFile } from './performanceHistory';
import { classifyPerformanceOperation, operationId } from './performancePolicy';
import { normalizeConvarValue, parseConfig, parseVideoConfig } from './performancePresetGen';
import { getVideoPath } from './performanceVideo';
import stock from './__fixtures__/stock-gameinfo.gi?raw';

// Stock declares settings for multiple platforms and renderers, including
// an ordinary engine-default FPS limit. Only diagnose active overrides.
function gameinfoValues(content: string) {
    return new Map([...parseConfig(content).entries].map(([key, op]) =>
        [key.toLowerCase(), normalizeConvarValue(op.value)]));
}
const defaults = gameinfoValues(stock);
// Valve changed these after the pinned preset generator snapshot. Keep both
// baselines valid without changing which operations the generator produces.
const newerDefaults = new Map([
    ['convars/cl_tickpacket_desired_queuelength', '1'],
    ['convars/cl_interp_parallel', '1'],
    ['convars/net_gather_child_fields_only', '1'],
]);

function originalGameinfo(path: string) {
    for (const file of [gameinfoBackupPathFor(path), path + '.grimoire-backup']) {
        try {
            const content = readPerformanceFile(file);
            if (!content) continue;
            const values = gameinfoValues(content);
            if (values.size) return values;
        } catch { /* A missing or unreadable snapshot must not prevent a live check. */ }
    }
}

interface DiagnosticInputs {
    hardware?: PerformanceHardwareProfile;
    launchOptions?: string | null;
    catalog?: VerifiedCatalog;
}

type Finding = PerformanceDiagnostic;
type Evidence = Finding['evidence'][number];
const numeric = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;
const commands = (settings: Iterable<readonly [string, string]>) =>
    Array.from(settings, ([key, value]) => ({ path: ['ConVars'], key, value }));

// Only direct assignments are evidence. Ignore commented lines, quoted
// binds, aliases, echo text and earlier assignments in the same file.
function cfgValues(content: string) {
    const result = new Map<string, string>();
    for (const line of content.split(/\r?\n/)) {
        let quoted = false;
        let start = 0;
        for (let i = 0; i <= line.length; i++) {
            if (line[i] === '"' && line[i - 1] !== '\\') quoted = !quoted;
            const comment = !quoted && line.startsWith('//', i);
            if (i < line.length && !comment && (quoted || line[i] !== ';')) continue;
            const pair = /^\s*"?([a-z_][\w.]*)"?\s+"?([^\s"]+)"?\s*$/i.exec(line.slice(start, i));
            if (pair) result.set(pair[1].toLowerCase(), pair[2]);
            if (comment) break;
            start = i + 1;
        }
    }
    return result;
}

function launchValues(options: string) {
    const args = options.match(/"[^"]*"|[^\s"]+/g)?.map(s => s.replace(/^"|"$/g, '')) ?? [];
    const result = new Map<string, string>();
    for (let i = 0; i < args.length; i++) {
        const match = /^(?:\+([a-z_][\w.]*)|-(threads|fps_max))(?:=(.+))?$/i.exec(args[i]);
        const value = match?.[3] ?? args[i + 1];
        if (match && value && !/^[+-][a-z]/i.test(value)) result.set((match[1] ?? match[2]).toLowerCase(), value);
    }
    return result;
}

/** Read local evidence only. No launch string, account id or file path is
 * passed on with a finding. An absent file is a normal, unconfigured source. */
export async function diagnosePerformanceSetup(root: string, inputs: DiagnosticInputs = {}): Promise<Finding[]> {
    const findings: Finding[] = [];
    const add = (key: PerformanceDiagnosticKey, evidence: Evidence[], action?: Finding['action']) => {
        findings.push({ reasonKey: `performance.diagnostics.${key}`, severity: key === 'unreadable' ? 'info' : 'warning',
            evidence, action });
    };
    const read = (source: PerformanceDiagnosticSource, path: () => string) => {
        try { return readPerformanceFile(path()) ?? ''; }
        catch { add('unreadable', [{ source }]); return ''; }
    };
    const hardware = inputs.hardware ?? await getHardwareProfile(root);
    let options = inputs.launchOptions;
    if (options === undefined) {
        try { options = (await readLaunchOptions())?.currentValue ?? null; }
        catch { add('unreadable', [{ source: 'launchOptions' }]); }
    }
    const gameinfoPath = getGameinfoPath(root);
    const gameinfo = parseConfig(read('gameinfo.gi', () => gameinfoPath));
    const original = originalGameinfo(gameinfoPath);
    const video = parseVideoConfig(read('video.txt', () => getVideoPath(root)));
    const cfg = cfgValues(read('autoexec.cfg', () => getAutoexecPath(root)));
    const sources: [PerformanceDiagnosticSource, PerformanceOperation[]][] = [
        ['gameinfo.gi', [...gameinfo.entries.values()]],
        ['video.txt', video.map(([key, value]) => ({ path: ['video.txt'], key, value }))],
        ['autoexec.cfg', commands(cfg)], ['launchOptions', commands(launchValues(options ?? ''))],
    ];
    const caps: Evidence[] = [];
    const readability: Evidence[] = [];
    const timing: Evidence[] = [];
    for (const [source, operations] of sources) {
        for (const op of operations) {
            const key = op.key.toLowerCase();
            const raw = op.value ?? '';
            if (source === 'gameinfo.gi') {
                const id = operationId(op).toLowerCase();
                const normalized = normalizeConvarValue(raw);
                if (defaults.get(id) === normalized || newerDefaults.get(id) === normalized ||
                    (id.startsWith('convars/') && original?.get(id) === normalized)) continue;
            }
            const value = numeric.test(raw) || /^(true|false)$/i.test(raw) ? raw : undefined;
            const evidence = { source, key, value };
            if (key === 'fps_max' && value && Number(value) >= 0) caps.push(evidence);
            if (key === 'r_texture_stream_mip_bias' && Number(value) > 4) readability.push(evidence);
            const rule = classifyPerformanceOperation(op, hardware, {}, true);
            if (rule?.reason === 'textureBudget') add('textureStarvation', [evidence], 'review-setting');
            else if (rule?.reason === 'renderer' || rule?.reason === 'platform' || rule?.reason === 'vulkanBlur') {
                add('rendererMismatch', [evidence], 'review-setting');
            } else if (rule?.reason === 'vendor' ||
                (/^(?:r_)?(?:nvngx|nvidia|nv_low_latency|reflex)_/.test(key) &&
                    ['amd', 'intel'].includes(hardware.gpu.vendor) && !/^(?:0|false)$/i.test(raw))) {
                add('vendorMismatch', [evidence], 'review-setting');
            } else if (rule?.tier === 'engine' || (rule && ['queuedBuffers', 'frameSync', 'physics', 'slowCpu'].includes(rule.reason)) ||
                (source === 'launchOptions' && key === 'threads')) timing.push(evidence);
        }
    }
    if (timing.length) add('riskyEngine', timing, 'review-setting');
    if (new Set(caps.map(c => Number(c.value))).size > 1) add('frameCaps', caps, 'review-frame-cap');
    try {
        const library = await readComplockLibrary(root, inputs.catalog);
        const hasFix = library.mods.some(m => m.enabled && /sinner'?s?[\s_-]*lights?[\s_-]*fix/i.test(
            [m.name, library.metadata[m.metaKey]?.modName, library.metadata[m.metaKey]?.sourceFileName].join(' ')));
        if (readability.length && !hasFix) add('sinnersLights', readability, 'review-companion');
        const candidates = library.components.flatMap(({ info, mod }) => mod?.enabled ? [{
            componentId: info.componentId, path: mod.path, destination: mod.path, name: info.name, replacing: mod.path,
        }] : []);
        const overlaps = await modCompatibilityPlan(root, candidates, library.mods);
        const seen = new Set<string>();
        for (const { componentId, modId, kind, winner } of overlaps) {
            if (winner !== 'existing' || kind === 'identical' || seen.has(componentId)) continue;
            seen.add(componentId);
            findings.push({ componentId, modId, reasonKey: 'performance.diagnostics.shadowedModule',
                severity: 'warning', evidence: [{ source: 'mods' }], action: 'inspect-overlap' });
        }
    } catch { add('unreadable', [{ source: 'mods' }]); }
    return findings;
}
