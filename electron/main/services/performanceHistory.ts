import { randomUUID } from 'crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import type { PerformanceHistoryEntry, PerformancePlanPreview, PerformancePolicyOptions } from '../../../src/types/performance';
import type { PerformancePreset } from './performanceConfigData';
import { getGameinfoPath } from './deadlock';
import { assertSteamIdle } from './gameBuild';
import { isVideoPath } from './performanceVideo';
import { performanceDigest, type PerformancePlanSource } from './performancePlan';

const LIMIT = 20;
const DIGEST = /^[a-f0-9]{64}$/;
let userData: (() => string) | undefined;

/** Installed once by the main-process composition root. Plain Node callers
 *  use an isolated directory inside their temporary fixture. */
export function configurePerformanceHistory(getUserData: () => string): void {
    userData = getUserData;
}

export interface ApprovedPerformancePlan {
    preset: PerformancePreset;
    additionalSources: PerformancePlanSource[];
    policy: PerformancePolicyOptions;
    plan: Pick<PerformancePlanPreview, 'sourceDigest' | 'effectiveConvars' | 'effectiveSectionOps' | 'effectiveVideo'>;
}

export interface PerformanceFileChange {
    path: string;
    before: string | null;
    after: string | null;
}

type Metadata = Pick<PerformanceHistoryEntry, 'action' | 'presetId' | 'version' | 'approvedDigest'>;
interface SavedChange extends Metadata {
    createdAt: string;
    files: PerformanceFileChange[];
}
interface Index {
    entries: PerformanceHistoryEntry[];
    undo: string[];
}
interface Journal {
    id: string;
    files: PerformanceFileChange[];
}

export function readPerformanceFile(path: string): string | null {
    try {
        return readFileSync(path, 'utf8');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
}

function drop(path: string): void {
    if (existsSync(path)) unlinkSync(path);
}

function stage(path: string, data: string, id: string): string {
    const temp = path + '.grimoire-' + id + '.tmp';
    try {
        const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o600;
        writeFileSync(temp, data, { flag: 'wx', flush: true, mode });
        return temp;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') drop(temp);
        throw error;
    }
}

function replace(path: string, data: string | null): void {
    if (data === null) return drop(path);
    const temp = stage(path, data, randomUUID());
    try { renameSync(temp, path); } finally { drop(temp); }
}

/** A transaction has one durable decision point: deleting the journal.
 *  Until then a restart restores every before-image, including file absence.
 *  Sibling temp files keep each rename on the destination's filesystem. */
export class PerformanceHistory {
    readonly dir: string;
    readonly pending: string;
    readonly suspended: string;
    private readonly index: string;
    private readonly deadlockPath: string;

    constructor(deadlockPath: string) {
        this.deadlockPath = deadlockPath;
        if (!userData && process.versions.electron) throw new Error('PERFORMANCE_HISTORY_NOT_CONFIGURED');
        this.dir = userData
            ? join(userData(), 'performance-history', performanceDigest(resolve(deadlockPath)))
            : join(deadlockPath, '.grimoire-performance-history');
        this.index = join(this.dir, 'index.json');
        this.pending = join(this.dir, 'journal.json');
        this.suspended = join(this.dir, 'launch.json');
    }

    private blob(digest: string): string {
        if (!DIGEST.test(digest)) throw new Error('PERFORMANCE_INVALID_DIGEST');
        return join(this.dir, digest + '.json');
    }

    private readBlob<T>(digest: string): T {
        const value = JSON.parse(readFileSync(this.blob(digest), 'utf8')) as T;
        if (performanceDigest(value) !== digest) throw new Error('PERFORMANCE_DAMAGED_SNAPSHOT');
        return value;
    }

    private storeBlob(value: unknown): string {
        const digest = performanceDigest(value);
        const path = this.blob(digest);
        if (existsSync(path)) this.readBlob(digest);
        else replace(path, JSON.stringify(value));
        return digest;
    }

    approved(digest: string): ApprovedPerformancePlan {
        return this.readBlob<ApprovedPerformancePlan>(digest);
    }

    saveApproval(approval: ApprovedPerformancePlan): string {
        mkdirSync(this.dir, { recursive: true });
        return this.storeBlob(approval);
    }

    // A pre-history installation has only a version marker. Preserve its
    // one matching source before an update check replaces the fetch cache.
    // No game files or approval records change until the next user write.
    saveLegacySource(preset: PerformancePreset): void {
        mkdirSync(this.dir, { recursive: true });
        replace(join(this.dir, 'legacy.json'), JSON.stringify({ preset, digest: performanceDigest(preset) }));
    }

    legacySource(id: string, version: string): PerformancePreset | null {
        const text = readPerformanceFile(join(this.dir, 'legacy.json'));
        if (!text) return null;
        const { preset, digest } = JSON.parse(text);
        if (preset.id !== id || preset.version !== version) return null;
        if (performanceDigest(preset) !== digest) throw new Error('PERFORMANCE_DAMAGED_SNAPSHOT');
        return preset;
    }

    private readIndex(): Index {
        const text = readPerformanceFile(this.index);
        return text === null ? { entries: [], undo: [] } : JSON.parse(text);
    }

    list(): PerformanceHistoryEntry[] {
        return this.readIndex().entries;
    }

    summaries(): PerformanceHistoryEntry[] {
        const { entries, undo } = this.readIndex();
        return entries.map((entry, i) => ({
            ...entry,
            ...(i === 0 && { canUndo: !!undo.length }),
        }));
    }

    restoreTarget(id: string): SavedChange | null {
        const entry = this.list().find(e => e.id === id && e.approvedDigest);
        return entry ? this.readBlob<SavedChange>(entry.id) : null;
    }

    undoTarget(): SavedChange | null {
        const id = this.readIndex().undo[0];
        return id ? this.readBlob<SavedChange>(id) : null;
    }

    workingTarget(): SavedChange | null {
        const entries = this.list();
        const working = entries.find((entry) => entry.working) ??
            entries.slice(1).find((entry) => entry.approvedDigest);
        return working ? this.readBlob<SavedChange>(working.id) : null;
    }

    markWorking(digest: string): void {
        const index = this.readIndex();
        if (index.entries[0]?.approvedDigest !== digest || index.entries[0].working) return;
        for (const [position, entry] of index.entries.entries()) entry.working = position === 0;
        replace(this.index, JSON.stringify(index));
    }

    validate(files: PerformanceFileChange[]): void {
        const gameinfo = getGameinfoPath(this.deadlockPath);
        const targets = new Set([gameinfo, join(dirname(gameinfo), 'grimoire-performance.json'), this.index, this.suspended]);
        const seen = new Set<string>();
        for (const file of files) {
            if ((!targets.has(file.path) && !isVideoPath(this.deadlockPath, file.path)) || seen.has(file.path) ||
                ![file.before, file.after].every((s) => s === null || typeof s === 'string')) {
                throw new Error('PERFORMANCE_INVALID_TARGET');
            }
            seen.add(file.path);
        }
    }

    recover(): void {
        const raw = readPerformanceFile(this.pending);
        if (raw === null) return;
        assertSteamIdle(this.deadlockPath);
        const { id, files } = JSON.parse(raw) as Journal;
        if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('PERFORMANCE_INVALID_JOURNAL');
        this.validate(files);
        let failure: unknown;
        for (const file of [...files].reverse()) {
            try {
                assertSteamIdle(this.deadlockPath);
                const live = readPerformanceFile(file.path);
                if (live !== file.before && live !== file.after) throw new Error('PERFORMANCE_RECOVERY_CONFLICT');
                if (live !== file.before) replace(file.path, file.before);
                drop(file.path + '.grimoire-' + id + '.tmp');
            } catch (error) {
                // Still recover independent files. Leave the journal for a
                // retry without overwriting a concurrent edit.
                failure ??= error;
            }
        }
        if (failure) throw failure;
        drop(this.pending);
    }

    transaction(changes: PerformanceFileChange[]): void {
        assertSteamIdle(this.deadlockPath);
        this.recover();
        this.validate(changes);
        const files = changes.filter((file) => file.before !== file.after);
        if (!files.length) return;
        mkdirSync(this.dir, { recursive: true });
        const id = randomUUID();
        const ensureCurrent = (file: PerformanceFileChange) => {
            if (readPerformanceFile(file.path) !== file.before) throw new Error('PERFORMANCE_PLAN_STALE');
        };
        changes.forEach(ensureCurrent);
        const journal: Journal = { id, files };
        replace(this.pending, JSON.stringify(journal));
        try {
            for (const file of files) {
                if (file.after !== null) stage(file.path, file.after, id);
            }
            for (const file of files) {
                assertSteamIdle(this.deadlockPath);
                ensureCurrent(file);
                if (file.after === null) drop(file.path);
                else renameSync(file.path + '.grimoire-' + id + '.tmp', file.path);
            }
            drop(this.pending);
        } catch (error) {
            this.recover();
            throw error;
        }
    }

    record(files: PerformanceFileChange[], metadata: Metadata, approval?: ApprovedPerformancePlan) {
        const record = this.prepareRecord(files, metadata, approval);
        if (!record) return;
        this.transaction(record.files);
        record.finish();
        return record.id;
    }

    /** A coupled module publishes this same index and these same files in
     * its VPK journal. Immutable blobs are harmless until the index commits. */
    prepareRecord(files: PerformanceFileChange[], metadata: Metadata, approval?: ApprovedPerformancePlan) {
        assertSteamIdle(this.deadlockPath);
        this.recover();
        this.validate(files);
        if (existsSync(this.suspended)) throw new Error('PERFORMANCE_SUSPENDED');
        if (files.every((f) => f.before === f.after)) return;
        mkdirSync(this.dir, { recursive: true });
        const before = readPerformanceFile(this.index);
        const index = this.readIndex();
        if (approval && this.saveApproval(approval) !== metadata.approvedDigest) throw new Error('PERFORMANCE_INVALID_DIGEST');
        const createdAt = new Date().toISOString();
        const change: SavedChange = { ...metadata, createdAt, files };
        const id = this.storeBlob(change);
        const entry: PerformanceHistoryEntry = { ...metadata, id, createdAt, working: false };
        if (approval) entry.revision = approval.preset.upstream.commit;
        index.entries.unshift(entry);
        // Keep the last launch-confirmed setup even after many edits.
        const retired = index.entries.length > LIMIT
            ? index.entries.splice(index.entries.at(-1)?.working ? -2 : -1, 1) : [];
        if (metadata.action === 'undo') index.undo.shift();
        else index.undo.unshift(id);
        index.undo = index.undo.filter((key) => index.entries.some((e) => e.id === key));
        return {
            id,
            files: [...files, { path: this.index, before, after: JSON.stringify(index) }],
            finish: () => this.prune(index, retired),
        };
    }

    private prune(index: Index, retired: PerformanceHistoryEntry[]) {
        // Cleanup is outside the transaction. A retained before-image can
        // still reference the previous approval, so keep those digests too.
        for (const old of retired) {
            try {
                const retained = new Set(index.entries.map((e) => e.approvedDigest));
                const beforeDigests = (entryId: string): string[] => {
                    const stored = this.readBlob<SavedChange>(entryId);
                    return stored.files.filter((f) => f.path.endsWith('grimoire-performance.json') && f.before)
                        .map((f) => JSON.parse(f.before!).approvedDigest).filter(Boolean);
                };
                for (const e of index.entries) for (const d of beforeDigests(e.id)) retained.add(d);
                for (const d of [old.approvedDigest, ...beforeDigests(old.id)]) {
                    if (d && !retained.has(d)) drop(this.blob(d));
                }
                if (!index.entries.some((e) => e.id === old.id)) drop(this.blob(old.id));
            } catch { /* A cleanup failure cannot invalidate a committed setup. */ }
        }
    }
}
