import { existsSync, statSync } from 'fs';
import { join } from 'path';
import type {
    CompLockComponent, CompLockModuleMeta, GameBuild, PatchGuardFinding, PatchGuardResult, PatchPolicy, StockFingerprint,
} from '../../../src/types/complock';
import { sensitiveResource } from './modCompatibilityPlan';
import { shouldIgnoreFile } from './conflicts';
import { readGameBuild, resourcePath, stockFingerprints } from './gameBuild';
import { parseVpkEntryStats } from './vpk';
import { CompLockBatch, mountOf, withComplockMutation } from './complockBatch';
import { moduleStatePath, readComplockLibrary, readPatchPolicy } from './complockLibrary';
import { CompLockTransaction } from './complockTransaction';
import { getMetadataPath, loadMetadataStrict } from './metadata';
import { hasRunningGameModSnapshot } from './gameSessionMods';
import { isDeadlockRunning } from './launch';
import { isVanillaWindowActive } from './vanillaWindow';

export function compatibleBuild(component: CompLockComponent, build: GameBuild, requireEvidence: boolean) {
    const { validatedBuildId, validatedClientVersion } = component;
    if (validatedBuildId && validatedBuildId !== build.buildId) return false;
    if (validatedClientVersion && validatedClientVersion !== build.clientVersion) return false;
    return !requireEvidence || !!(validatedBuildId || validatedClientVersion);
}

function overridden(path: string) {
    const stats = parseVpkEntryStats(path);
    if (!stats?.length) throw new Error('COMPLOCK_UNREADABLE_VPK');
    return stats.map(entry => resourcePath(entry.path)).filter(p => !shouldIgnoreFile(p));
}

export function recordStockValidation(root: string, build: GameBuild, entries: { path: string; meta: CompLockModuleMeta }[]) {
    const files = entries.map(entry => ({ ...entry, keys: overridden(entry.path) }));
    const stock = stockFingerprints(root, files.flatMap(f => f.keys), sensitiveResource);
    for (const { meta, keys } of files) {
        meta.validatedStockFingerprints = stock ? Object.fromEntries(keys.map(k => [k, stock[k]])) : undefined;
        meta.validatedBuildId = build.buildId ?? undefined;
        meta.validatedClientVersion = build.clientVersion ?? undefined;
    }
}

function differs(old: StockFingerprint | null, current: StockFingerprint | null) {
    return old?.crc32 !== current?.crc32 || old?.size !== current?.size ||
        (!!old?.sha256 && current?.sha256 !== old.sha256);
}

export async function setPatchGuardPolicy(root: string, policy: PatchPolicy) {
    return withComplockMutation(root, async () => {
        const library = await readComplockLibrary(root, undefined, false);
        const batch = new CompLockBatch(library);
        library.state.policy = policy;
        await batch.commit(false, undefined, undefined, true);
        return policy;
    });
}

/** No network. Classification uses the last locally observed stock bytes.
 * Missing history cannot silently certify a new build under strict protection. */
export async function runPatchGuard(root: string): Promise<PatchGuardResult> {
    const build = readGameBuild(root);
    const initial: PatchGuardResult = { build, policy: readPatchPolicy(root), findings: [] };
    if (build.updating) return { ...initial, deferred: 'steam-updating' };
    if (isVanillaWindowActive()) return { ...initial, deferred: 'vanilla-session' };
    if (!existsSync(new CompLockTransaction(root).pending) && !Object.values(loadMetadataStrict()).some(m => m.complock)) {
        return initial;
    }
    if (hasRunningGameModSnapshot() || await isDeadlockRunning()) return { ...initial, deferred: 'game-running' };
    return withComplockMutation(root, async () => {
        const library = await readComplockLibrary(root, undefined, false);
        const { state, metadata, build, components } = library;
        const { policy } = state;
        const findings: PatchGuardFinding[] = [];
        const checks = [];
        for (const { info, mod } of components) {
            if (!mod || info.externallyManaged || !info.wantedEnabled) continue;
            if (info.pauseState === 'paused-patch') {
                findings.push({ componentId: info.componentId, reason: info.pausedReason ?? 'resource-changed',
                    paths: info.pausedPaths ?? [], paused: true });
                continue;
            }
            if (!mod.enabled) continue;
            const changed = (build.buildId !== null && info.validatedBuildId !== build.buildId) ||
                (build.clientVersion !== null && info.validatedClientVersion !== build.clientVersion);
            if (!changed) continue;
            const baseline = info.validatedStockFingerprints;
            checks.push({ mod, info, baseline, paths: baseline ? Object.keys(baseline) : overridden(mod.path) });
        }
        if (!checks.length) return { build, policy, findings };
        const stock = stockFingerprints(root, checks.flatMap(c => c.paths), sensitiveResource);
        const batch = new CompLockBatch(library);
        for (const { mod, info, paths, baseline } of checks) {
            const row = metadata[mod.metaKey];
            const meta = row.complock!;
            const changed = stock && baseline ? paths.filter(p => differs(baseline[p], stock[p])) : [];
            const strict = policy === 'strict' && info.componentId === 'hud';
            const sensitive = changed.some(sensitiveResource);
            const unknown = !baseline || !stock;
            if (changed.length || strict || unknown) {
                const reason = unknown ? 'stock-unreadable' : changed.length ? 'resource-changed' : 'unvalidated-build';
                const pause = !info.locallyModified && policy !== 'warn-only' && (strict || sensitive);
                findings.push({ componentId: info.componentId, reason, paths: changed, paused: pause });
                if (pause) {
                    meta.previousMount = mountOf(mod);
                    meta.pauseState = 'paused-patch';
                    meta.wantedEnabled = true;
                    meta.pausedAtBuild = build.buildId ?? undefined;
                    meta.pausedReason = reason;
                    meta.pausedPaths = changed;
                    await batch.move(mod, false, row);
                }
                // Warnings retain the baseline so a policy change can still act.
                continue;
            }
            meta.validatedBuildId = build.buildId ?? meta.validatedBuildId;
            meta.validatedClientVersion = build.clientVersion ?? meta.validatedClientVersion;
        }
        // A patch pause changes the mount only. Leave the player's performance
        // approval and gameinfo.gi alone, including a potentially wiped file.
        await batch.commit(false, undefined, undefined, true);
        return { build, policy, findings };
    });
}

// Gameinfo status can be requested by several views at once. Re-check the
// small build markers on refresh, without re-hashing an unchanged library.
let last: { key: string; result: PatchGuardResult } | undefined;
const inFlight = new Map<string, Promise<PatchGuardResult>>();
function refreshKey(root: string) {
    const stamp = (path: string) => {
        const stat = statSync(path, { throwIfNoEntry: false });
        return [path, stat?.mtimeMs, stat?.size];
    };
    return JSON.stringify([root, readGameBuild(root), stamp(join(root, 'game/citadel/pak01_dir.vpk')),
        stamp(getMetadataPath()), stamp(moduleStatePath(root)),
        stamp(new CompLockTransaction(root).pending)]);
}

export async function refreshPatchGuard(root: string): Promise<PatchGuardResult> {
    const key = refreshKey(root);
    if (last?.key === key) return last.result;
    const running = inFlight.get(key);
    if (running) return running;
    const promise = runPatchGuard(root).then(result => {
        if (!result.deferred && JSON.stringify(result.build) === JSON.stringify(readGameBuild(root))) {
            last = { key: refreshKey(root), result };
        }
        return result;
    }).finally(() => inFlight.delete(key));
    inFlight.set(key, promise);
    return promise;
}
