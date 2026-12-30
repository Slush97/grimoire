import { randomUUID } from 'crypto';
import {
    copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync,
    rmSync, statSync, writeFileSync,
} from 'fs';
import { basename, dirname, join, relative, resolve, sep } from 'path';
import { z } from 'zod';
import { assertSteamIdle } from './gameBuild';
import { atomicJson, byteDigest } from './complockCatalog';
import { officialPath, readOfficialInstall } from './complockOwnership';
import { getCitadelPath, isReservedPriorityVpkArtifact, isPriorityFolderPath } from './deadlock';
import { getMetadataPath, hashFileSha256, invalidateMetadataCache } from './metadata';
import { PerformanceHistory, type PerformanceFileChange } from './performanceHistory';
import { assertPerformanceRestoreAllowed } from './performanceConfig';
import { isVideoPath } from './performanceVideo';
import { invalidateVpkParseCache } from './vpk';
import { forgetSafetySnapshot } from './modSafety';
import { hasRunningGameModSnapshot } from './gameSessionMods';
import { isDeadlockRunning } from './launch';
import { isVanillaWindowActive } from './vanillaWindow';

const LIMIT = 512 * 1024 ** 2;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const journal = z.object({
    historyId: digest.nullable().optional(),
    id: z.string().uuid(), changes: z.array(z.object({ path: z.string(), before: digest.nullable(), after: digest.nullable() })).max(512),
});
type Journal = z.infer<typeof journal>;
type Change = Journal['changes'][number];

export function complockDirectory(root: string) {
    return join(new PerformanceHistory(root).dir, 'complock');
}

export async function assertComplockIdle(root: string) {
    assertSteamIdle(root);
    if (isVanillaWindowActive()) throw new Error('COMPLOCK_VANILLA_SESSION');
    if (hasRunningGameModSnapshot() || await isDeadlockRunning()) throw new Error('COMPLOCK_GAME_RUNNING');
}

/** Every change is either a replacement or a deletion of a validated file.
 * Journal paths are checked again when read after a crash. Never follow a
 * junction out of the managed VPK roots, even for explicitly adopted files. */
function validate(root: string, path: string) {
    if (resolve(path) !== path) throw new Error('COMPLOCK_INVALID_PATH');
    const history = new PerformanceHistory(root);
    const allowed = [getMetadataPath(), join(history.dir, 'index.json'), join(complockDirectory(root), 'state.json'),
        join(complockDirectory(root), 'adopted.json')];
    if (allowed.includes(path) || isVideoPath(root, path) ||
        (dirname(path) === complockDirectory(root) && /^adopted-[a-f0-9]{64}\.json$/.test(basename(path)))) return;
    const citadel = getCitadelPath(root);
    const rel = relative(citadel, path).split(sep).join('/');
    if (!['gameinfo.gi', 'gameinfo.gi.grimoire-bak', 'grimoire-performance.json', 'addons/complock.json'].includes(rel) &&
        (!/^(?:addons[1-9]?|addons\/\.disabled|grimoire)\/[^/\\:\0]+_(?:dir|\d{3})\.vpk$/i.test(rel) ||
            (isPriorityFolderPath(path) && isReservedPriorityVpkArtifact(basename(path))))) {
        throw new Error('COMPLOCK_INVALID_PATH');
    }
    for (let cursor = path; cursor !== citadel; cursor = dirname(cursor)) {
        if (cursor === dirname(cursor) || (existsSync(cursor) && lstatSync(cursor).isSymbolicLink())) {
            throw new Error('COMPLOCK_INVALID_PATH');
        }
    }
}

async function live(path: string) {
    if (!existsSync(path)) return null;
    if (!lstatSync(path).isFile()) throw new Error('COMPLOCK_INVALID_PATH');
    return hashFileSha256(path);
}

function invalidate(path: string) {
    if (path === getMetadataPath()) invalidateMetadataCache();
    if (path.toLowerCase().endsWith('.vpk')) {
        invalidateVpkParseCache(path);
        forgetSafetySnapshot(path);
    }
}

/** The pending journal is the sole commit marker. Before-images live in a
 * content-addressed store, independent of the short-lived mod backup cache.
 * A successful apply retains one complete transaction, with no age cutoff. */
export class CompLockTransaction {
    private readonly root: string;
    private readonly objects: string;
    readonly pending: string;
    readonly rollback: string;
    private readonly changes = new Map<string, Change>();

    constructor(root: string) {
        this.root = root;
        const dir = complockDirectory(root);
        this.objects = join(dir, 'objects');
        this.pending = join(dir, 'pending.json');
        this.rollback = join(dir, 'last-good.json');
    }

    private object(hash: string) { return join(this.objects, digest.parse(hash)); }

    private async store(data: string | Buffer) {
        const hash = typeof data === 'string' ? await hashFileSha256(data) : byteDigest(data);
        mkdirSync(this.objects, { recursive: true });
        const path = this.object(hash);
        if (await live(path) !== hash) {
            const temp = path + '.' + randomUUID();
            try {
                if (typeof data === 'string') copyFileSync(data, temp);
                else writeFileSync(temp, data, { mode: 0o600, flush: true });
                if (await hashFileSha256(temp) !== hash) throw new Error('COMPLOCK_CONTENT_CHANGED');
                renameSync(temp, path);
            } finally { rmSync(temp, { force: true }); }
        }
        return hash;
    }

    async put(path: string, data: string | Buffer | null, expected?: string | null, expectedAfter?: string) {
        validate(this.root, path);
        const existing = this.changes.get(path);
        const before = existing ? existing.before : existsSync(path) ? await this.store(path) : null;
        if (expected !== undefined && before !== expected) throw new Error('COMPLOCK_STALE');
        const after = data === null ? null : await this.store(data);
        if (expectedAfter !== undefined && after !== expectedAfter) throw new Error('COMPLOCK_STALE');
        this.changes.set(path, { path, before, after });
    }

    async text(file: PerformanceFileChange) {
        await this.put(file.path, file.after === null ? null : Buffer.from(file.after),
            file.before === null ? null : byteDigest(Buffer.from(file.before)));
    }

    /** Archive raw bytes even for an unparseable descriptor. Stage the backup
     * before releasing ownership and never overwrite an earlier adoption. */
    async archiveOfficial(token: string) {
        const path = officialPath(this.root);
        validate(this.root, path);
        const ledger = readOfficialInstall(this.root);
        if (!ledger || ledger.token !== token) throw new Error('COMPLOCK_STALE');
        const hash = 'bytes' in ledger ? byteDigest(ledger.bytes) : await live(path);
        if (!hash) throw new Error('COMPLOCK_STALE');
        const dir = complockDirectory(this.root);
        const first = join(dir, 'adopted.json');
        const backup = existsSync(first) ? join(dir, 'adopted-' + hash + '.json') : first;
        const previous = await live(backup);
        if (previous && previous !== hash) throw new Error('COMPLOCK_DAMAGED_CACHE');
        await this.put(backup, path, previous, hash);
        await this.put(path, null, hash);
    }

    private read(path: string): Journal {
        if (statSync(path).size > 1024 ** 2) throw new Error('COMPLOCK_INVALID_JOURNAL');
        const result = journal.parse(JSON.parse(readFileSync(path, 'utf8')));
        for (const change of result.changes) validate(this.root, change.path);
        return result;
    }

    private async publish(entry: Journal, undo: boolean, beforeWrite?: (index: number) => void) {
        const staged: { change: Change; temp: string; original: string | null; target: string | null }[] = [];
        try {
            for (const change of entry.changes) {
                const { path, before, after } = change;
                validate(this.root, path);
                const original = undo ? after : before;
                const target = undo ? before : after;
                const temp = path + '.grimoire-' + entry.id + '.tmp';
                const current = await live(path);
                if (undo) {
                    rmSync(temp, { force: true });
                    if (current === target) continue;
                }
                if (current !== original) throw new Error('COMPLOCK_RECOVERY_CONFLICT');
                if (target) {
                    const source = this.object(target);
                    if (await live(source) !== target) throw new Error('COMPLOCK_DAMAGED_CACHE');
                    mkdirSync(dirname(path), { recursive: true });
                    copyFileSync(source, temp);
                }
                staged.push({ change, temp, original, target });
            }
            // Recheck after every slow operation. Only the local publish loop
            // runs synchronously so another IPC write cannot interleave.
            for (const { change, original, target, temp } of staged) {
                if (await live(change.path) !== original) throw new Error('COMPLOCK_STALE');
                if (target && await live(temp) !== target) throw new Error('COMPLOCK_DAMAGED_CACHE');
            }
            await assertComplockIdle(this.root);
            for (const [index, { change, temp, target }] of staged.entries()) {
                beforeWrite?.(index);
                assertSteamIdle(this.root);
                if (target) renameSync(temp, change.path);
                else rmSync(change.path);
                invalidate(change.path);
            }
        } finally {
            for (const { temp } of staged) rmSync(temp, { force: true });
        }
    }

    async recover() {
        if (!existsSync(this.pending)) return;
        await assertComplockIdle(this.root);
        await this.publish(this.read(this.pending), true);
        rmSync(this.pending);
        this.prune();
    }

    rollbackInfo() {
        if (!existsSync(this.rollback)) return { canRollback: false };
        try {
            const { id, historyId } = this.read(this.rollback);
            return { canRollback: true, rollbackId: id, rollbackHistoryId: historyId };
        } catch {
            // A damaged optional snapshot must not hide the installed library.
            return { canRollback: false };
        }
    }

    async restore(review: (path: string, target: string) => Promise<void>, expectedId?: string) {
        await this.recover();
        if (!existsSync(this.rollback)) throw new Error('COMPLOCK_ROLLBACK_STALE');
        const entry = this.read(this.rollback);
        if (expectedId && entry.id !== expectedId) throw new Error('COMPLOCK_ROLLBACK_STALE');
        const config: Pick<PerformanceFileChange, 'path' | 'after'>[] = [];
        for (const { path, before, after } of entry.changes) {
            if (await live(path) !== after) throw new Error('COMPLOCK_ROLLBACK_STALE');
            if (before && /_dir\.vpk$/i.test(path) && basename(dirname(path)) !== '.disabled') {
                await review(this.object(before), path);
            }
            await this.put(path, before ? this.object(before) : null, after, before ?? undefined);
            if (['gameinfo.gi', 'grimoire-performance.json', 'video.txt'].includes(basename(path))) {
                config.push({ path, after: before ? readFileSync(this.object(before), 'utf8') : null });
            }
        }
        if (config.length) assertPerformanceRestoreAllowed(this.root, config);
        await this.commit(false);
        rmSync(this.rollback);
        this.prune();
    }

    async commit(keepPrevious: boolean, beforeWrite?: (index: number) => void, historyId?: string | null) {
        if (existsSync(this.pending)) throw new Error('COMPLOCK_RECOVERY_REQUIRED');
        const changes = [...this.changes.values()].filter(c => c.before !== c.after);
        if (!changes.length) return;
        const entry = journal.parse({ id: randomUUID(), changes, historyId });
        const size = new Set(changes.map(c => c.before).filter((v): v is string => v !== null));
        if ([...size].reduce((total, hash) => total + statSync(this.object(hash)).size, 0) > LIMIT) {
            throw new Error('COMPLOCK_ROLLBACK_TOO_LARGE');
        }
        await assertComplockIdle(this.root);
        atomicJson(this.pending, entry);
        try {
            await this.publish(entry, false, beforeWrite);
            if (keepPrevious) renameSync(this.pending, this.rollback);
            else rmSync(this.pending);
        } catch (error) {
            await this.recover();
            throw error;
        } finally { this.prune(); }
    }

    prune() {
        try {
            if (!existsSync(this.objects) || existsSync(this.pending)) return;
            const keep = new Set(existsSync(this.rollback) ? this.read(this.rollback).changes.map(c => c.before) : []);
            for (const name of readdirSync(this.objects)) {
                if (!keep.has(name) && digest.safeParse(name).success) rmSync(this.object(name), { force: true });
            }
        } catch (error) { console.warn('[complock] Cache cleanup deferred', error); }
    }
}
