import { existsSync, readFileSync, readdirSync } from 'fs';
import { basename, dirname, join } from 'path';
import type { CompLockModuleMeta } from '../../../src/types/complock';
import type { PerformancePlanRequest } from '../../../src/types/performance';
import { getCitadelPath, getGameinfoPath, isReservedPriorityVpkPath, metaKeyFor, peekModFolders } from './deadlock';
import { gameSearchPaths } from './gameinfoSearchPaths';
import { readGameBuild } from './gameBuild';
import { getMetadataPath, hashFileSha256, type ModMetadata } from './metadata';
import { generateModId, makeDisabledFileName, parseVpkPriority, runExclusiveModMutation, type Mod } from './mods';
import { getActiveDeadlockPath } from './settings';
import { assertVpkSafety } from './modSafety';
import { findChunkSiblingNames } from './vpk';
import { prepareModulePerformance } from './performanceConfig';
import { PerformanceHistory } from './performanceHistory';
import { performanceDigest } from './performancePlan';
import { assertComplockIdle, CompLockTransaction, complockDirectory } from './complockTransaction';
import { moduleStatePath, type CompLockLibrary, type HudBackup } from './complockLibrary';
import { officialPath } from './complockOwnership';
import { byteDigest } from './complockCatalog';

export function withComplockMutation<T>(root: string, operation: () => Promise<T>) {
    return runExclusiveModMutation(async () => {
        if (getActiveDeadlockPath() !== root) throw new Error('COMPLOCK_STALE');
        await assertComplockIdle(root);
        return operation();
    });
}

export function mountOf(mod: Mod) {
    return { root: basename(dirname(mod.path)), fileName: mod.fileName, priority: mod.priority };
}

export function lowPriorityComponent(componentId: string) {
    return !['hud', 'hpbars', 'hitsounds'].includes(componentId);
}

interface Transfer {
    source: string | null;
    expected: string | null;
    digest?: string;
}

/** An in-memory projection. It can be discarded after preflight without
 * touching a game file, a mod slot or either metadata sidecar. */
export class CompLockBatch {
    readonly library: CompLockLibrary;
    private readonly files = new Map<string, Transfer>();
    private readonly occupied: Set<string>;
    private readonly mounts: string[];
    private readonly originalMetadata: string;
    private readonly originalState: string;
    private readonly originalConfig: string;
    private adopt = false;

    private readonly choices?: PerformancePlanRequest;

    constructor(library: CompLockLibrary, choices?: PerformancePlanRequest) {
        this.choices = choices;
        this.library = library;
        this.originalMetadata = JSON.stringify(library.metadata);
        this.originalState = JSON.stringify(library.state);
        this.originalConfig = readFileSync(getGameinfoPath(library.root), 'utf8');
        this.mounts = gameSearchPaths(this.originalConfig) ?? [];
        this.occupied = new Set(library.mods.map(mod => mod.path.toLowerCase()));
    }

    /** Leave normal users' first free slots available for skins and effects.
     * Follow mounted overflow folders, even for a nonstandard mount order. */
    allocate(componentId: string, previous?: CompLockModuleMeta['previousMount']) {
        const { root } = this.library;
        const folders = peekModFolders(root);
        const available = (path: string) => !this.occupied.has(path.toLowerCase()) &&
            !isReservedPriorityVpkPath(path) && (!existsSync(path) || this.files.get(path)?.source === null);
        if (previous) {
            if (!/^(?:addons[1-9]?|grimoire)$/.test(previous.root) || !/^[^/\\:]+_dir\.vpk$/i.test(previous.fileName)) {
                throw new Error('COMPLOCK_INVALID_MOUNT');
            }
            const path = join(getCitadelPath(root), previous.root, previous.fileName);
            if (!available(path) || !this.mounts.includes('citadel/' + previous.root)) throw new Error('COMPLOCK_SLOT_OCCUPIED');
            return path;
        }
        const low = lowPriorityComponent(componentId);
        const mounted = this.mounts.filter(m => /^citadel\/addons[1-9]?$/.test(m));
        const roots = mounted.length ? mounted.map(m => join(root, 'game', m)) : [folders.addonsPath];
        if (low) roots.reverse();
        for (const folder of roots) {
            const names = existsSync(folder) ? readdirSync(folder) : [];
            for (let index = 1; index <= 99; index++) {
                const slot = String(low ? 100 - index : index).padStart(2, '0');
                const file = 'pak' + slot + '_dir.vpk';
                const path = join(folder, file);
                if (available(path) && !names.some(name => name.toLowerCase().startsWith('pak' + slot + '_')) &&
                    !existsSync(join(folders.disabledPath, file))) return path;
            }
        }
        throw new Error('COMPLOCK_NO_SLOT');
    }

    private transfer(path: string, source: string | null, expected: string | null, digest?: string) {
        const previous = this.files.get(path);
        if (previous?.source) throw new Error('COMPLOCK_DUPLICATE_TARGET');
        this.files.set(path, { source, expected: previous ? previous.expected : expected, digest });
    }

    putMod(destination: string, source: string, digest: string, metadata: ModMetadata, old?: Mod, oldHash?: string) {
        if (old && old.path !== destination) {
            this.transfer(old.path, null, oldHash!);
            this.occupied.delete(old.path.toLowerCase());
            delete this.library.metadata[old.metaKey];
        }
        this.transfer(destination, source, old?.path === destination ? oldHash! : null, digest);
        this.occupied.add(destination.toLowerCase());
        this.library.metadata[metaKeyFor(destination)] = metadata;
    }

    remove(mod: Mod, hash: string) {
        if (isReservedPriorityVpkPath(mod.path) || findChunkSiblingNames(mod.fileName, readdirSync(dirname(mod.path))).length) {
            throw new Error('COMPLOCK_UNEXPECTED_CHUNKS');
        }
        this.transfer(mod.path, null, hash);
        this.occupied.delete(mod.path.toLowerCase());
        delete this.library.metadata[mod.metaKey];
    }

    async move(mod: Mod, enabled: boolean, meta: ModMetadata, previous?: CompLockModuleMeta['previousMount']) {
        if (isReservedPriorityVpkPath(mod.path)) throw new Error('COMPLOCK_LOCKER_CONFLICT');
        if (mod.enabled === enabled) {
            this.library.metadata[mod.metaKey] = meta;
            return mod;
        }
        const { root } = this.library;
        const disabled = peekModFolders(root).disabledPath;
        const taken = new Set([...this.occupied].map(path => basename(path)));
        const dest = enabled ? this.allocate(meta.complock?.componentId ?? 'hud', previous) :
            join(disabled, makeDisabledFileName(mod.fileName, taken, meta.modName ?? mod.name));
        const hash = await hashFileSha256(mod.path);
        if (enabled && meta.complock && hash !== meta.complock.installedByteSha256) throw new Error('COMPLOCK_LOCALLY_MODIFIED');
        this.putMod(dest, mod.path, hash, { ...meta, lastPriority: enabled ? undefined : mod.priority }, mod, hash);
        for (const chunk of findChunkSiblingNames(mod.fileName, readdirSync(dirname(mod.path)))) {
            const source = join(dirname(mod.path), chunk);
            const target = dest.replace(/_dir\.vpk$/i, chunk.slice(mod.fileName.length - 8));
            const chunkHash = await hashFileSha256(source);
            this.transfer(source, null, chunkHash);
            this.transfer(target, source, null, chunkHash);
        }
        const key = metaKeyFor(dest);
        return { ...mod, enabled, id: generateModId(key), path: dest, fileName: basename(dest), metaKey: key,
            priority: previous?.priority ?? parseVpkPriority(basename(dest)) ?? mod.priority };
    }

    async displaceHud(mods: Mod[]) {
        const { state, metadata } = this.library;
        const snapshot: HudBackup[] = [...(state.hud ?? [])];
        for (const mod of mods) {
            if (isReservedPriorityVpkPath(mod.path) || metadata[mod.metaKey]?.complock) throw new Error('COMPLOCK_HUD_OWNED');
            const digest = await hashFileSha256(mod.path);
            const disabled = await this.move(mod, false, metadata[mod.metaKey] ?? { modName: mod.name });
            snapshot.push({ digest, disabledFile: disabled.fileName, ...mountOf(mod) });
        }
        if (snapshot.length) state.hud = snapshot;
    }

    async restoreHud() {
        const { state, mods, metadata } = this.library;
        const disabled = new Set(mods.filter(m => !m.enabled));
        for (const saved of state.hud ?? []) {
            let found = [...disabled].find(mod => mod.fileName === saved.disabledFile);
            if (found && await hashFileSha256(found.path) !== saved.digest) throw new Error('COMPLOCK_HUD_MODIFIED');
            if (!found) {
                for (const mod of disabled) {
                    if (await hashFileSha256(mod.path) !== saved.digest) continue;
                    if (found) throw new Error('COMPLOCK_AMBIGUOUS_HUD');
                    found = mod;
                }
            }
            if (!found) throw new Error('COMPLOCK_HUD_MISSING');
            disabled.delete(found);
            const meta = metadata[found.metaKey] ?? {};
            await assertVpkSafety(found.path, { name: meta.modName ?? found.name });
            await this.move(found, true, meta, saved);
        }
        delete state.hud;
    }

    adoptOfficial() { this.adopt = true; }

    performance() {
        const { metadata, state, root } = this.library;
        const active = new Set([
            ...state.config.filter(c => c.wantedEnabled).map(c => c.componentId),
            ...Object.values(metadata).flatMap(m => m.complock?.wantedEnabled ? [m.complock.componentId] : []),
        ]);
        const ordered = Object.keys(state.sources).filter(key => active.has(key))
            .sort((a, b) => Number(b === 'gameinfo') - Number(a === 'gameinfo') || a.localeCompare(b, 'en'));
        return prepareModulePerformance(root, ordered.map(key => state.sources[key]), this.choices);
    }

    async commit(keepPrevious: boolean, planId?: string, beforeWrite?: (index: number) => void, preserveConfig = false) {
        const { root, metadata, state, official, build } = this.library;
        const transaction = new CompLockTransaction(root);
        await assertComplockIdle(root);
        if (getActiveDeadlockPath() !== root || performanceDigest(build) !== performanceDigest(readGameBuild(root)) ||
            this.originalConfig !== readFileSync(getGameinfoPath(root), 'utf8')) throw new Error('COMPLOCK_STALE');
        const performance = preserveConfig ? undefined : this.performance();
        if (performance?.preview.planId !== planId) throw new Error('COMPLOCK_STALE');
        try {
            for (const [path, transfer] of this.files) {
                await transaction.put(path, transfer.source, transfer.expected, transfer.digest);
            }
            if (JSON.stringify(metadata) !== this.originalMetadata) {
                await transaction.text({ path: getMetadataPath(), before: this.library.metadataText, after: JSON.stringify(metadata, null, 2) });
            }
            if (JSON.stringify(state) !== this.originalState) {
                await transaction.text({ path: moduleStatePath(root), before: this.library.stateText, after: JSON.stringify(state) });
            }
            if (this.adopt && official?.valid) {
                await transaction.put(join(complockDirectory(root), 'adopted.json'), official.bytes, null);
                await transaction.put(officialPath(root), null, byteDigest(official.bytes));
            }
            if (performance?.backup) await transaction.text(performance.backup);
            const record = performance?.record();
            for (const file of record?.files ?? []) await transaction.text(file);
            if (getActiveDeadlockPath() !== root || performanceDigest(build) !== performanceDigest(readGameBuild(root))) {
                throw new Error('COMPLOCK_STALE');
            }
            const historyId = keepPrevious ? record?.id ?? new PerformanceHistory(root).list()[0]?.id ?? null : undefined;
            await transaction.commit(keepPrevious, beforeWrite, historyId);
            record?.finish();
        } finally { transaction.prune(); }
    }
}
