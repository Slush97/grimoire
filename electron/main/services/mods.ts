import { promises as fs, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import { join, dirname, basename, resolve } from 'path';
import { createHash, randomBytes } from 'crypto';
import { getAddonsPath, getDisabledPath, getAddonFolderPaths, peekModFolders, isValidDeadlockPath, getGrimoirePath, createNextOverflowFolder, overflowAddonsPath, MAX_ADDON_FOLDERS, metaKeyFor, isPriorityFolderPath, isReservedPriorityVpkPath, PRIORITY_FIRST_SLOT } from './deadlock';
import { fixGameinfo, getGameinfoStatus } from './system';
import { assertSteamIdle } from './gameBuild';
import { assertUserOwnedVpk } from './complockOwnership';
import { deleteComplockModUnlocked, setComplockEnabledUnlocked } from './complockInstall';
import { CompLockTransaction } from './complockTransaction';
import { getMetadataPath, getModMetadata, setModMetadata, removeModMetadata, migrateModMetadata, applyModMetadataBatch, pruneOrphanMetadata, type ModMetadata } from './metadata';
import { compareFileContents } from './fileMatch';
import { resolveVpkIdentity, readEmbeddedAddonInfo, carryForwardOriginalIdentity } from './vpkIdentity';
import { findChunkSiblingNames } from './vpk';
import { getActiveDeadlockPath, loadSettings } from './settings';
import { assertVpkSafety, moveSafetySnapshot, forgetSafetySnapshot } from './modSafety';
import { forgetVdataSnapshot, moveVdataSnapshot } from './vdataCheck';
import { notifyModChanges } from './modChangeObservation';
import { captureModBackup } from './modBackups';
import { readStash } from './launch';
import { isVanillaWindowActive, VANILLA_WINDOW_LOCK_MESSAGE } from './vanillaWindow';
import { isStaleModTemp, modTempPath } from './modTemps';
import {
    assertCanMoveLoadedGameMod,
    assertCanMoveLoadedGameMods,
    syncRunningGameModSnapshotFromMods,
    beginModMutationRunningScope,
    endModMutationRunningScope,
} from './gameSessionMods';
import type { DeleteModEntry, DeleteModsProgress, DeleteModsResult, ModSwapPlacement } from '../../../src/types/mod';

/** Verbose mod-mutation trace, gated on the `verboseModTrace` setting. Lands in
 *  main.log (captured by the diagnostic report) so a desync between the UI and
 *  the addons folder can be reconstructed from a user's repro. No-op unless the
 *  flag is on, so it costs one cached settings read per logged call. */
function modTrace(message: string): void {
    try {
        if (loadSettings().verboseModTrace) {
            console.log(`[modTrace] ${message}`);
        }
    } catch {
        /* never let tracing break a mutation */
    }
}

/** True when the trace flag is on; lets callers skip building expensive
 *  per-mod log strings when tracing is off. */
function modTraceEnabled(): boolean {
    try {
        return !!loadSettings().verboseModTrace;
    } catch {
        return false;
    }
}

/** Minimum VPK priority number */
const MIN_VPK_PRIORITY = 1;
/** Maximum VPK priority number (Source 2 limit) */
const MAX_VPK_PRIORITY = 99;
/** Default priority for mods without pak## prefix */
const DEFAULT_MOD_PRIORITY = 50;
/**
 * Thrown by enableMod when every addon folder (base + overflow, up to
 * MAX_ADDON_FOLDERS) is full. The renderer matches on the "mods enabled at once"
 * phrase to surface this as a non-fatal toast instead of the full-page error
 * screen, so keep that substring stable across cap changes.
 */
export const ENABLE_LIMIT_MESSAGE =
    'You can have at most 990 mods enabled at once. Disable one to make room.';

type CollisionMetadataOwner = 'enabled' | 'disabled';

/**
 * `fs.rename` that retries on transient Windows file locks. A VPK in `addons/`
 * can be briefly held open by the running game, an antivirus scan, or one of
 * grimoire's own readers (the 3D pose export and the conflict scanner both read
 * VPK bytes), and the OS reports that as EBUSY / EPERM / EACCES on the rename.
 * Left unretried, a single transient lock aborts a whole profile apply and
 * leaves the file enabled on disk while the UI believes it moved (#bugs:
 * "addons folder does not reflect what is shown"; "disabled in the Locker but
 * the vpk stayed"). A short backoff clears the common case; a genuinely locked
 * file (game actually running on it) still throws after the last attempt.
 */
async function renameWithRetry(from: string, to: string, attempts = 5): Promise<void> {
    for (let i = 0; ; i++) {
        try {
            await fs.rename(from, to);
            return;
        } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code;
            const transient = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
            if (!transient || i >= attempts - 1) throw err;
            await new Promise((resolve) => setTimeout(resolve, 80 * (i + 1)));
        }
    }
}

/**
 * Extract the normalized folder + stem key shared by a `_dir.vpk` and its
 * `_NNN.vpk` chunk siblings (matching `findChunkSiblingNames`). Used to ensure
 * rollback never restores a directory VPK into a slot holding stranded chunks.
 */
function vpkStemKey(filePath: string): string | null {
    const name = basename(filePath).toLowerCase();
    if (name.endsWith('_dir.vpk')) {
        return join(dirname(filePath), name.slice(0, -'_dir.vpk'.length)).toLowerCase();
    }
    const chunkMatch = name.match(/^(.+)_\d+\.vpk$/);
    if (chunkMatch) {
        return join(dirname(filePath), chunkMatch[1]).toLowerCase();
    }
    return null;
}

class PartialVpkSetRenameError extends Error {
    /** Actual on-disk path of the primary `_dir.vpk` after partial rollback. */
    readonly primaryActualPath: string;
    /** Individual files (chunks or `_dir.vpk`) stranded at destination because rollback failed. */
    readonly strandedDestinations: Array<{ from: string; to: string }>;

    constructor(
        message: string,
        primaryActualPath: string,
        strandedDestinations: Array<{ from: string; to: string }>,
        cause: unknown
    ) {
        super(message, { cause });
        this.primaryActualPath = primaryActualPath;
        this.strandedDestinations = strandedDestinations;
    }
}

/**
 * Reject moving a `_dir.vpk` when another `_dir.vpk` in the same folder
 * shares its case-folded stem (e.g. `pak05_dir.vpk` and `PAK05_dir.vpk` on
 * Linux). Because chunk discovery matches stems case-insensitively, moving
 * either file could steal or orphan the other mod's `_NNN.vpk` chunks.
 */
function assertUnambiguousSourceStem(dirVpkPath: string, folderEntries: string[]): void {
    const targetName = basename(dirVpkPath);
    const targetLower = targetName.toLowerCase();
    if (!targetLower.endsWith('_dir.vpk')) return;
    const competing = folderEntries.filter(
        (entry) => entry.toLowerCase() === targetLower && entry !== targetName
    );
    if (competing.length > 0) {
        throw new Error(
            `Ambiguous case-variant VPK files in folder (${targetName} conflicts with ${competing.join(', ')})`
        );
    }
}

/**
 * Rename a `_dir.vpk` together with the `_NNN.vpk` archives it resolves by
 * name, so a move never strands chunks under a slot another mod can take.
 * Chunks go first and a partial failure is rolled back. The safety snapshot
 * moves with the bytes, so every rename of a managed VPK goes through here.
 */
async function renameVpkSet(from: string, to: string, chunkNames?: string[], toChunkNames?: string[]): Promise<void> {
    assertUserOwnedVpk(from);
    assertUserOwnedVpk(to);
    if (isReservedPriorityVpkPath(to)) {
        throw new Error(`Cannot move user mod into reserved Locker slot: ${basename(to)}`);
    }
    const stem = basename(from).slice(0, -'_dir.vpk'.length);
    const toStem = join(dirname(to), basename(to).slice(0, -'_dir.vpk'.length));
    let chunks: string[];
    if (chunkNames) {
        chunks = chunkNames;
    } else {
        const folderEntries = await fs.readdir(dirname(from));
        assertUnambiguousSourceStem(from, folderEntries);
        chunks = findChunkSiblingNames(basename(from), folderEntries);
    }
    const moves = chunks.map((chunk, index): [string, string] => [
        join(dirname(from), chunk),
        toChunkNames ? join(dirname(to), toChunkNames[index]) : toStem + chunk.slice(stem.length),
    ]);
    moves.push([from, to]);
    const seenDestLower = new Set<string>();
    for (const [, destination] of moves) {
        const key = destination.toLowerCase();
        if (seenDestLower.has(key)) {
            throw new Error(`Duplicate destination path for chunk/VPK: ${basename(destination)}`);
        }
        seenDestLower.add(key);
    }
    const done: Array<[string, string]> = [];
    try {
        for (const move of moves) {
            await renameWithRetry(...move);
            done.push(move);
        }
    } catch (err) {
        const strandedDestinations: Array<{ from: string; to: string }> = [];
        for (const [source, destination] of done.reverse()) {
            try {
                await renameWithRetry(destination, source);
            } catch {
                strandedDestinations.push({ from: source, to: destination });
            }
        }
        if (strandedDestinations.length > 0) {
            const primaryStranded = strandedDestinations.some(
                (entry) => entry.from === from && entry.to === to
            );
            const msg = err instanceof Error ? err.message : String(err);
            const detail = strandedDestinations
                .map((entry) => `${basename(entry.to)} -> ${basename(entry.from)}`)
                .join(', ');
            throw new PartialVpkSetRenameError(
                `${msg} (chunk rollback failed, stranded: ${detail})`,
                primaryStranded ? to : from,
                strandedDestinations,
                err
            );
        }
        throw err;
    }
    moveSafetySnapshot(from, to);
    moveVdataSnapshot(from, to);
}

class PartialVpkMoveError extends Error {
    /** Actual on-disk path for every move in the batch after partial rollback. */
    readonly finalLocations: Array<{ from: string; to: string; actualPath: string }>;
    /** Subset of `finalLocations` whose file did not return to `from`. */
    readonly survivingPaths: Array<{ from: string; actualPath: string }>;

    constructor(
        message: string,
        finalLocations: Array<{ from: string; to: string; actualPath: string }>,
        cause: unknown
    ) {
        super(message, { cause });
        this.finalLocations = finalLocations;
        this.survivingPaths = finalLocations
            .filter(({ from, actualPath }) => actualPath !== from)
            .map(({ from, actualPath }) => ({ from, actualPath }));
    }
}

class PartialSingleMoveError extends Error {
    /** Actual on-disk path of the moved `_dir.vpk` after failed metadata rollback. */
    readonly actualPath: string;

    constructor(message: string, actualPath: string, cause: unknown) {
        super(message, { cause });
        this.actualPath = actualPath;
    }
}

/**
 * Count of active filesystem+metadata rename transactions currently mutating
 * disk and sidecar together. While > 0, `scanModsAfterMutations` stays behind
 * the mutation queue instead of falling back to an inconsistent pure scan on
 * timeout.
 */
let activeFilesystemTransactions = 0;

async function withFilesystemTransaction<T>(fn: () => Promise<T>): Promise<T> {
    activeFilesystemTransactions++;
    try {
        return await fn();
    } finally {
        activeFilesystemTransactions--;
    }
}

const PENDING_METADATA_RECOVERY_MESSAGE =
    'Pending mod metadata recovery could not be saved. Check disk space or permissions and try again.';
const RECOVERED_METADATA_STALE_TARGETS_MESSAGE =
    'Mod identities were just recovered from a previous failed operation. Refresh and try again.';

interface PendingMetadataRecovery {
    txId: string;
    deadlockPath: string;
    /** Pure string paths so JSON serialization is lossless across restarts. */
    survivingPaths: Array<{ from: string; actualPath: string }>;
}

/**
 * Unresolved metadata reconciliations keyed by the active metadata sidecar path.
 * Kept in memory so recovery survives persistent disk-full (ENOSPC) conditions,
 * and mirrored best-effort to `<metadataPath>.recovery.json` so it also survives
 * an app restart when only mod-metadata.json was temporarily locked.
 */
const pendingMetadataRecoveries = new Map<string, PendingMetadataRecovery[]>();

/** Clear the in-memory recovery cache (for restart-simulation tests only). */
export function resetPendingMetadataRecoveryCacheForTests(): void {
    pendingMetadataRecoveries.clear();
}

function recoveryJournalPath(metadataPath: string): string {
    return `${metadataPath}.recovery.json`;
}

function buildStrandedRecoveryPlan(survivingPaths: Array<{ from: string; actualPath: string }>): {
    migrations: Array<{ from: string; to: string }>;
    patches: Array<{ key: string; patch: Partial<ModMetadata> }>;
} {
    const migrations = survivingPaths
        .map(({ from, actualPath }) => ({ from: metaKeyFor(from), to: metaKeyFor(actualPath) }))
        .filter(({ from, to }) => from !== to);
    const patches = survivingPaths
        .filter(({ actualPath }) => basename(dirname(actualPath)) !== '.disabled')
        .map(({ actualPath }) => ({
            key: metaKeyFor(actualPath),
            patch: { priorityMod: isPriorityFolderPath(actualPath) ? true : undefined },
        }));
    return { migrations, patches };
}

function getPendingRecoveriesForPath(metadataPath: string): PendingMetadataRecovery[] {
    const existing = pendingMetadataRecoveries.get(metadataPath);
    if (existing) return existing;
    const loaded: PendingMetadataRecovery[] = [];
    const journalPath = recoveryJournalPath(metadataPath);
    if (existsSync(journalPath)) {
        // Fail closed: do NOT cache an empty list when an existing recovery
        // journal cannot be read or parsed, so transient read errors are
        // retried and malformed journals never silently bypass recovery.
        const parsed = JSON.parse(readFileSync(journalPath, 'utf-8')) as unknown;
        if (!Array.isArray(parsed)) {
            throw new Error('Pending metadata recovery journal is malformed (expected array)');
        }
        for (const item of parsed) {
            if (
                !item ||
                typeof item !== 'object' ||
                typeof (item as PendingMetadataRecovery).txId !== 'string' ||
                !(item as PendingMetadataRecovery).txId ||
                typeof (item as PendingMetadataRecovery).deadlockPath !== 'string' ||
                !Array.isArray((item as PendingMetadataRecovery).survivingPaths)
            ) {
                throw new Error('Pending metadata recovery journal contains an invalid entry');
            }
            const rawPaths = (item as PendingMetadataRecovery).survivingPaths;
            const validPaths = rawPaths.filter(
                (p): p is { from: string; actualPath: string } =>
                    Boolean(p && typeof p.from === 'string' && typeof p.actualPath === 'string')
            );
            if (validPaths.length !== rawPaths.length || validPaths.length === 0) {
                throw new Error('Pending metadata recovery journal contains an invalid path mapping');
            }
            loaded.push({
                txId: (item as PendingMetadataRecovery).txId,
                deadlockPath: (item as PendingMetadataRecovery).deadlockPath,
                survivingPaths: validPaths,
            });
        }
    }
    pendingMetadataRecoveries.set(metadataPath, loaded);
    return loaded;
}

function persistPendingRecoveries(metadataPath: string): void {
    const entries = pendingMetadataRecoveries.get(metadataPath) ?? [];
    const journalPath = recoveryJournalPath(metadataPath);
    try {
        if (entries.length === 0) {
            if (existsSync(journalPath)) unlinkSync(journalPath);
            return;
        }
        const tempPath = `${journalPath}.tmp`;
        writeFileSync(tempPath, JSON.stringify(entries, null, 2), 'utf-8');
        renameSync(tempPath, journalPath);
    } catch {
        // Best-effort: in-memory queue stays authoritative if disk is full or unwritable.
    }
}

export function hasPendingMetadataRecovery(deadlockPath: string): boolean {
    const targetPath = resolve(deadlockPath);
    try {
        const entries = getPendingRecoveriesForPath(getMetadataPath());
        return entries.some((entry) => entry.deadlockPath === targetPath);
    } catch {
        // Fail closed: an unreadable or malformed journal must be treated as
        // unresolved until it can be read and applied cleanly.
        return true;
    }
}

type RecoveryFlushStatus = 'clean' | 'recovered' | 'failed';

/**
 * Retry any deferred metadata reconciliations for `deadlockPath` in FIFO order.
 * Returns:
 * - `'clean'` when no metadata rows changed (nothing pending or already applied via txId)
 * - `'recovered'` when one or more pending reconciliations were just committed
 * - `'failed'` when metadata or the recovery journal cannot be read/saved
 */
function flushPendingMetadataRecoveries(deadlockPath: string): RecoveryFlushStatus {
    const metadataPath = getMetadataPath();
    const targetPath = resolve(deadlockPath);
    let entries: PendingMetadataRecovery[];
    try {
        entries = getPendingRecoveriesForPath(metadataPath);
    } catch (err) {
        console.warn('[mods] Pending metadata recovery journal could not be read:', err);
        return 'failed';
    }
    if (!entries.some((entry) => entry.deadlockPath === targetPath)) return 'clean';

    let removedAny = false;
    let appliedAny = false;
    for (let i = 0; i < entries.length; ) {
        const entry = entries[i];
        if (entry.deadlockPath !== targetPath) {
            i++;
            continue;
        }
        const { migrations, patches } = buildStrandedRecoveryPlan(entry.survivingPaths);
        try {
            if (migrations.length > 0 || patches.length > 0) {
                const applied = applyModMetadataBatch(migrations, patches, { recoveryTxId: entry.txId });
                if (applied) appliedAny = true;
            }
            entries.splice(i, 1);
            removedAny = true;
        } catch (err) {
            console.warn('[mods] Pending metadata recovery still could not be saved:', err);
            if (removedAny) persistPendingRecoveries(metadataPath);
            return 'failed';
        }
    }
    if (removedAny) persistPendingRecoveries(metadataPath);
    return appliedAny ? 'recovered' : 'clean';
}

/**
 * Resolve any pending metadata recovery before publishing an enriched mod
 * inventory. Throws if recovery remains unresolved so readers never expose
 * mismatched identities.
 */
export function ensureMetadataRecoveryResolved(deadlockPath: string): void {
    const status = flushPendingMetadataRecoveries(deadlockPath);
    if (status === 'failed') {
        throw new Error(PENDING_METADATA_RECOVERY_MESSAGE);
    }
}

/**
 * Reconcile metadata rows to match the actual surviving on-disk paths after a
 * partial filesystem rollback so neither identities nor priority flags diverge
 * or get pruned on the next folder heal. If metadata is currently unwritable,
 * preserve the mapping in the pending recovery queue for automatic retry before
 * subsequent reads, heals, or mutations.
 */
function reconcileStrandedMetadata(
    deadlockPath: string,
    survivingPaths: Array<{ from: string; actualPath: string }>
): void {
    const { migrations, patches } = buildStrandedRecoveryPlan(survivingPaths);
    if (migrations.length === 0) return;
    const txId = randomBytes(8).toString('hex');
    try {
        applyModMetadataBatch(migrations, patches, { recoveryTxId: txId });
    } catch {
        // Metadata is unwritable right now; queue raw survivingPaths + txId so
        // replay reconstructs demotion patches cleanly and is strictly idempotent.
        const metadataPath = getMetadataPath();
        let entries: PendingMetadataRecovery[];
        try {
            entries = getPendingRecoveriesForPath(metadataPath);
        } catch {
            entries = [];
            pendingMetadataRecoveries.set(metadataPath, entries);
        }
        entries.push({
            txId,
            deadlockPath: resolve(deadlockPath),
            survivingPaths: survivingPaths.map(({ from, actualPath }) => ({ from, actualPath })),
        });
        persistPendingRecoveries(metadataPath);
    }
}

/**
 * Execute a batch of VPK moves and commit their metadata migrations as one
 * transactional unit. Handles partial rollback on move failure, reverse-rename
 * rollback on metadata persistence failure, and stranded metadata reconciliation
 * (or deferred recovery when metadata is unwritable).
 */
async function commitBatchedVpkMoves(
    deadlockPath: string,
    moves: Array<{ from: string; to: string }>,
    migrations: Array<{ from: string; to: string }>,
    listings?: Map<string, string[]>
): Promise<void> {
    return withFilesystemTransaction(async () => {
        try {
            await renameVpkSetsViaTemp(moves, listings);
        } catch (err) {
            if (err instanceof PartialVpkMoveError) {
                reconcileStrandedMetadata(deadlockPath, err.survivingPaths);
            }
            throw err;
        }
        try {
            migrateModMetadata(migrations);
        } catch (err) {
            const rollbackMoves = moves.map(({ from, to }) => ({ from: to, to: from }));
            const rollbackListings = new Map<string, string[]>();
            const uniqueFolders = new Set(rollbackMoves.flatMap(({ from, to }) => [dirname(from), dirname(to)]));
            for (const folder of uniqueFolders) {
                const entries = await fs.readdir(folder).catch(() => undefined);
                if (entries) rollbackListings.set(folder, entries);
            }
            try {
                await renameVpkSetsViaTemp(rollbackMoves, rollbackListings);
            } catch (rollbackErr) {
                const survivingAfterRollback = rollbackErr instanceof PartialVpkMoveError
                    ? moves.map(({ from, to }) => {
                        const entry = rollbackErr.finalLocations.find((loc) => loc.from === to);
                        return { from, actualPath: entry ? entry.actualPath : to };
                    }).filter(({ from, actualPath }) => actualPath !== from)
                    : moves.map(({ from, to }) => ({ from, actualPath: to }));
                reconcileStrandedMetadata(deadlockPath, survivingAfterRollback);
                const msg = err instanceof Error ? err.message : String(err);
                const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
                throw new Error(`${msg} (filesystem rollback failed: ${rbMsg})`, { cause: rollbackErr });
            }
            throw err;
        }
    });
}

/**
 * Move several VPK sets at once: each goes to a unique temp name in its target
 * folder, then to its final name, so slot swaps and cross-folder moves never
 * land on a set that has not left yet. Any failure moves every set back.
 */
async function renameVpkSetsViaTemp(
    moves: Array<{ from: string; to: string }>,
    listings = new Map<string, string[]>()
): Promise<void> {
    const tmpId = randomBytes(4).toString('hex');
    // A mutation holds the folder lock throughout both phases. Capture each
    // set's chunk names once, then reuse that plan for placement and rollback
    // instead of listing a directory on every individual set rename.
    const steps: Array<{ from: string; to: string; tmp: string; chunks: string[]; tmpChunks: string[]; toChunks: string[] }> = [];
    for (const [i, { from, to }] of moves.entries()) {
        assertUserOwnedVpk(from);
        assertUserOwnedVpk(to);
        if (isReservedPriorityVpkPath(to)) {
            throw new Error(`Cannot move user mod into reserved Locker slot: ${basename(to)}`);
        }
        const folder = dirname(from);
        let entries = listings.get(folder);
        if (!entries) {
            entries = await fs.readdir(folder);
            listings.set(folder, entries);
        }
        assertUnambiguousSourceStem(from, entries);
        const stem = basename(from).slice(0, -'_dir.vpk'.length);
        const chunks = findChunkSiblingNames(basename(from), entries);
        const tmp = join(dirname(to), `tmp${tmpId}_${i}_${basename(to)}`);
        const atDestination = (path: string) => chunks.map(chunk =>
            basename(path).slice(0, -'_dir.vpk'.length) + chunk.slice(stem.length)
        );
        steps.push({ from, to, tmp, chunks, tmpChunks: atDestination(tmp), toChunks: atDestination(to) });
    }
    // Reject duplicate normalized temp or destination paths across all planned
    // files (including mixed-case duplicate chunks like pak01_000.vpk +
    // PAK01_000.vpk within the same set on Linux) before touching disk.
    const seenTmpLower = new Set<string>();
    const seenDestLower = new Set<string>();
    for (const step of steps) {
        const destFolder = dirname(step.to);
        for (const tmpPath of [step.tmp, ...step.tmpChunks.map((chunk) => join(destFolder, chunk))]) {
            const key = tmpPath.toLowerCase();
            if (seenTmpLower.has(key)) {
                throw new Error(`Duplicate staging path for chunk/VPK: ${basename(tmpPath)}`);
            }
            seenTmpLower.add(key);
        }
        for (const destPath of [step.to, ...step.toChunks.map((chunk) => join(destFolder, chunk))]) {
            const key = destPath.toLowerCase();
            if (seenDestLower.has(key)) {
                throw new Error(`Duplicate destination path for chunk/VPK: ${basename(destPath)}`);
            }
            seenDestLower.add(key);
        }
    }
    // Verify no destination VPK or chunk collides case-insensitively with an
    // existing file or orphan chunk that is not part of this move set.
    const movingPathsLower = new Set<string>();
    for (const step of steps) {
        movingPathsLower.add(step.from.toLowerCase());
        for (const chunk of step.chunks) {
            movingPathsLower.add(join(dirname(step.from), chunk).toLowerCase());
        }
    }
    for (const step of steps) {
        const destFolder = dirname(step.to);
        let destEntries = listings.get(destFolder);
        if (!destEntries) {
            try {
                destEntries = await fs.readdir(destFolder);
            } catch (err) {
                if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
                    destEntries = [];
                } else {
                    throw err;
                }
            }
            listings.set(destFolder, destEntries);
        }
        const existingLower = new Set(destEntries.map((name) => join(destFolder, name).toLowerCase()));
        for (const targetPath of [step.to, ...step.toChunks.map((chunk) => join(destFolder, chunk))]) {
            const lower = targetPath.toLowerCase();
            if (existingLower.has(lower) && !movingPathsLower.has(lower)) {
                throw new Error(`Destination slot already occupied: ${basename(targetPath)}`);
            }
        }
        for (const existingChunk of findChunkSiblingNames(basename(step.to), destEntries)) {
            const lower = join(destFolder, existingChunk).toLowerCase();
            if (!movingPathsLower.has(lower)) {
                throw new Error(`Destination slot already occupied: ${existingChunk}`);
            }
        }
    }
    const staged: typeof steps = [];
    const placed: typeof steps = [];
    const location = new Map<(typeof steps)[number], string>(steps.map((step) => [step, step.from]));
    let activeStep: (typeof steps)[number] | null = null;
    try {
        for (const step of steps) {
            activeStep = step;
            await renameVpkSet(step.from, step.tmp, step.chunks);
            location.set(step, step.tmp);
            staged.push(step);
        }
        for (const step of steps) {
            activeStep = step;
            await renameVpkSet(step.tmp, step.to, step.tmpChunks);
            location.set(step, step.to);
            placed.push(step);
        }
    } catch (err) {
        // Track occupied files AND occupied VPK stems (including stranded chunks)
        // so rollback can never restore a directory VPK onto an occupied file or
        // beside another mod's stranded chunk.
        const stillOccupied = new Set<string>();
        const occupiedStems = new Set<string>();
        const unplacedToRestore = new Set(staged.filter((step) => !placed.includes(step)));
        const rollbackFailures: string[] = [];

        const markOccupied = (filePath: string) => {
            stillOccupied.add(filePath.toLowerCase());
            const stem = vpkStemKey(filePath);
            if (stem) occupiedStems.add(stem);
        };
        const recordSetRollbackFailure = (errLike: unknown, fallbackPath?: string) => {
            if (fallbackPath) markOccupied(fallbackPath);
            if (errLike instanceof PartialVpkSetRenameError) {
                for (const stranded of errLike.strandedDestinations) {
                    markOccupied(stranded.to);
                    rollbackFailures.push(
                        `${basename(stranded.to)} -> ${basename(stranded.from)} (stranded)`
                    );
                }
            }
        };

        if (err instanceof PartialVpkSetRenameError) {
            recordSetRollbackFailure(err);
            // If a Phase 2 placement left a chunk stranded at activeStep.to,
            // leave activeStep's directory VPK at its staging path rather than
            // moving an incomplete set back to activeStep.from.
            if (activeStep && unplacedToRestore.has(activeStep)) {
                unplacedToRestore.delete(activeStep);
                rollbackFailures.push(
                    `${basename(activeStep.tmp)} -> ${basename(activeStep.from)} (split chunk set preserved)`
                );
            }
        }

        const isSlotFree = async (targetDirVpkPath: string): Promise<boolean> => {
            if (stillOccupied.has(targetDirVpkPath.toLowerCase())) return false;
            const stem = vpkStemKey(targetDirVpkPath);
            if (stem && occupiedStems.has(stem)) return false;
            const folder = dirname(targetDirVpkPath);
            const targetName = basename(targetDirVpkPath);
            try {
                const entries = await fs.readdir(folder);
                if (entries.some((entry) => entry.toLowerCase() === targetName.toLowerCase())) return false;
                if (findChunkSiblingNames(targetName, entries).length > 0) return false;
            } catch {
                return false;
            }
            return true;
        };

        for (const step of placed.slice().reverse()) {
            try {
                await renameVpkSet(step.to, step.tmp, step.toChunks);
                location.set(step, step.tmp);
                unplacedToRestore.add(step);
            } catch (unplaceErr) {
                if (unplaceErr instanceof PartialVpkSetRenameError) {
                    recordSetRollbackFailure(unplaceErr, step.to);
                    rollbackFailures.push(`${basename(step.to)} -> ${basename(step.from)} (stranded at destination)`);
                    continue;
                }
                // If staging back to tmp fails cleanly, try restoring directly
                // to step.from when step.from and its stem are free.
                if (await isSlotFree(step.from)) {
                    try {
                        await renameVpkSet(step.to, step.from, step.toChunks, step.chunks);
                        location.set(step, step.from);
                        continue;
                    } catch (directErr) {
                        recordSetRollbackFailure(directErr, step.to);
                        rollbackFailures.push(`${basename(step.to)} -> ${basename(step.from)} (stranded at destination)`);
                        continue;
                    }
                }
                markOccupied(step.to);
                rollbackFailures.push(`${basename(step.to)} -> ${basename(step.from)} (stranded at destination)`);
            }
        }
        for (const step of staged.slice().reverse()) {
            if (!unplacedToRestore.has(step)) continue;
            if (!(await isSlotFree(step.from))) {
                rollbackFailures.push(`${basename(step.tmp)} -> ${basename(step.from)} (destination occupied)`);
                continue;
            }
            // Restore the exact original spelling, even when a chunk's stem used
            // different casing from its directory VPK on a case-sensitive volume.
            try {
                await renameVpkSet(step.tmp, step.from, step.tmpChunks, step.chunks);
                location.set(step, step.from);
            } catch (restoreErr) {
                recordSetRollbackFailure(restoreErr);
                rollbackFailures.push(`${basename(step.tmp)} -> ${basename(step.from)}`);
            }
        }
        const finalLocations = steps.map((step) => ({
            from: step.from,
            to: step.to,
            actualPath: location.get(step)!,
        }));
        if (rollbackFailures.length > 0 || finalLocations.some((entry) => entry.actualPath !== entry.from)) {
            const msg = err instanceof Error ? err.message : String(err);
            throw new PartialVpkMoveError(
                `${msg} (partial rollback preserved file(s): ${rollbackFailures.join(', ')})`,
                finalLocations,
                err
            );
        }
        throw err;
    }
}

/** Delete a `_dir.vpk` and its chunks. The directory file goes first: chunks without it never mount. */
async function deleteVpkSet(path: string): Promise<void> {
    const entries = await fs.readdir(dirname(path));
    const targetName = basename(path);
    const chunks = findChunkSiblingNames(targetName, entries);
    if (chunks.length > 0) {
        // Refuse to delete any case-variant twin (including suffix-only like
        // pak05_dir.vpk vs pak05_DIR.vpk) when chunk siblings exist, because
        // chunk ownership across case-variant twins is ambiguous.
        assertUnambiguousSourceStem(path, entries);
    }
    await fs.unlink(path);
    forgetSafetySnapshot(path);
    forgetVdataSnapshot(path);
    for (const chunk of chunks) await fs.unlink(join(dirname(path), chunk));
}

/** Filesystem-level mod record produced by scanMods. NOT the renderer-facing
 *  Mod from src/types/mod.ts: that wire type is a superset that the ipc
 *  layer's enrichMod builds from this plus the metadata sidecar (globalType,
 *  lockerCosmetics, abilitySounds, ...). Keep new wire-only fields there. */
export interface Mod {
    complock?: import('../../../src/types/complock').CompLockModuleMeta;
    id: string;
    name: string;
    fileName: string;
    path: string;
    /** Metadata/identity key for this VPK, derived from its folder location.
     *  Bare filename for the base addons folder + .disabled (unchanged for
     *  existing installs); `addons{N}/<file>` for overflow folders. Use this,
     *  not fileName, as the key for getModMetadata/setModMetadata and as the
     *  generateModId input, so a pakNN_dir.vpk can't collide across folders. */
    metaKey: string;
    enabled: boolean;
    priority: number;
    size: number;
    installedAt: string;
    description?: string;
    thumbnailUrl?: string;
    audioUrl?: string;
    gameBananaId?: number;
    gameBananaFileId?: number;
    vpkIndex?: number;
    archiveVpkPath?: string;
    categoryId?: number;
    categoryName?: string;
    sourceSection?: string;
    nsfw?: boolean;
    isArchived?: boolean;
    sha256?: string;
    isUnknown?: boolean;
    /** User-given name for this VPK, used to disambiguate variants of the
     *  same GameBanana mod (e.g. "Red preset" vs "Blue preset"). Optional. */
    variantLabel?: string;
    /** Author-provided file header from GameBanana (_sDescription). Used as
     *  the variant-picker fallback when the user hasn't set a label of their
     *  own, so rows show "Gold w/ alt candle" instead of the raw filename. */
    fileDescription?: string;
    /** Original GameBanana filename stem (e.g. "galaxy_rem_gold"). Captured
     *  so variants from mods whose author left descriptions empty still get
     *  a meaningful label - falls between fileDescription and the local
     *  pakNN_dir.vpk filename in the picker's display chain. */
    sourceFileName?: string;
    /** Hero this mod belongs to in the Locker (canonical name). Either
     *  auto-inferred at download time for Sound mods or manually set by the
     *  user; takes precedence over categoryId in the locker grouping. */
    lockerHero?: string;
    /** Provenance for lockerHero. Missing values are legacy inferred tags. */
    lockerHeroSource?: import('../../../src/types/mod').LockerHeroSource;
    /** Populated when this VPK was produced by mergeMods. The metadata
     *  enricher reads this from the mod metadata sidecar. */
    merged?: import('../../../src/types/mod').MergedModInfo;
    /** User opted out of the "update available" flag for this mod. The
     *  enricher reads this from the mod metadata sidecar. */
    ignoreUpdates?: boolean;
    /** User marked this mod Global: it lives in the citadel/grimoire priority
     *  root, which the engine searches ahead of citadel/addons. The enricher
     *  reads this from the mod metadata sidecar. */
    priorityMod?: boolean;
}

/**
 * Parse VPK filename to extract priority (pak##_dir.vpk / pak##_000.vpk format,
 * case-insensitive so mixed-case PAK05_DIR.VPK still reserves its slot).
 */
export function parseVpkPriority(filename: string): number | null {
    const lower = filename.toLowerCase();
    if (
        !lower.startsWith('pak') ||
        (!lower.endsWith('_dir.vpk') && !lower.endsWith('.vpk'))
    ) {
        return null;
    }
    const numberPart = lower.slice(3, 5);
    if (!/^\d{2}$/.test(numberPart)) return null;
    return parseInt(numberPart, 10);
}

/**
 * Generate a mod ID by hashing its metadata key (see metaKeyFor). The key is the
 * bare filename for base-addons + .disabled mods (so existing IDs are unchanged)
 * and `addons{N}/<file>` for overflow mods, which keeps IDs unique when the same
 * pakNN_dir.vpk name exists in more than one addon folder.
 */
export function generateModId(metaKey: string): string {
    return createHash('md5').update(metaKey).digest('hex').slice(0, 16);
}

/**
 * Extract a human-readable name from the VPK filename
 */
function extractModName(filename: string): string {
    // Remove _dir.vpk or .vpk suffix
    let name = filename.replace(/_dir\.vpk$/, '').replace(/\.vpk$/, '');

    // Remove pak## prefix if present
    if (name.startsWith('pak') && name.length > 5) {
        const rest = name.slice(5);
        name = rest.startsWith('_') ? rest.slice(1) : rest;
    }

    // Convert underscores/dashes to spaces and title case
    return name
        .replace(/[_-]/g, ' ')
        .split(/\s+/)
        .filter((word) => word.length > 0)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');
}

/**
 * Build a free-form, unique filename for a mod living in the .disabled/ folder.
 *
 * Disabled VPKs are not loaded by the game, so they don't need a pakNN load-order
 * slot. Naming them free-form (a) lifts the 99-name cap on the disabled library
 * and (b) keeps the enabled (pakNN) and disabled namespaces disjoint, so
 * `md5(fileName)` stays globally unique with no identity/metadata migration.
 *
 * The readable stem comes from the file's own name when it has one; for an
 * enabled mod (always a bare pakNN with no descriptive stem) we fall back to the
 * `preferredName` the caller pulls from metadata (the mod's display name), so a
 * disabled file reads like `glamorous_geist_dir.vpk` instead of `mod_12ce`. A
 * short token is appended only to stay unique, and the result is guaranteed not
 * to parse back as a pakNN slot.
 */
export function makeDisabledFileName(
    sourceFileName: string,
    taken: Set<string>,
    preferredName?: string,
    variantHint?: string
): string {
    // The file's own stem, minus any pak## load-order prefix (disabled files
    // carry no slot). Empty for bare pakNN names, which is the disable case.
    let stem = sourceFileName.replace(/_dir\.vpk$/i, '').replace(/\.vpk$/i, '');
    stem = stem.replace(/^pak\d{2}_?/i, '').trim();

    // variantHint (an archive's variant folder) sits between the file's own stem
    // and the mod name: it disambiguates sibling variants that share a bare pakNN
    // name and a single mod name, which would otherwise collide on one slug.
    let base = slugify(stem) || slugify(variantHint ?? '') || slugify(preferredName ?? '') || 'mod';
    // Guard against a base that still starts with "pak<digit>": parseVpkPriority
    // is lenient (it reads chars 3-4 and parseInts them), so "pak1_foo" would be
    // read back as slot 1 and loop forever below. Prefix it out of that shape.
    if (/^pak\d/i.test(base)) base = `mod_${base}`;

    const build = (suffix: string) => `${base}${suffix}_dir.vpk`;
    let candidate = build('');
    while (parseVpkPriority(candidate) !== null || taken.has(candidate.toLowerCase())) {
        candidate = build(`_${randomBytes(2).toString('hex')}`);
    }
    return candidate;
}

/**
 * Lowercase a display string into a filesystem-safe, pakNN-free filename stem:
 * non-alphanumerics collapse to underscores, edges trimmed, length capped.
 */
function slugify(value: string): string {
    const s = value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
    return s.slice(0, 48).replace(/_+$/, '');
}

/**
 * Folder index of an addon VPK from its on-disk path, ordered the way the
 * engine searches: PRIORITY_FOLDER_INDEX for citadel/grimoire, 0 for the base
 * citadel/addons, N for an overflow citadel/addonsN. Anything else (e.g. a
 * .disabled file) reports 0; callers that care gate on mod.enabled first.
 *
 * The priority root sorts BELOW zero because it is the first Game line in the
 * canonical SearchPaths block (system.ts), and earlier lines win. That single
 * fact is what makes a Global mod outrank every addons mod without any pakNN
 * bookkeeping, so every load-order consumer must go through this function.
 */
const PRIORITY_FOLDER_INDEX = -1;

function addonFolderIndex(vpkPath: string): number {
    if (isPriorityFolderPath(vpkPath)) return PRIORITY_FOLDER_INDEX;
    const match = basename(dirname(vpkPath)).match(/^addons(\d+)$/i);
    return match ? parseInt(match[1], 10) : 0;
}

/**
 * The set of pakNN load-order numbers currently used by files in one folder.
 * Free-form (disabled) filenames don't parse as pakNN, so they're excluded.
 */
async function folderPakNumbers(folder: string): Promise<Set<number>> {
    const nums = new Set<number>();
    if (!existsSync(folder)) return nums;
    for (const entry of await fs.readdir(folder)) {
        const priority = parseVpkPriority(entry);
        if (priority !== null) nums.add(priority);
    }
    return nums;
}

/**
 * Choose an enabled (pakNN) slot for a mod being enabled. Tries the preferred
 * numbers in order (remembered last-priority, then the mod's own legacy number)
 * and otherwise takes the lowest free slot. Throws the cap error when all 99 are
 * taken. `forbidden` must include every addons number plus every OTHER disabled
 * pakNN, so enabling can never collide an id with a still-disabled mod.
 */
function pickEnableSlot(forbidden: Set<number>, preferred: Array<number | undefined>): number {
    for (const p of preferred) {
        if (
            p != null &&
            Number.isInteger(p) &&
            p >= MIN_VPK_PRIORITY &&
            p <= MAX_VPK_PRIORITY &&
            !forbidden.has(p)
        ) {
            return p;
        }
    }
    for (let p = MIN_VPK_PRIORITY; p <= MAX_VPK_PRIORITY; p++) {
        if (!forbidden.has(p)) return p;
    }
    throw new Error(ENABLE_LIMIT_MESSAGE);
}

// Exact (mtimeMs, mtimeDateMs, size) captured during scanFolder, keyed weakly
// on the emitted Mod object so downstream consumers like conflict detection can
// pass verified file stats into parseVpkDirectoriesAsync without re-statting
// every VPK, while matching Date.parse(mod.installedAt) via mtimeDateMs.
export interface ModStatSnapshot {
    mtimeMs: number;
    mtimeDateMs: number;
    size: number;
}

const modStatSnapshots = new WeakMap<Mod, ModStatSnapshot>();

export function getModStatSnapshot(mod: Mod): ModStatSnapshot | undefined {
    return modStatSnapshots.get(mod);
}

interface ScanEntryCache {
    mtimeMs: number;
    mtimeDateMs: number;
    size: number;
    enabled: boolean;
    id: string;
    name: string;
    metaKey: string;
    priority: number;
    installedAt: string;
}
const scanEntryCache = new Map<string, ScanEntryCache>();

/**
 * Scan a folder for VPK mods (async)
 */
async function scanFolder(folder: string, enabled: boolean, diagnostics = false): Promise<Mod[]> {
    const mods: Mod[] = [];

    if (!existsSync(folder)) {
        return mods;
    }

    const trace = modTraceEnabled();
    const entries = (await fs.readdir(folder)).filter((entry) =>
        // Chunks and unrelated files never produce mods. Diagnostics and trace
        // still inspect them so unreadable files and stale artifacts stay visible.
        diagnostics || trace || isDeadlockModVpk(entry)
    );

    const scanEntry = async (entry: string): Promise<Mod | undefined> => {
        const fullPath = join(folder, entry);

        // Reserved priority slots (pak01-pak04 in citadel/grimoire) are the
        // Locker's own managed VPKs. They are keyed by synthetic metadata keys
        // (locker:cards and friends), so surfacing them here would invent
        // phantom user mods for artifacts the user never installed.
        if (!diagnostics && isReservedPriorityVpkPath(fullPath)) return;

        try {
            const stats = await fs.stat(fullPath);
            if (!stats.isFile()) return;

            if (!isDeadlockModVpk(entry)) {
                // A .vpk that doesn't end in _dir.vpk is on disk but invisible to
                // Grimoire (the scan only counts the dir VPK). The likeliest cause
                // of a local mod "present in the folder but missing from the list".
                if (trace && entry.toLowerCase().endsWith('.vpk')) {
                    if (entry.toLowerCase().includes('.merge-rebuild')) {
                        // A finished mergeMods rebuild renames this temp into place and
                        // deletes it. A leftover means an interrupted/failed rebuild, so
                        // the merged mod's source list may need extra scrutiny in the
                        // source reconciliation trace below.
                        modTrace(`scanFolder ${basename(folder)}: STALE merge-rebuild artifact "${entry}" (interrupted mergeMods rebuild never cleaned up; merged source list may be half-updated)`);
                    } else {
                        modTrace(`scanFolder ${basename(folder)}: SKIPPED "${entry}" (not *_dir.vpk -> never shown in Grimoire)`);
                    }
                }
                return;
            }

            const cached = !diagnostics ? scanEntryCache.get(fullPath) : undefined;
            let mod: Mod;
            let mtimeDateMs: number;
            if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size && cached.enabled === enabled) {
                mtimeDateMs = cached.mtimeDateMs;
                mod = {
                    id: cached.id,
                    name: cached.name,
                    fileName: entry,
                    path: fullPath,
                    metaKey: cached.metaKey,
                    enabled,
                    priority: cached.priority,
                    size: stats.size,
                    installedAt: cached.installedAt,
                };
            } else {
                const priority = parseVpkPriority(entry) ?? DEFAULT_MOD_PRIORITY;
                const metaKey = metaKeyFor(fullPath);
                const id = generateModId(metaKey);
                const name = extractModName(entry);
                const mtime = stats.mtime;
                mtimeDateMs = mtime.getTime();
                const installedAt = mtime.toISOString();
                if (!diagnostics) {
                    if (scanEntryCache.size > 4096) scanEntryCache.clear();
                    scanEntryCache.set(fullPath, {
                        mtimeMs: stats.mtimeMs,
                        mtimeDateMs,
                        size: stats.size,
                        enabled,
                        id,
                        name,
                        metaKey,
                        priority,
                        installedAt,
                    });
                }
                mod = {
                    id,
                    name,
                    fileName: entry,
                    path: fullPath,
                    metaKey,
                    enabled,
                    priority,
                    size: stats.size,
                    installedAt,
                };
            }

            modStatSnapshots.set(mod, { mtimeMs: stats.mtimeMs, mtimeDateMs, size: stats.size });
            return mod;
        } catch (err) {
            if (diagnostics) throw err;
            // Skip files we can't read (surfaced under trace: an unreadable VPK
            // is another way a mod silently drops out of the list).
            if (trace) modTrace(`scanFolder ${basename(folder)}: unreadable "${entry}": ${String(err)}`);
        }
    };

    // Bound filesystem work per folder to at most 8 concurrent stats via a
    // sliding worker pool while preserving exact directory order and reporting
    // the first failure in directory order during diagnostic scans.
    const maxConcurrency = Math.min(8, entries.length);
    if (maxConcurrency > 0) {
        const results = new Array<PromiseSettledResult<Mod | undefined>>(entries.length);
        let nextIndex = 0;
        const worker = async (): Promise<void> => {
            while (nextIndex < entries.length) {
                const idx = nextIndex++;
                try {
                    results[idx] = { status: 'fulfilled', value: await scanEntry(entries[idx]) };
                } catch (reason) {
                    results[idx] = { status: 'rejected', reason };
                }
            }
        };
        await Promise.all(Array.from({ length: maxConcurrency }, worker));
        for (const result of results) {
            if (result.status === 'rejected') throw result.reason;
            if (result.value) mods.push(result.value);
        }
    }

    return mods;
}

/** Diagnostics must never reconcile collisions, clean temporary files or heal metadata.
 * Includes reserved VPKs so their resources can suppress misleading attribution. */
export async function scanModsReadOnly(deadlockPath: string): Promise<Mod[]> {
    const root = join(deadlockPath, 'game/citadel');
    const folders = ['grimoire', 'addons', ...(await fs.readdir(root)).filter(name => /^addons[1-9]$/.test(name)).sort()];
    const scanned = await Promise.all([
        ...folders.map(folder => scanFolder(join(root, folder), true, true)),
        scanFolder(join(root, 'addons/.disabled'), false, true),
    ]);
    return scanned.flat().sort((a, b) => addonFolderIndex(a.path) * 100 + a.priority - (addonFolderIndex(b.path) * 100 + b.priority));
}

/**
 * Scan for all mods in both enabled and disabled folders (async).
 *
 * A pure read: it never renames, deletes, creates or writes metadata. The
 * repairs a scan used to make as a side effect live in healModFolders, which
 * runs inside the mutation lock.
 */
export async function scanMods(deadlockPath: string, options?: { enabledOnly?: boolean }): Promise<Mod[]> {
    // Scan every enabled addon folder (base citadel/addons plus any overflow
    // addons1, addons2, ...) and optionally the shared .disabled parking lot.
    // Scan roots include the priority root (citadel/grimoire) ahead of the
    // addon roots, so a mod the user marked Global stays visible and fully
    // manageable in the list instead of vanishing when it moves there.
    const { enabledRoots, disabledPath } = peekModFolders(deadlockPath);
    const folderTasks = enabledRoots.map((folder) => scanFolder(folder, true));
    if (!options?.enabledOnly) {
        folderTasks.push(scanFolder(disabledPath, false));
    }
    const scanned = await Promise.all(folderTasks);

    const mods = scanned.flat();

    // Sort by global load order: folder first (base, then addons1, addons2, ...),
    // then pakNN within a folder, so the list reflects real load priority.
    mods.sort(
        (a, b) =>
            addonFolderIndex(a.path) * 100 + a.priority - (addonFolderIndex(b.path) * 100 + b.priority)
    );

    if (modTraceEnabled()) {
        const enabled = mods.filter((m) => m.enabled).length;
        modTrace(`scanMods: ${mods.length} VPKs on disk (${enabled} enabled, ${mods.length - enabled} disabled)`);
        // fileName -> mod, so we can resolve a merge's recorded source filenames
        // against what's actually on disk right now (see reconciliation below).
        const byFileName = new Map(mods.map((m) => [m.fileName, m] as const));
        for (const m of mods) {
            const meta = getModMetadata(m.metaKey);
            const gb = meta?.gameBananaId ? `gb=${meta.gameBananaId}` : 'local';
            // Surface the flags that drive the renderer's own hide logic
            // (Installed.tsx visibleMods): merge output + Locker-managed VPKs.
            const flags: string[] = [];
            if (meta?.merged) flags.push(`merged(${meta.merged.sources.length}src)`);
            if (meta?.lockerCosmetics) flags.push('lockerCosmetics');
            if (meta?.lockerSounds) flags.push('lockerSounds');
            if (meta?.lockerColors) flags.push('lockerColors');
            if (meta?.lockerTrippySkins) flags.push('lockerTrippySkins');
            const flagStr = flags.length ? ` [${flags.join(',')}]` : '';
            modTrace(`  ${m.enabled ? 'ENABLED ' : 'disabled'} pri=${String(m.priority).padStart(2, '0')} ${gb} key=${m.metaKey} name="${meta?.modName ?? m.name}"${flagStr}`);
        }
        // Absorbed-source reconciliation. The Installed list hides disabled VPKs
        // that are folded into a merged mod, but it must not hide by filename
        // alone: pakNN slots are recycled, so a stale source filename can point
        // at an unrelated enabled mod. Log filename hits and classify whether
        // the current identity-aware renderer will hide them or keep them visible.
        const matchesAbsorbedSource = (
            hit: Mod,
            hitMeta: ReturnType<typeof getModMetadata>,
            src: import('../../../src/types/mod').MergedModSource
        ): boolean => {
            if (hit.enabled || hit.fileName !== src.fileName) return false;

            const sourceSha = src.sha256AtMergeTime?.toLowerCase();
            const hitSha = hitMeta?.sha256?.toLowerCase();
            if (sourceSha && hitSha) return sourceSha === hitSha;

            if (typeof src.gameBananaId === 'number' && typeof hitMeta?.gameBananaId === 'number') {
                if (src.gameBananaId !== hitMeta.gameBananaId) return false;
                if (
                    typeof src.gameBananaFileId === 'number' &&
                    typeof hitMeta.gameBananaFileId === 'number'
                ) {
                    return src.gameBananaFileId === hitMeta.gameBananaFileId;
                }
            }

            // Mirror Installed.tsx: a disabled VPK at the exact recorded source
            // filename is the absorbed source (enabled mods already excluded), so
            // fold it in unless sha/gbId proved a different mod.
            return true;
        };
        for (const m of mods) {
            const merged = getModMetadata(m.metaKey)?.merged;
            if (!merged) continue;
            for (const src of merged.sources) {
                const hit = byFileName.get(src.fileName);
                if (!hit) continue;
                const hitMeta = getModMetadata(hit.metaKey);
                const hitGb = hitMeta?.gameBananaId;
                const gbMismatch =
                    src.gameBananaId !== undefined && hitGb !== undefined && src.gameBananaId !== hitGb;
                const rendererHides = matchesAbsorbedSource(hit, hitMeta, src);
                const collision = !rendererHides && (hit.enabled || gbMismatch);
                modTrace(
                    `  ${rendererHides ? 'absorbed' : collision ? 'COLLIDE ' : 'VISIBLE '} merge="${merged.id}" source fileName=${src.fileName} (gb=${src.gameBananaId ?? 'local'}) ` +
                        `matches on-disk ${hit.enabled ? 'ENABLED' : 'disabled'} key=${hit.metaKey} (gb=${hitGb ?? 'local'}) -> renderer ${rendererHides ? 'hides it' : 'keeps it visible'}` +
                        (collision ? ' [filename collision protected by identity check]' : '')
                );
            }
        }
    }

    return mods;
}

let lastUntrustedPathWarned: string | null = null;

/**
 * The repairs scanMods used to make while reading: reconcile enabled/disabled
 * filename collisions, sweep stale staging temps, stamp the priorityMod flag on
 * Global VPKs that lack it, and drop metadata rows whose VPK is gone. All of it
 * writes, so it runs only inside the mutation lock (every non-exempt batch
 * heals before its own work, see withModMutationLock) or at startup through
 * healModFoldersExclusive. Idempotent.
 *
 * Skipped while a Launch Vanilla stash exists: user mods are parked outside the
 * scan roots, so the folders are not evidence of what is installed.
 * Returns the repaired inventory for immediate reuse inside the same mutation
 * lock. It becomes stale as soon as another operation changes the folders.
 */
export async function healModFolders(deadlockPath: string): Promise<Mod[] | undefined> {
    if (await readStash()) return;

    // Retry any deferred metadata reconciliation from an earlier unwritable-sidecar
    // failure before scanning, repairing priorityMod flags, or pruning orphans.
    // While recovery remains unresolved, skip mutating repairs and orphan pruning
    // so identities cannot stay swapped or get pruned.
    if (flushPendingMetadataRecoveries(deadlockPath) === 'failed') {
        console.warn('[mods] Pending metadata recovery could not be saved; skipping folder repairs and orphan prune.');
        return scanMods(deadlockPath);
    }

    const { addonsPath, enabledRoots, disabledPath } = peekModFolders(deadlockPath);
    await reconcileEnabledDisabledCollisions(addonsPath, disabledPath);
    await cleanupStaleModTemps([...enabledRoots, disabledPath]);
    const mods = await scanMods(deadlockPath);

    // Self-heal: an enabled user VPK living in the priority root must carry
    // the priorityMod flag, or the Global surfaces can't see it and the next
    // disable/enable silently demotes it to addons. Also adopts hand-placed
    // VPKs. (Reserved Locker-managed slots never reach this list.)
    // The metadata repairs here are best effort: a failed metadata write (a
    // transient EPERM from antivirus) must not fail the user's toggle.
    try {
        for (const m of mods) {
            if (!m.enabled || !isPriorityFolderPath(m.path)) continue;
            if (!getModMetadata(m.metaKey)?.priorityMod) {
                setModMetadata(m.metaKey, { priorityMod: true });
                modTrace(`healModFolders: healed missing priorityMod flag on ${m.metaKey}`);
            }
        }
    } catch (err) {
        console.error('[mods] healModFolders: priorityMod repair failed:', err);
    }

    // Self-heal metadata rows whose installed VPK is gone. Each mode prunes
    // its own sidecar, so the sandbox follows the same rules as the real install.
    // An empty scan only means the user has no mods when the Deadlock folder
    // is actually there. A configured path can stop resolving (Steam mid-update after a
    // reboot, a moved library, a drive that has not come up yet) and the scan
    // then reports zero mods rather than failing. Pruning against that deletes
    // every name, id, thumbnail and hero assignment the user has (reported
    // 2026-08-14: 26 mods reduced to "Pak01".."Pak31" after a PC restart).
    // gameinfo.gi is the discriminator: Steam ships it and nothing on the
    // install path writes one.
    const trustworthyScan = isValidDeadlockPath(deadlockPath);
    if (!trustworthyScan && deadlockPath !== lastUntrustedPathWarned) {
        // Once per path, not once per batch: a user whose gameinfo.gi is
        // genuinely missing (antivirus, partial verify) would otherwise drown
        // their own diagnostic report in this line.
        lastUntrustedPathWarned = deadlockPath;
        console.warn(
            `[Metadata] Skipping orphan prune: ${deadlockPath} has no game/citadel/gameinfo.gi, so this scan (${mods.length} VPKs) is not evidence of what is installed.`
        );
    }
    if (trustworthyScan) {
        // Prune against ALL scanned files (including managed VPKs) so we don't
        // wipe their metadata before they are filtered out of the list.
        try {
            pruneOrphanMetadata(new Set(mods.map((m) => m.metaKey)), deadlockPath);
        } catch (err) {
            console.error('[Metadata] Orphan prune failed:', err);
        }
    }
    return mods;
}

/** healModFolders as its own mutation batch, for startup: leftovers from a
 *  crash get repaired without waiting for the user's first toggle. */
export function healModFoldersExclusive(deadlockPath: string): Promise<void> {
    return withModMutationLock(async () => {}, { healPath: deadlockPath, allowPendingRecovery: true });
}

/**
 * scanMods behind any mutation in progress, for readers that want the
 * post-mutation state (get-mods). A lightweight queue entry: no running-game
 * probe, no change notification, and not refused by the Launch Vanilla window,
 * because it only reads. If the queue has not reached it within `waitMs` (a
 * long merge or import holds the lock), it reads right away instead and the
 * entry does nothing when its turn comes. Safe because a scan writes nothing.
 */
export function scanModsAfterMutations(deadlockPath: string, waitMs = 2000): Promise<Mod[]> {
    return new Promise((resolvePromise, reject) => {
        let state: 'waiting' | 'reading' | 'abandoned' = 'waiting';
        const timer = setTimeout(() => {
            if (state !== 'waiting') return;
            // Never abandon the queue while a filesystem+metadata rename
            // transaction is actively mutating files/metadata: keep waiting on
            // the queue so the read sees the post-transaction consistent state.
            if (activeFilesystemTransactions > 0) return;
            state = 'abandoned';
            if (hasPendingMetadataRecovery(deadlockPath)) {
                reject(new Error(PENDING_METADATA_RECOVERY_MESSAGE));
                return;
            }
            scanMods(deadlockPath).then(resolvePromise, reject);
        }, waitMs);
        const entry = async (): Promise<void> => {
            if (state !== 'waiting') return;
            state = 'reading';
            clearTimeout(timer);
            try {
                ensureMetadataRecoveryResolved(deadlockPath);
            } catch (err) {
                reject(err);
                return;
            }
            await scanMods(deadlockPath).then(resolvePromise, reject);
        };
        modMutationQueue = modMutationQueue.then(entry, entry);
    });
}

/** Remove staging temps an earlier run left behind (see isStaleModTemp). The
 *  scan skips them, but each is a full-size archive, and a merge's manifest may
 *  be half-written when its rebuild was interrupted. Always logged, NOT gated
 *  on verboseModTrace, so it surfaces in any diagnostic. */
async function cleanupStaleModTemps(folders: string[]): Promise<void> {
    let removed = 0;
    for (const folder of folders) {
        if (!existsSync(folder)) continue;
        let entries: string[];
        try {
            entries = await fs.readdir(folder);
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (!isStaleModTemp(entry)) continue;
            try {
                await fs.unlink(join(folder, entry));
                removed++;
            } catch {
                /* best-effort: retried on the next scan */
            }
        }
    }
    if (removed > 0) {
        console.log(`[mods] removed ${removed} stale staging temp(s) left by an earlier run`);
    }
}

async function reconcileEnabledDisabledCollisions(
    addonsPath: string,
    disabledPath: string
): Promise<void> {
    if (!existsSync(addonsPath) || !existsSync(disabledPath)) return;

    const [enabledEntries, disabledEntries] = await Promise.all([
        listPrimaryVpkFiles(addonsPath),
        listPrimaryVpkFiles(disabledPath),
    ]);
    const enabledByName = new Map(enabledEntries.map((entry) => [entry.toLowerCase(), entry]));

    // Names already present in .disabled (lowercased). Kept current as we rename
    // so two collisions healed in one pass can't be given the same new name.
    const takenDisabledNames = new Set(disabledEntries.map((entry) => entry.toLowerCase()));

    for (const disabledEntry of disabledEntries) {
        const enabledEntry = enabledByName.get(disabledEntry.toLowerCase());
        if (!enabledEntry) continue;

        const identical = await sameCanonicalContents(
            join(addonsPath, enabledEntry),
            join(disabledPath, disabledEntry)
        );
        if (identical) {
            await deleteVpkSet(join(disabledPath, disabledEntry));
            console.warn(
                `[mods] Removed duplicate disabled VPK for ${enabledEntry}: ${disabledEntry}`
            );
            continue;
        }

        // Contents differ, so keep both, but the disabled copy must lose the
        // bare-filename id namespace it shares with the base-folder file. Give it
        // a free-form name (exactly as disableMod does) rather than a scarce pakNN
        // slot: disabled VPKs aren't loaded by the engine, so they need no
        // load-order number, and the free-form namespace has no 99-slot cap.
        // (The old pakNN allocator scanned only base addons + .disabled and threw
        // the 990 "enable limit" here once the base folder was full - which is the
        // norm for anyone who has spilled into overflow folders. Because that throw
        // happened before the heal completed, the collision never cleared and every
        // get-mods/get-conflicts/launch scan failed permanently.)
        const metadata = getModMetadata(enabledEntry);
        const owner = await getCollisionMetadataOwner(metadata?.sha256, join(disabledPath, disabledEntry));
        const preferredName = metadata?.modName ?? metadata?.sourceFileName ?? metadata?.variantLabel;
        const renamedFileName = makeDisabledFileName(disabledEntry, takenDisabledNames, preferredName);
        await withFilesystemTransaction(async () => {
            await renameVpkSet(join(disabledPath, disabledEntry), join(disabledPath, renamedFileName));
            takenDisabledNames.add(renamedFileName.toLowerCase());
            moveCollisionMetadata(enabledEntry, renamedFileName, owner, metadata);
        });
        console.warn(
            `[mods] Renamed conflicting disabled VPK ${disabledEntry} to ${renamedFileName}; contents differ from enabled copy.`
        );
    }
}

async function listPrimaryVpkFiles(folder: string): Promise<string[]> {
    const entries = await fs.readdir(folder, { withFileTypes: true });
    return entries
        .filter((entry) => entry.isFile() && isDeadlockModVpk(entry.name))
        .map((entry) => entry.name);
}

function isDeadlockModVpk(fileName: string): boolean {
    return fileName.toLowerCase().endsWith('_dir.vpk');
}

async function sameFileContents(leftPath: string, rightPath: string): Promise<boolean> {
    const comparison = await compareFileContents(leftPath, rightPath);
    return comparison.matches;
}

/**
 * Embed-aware duplicate check for the enabled/disabled collision heal. Two
 * copies of the same mod can carry different LIVE bytes once either has been
 * (re-)imprinted, so a raw byte compare (which size-fast-fails) would keep a
 * genuine duplicate around under a renamed disabled file. When either side
 * carries an embedded original identity, compare CANONICAL identities instead:
 * equal original sha256 means the same mod. This is the same axis
 * getCollisionMetadataOwner below resolves against, so the "is it a duplicate"
 * and "who owns the metadata" decisions can no longer disagree. Files with no
 * embed on either side keep the cheap live-bytes compare, exactly the
 * pre-imprint behavior.
 */
async function sameCanonicalContents(leftPath: string, rightPath: string): Promise<boolean> {
    // Cheap probe (cached dir parse + one small entry read): the same test
    // resolveVpkIdentity uses to decide embed vs live.
    const leftEmbed = carryForwardOriginalIdentity(readEmbeddedAddonInfo(leftPath) ?? undefined);
    const rightEmbed = carryForwardOriginalIdentity(readEmbeddedAddonInfo(rightPath) ?? undefined);
    if (!leftEmbed && !rightEmbed) {
        return sameFileContents(leftPath, rightPath);
    }
    // At least one side is imprinted: fall back to a live whole-file hash only
    // for a side without an embed (its live hash IS its canonical identity).
    const leftSha = leftEmbed?.sha256 ?? (await resolveVpkIdentity(leftPath)).sha256;
    const rightSha = rightEmbed?.sha256 ?? (await resolveVpkIdentity(rightPath)).sha256;
    return leftSha === rightSha;
}

function moveCollisionMetadata(
    enabledFileName: string,
    renamedFileName: string,
    owner: CollisionMetadataOwner,
    metadata: ReturnType<typeof getModMetadata>
): void {
    removeModMetadata(renamedFileName);
    if (owner !== 'disabled' || !metadata) return;

    setModMetadata(renamedFileName, metadata);
    removeModMetadata(enabledFileName);
}

async function getCollisionMetadataOwner(
    sha256: string | undefined,
    disabledPath: string
): Promise<CollisionMetadataOwner> {
    if (!sha256) return 'enabled';

    // Resolve to the canonical (original) hash so a tagged disabled VPK still
    // matches the stored original sha256; untagged files resolve to their live
    // hash, exactly as before embeds existed.
    const disabledHash = await resolveVpkIdentity(disabledPath);
    return disabledHash.sha256.toLowerCase() === sha256.toLowerCase() ? 'disabled' : 'enabled';
}

/**
 * Move a mod to a folder under an explicit destination filename, migrating its
 * metadata to follow the rename. Callers compute a collision-free destination
 * (enableMod picks a free pakNN slot; disableMod mints a free-form unique name),
 * so this is a straight rename - no slot-conflict healing needed here.
 *
 * `rememberPriority`, set on disable, is folded into the atomic post-rename
 * metadata batch so it travels with the migrated entry and can be restored on
 * the next enable.
 */
async function moveModToFolderAs(
    deadlockPath: string,
    targetMod: Mod,
    destinationFolder: string,
    destinationFileName: string,
    enabled: boolean,
    rememberPriority?: number,
    metadataPatch?: Partial<ModMetadata>,
    opts?: { skipSafetyCheck?: boolean }
): Promise<Mod> {
    if (enabled && !opts?.skipSafetyCheck) {
        await assertVpkSafety(targetMod.path, { name: getModMetadata(targetMod.metaKey)?.modName ?? targetMod.name });
    }

    await fs.mkdir(destinationFolder, { recursive: true });
    const destinationPath = join(destinationFolder, destinationFileName);
    const destEntries = await fs.readdir(destinationFolder);
    const sameFolder = resolve(dirname(targetMod.path)).toLowerCase() === resolve(destinationFolder).toLowerCase();
    const sourceOwnLower = new Set<string>();
    if (sameFolder) {
        sourceOwnLower.add(targetMod.fileName.toLowerCase());
        for (const chunk of findChunkSiblingNames(targetMod.fileName, destEntries)) {
            sourceOwnLower.add(chunk.toLowerCase());
        }
    }
    const targetLower = destinationFileName.toLowerCase();
    if (destEntries.some((entry) => entry.toLowerCase() === targetLower && !sourceOwnLower.has(entry.toLowerCase()))) {
        throw new Error(`Destination slot already occupied: ${destinationFileName}`);
    }
    for (const existingChunk of findChunkSiblingNames(destinationFileName, destEntries)) {
        if (!sourceOwnLower.has(existingChunk.toLowerCase())) {
            throw new Error(`Destination slot already occupied: ${existingChunk}`);
        }
    }

    const destMetaKey = metaKeyFor(destinationPath);
    const patch: Partial<ModMetadata> | undefined = rememberPriority != null
        ? { ...(metadataPatch ?? {}), lastPriority: rememberPriority }
        : metadataPatch;

    await withFilesystemTransaction(async () => {
        await renameVpkSet(targetMod.path, destinationPath);

        if (patch || destMetaKey !== targetMod.metaKey) {
            try {
                if (patch) {
                    applyModMetadataBatch(
                        destMetaKey !== targetMod.metaKey ? [{ from: targetMod.metaKey, to: destMetaKey }] : [],
                        [{ key: destMetaKey, patch }]
                    );
                } else {
                    migrateModMetadata([{ from: targetMod.metaKey, to: destMetaKey }]);
                }
            } catch (err) {
                try {
                    await renameVpkSet(destinationPath, targetMod.path);
                } catch (rollbackErr) {
                    const actualPath = rollbackErr instanceof PartialVpkSetRenameError
                        ? rollbackErr.primaryActualPath
                        : destinationPath;
                    if (actualPath !== targetMod.path) {
                        reconcileStrandedMetadata(deadlockPath, [{ from: targetMod.path, actualPath }]);
                    }
                    const msg = err instanceof Error ? err.message : String(err);
                    const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
                    throw new PartialSingleMoveError(
                        `${msg} (filesystem rollback failed: ${rbMsg})`,
                        actualPath,
                        rollbackErr
                    );
                }
                throw err;
            }
        }
    });

    return {
        ...targetMod,
        id: generateModId(destMetaKey),
        fileName: destinationFileName,
        metaKey: destMetaKey,
        enabled,
        priority: parseVpkPriority(destinationFileName) ?? targetMod.priority,
        path: destinationPath,
    };
}

interface AllocatedSlot {
    /** Absolute path of the chosen addon folder (base citadel/addons or an
     *  overflow citadel/addonsN). */
    folder: string;
    /** pakNN_dir.vpk name for the chosen free slot in that folder. */
    fileName: string;
}

/**
 * Find a free enabled (pakNN) slot, walking the base addons folder first then
 * each existing overflow folder in order, minting a new overflow folder (and
 * patching gameinfo.gi to add its Game path) only when all are full. Per Model A
 * the earlier folder is higher priority, so filling base-first keeps the densest
 * load order. Throws ENABLE_LIMIT_MESSAGE at the MAX_ADDON_FOLDERS cap.
 *
 * `preferred` slot numbers (a remembered last-priority, a mod's own legacy pakNN)
 * are honored only in the base folder. `disabledForbidden` are pakNN held by
 * .disabled files; the base folder must avoid them because base + .disabled share
 * the bare-filename id namespace (overflow folders are folder-namespaced, so they
 * don't). Shared by enableMod and allocateEnabledVpkPath.
 */
async function allocateSlot(
    deadlockPath: string,
    opts: {
        disabledForbidden: Set<number>;
        preferred: Array<number | undefined>;
        reservedByFolder?: Map<string, Set<number>>;
    }
): Promise<AllocatedSlot> {
    const folders = getAddonFolderPaths(deadlockPath);
    for (let i = 0; i < folders.length; i++) {
        const folder = folders[i];
        const used = await folderPakNumbers(folder);
        const extra = opts.reservedByFolder?.get(folder);
        const forbidden = new Set<number>([
            ...used,
            ...(i === 0 ? opts.disabledForbidden : []),
            ...(extra ?? []),
        ]);
        const preferred = i === 0 ? opts.preferred : [];
        let slot: number;
        try {
            slot = pickEnableSlot(forbidden, preferred);
        } catch {
            continue; // this folder is full; try the next
        }
        return { folder, fileName: `pak${String(slot).padStart(2, '0')}_dir.vpk` };
    }

    // Every existing folder is full: spill into a fresh overflow folder. Add it
    // to gameinfo BEFORE the caller writes a VPK in, or the engine won't load it.
    // createNextOverflowFolder returns null once the MAX_ADDON_FOLDERS cap is hit.
    const overflowFolder = createNextOverflowFolder(deadlockPath);
    if (!overflowFolder) {
        throw new Error(ENABLE_LIMIT_MESSAGE);
    }
    const status = fixGameinfo(deadlockPath);
    if (!status.configured) {
        throw new Error(
            `Couldn't add the overflow mod folder to gameinfo.gi${status.message ? `: ${status.message}` : ''}. ` +
                'Open Settings and use Fix Configuration, then try again.'
        );
    }
    return { folder: overflowFolder, fileName: `pak${String(MIN_VPK_PRIORITY).padStart(2, '0')}_dir.vpk` };
}

/**
 * Absolute path a brand-new ENABLED VPK should be written to (custom local
 * import, merge output), honoring the multi-folder overflow model so the create
 * still succeeds when the base addons folder is full: this spills into overflow
 * folders and mints a new one at capacity. Throws ENABLE_LIMIT_MESSAGE at the cap.
 *
 * The caller writes the VPK to this path and then keys its metadata by
 * metaKeyFor(path), since an overflow destination uses a folder-prefixed key.
 */
export async function allocateEnabledVpkPath(deadlockPath: string): Promise<string> {
    await syncRunningGameModSnapshotFromMods(await scanMods(deadlockPath));
    const disabledForbidden = await folderPakNumbers(getDisabledPath(deadlockPath));
    const { folder, fileName } = await allocateSlot(deadlockPath, { disabledForbidden, preferred: [] });
    return join(folder, fileName);
}

/**
 * Install a built or extracted VPK into an ENABLED slot and return its path.
 * `replacePath` overwrites one of our own earlier imports in place instead.
 *
 * The bytes are staged and inspected before a slot is chosen: review can take
 * minutes, and a slot allocated ahead of it is free on disk the whole time, so
 * a concurrent import or enable would take it. Allocating and renaming in one
 * locked step leaves no window and no placeholder VPK in a game folder.
 */
export async function installEnabledVpk(deadlockPath: string, sourcePath: string, replacePath?: string): Promise<string> {
    const staged = modTempPath(replacePath ? dirname(replacePath) : getAddonsPath(deadlockPath), 'install');
    try {
        await fs.copyFile(sourcePath, staged);
        await assertVpkSafety(staged, { context: 'installation', name: basename(sourcePath) });
        return await withModMutationLock(async () => {
            const destPath = replacePath ?? await allocateEnabledVpkPath(deadlockPath);
            if (replacePath && existsSync(replacePath)) {
                const metadata = getModMetadata(metaKeyFor(replacePath));
                await captureModBackup(replacePath, isPriorityFolderPath(replacePath)
                    ? { ...metadata, priorityMod: true }
                    : metadata);
            }
            await fs.rename(staged, destPath);
            moveSafetySnapshot(staged, destPath);
            return destPath;
        }, { healPath: deadlockPath });
    } finally {
        await fs.unlink(staged).catch(() => {});
    }
}

/**
 * Message for a full priority root. Distinct from ENABLE_LIMIT_MESSAGE because
 * the remedy is different (un-Global something, not disable something) and
 * because the priority root has no overflow: it is one folder with one
 * SearchPaths line, and minting siblings would mean rewriting gameinfo for what
 * is meant to be a small curated set.
 */
export const PRIORITY_LIMIT_MESSAGE =
    'You can have at most 95 Global mods. Remove one from Global to make room.';

/**
 * Find a free user slot in the priority root. Slots below PRIORITY_FIRST_SLOT
 * belong to the Locker's managed VPKs and are never handed out, which is also
 * what keeps those artifacts loading ahead of user Global mods.
 */
/**
 * Ensure gameinfo.gi mounts citadel/grimoire before placing a user priority
 * VPK into it when addons are already configured. Mirrors Locker's strict
 * mount check so addons-only installs don't silently leave re-enabled or
 * newly promoted priority mods unloaded.
 */
function ensurePriorityMountConfigured(deadlockPath: string): void {
    if (getGameinfoStatus(deadlockPath, { requireGrimoireMount: true }).configured) return;
    if (!getGameinfoStatus(deadlockPath).configured) return;
    const status = fixGameinfo(deadlockPath);
    if (!status.configured) {
        throw new Error(
            `Couldn't add the priority mod folder to gameinfo.gi${status.message ? `: ${status.message}` : ''}. ` +
                'Open Settings and use Fix Configuration, then try again.'
        );
    }
}

async function allocatePrioritySlot(deadlockPath: string): Promise<AllocatedSlot> {
    const folder = getGrimoirePath(deadlockPath);
    const used = await folderPakNumbers(folder);
    for (let slot = PRIORITY_FIRST_SLOT; slot <= MAX_VPK_PRIORITY; slot++) {
        if (!used.has(slot)) {
            ensurePriorityMountConfigured(deadlockPath);
            return { folder, fileName: `pak${String(slot).padStart(2, '0')}_dir.vpk` };
        }
    }
    throw new Error(PRIORITY_LIMIT_MESSAGE);
}

/**
 * Move a batch of mods into or out of the priority root atomically under one
 * mutation lock. Preflights existence, running-game locks, VPK safety, and
 * slot allocation before touching disk, moves all files via temp staging, then
 * commits all metadata migrations and priority flags in a single atomic save.
 * If the metadata save fails, mod-metadata.json on disk is untouched and only
 * the filesystem moves need rollback.
 */
export function setModsPriorityFolder(deadlockPath: string, modIds: string[], priority: boolean): Promise<Mod[]> {
    return withModMutationLock(async (inventory) => {
        const uniqueIds = [...new Set(modIds)];
        const mods = inventory ?? await scanMods(deadlockPath);
        if (uniqueIds.length === 0) return mods;
        await syncRunningGameModSnapshotFromMods(mods);

        const byId = new Map(mods.map((mod) => [mod.id, mod]));
        const targets = uniqueIds.map((id) => {
            const mod = byId.get(id);
            if (!mod) throw new Error(`Mod not found: ${id}`);
            return mod;
        });

        const movingTargets = targets.filter((mod) => mod.enabled && isPriorityFolderPath(mod.path) !== priority);
        const metaOnlyTargets = targets.filter((mod) => !mod.enabled || isPriorityFolderPath(mod.path) === priority);

        // Preflight every moving target before mutating any file or metadata row.
        if (movingTargets.length > 0) {
            assertCanMoveLoadedGameMods(movingTargets);
            for (const target of movingTargets) {
                await assertVpkSafety(target.path, {
                    name: getModMetadata(target.metaKey)?.modName ?? target.name,
                });
            }
            // A safety prompt can outlive the running-state sample taken on entry:
            // refresh the running scope and reassert before touching disk.
            await beginModMutationRunningScope();
            await syncRunningGameModSnapshotFromMods(mods);
            assertCanMoveLoadedGameMods(movingTargets);
        }

        const plannedMoves: Array<{ target: Mod; toPath: string }> = [];
        if (movingTargets.length > 0) {
            if (priority) {
                const folder = getGrimoirePath(deadlockPath);
                const used = await folderPakNumbers(folder);
                const freeSlots: AllocatedSlot[] = [];
                for (let slot = PRIORITY_FIRST_SLOT; slot <= MAX_VPK_PRIORITY && freeSlots.length < movingTargets.length; slot++) {
                    if (!used.has(slot)) {
                        freeSlots.push({ folder, fileName: `pak${String(slot).padStart(2, '0')}_dir.vpk` });
                    }
                }
                if (freeSlots.length < movingTargets.length) {
                    throw new Error(PRIORITY_LIMIT_MESSAGE);
                }
                ensurePriorityMountConfigured(deadlockPath);
                await fs.mkdir(folder, { recursive: true });
                for (let i = 0; i < movingTargets.length; i++) {
                    plannedMoves.push({
                        target: movingTargets[i],
                        toPath: join(freeSlots[i].folder, freeSlots[i].fileName),
                    });
                }
            } else {
                const disabledForbidden = await folderPakNumbers(getDisabledPath(deadlockPath));
                const reservedByFolder = new Map<string, Set<number>>();
                for (const target of movingTargets) {
                    const destination = await allocateSlot(deadlockPath, {
                        disabledForbidden,
                        preferred: [getModMetadata(target.metaKey)?.lastPriority],
                        reservedByFolder,
                    });
                    const slotNum = parseVpkPriority(destination.fileName);
                    if (slotNum !== null) {
                        const set = reservedByFolder.get(destination.folder) ?? new Set<number>();
                        set.add(slotNum);
                        reservedByFolder.set(destination.folder, set);
                    }
                    await fs.mkdir(destination.folder, { recursive: true });
                    plannedMoves.push({
                        target,
                        toPath: join(destination.folder, destination.fileName),
                    });
                }
            }
        }

        const moves = plannedMoves.map(({ target, toPath }) => ({ from: target.path, to: toPath }));
        const migrations = plannedMoves.map(({ target, toPath }) => ({
            from: target.metaKey,
            to: metaKeyFor(toPath),
        }));
        const patches = [
            ...plannedMoves.map(({ toPath }) => ({
                key: metaKeyFor(toPath),
                patch: { priorityMod: priority ? true : undefined },
            })),
            ...metaOnlyTargets.map((target) => ({
                key: target.metaKey,
                patch: { priorityMod: priority ? true : undefined },
            })),
        ];

        await withFilesystemTransaction(async () => {
            if (moves.length > 0) {
                try {
                    await renameVpkSetsViaTemp(moves);
                } catch (err) {
                    if (err instanceof PartialVpkMoveError) {
                        reconcileStrandedMetadata(deadlockPath, err.survivingPaths);
                    }
                    throw err;
                }
            }

            try {
                applyModMetadataBatch(migrations, patches);
            } catch (err) {
                if (moves.length > 0) {
                    const rollbackMoves = moves.map(({ from, to }) => ({ from: to, to: from }));
                    try {
                        await renameVpkSetsViaTemp(rollbackMoves);
                    } catch (rollbackErr) {
                        // Rollback did not restore every file to its original path;
                        // reconcile metadata to the actual surviving paths so a later
                        // heal cannot prune surviving mods.
                        const survivingAfterRollback = rollbackErr instanceof PartialVpkMoveError
                            ? moves.map(({ from, to }) => {
                                const entry = rollbackErr.finalLocations.find((loc) => loc.from === to);
                                return { from, actualPath: entry ? entry.actualPath : to };
                            }).filter(({ from, actualPath }) => actualPath !== from)
                            : moves.map(({ from, to }) => ({ from, actualPath: to }));
                        reconcileStrandedMetadata(deadlockPath, survivingAfterRollback);
                        const msg = err instanceof Error ? err.message : String(err);
                        const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
                        throw new Error(`${msg} (filesystem rollback failed: ${rbMsg})`, { cause: rollbackErr });
                    }
                }
                throw err;
            }
        });

        for (const { target, toPath } of plannedMoves) {
            modTrace(`priority: "${target.name}" ${target.metaKey} -> ${metaKeyFor(toPath)} (global=${priority})`);
        }
        return scanMods(deadlockPath);
    }, { healPath: deadlockPath });
}

/**
 * Move a mod into or out of the priority root (the "Global" affordance).
 *
 * The metadata flag is the source of truth rather than the current folder,
 * because a disabled mod lives in .disabled/ and has no folder to read: without
 * the flag, disabling a Global mod and re-enabling it would silently demote it
 * back to citadel/addons. enableModImpl consults the flag for exactly that
 * reason.
 *
 * A disabled mod can still be marked Global; the flag is recorded and the move
 * happens on the next enable.
 */
export function setModPriorityFolder(deadlockPath: string, modId: string, priority: boolean): Promise<Mod> {
    return withModMutationLock(() => setModPriorityFolderUnlocked(deadlockPath, modId, priority), { healPath: deadlockPath });
}

/** Unlocked priority move, for use only inside a runExclusiveModMutation batch. */
export async function setModPriorityFolderUnlocked(deadlockPath: string, modId: string, priority: boolean): Promise<Mod> {
    if (hasPendingMetadataRecovery(deadlockPath)) {
        throw new Error(PENDING_METADATA_RECOVERY_MESSAGE);
    }
    const mods = await scanMods(deadlockPath);
    await syncRunningGameModSnapshotFromMods(mods);
    const target = mods.find((m) => m.id === modId);
    if (!target) throw new Error(`Mod not found: ${modId}`);

    const alreadyThere = isPriorityFolderPath(target.path);
    if (alreadyThere === priority) {
        // Folder already correct; just make sure the flag agrees so a
        // later disable/enable round trip preserves the choice.
        setModMetadata(target.metaKey, { priorityMod: priority ? true : undefined });
        return target;
    }

    // Refuse before touching metadata: writing the flag first would let a
    // remove blocked by this guard clear the flag while the VPK stays in
    // the priority root, stranding an unflagged Global mod (invisible to
    // the Global surfaces, demoted to addons on its next enable).
    if (target.enabled) {
        assertCanMoveLoadedGameMod(target);
    }

    if (!target.enabled) {
        // Nothing to move: the file is parked in .disabled/ under a
        // free-form name. The flag alone decides where the next enable
        // puts it.
        setModMetadata(target.metaKey, { priorityMod: priority ? true : undefined });
        return target;
    }

    await assertVpkSafety(target.path, {
        name: getModMetadata(target.metaKey)?.modName ?? target.name,
    });
    // A safety prompt can outlive the running-state sample taken on entry:
    // refresh the running scope and reassert before allocating or moving files.
    await beginModMutationRunningScope();
    await syncRunningGameModSnapshotFromMods(mods);
    assertCanMoveLoadedGameMod(target);

    let destination: AllocatedSlot;
    if (priority) {
        destination = await allocatePrioritySlot(deadlockPath);
    } else {
        const disabledForbidden = await folderPakNumbers(getDisabledPath(deadlockPath));
        destination = await allocateSlot(deadlockPath, {
            disabledForbidden,
            preferred: [getModMetadata(target.metaKey)?.lastPriority],
        });
    }

    // Keep placement and metadata atomic: rename first, then migrate the row
    // and update priorityMod in one atomic applyModMetadataBatch save. If the
    // metadata save fails, moveModToFolderAs rolls back the rename (and
    // reconciles or queues recovery if the reverse rename itself fails).
    const moved = await moveModToFolderAs(
        deadlockPath,
        target,
        destination.folder,
        destination.fileName,
        true,
        undefined,
        { priorityMod: priority ? true : undefined },
        { skipSafetyCheck: true }
    );
    modTrace(
        `priority: "${target.name}" ${target.metaKey} -> ${moved.metaKey} (global=${priority})`
    );
    return moved;
}


/**
 * Serialize every mod-folder mutation (enable / disable / delete / reorder /
 * priority) through one in-process queue.
 *
 * Each mutation scans the addons + .disabled folders, picks a free pakNN slot,
 * and renames files. Running two at once (rapid Locker/Installed toggling) raced
 * on slot allocation: both `scanMods` saw the same free slot, both `allocateSlot`
 * returned it, and the second `fs.rename` clobbered the first, so a mod the UI
 * still showed enabled had no VPK in addons (#bugs: toggling "disabled a lot of
 * them without replacing them with the mods i turned on"; "addons folder does not
 * reflect what is shown"). Also, a mod's id is derived from its filename, which a
 * move changes, so concurrent ops worked off stale ids. The queue makes each op
 * observe a consistent folder state and allocate non-colliding slots.
 *
 * Non-reentrant: a locked function must NOT call another locked one (it would
 * wait on a queue slot it already holds). The one internal cross-call,
 * swapModPriority -> reorder, goes through the unlocked reorderModsImpl.
 *
 * While Launch Vanilla has user mods parked, every batch refuses when it reaches
 * the front of the queue (the files it would act on are not where the scan
 * expects). Only the restore, which `exemptFromVanillaWindow` marks, runs.
 *
 * scanMods is a pure read, so the repairs it used to make live in
 * healModFolders. A batch that names its deadlock folder in `healPath` runs
 * them before `fn`, with nothing else touching the folders.
 */
let modMutationQueue: Promise<unknown> = Promise.resolve();
export interface ModMutationOptions {
    exemptFromVanillaWindow?: boolean;
    healPath?: string;
    allowPendingRecovery?: boolean;
}
function withModMutationLock<T>(fn: (healedMods?: Mod[]) => Promise<T>, opts: ModMutationOptions = {}): Promise<T> {
    const settings = loadSettings();
    const activePath = getActiveDeadlockPath(settings);
    // Compute the game-running state once per locked batch and park it for the
    // duration, so applyProfile's per-mod snapshot syncs don't each spawn a
    // pgrep/tasklist (turning N+M+2 spawns into 1).
    const scoped = async (): Promise<T> => {
        // A queued settings change may have changed the installation or sidecar.
        const current = loadSettings();
        if (current.devMode !== settings.devMode || getActiveDeadlockPath(current) !== activePath) {
            throw new Error('The active mod installation changed. Please try again.');
        }
        if (!opts.exemptFromVanillaWindow && isVanillaWindowActive()) {
            throw new Error(VANILLA_WINDOW_LOCK_MESSAGE);
        }
        const root = opts.healPath ?? activePath;
        if (root) assertSteamIdle(root);
        await beginModMutationRunningScope();
        try {
            const recoveryPath = opts.healPath || activePath;
            if (recoveryPath) {
                // Never heal or renumber a VPK that still belongs to a
                // partially published multi-file transaction.
                await new CompLockTransaction(recoveryPath).recover();
            }
            const recoveryStatus = recoveryPath
                ? flushPendingMetadataRecoveries(recoveryPath)
                : 'clean';
            if (recoveryStatus === 'failed' && !opts.allowPendingRecovery) {
                throw new Error(PENDING_METADATA_RECOVERY_MESSAGE);
            }
            const healedMods = opts.healPath ? await healModFolders(opts.healPath) : undefined;
            if (recoveryPath && !opts.allowPendingRecovery) {
                if (recoveryStatus === 'recovered') {
                    throw new Error(RECOVERED_METADATA_STALE_TARGETS_MESSAGE);
                }
                if (hasPendingMetadataRecovery(recoveryPath)) {
                    throw new Error(PENDING_METADATA_RECOVERY_MESSAGE);
                }
            }
            return await fn(healedMods);
        } finally {
            endModMutationRunningScope();
            notifyModChanges();
        }
    };
    const run = modMutationQueue.then(scoped, scoped);
    // Keep the chain alive regardless of this op's outcome, so one rejection
    // doesn't poison every operation queued behind it.
    modMutationQueue = run.then(
        () => undefined,
        () => undefined
    );
    return run;
}

/**
 * Enable a mod by moving it from disabled to addons folder (async)
 */
export function enableMod(deadlockPath: string, modId: string): Promise<Mod> {
    return withModMutationLock(() => enableModImpl(deadlockPath, modId), { healPath: deadlockPath });
}

/**
 * Run `fn` as ONE exclusive mod-folder mutation: it holds the mutation queue for
 * its whole duration, so a multi-step batch (notably applyProfile's disable ->
 * enable -> reorder sequence) executes atomically and cannot interleave with a
 * Locker toggle that would rename files mid-batch and invalidate the batch's
 * scan ids. Before this, applyProfile took the lock per sub-call, so a toggle
 * landing in a gap left it operating on stale ids -> "Mod not found" aborted the
 * apply partway and dropped every mod after it (#bugs: profile apply "dropped
 * like 5 mods", "reapplying bugged it again").
 *
 * `fn` MUST call the *Unlocked variants below, never the exported locked
 * enableMod/disableMod/reorderMods: those would re-enter the queue this batch
 * already holds and deadlock.
 */
export function runExclusiveModMutation<T>(fn: () => Promise<T>, opts?: ModMutationOptions): Promise<T> {
    return withModMutationLock(fn, opts);
}

/** Unlocked enable, for use only inside a runExclusiveModMutation batch. */
export function enableModUnlocked(deadlockPath: string, modId: string): Promise<Mod> {
    return enableModImpl(deadlockPath, modId);
}

/** Unlocked disable, for use only inside a runExclusiveModMutation batch. */
export function disableModUnlocked(deadlockPath: string, modId: string): Promise<Mod> {
    return disableModImpl(deadlockPath, modId);
}

/** Unlocked reorder, for use only inside a runExclusiveModMutation batch.
 *  Resolves to the new metaKey of every mod it moved, keyed by the old one. */
export function reorderModsUnlocked(deadlockPath: string, orderedIds: string[]): Promise<Map<string, string>> {
    return reorderModsImpl(deadlockPath, orderedIds);
}

/**
 * Apply a set of disables and enables as ONE atomic batch (the Locker skin
 * randomizer's apply step). Disables run BEFORE enables, on disjoint id sets, so
 * the snapshot ids stay valid across both passes - the same ordering and
 * reasoning as applyProfile (which also frees slots before claiming them). The
 * whole sequence holds the mutation queue, so a stray Locker toggle can't slip
 * in, rename files, and invalidate the ids mid-batch.
 *
 * Per-mod failures are caught and counted, never rethrown: one locked VPK (game
 * running, antivirus, our own readers) must not abort the rest of the batch. Ids
 * not present in the current scan are skipped (the caller's renderer view may be
 * a beat stale). No reorder pass: the randomizer enables exactly one skin per
 * hero, and different heroes write different files, so the result has no
 * file-collision load-order to resolve.
 */
export function setModsEnabledBatch(
    deadlockPath: string,
    payload: { enable: string[]; disable: string[] }
): Promise<{ enabled: number; disabled: number; failures: string[] }> {
    return runExclusiveModMutation(async () => {
        const enable = new Set(payload.enable);
        const disable = new Set(payload.disable);
        let enabled = 0;
        let disabled = 0;
        const failures: string[] = [];

        // Fail fast when the game is running and a mod we'd disable is loaded:
        // the per-mod catch below swallows lock errors (so one stuck file can't
        // abort the batch), which would otherwise turn a game-running shuffle
        // into a silent no-op reported as success. Assert upfront so the
        // standard game-running warning surfaces instead. Mirrors applyProfile.
        const current = await scanMods(deadlockPath);
        await syncRunningGameModSnapshotFromMods(current);
        assertCanMoveLoadedGameMods(current.filter((m) => m.enabled && disable.has(m.id)));
        // Review every incoming mod before any file moves, so prompts are
        // answered while the current loadout is intact. A mod that fails the
        // gate is dropped here so the enable pass does not ask about it again.
        for (const mod of current) {
            if (!enable.has(mod.id)) continue;
            try {
                await assertVpkSafety(mod.path, { name: getModMetadata(mod.metaKey)?.modName || mod.name });
            } catch (err) {
                enable.delete(mod.id);
                failures.push(`enable ${mod.id}: ${String(err)}`);
                console.warn(`[randomize] enable refused (continuing): ${mod.id}: ${String(err)}`);
            }
        }

        for (const modId of disable) {
            if (hasPendingMetadataRecovery(deadlockPath)) {
                throw new Error(PENDING_METADATA_RECOVERY_MESSAGE);
            }
            try {
                await disableModUnlocked(deadlockPath, modId);
                disabled++;
            } catch (err) {
                if (hasPendingMetadataRecovery(deadlockPath)) {
                    throw new Error(PENDING_METADATA_RECOVERY_MESSAGE, { cause: err });
                }
                failures.push(`disable ${modId}: ${String(err)}`);
                console.warn(`[randomize] disable failed (continuing): ${modId}: ${String(err)}`);
            }
        }
        for (const modId of enable) {
            if (hasPendingMetadataRecovery(deadlockPath)) {
                throw new Error(PENDING_METADATA_RECOVERY_MESSAGE);
            }
            try {
                await enableModUnlocked(deadlockPath, modId);
                enabled++;
            } catch (err) {
                if (hasPendingMetadataRecovery(deadlockPath)) {
                    throw new Error(PENDING_METADATA_RECOVERY_MESSAGE, { cause: err });
                }
                failures.push(`enable ${modId}: ${String(err)}`);
                console.warn(`[randomize] enable failed (continuing): ${modId}: ${String(err)}`);
            }
        }
        if (failures.length > 0) {
            console.warn(
                `[randomize] batch completed with ${failures.length} failure(s): ${failures.join('; ')}`
            );
        }
        return { enabled, disabled, failures };
    }, { healPath: deadlockPath });
}

async function enableModImpl(deadlockPath: string, modId: string): Promise<Mod> {
    if (hasPendingMetadataRecovery(deadlockPath)) {
        throw new Error(PENDING_METADATA_RECOVERY_MESSAGE);
    }
    const mods = await scanMods(deadlockPath);
    await syncRunningGameModSnapshotFromMods(mods);
    const targetMod = mods.find((m) => m.id === modId);

    if (!targetMod) {
        throw new Error(`Mod not found: ${modId}`);
    }

    const component = getModMetadata(targetMod.metaKey)?.complock;
    if (component && !targetMod.enabled) {
        return (await setComplockEnabledUnlocked(deadlockPath, component.componentId, true, targetMod))!;
    }

    if (targetMod.enabled) {
        await assertVpkSafety(targetMod.path, { name: getModMetadata(targetMod.metaKey)?.modName || targetMod.name });
        return targetMod;
    }

    const disabledPath = getDisabledPath(deadlockPath);

    // A still-disabled mod with a legacy pakNN name shares the bare-filename id
    // namespace with a base-folder file, so the base folder must avoid those
    // numbers (an overflow file's id is namespaced by its folder, so disabled
    // names can't collide there). The mod we're moving out is excluded.
    const disabledUsed = await folderPakNumbers(disabledPath);
    const ownNumber = parseVpkPriority(targetMod.fileName);
    if (ownNumber !== null) disabledUsed.delete(ownNumber);

    // Prefer the slot the mod last held, then its own legacy number, so a
    // re-enable returns it to roughly its old load-order position when free.
    // allocateSlot fills the base addons folder first, then each overflow folder
    // in order, minting a new one (and patching gameinfo) only when all are full.
    const meta = getModMetadata(targetMod.metaKey);
    // A mod the user marked Global returns to the priority root, not to
    // citadel/addons. Without this, disabling and re-enabling a Global mod
    // would silently demote it. If the priority root is full we fall back to a
    // normal slot rather than refusing the enable outright: losing the Global
    // status is recoverable and visible, a failed enable is neither.
    let allocated: AllocatedSlot | null = null;
    if (meta?.priorityMod) {
        try {
            allocated = await allocatePrioritySlot(deadlockPath);
        } catch (err) {
            if (err instanceof Error && err.message === PRIORITY_LIMIT_MESSAGE) {
                setModMetadata(targetMod.metaKey, { priorityMod: undefined });
                modTrace(`enable: priority root full, demoting "${meta?.modName ?? targetMod.name}" to addons`);
            } else {
                throw err;
            }
        }
    }
    const { folder, fileName } = allocated ?? await allocateSlot(deadlockPath, {
        disabledForbidden: disabledUsed,
        preferred: [meta?.lastPriority, ownNumber ?? undefined],
    });
    const result = await moveModToFolderAs(deadlockPath, targetMod, folder, fileName, true);
    modTrace(`enable: "${meta?.modName ?? targetMod.name}" ${targetMod.metaKey} -> ${result.metaKey} (pri ${result.priority})`);
    return result;
}

/** Keep the outgoing loadout intact until every replacement is enabled. The
 * same mutation lock covers preflight, file moves, and any needed rollback. */
export function swapEnabledMods(deadlockPath: string, enableIds: string[], disableIds: string[], placement: ModSwapPlacement = {
    incomingId: enableIds[0], outgoingId: disableIds[0],
}): Promise<void> {
    return runExclusiveModMutation(async () => {
        const current = await scanMods(deadlockPath);
        const enable = new Set(enableIds);
        const disable = new Set(disableIds);
        if (!enable.size || [...enable].some(id => disable.has(id))
            || [...enable, ...disable].some(id => !current.some(mod => mod.id === id))) {
            throw new Error('MOD_SWAP_STALE');
        }
        const outgoing = current.filter(mod => mod.enabled && disable.has(mod.id));
        const replacement = current.find(mod => mod.id === placement.incomingId && !mod.enabled && enable.has(mod.id));
        const anchor = outgoing.find(mod => mod.id === placement.outgoingId);
        if (!replacement || !anchor) throw new Error('MOD_SWAP_STALE');
        await syncRunningGameModSnapshotFromMods(current);
        assertCanMoveLoadedGameMods(outgoing);
        assertCanMoveLoadedGameMod(replacement);
        const incoming = current.filter(mod => !mod.enabled && enable.has(mod.id));
        // Complete safety review while the current loadout is untouched.
        for (const mod of incoming) await assertVpkSafety(mod.path, { name: getModMetadata(mod.metaKey)?.modName || mod.name });
        // A safety prompt can outlive the running-state sample taken on entry.
        await beginModMutationRunningScope();
        await syncRunningGameModSnapshotFromMods(current);
        assertCanMoveLoadedGameMods(outgoing);
        assertCanMoveLoadedGameMod(replacement);
        const moves: { original: Mod; updated: Mod; priorityMod?: boolean }[] = [];
        const trackMove = async (original: Mod, operation: () => Promise<Mod>) => {
            const move = { original, updated: original, priorityMod: getModMetadata(original.metaKey)?.priorityMod };
            moves.push(move);
            try {
                move.updated = await operation();
            } catch (err) {
                if (err instanceof PartialSingleMoveError && err.actualPath !== move.updated.path) {
                    const actualMetaKey = metaKeyFor(err.actualPath);
                    const actualFileName = basename(err.actualPath);
                    move.updated = {
                        ...move.updated,
                        id: generateModId(actualMetaKey),
                        fileName: actualFileName,
                        metaKey: actualMetaKey,
                        path: err.actualPath,
                        priority: parseVpkPriority(actualFileName) ?? move.updated.priority,
                    };
                }
                throw err;
            }
            return move.updated;
        };
        try {
            let enabledReplacement = replacement;
            for (const original of incoming) {
                const updated = await trackMove(original, () => enableModUnlocked(deadlockPath, original.id));
                if (original.id === replacement.id) enabledReplacement = updated;
            }
            for (const original of outgoing) await trackMove(original, () => disableModUnlocked(deadlockPath, original.id));
            assertCanMoveLoadedGameMod(enabledReplacement);
            const destinationIsPriority = isPriorityFolderPath(anchor.path);
            const currentPriorityFlag = getModMetadata(enabledReplacement.metaKey)?.priorityMod;
            const priorityPatch = destinationIsPriority
                ? { priorityMod: true }
                : currentPriorityFlag
                    ? { priorityMod: undefined }
                    : undefined;
            await trackMove(enabledReplacement, () =>
                moveModToFolderAs(
                    deadlockPath,
                    enabledReplacement,
                    dirname(anchor.path),
                    anchor.fileName,
                    true,
                    undefined,
                    priorityPatch
                )
            );
        } catch (error) {
            if (hasPendingMetadataRecovery(deadlockPath)) {
                throw error;
            }
            const failures: unknown[] = [];
            for (const { original, updated, priorityMod } of moves.reverse()) {
                if (hasPendingMetadataRecovery(deadlockPath)) {
                    failures.push(new Error(PENDING_METADATA_RECOVERY_MESSAGE));
                    break;
                }
                try {
                    if (updated.path !== original.path) assertCanMoveLoadedGameMod(updated);
                    const rollbackPatch = getModMetadata(updated.metaKey)?.priorityMod !== priorityMod
                        ? { priorityMod }
                        : undefined;
                    if (updated.path === original.path) {
                        if (rollbackPatch) setModMetadata(updated.metaKey, rollbackPatch);
                    } else {
                        await moveModToFolderAs(
                            deadlockPath,
                            updated,
                            dirname(original.path),
                            original.fileName,
                            original.enabled,
                            undefined,
                            rollbackPatch
                        );
                    }
                } catch (rollbackError) { failures.push(rollbackError); }
            }
            if (failures.length) {
                console.error('[swap] Could not restore every mod after a failed swap:', failures);
                throw new AggregateError([error, ...failures], String(error), { cause: error });
            }
            throw error;
        }
    }, { healPath: deadlockPath });
}

/**
 * Disable a mod by moving it to the disabled folder (async)
 */
export function disableMod(deadlockPath: string, modId: string): Promise<Mod> {
    return withModMutationLock(() => disableModImpl(deadlockPath, modId), { healPath: deadlockPath });
}

async function disableModImpl(deadlockPath: string, modId: string): Promise<Mod> {
    if (hasPendingMetadataRecovery(deadlockPath)) {
        throw new Error(PENDING_METADATA_RECOVERY_MESSAGE);
    }
    const mods = await scanMods(deadlockPath);
    await syncRunningGameModSnapshotFromMods(mods);
    const targetMod = mods.find((m) => m.id === modId);

    if (!targetMod) {
        throw new Error(`Mod not found: ${modId}`);
    }

    const component = getModMetadata(targetMod.metaKey)?.complock;
    if (component && (targetMod.enabled || component.wantedEnabled)) {
        return (await setComplockEnabledUnlocked(deadlockPath, component.componentId, false, targetMod))!;
    }

    if (!targetMod.enabled) {
        return targetMod;
    }
    assertCanMoveLoadedGameMod(targetMod);

    const disabledPath = getDisabledPath(deadlockPath);

    // Disabled mods carry no load-order slot, so give them a free-form unique
    // name (lifting the 99-name cap on the disabled library) and remember the
    // priority they held so re-enabling can restore it.
    const taken = existsSync(disabledPath)
        ? new Set((await fs.readdir(disabledPath)).map((n) => n.toLowerCase()))
        : new Set<string>();
    // Name the disabled file after the mod's display name (an enabled mod's own
    // filename is a bare pakNN with nothing readable to keep).
    const meta = getModMetadata(targetMod.metaKey);
    const preferredName = meta?.modName ?? meta?.sourceFileName ?? meta?.variantLabel;
    const destinationFileName = makeDisabledFileName(targetMod.fileName, taken, preferredName);

    const result = await moveModToFolderAs(deadlockPath, targetMod, disabledPath, destinationFileName, false, targetMod.priority);
    modTrace(`disable: "${meta?.modName ?? targetMod.name}" ${targetMod.metaKey} -> ${result.metaKey}`);
    return result;
}

/**
 * Gate replacements an update promotes instead of downloading. They skipped
 * the download gate, and a candidate the user kept disabled still carries its
 * new file id, so the update must not delete the version they supersede until
 * this passes. Unlocked because the check can wait on the user's review.
 */
export async function assertReplacementSafety(deadlockPath: string, modIds: string[], signal?: AbortSignal): Promise<void> {
    const mods = await scanMods(deadlockPath);
    const replacements = modIds.map((modId) => {
        const mod = mods.find((m) => m.id === modId);
        if (!mod) throw new Error(`Mod not found: ${modId}`);
        return mod;
    });
    for (const mod of replacements) {
        await assertVpkSafety(mod.path, {
            context: 'installation',
            name: getModMetadata(mod.metaKey)?.modName ?? mod.name,
            signal,
        });
    }
}

/**
 * Delete mods as one locked batch with a single scan up front. Ids are reused
 * slot paths, so each entry is checked against the fresh scan: a mod that is
 * gone or whose size or installedAt changed since it was picked is skipped and
 * reported instead of deleting whatever sits at the id now. Deleting never
 * renames the survivors, so the scan's ids stay valid across the batch. A
 * loaded mod refuses the whole batch before anything is deleted, like
 * applyProfile.
 */
export function deleteMods(
    deadlockPath: string,
    entries: DeleteModEntry[],
    onProgress?: (progress: DeleteModsProgress) => void
): Promise<DeleteModsResult> {
    return withModMutationLock(() => deleteModsUnlocked(deadlockPath, entries, onProgress), { healPath: deadlockPath });
}

/** Unlocked guarded deletion, for use only inside a runExclusiveModMutation batch. */
export async function deleteModsUnlocked(
    deadlockPath: string,
    entries: DeleteModEntry[],
    onProgress?: (progress: DeleteModsProgress) => void
): Promise<DeleteModsResult> {
    if (hasPendingMetadataRecovery(deadlockPath)) {
        throw new Error(PENDING_METADATA_RECOVERY_MESSAGE);
    }
    const mods = await scanMods(deadlockPath);
    await syncRunningGameModSnapshotFromMods(mods);
    const byId = new Map(mods.map((m) => [m.id, m]));
    const resolved = entries.map((entry) => {
        const mod = byId.get(entry.id);
        return mod && mod.size === entry.size && mod.installedAt === entry.installedAt ? mod : undefined;
    });
    assertCanMoveLoadedGameMods(resolved.filter((m) => m !== undefined));
    for (const mod of resolved) if (mod) assertUserOwnedVpk(mod.path);

    const skipped: string[] = [];
    for (const [i, target] of resolved.entries()) {
        if (target) {
            const metadata = getModMetadata(target.metaKey);
            await captureModBackup(target.path, isPriorityFolderPath(target.path)
                ? { ...metadata, priorityMod: true }
                : metadata, target.name);
            if (metadata?.complock) {
                await deleteComplockModUnlocked(deadlockPath, target, metadata.complock.componentId);
            } else {
                await deleteVpkSet(target.path);
                // A later mod assigned the same slot must not inherit this identity.
                removeModMetadata(target.metaKey);
            }
        } else {
            skipped.push(entries[i].id);
        }
        onProgress?.({ done: i + 1, total: entries.length });
    }
    return { skipped };
}

/**
 * Replace the pak## prefix in a VPK filename with a new priority.
 */
function renameWithPriority(fileName: string, priority: number): string {
    const priorityStr = String(Math.min(MAX_VPK_PRIORITY, priority)).padStart(2, '0');
    return fileName.replace(/^pak\d{2}_/, `pak${priorityStr}_`);
}

/**
 * Set the priority of a mod by renaming its VPK file (async).
 * Also migrates metadata to the new filename.
 */
export function setModPriority(
    deadlockPath: string,
    modId: string,
    newPriority: number
): Promise<Mod> {
    return withModMutationLock(() => setModPriorityImpl(deadlockPath, modId, newPriority), { healPath: deadlockPath });
}

async function setModPriorityImpl(
    deadlockPath: string,
    modId: string,
    newPriority: number
): Promise<Mod> {
    const mods = await scanMods(deadlockPath);
    await syncRunningGameModSnapshotFromMods(mods);
    const targetMod = mods.find((m) => m.id === modId);

    if (!targetMod) {
        throw new Error(`Mod not found: ${modId}`);
    }
    assertCanMoveLoadedGameMod(targetMod);

    const parentDir = dirname(targetMod.path);
    const newFileName = renameWithPriority(targetMod.fileName, newPriority);

    if (newFileName === targetMod.fileName) {
        return targetMod;
    }

    // Reject a slot already taken in the mod's OWN folder, chunk files left
    // without their _dir.vpk included. For a base-folder mod
    // also reject one held by a disabled file: the two share the bare-filename id
    // namespace, so reconcile would otherwise rename the disabled file on the next
    // scan and a merged-mod manifest pointing at it would lose its source.
    // (Overflow folders have a folder-prefixed id namespace, so disabled names
    // can't collide there.)
    const collides =
        existsSync(join(parentDir, newFileName)) ||
        findChunkSiblingNames(newFileName, await fs.readdir(parentDir)).length > 0 ||
        (addonFolderIndex(targetMod.path) === 0 &&
            existsSync(join(getDisabledPath(deadlockPath), newFileName)));
    if (collides) {
        throw new Error(`Priority ${newPriority} is already in use`);
    }
    const newPath = join(parentDir, newFileName);
    const newMetaKey = metaKeyFor(newPath);
    await withFilesystemTransaction(async () => {
        await renameVpkSet(targetMod.path, newPath);
        if (newMetaKey !== targetMod.metaKey) {
            try {
                migrateModMetadata([{ from: targetMod.metaKey, to: newMetaKey }]);
            } catch (err) {
                try {
                    await renameVpkSet(newPath, targetMod.path);
                } catch (rollbackErr) {
                    const actualPath = rollbackErr instanceof PartialVpkSetRenameError
                        ? rollbackErr.primaryActualPath
                        : newPath;
                    if (actualPath !== targetMod.path) {
                        reconcileStrandedMetadata(deadlockPath, [{ from: targetMod.path, actualPath }]);
                    }
                    const msg = err instanceof Error ? err.message : String(err);
                    const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
                    throw new Error(`${msg} (filesystem rollback failed: ${rbMsg})`, { cause: rollbackErr });
                }
                throw err;
            }
        }
    });

    return {
        ...targetMod,
        priority: newPriority,
        fileName: newFileName,
        metaKey: newMetaKey,
        path: newPath,
        id: generateModId(newMetaKey),
    };
}

/**
 * Reorder the enabled mods to match the given order (async).
 *
 * `orderedIds` is the desired order of enabled mods (by id). They're laid out
 * densely across addon folders per Model A: the first 99 fill the base
 * citadel/addons (pak01..pak99), the next 99 fill addons1, then addons2, etc.
 * So flat position P maps to folderIndex floor((P-1)/99), slot ((P-1)%99)+1;
 * lower position = higher load-order priority.
 *
 * Slots held by mods NOT in the list are reserved so they're not overwritten: an
 * enabled mod keeps its slot in its own folder, and a legacy disabled pakNN
 * reserves that number in the BASE folder (it shares the bare-filename id
 * namespace). Disabled ids in the list are ignored - reordering never pulls a mod
 * out of .disabled (matches the old free-form-name no-op).
 *
 * Overflow folders are created and added to gameinfo before any file moves. A
 * two-phase rename (source -> temp in the target folder -> final) keeps
 * cross-folder moves and slot swaps collision-free; metadata migrates with each.
 */
export function reorderMods(deadlockPath: string, orderedIds: string[]): Promise<void> {
    return withModMutationLock(async (mods) => { await reorderModsImpl(deadlockPath, orderedIds, mods); }, { healPath: deadlockPath });
}

// Unlocked: callers that already hold the mutation queue (swapModPriority) call
// this directly; the exported reorderMods wraps it in the lock.
async function reorderModsImpl(deadlockPath: string, orderedIds: string[], inventory?: Mod[]): Promise<Map<string, string>> {
    if (hasPendingMetadataRecovery(deadlockPath)) {
        throw new Error(PENDING_METADATA_RECOVERY_MESSAGE);
    }
    // Only direct callers that have not mutated since their scan may supply an
    // inventory. Unlocked batch callers scan again after any preceding changes.
    const allMods = inventory ?? await scanMods(deadlockPath);
    await syncRunningGameModSnapshotFromMods(allMods);
    const modById = new Map(allMods.map((m) => [m.id, m]));

    const targets: Mod[] = [];
    for (const id of orderedIds) {
        const mod = modById.get(id);
        if (!mod) throw new Error(`Mod not in list: ${id}`);
        // Priority-root mods are outside the addons pakNN ordering entirely:
        // they win by search-path position, not by slot number. Including one
        // here would pack it into citadel/addons and silently strip its Global
        // status. Callers pass the full enabled list, so filter rather than
        // throw.
        if (mod.enabled && !isPriorityFolderPath(mod.path)) targets.push(mod);
    }
    if (targets.length === 0) return new Map();

    // Reserve slots held by files NOT being reordered, per folder index. That
    // includes chunks whose _dir.vpk is gone: a set moved onto them would
    // resolve archives that are not its own.
    const reservedByIndex = new Map<number, Set<number>>();
    const reserve = (idx: number, slot: number) => {
        const set = reservedByIndex.get(idx) ?? new Set<number>();
        set.add(slot);
        reservedByIndex.set(idx, set);
    };
    const listings = new Map<string, string[]>();
    for (const folder of getAddonFolderPaths(deadlockPath)) listings.set(folder, await fs.readdir(folder));
    const moving = new Set<string>();
    for (const m of targets) {
        const folder = dirname(m.path);
        for (const name of [m.fileName, ...findChunkSiblingNames(m.fileName, listings.get(folder)!)]) {
            moving.add(join(folder, name));
        }
    }
    for (const [folder, entries] of listings) {
        for (const entry of entries) {
            const slot = parseVpkPriority(entry);
            if (slot !== null && !moving.has(join(folder, entry))) reserve(addonFolderIndex(join(folder, entry)), slot);
        }
    }
    for (const m of allMods) {
        const slot = parseVpkPriority(m.fileName);
        // Legacy disabled pakNN blocks the base slot; free-form names reserve nothing.
        if (!m.enabled && slot !== null) reserve(0, slot);
    }

    // Generate dense (folderIndex, slot) addresses in priority order, skipping
    // reserved slots and advancing to the next folder when one fills.
    const addresses: Array<{ idx: number; slot: number }> = [];
    let idx = 0;
    let slot = MIN_VPK_PRIORITY;
    while (addresses.length < targets.length) {
        if (slot > MAX_VPK_PRIORITY) {
            idx++;
            slot = MIN_VPK_PRIORITY;
            if (idx > MAX_ADDON_FOLDERS - 1) throw new Error(ENABLE_LIMIT_MESSAGE);
            continue;
        }
        if (!reservedByIndex.get(idx)?.has(slot)) addresses.push({ idx, slot });
        slot++;
    }

    // Create the overflow folders the layout needs and make gameinfo list them
    // before moving any files in (or the engine won't load them).
    const maxIdx = addresses.reduce((mx, a) => Math.max(mx, a.idx), 0);
    if (maxIdx >= 1) {
        for (let k = 1; k <= maxIdx; k++) overflowAddonsPath(deadlockPath, k);
        const status = fixGameinfo(deadlockPath);
        if (!status.configured) {
            throw new Error(
                `Couldn't add the overflow mod folders to gameinfo.gi${status.message ? `: ${status.message}` : ''}. ` +
                    'Open Settings and use Fix Configuration, then try again.'
            );
        }
    }

    const assignments: Array<{ mod: Mod; toPath: string }> = [];
    for (let i = 0; i < targets.length; i++) {
        const mod = targets[i];
        const { idx: toIdx, slot: toSlot } = addresses[i];
        const toFolder = toIdx === 0 ? getAddonsPath(deadlockPath) : overflowAddonsPath(deadlockPath, toIdx);
        const toPath = join(toFolder, `pak${String(toSlot).padStart(2, '0')}_dir.vpk`);
        if (mod.path !== toPath) assignments.push({ mod, toPath });
    }
    if (assignments.length === 0) return new Map();
    assertCanMoveLoadedGameMods(assignments.map(({ mod }) => mod));

    const moves = assignments.map(({ mod, toPath }) => ({ from: mod.path, to: toPath }));
    const migrations = assignments.map(({ mod, toPath }) => ({ from: mod.metaKey, to: metaKeyFor(toPath) }));
    await commitBatchedVpkMoves(deadlockPath, moves, migrations, listings);
    return new Map(migrations.map(({ from, to }) => [from, to]));
}

/** Reorder enabled Global mods within their priority-root slots. */
export function reorderPriorityMods(deadlockPath: string, orderedIds: string[]): Promise<void> {
    return withModMutationLock(async (inventory) => {
        const mods = inventory ?? await scanMods(deadlockPath);
        await syncRunningGameModSnapshotFromMods(mods);
        const byId = new Map(mods.map((mod) => [mod.id, mod]));
        if (new Set(orderedIds).size !== orderedIds.length) throw new Error('Duplicate mod in order');
        const targets = orderedIds.map((id) => {
            const mod = byId.get(id);
            if (!mod || !mod.enabled || !isPriorityFolderPath(mod.path)) {
                throw new Error(`Global mod not available: ${id}`);
            }
            return mod;
        });
        if (targets.length === 0) return;

        const folder = dirname(targets[0].path);
        const folderEntries = await fs.readdir(folder);
        const listings = new Map<string, string[]>([[folder, folderEntries]]);

        let slots: string[];
        const hasEqualPriorityCollision = new Set(targets.map((mod) => mod.priority)).size !== targets.length;
        if (!hasEqualPriorityCollision) {
            slots = [...targets].sort((a, b) => a.priority - b.priority).map((mod) => mod.path);
        } else {
            // Equal parsed priorities (e.g. hand-placed files) cannot be ordered
            // by reusing their existing paths; allocate distinct pak05..pak99 slots
            // while preserving slots held by non-target files and chunks.
            const movingNames = new Set<string>();
            for (const mod of targets) {
                movingNames.add(mod.fileName);
                for (const chunk of findChunkSiblingNames(mod.fileName, folderEntries)) {
                    movingNames.add(chunk);
                }
            }
            const reservedSlots = new Set<number>();
            for (const entry of folderEntries) {
                if (movingNames.has(entry)) continue;
                const slot = parseVpkPriority(entry);
                if (slot !== null) reservedSlots.add(slot);
            }
            const allocated: string[] = [];
            for (let slot = PRIORITY_FIRST_SLOT; slot <= MAX_VPK_PRIORITY && allocated.length < targets.length; slot++) {
                if (!reservedSlots.has(slot)) {
                    allocated.push(join(folder, `pak${String(slot).padStart(2, '0')}_dir.vpk`));
                }
            }
            if (allocated.length < targets.length) {
                throw new Error(PRIORITY_LIMIT_MESSAGE);
            }
            slots = allocated;
        }

        const assignments = targets.map((mod, i) => ({ mod, toPath: slots[i] }))
            .filter(({ mod, toPath }) => mod.path !== toPath);
        if (!assignments.length) return;
        assertCanMoveLoadedGameMods(assignments.map(({ mod }) => mod));

        const moves = assignments.map(({ mod, toPath }) => ({ from: mod.path, to: toPath }));
        const migrations = assignments.map(({ mod, toPath }) => ({ from: mod.metaKey, to: metaKeyFor(toPath) }));
        await commitBatchedVpkMoves(deadlockPath, moves, migrations, listings);
    }, { healPath: deadlockPath });
}

/**
 * Swap the priorities of two mods (async).
 */
export function swapModPriority(
    deadlockPath: string,
    modIdA: string,
    modIdB: string
): Promise<void> {
    return withModMutationLock(() => swapModPriorityImpl(deadlockPath, modIdA, modIdB), { healPath: deadlockPath });
}

async function swapModPriorityImpl(
    deadlockPath: string,
    modIdA: string,
    modIdB: string
): Promise<void> {
    const mods = await scanMods(deadlockPath);
    await syncRunningGameModSnapshotFromMods(mods);
    const a = mods.find((m) => m.id === modIdA);
    const b = mods.find((m) => m.id === modIdB);

    if (!a || !b) {
        throw new Error('Mod not found for swap');
    }
    assertCanMoveLoadedGameMods([a, b]);
    if (isPriorityFolderPath(a.path) !== isPriorityFolderPath(b.path)) {
        throw new Error('Cannot swap priority between a Global mod and a non-Global mod');
    }
    if (a.priority === b.priority) {
        throw new Error('Cannot swap mods with identical priorities');
    }

    if (isPriorityFolderPath(a.path) && isPriorityFolderPath(b.path)) {
        await directSwap(deadlockPath, a, b);
        return;
    }

    // Build the enabled non-Global mods in load order (folder first, then pakNN),
    // swap A and B's positions, and hand the id order to reorderMods. We only
    // reorder enabled mods to avoid touching disabled-mod priorities.
    const globalPos = (m: Mod) => addonFolderIndex(m.path) * 100 + m.priority;
    const enabled = mods
        .filter((m) => m.enabled && !isPriorityFolderPath(m.path))
        .sort((x, y) => globalPos(x) - globalPos(y));
    const aIdx = enabled.findIndex((m) => m.id === modIdA);
    const bIdx = enabled.findIndex((m) => m.id === modIdB);

    if (aIdx === -1 || bIdx === -1) {
        // At least one mod is disabled: fall back to direct priority swap via temp.
        await directSwap(deadlockPath, a, b);
        return;
    }

    const orderedIds = enabled.map((m) => m.id);
    [orderedIds[aIdx], orderedIds[bIdx]] = [orderedIds[bIdx], orderedIds[aIdx]];
    // reorderModsImpl (unlocked): we already hold the mutation queue here.
    await reorderModsImpl(deadlockPath, orderedIds, mods);
}

/**
 * Direct swap of two mods' pak## priorities via a temp name.
 * Used for two Global mods or when one or both non-Global mods live in `.disabled`.
 */
async function directSwap(deadlockPath: string, a: Mod, b: Mod): Promise<void> {
    if (isPriorityFolderPath(a.path) !== isPriorityFolderPath(b.path)) {
        throw new Error('Cannot swap priority between a Global mod and a non-Global mod');
    }
    const finalA = join(dirname(a.path), renameWithPriority(a.fileName, b.priority));
    const finalB = join(dirname(b.path), renameWithPriority(b.fileName, a.priority));
    if (isReservedPriorityVpkPath(finalA) || isReservedPriorityVpkPath(finalB)) {
        throw new Error('Cannot move user mod into reserved Locker slot');
    }
    await commitBatchedVpkMoves(
        deadlockPath,
        [{ from: a.path, to: finalA }, { from: b.path, to: finalB }],
        [
            { from: a.metaKey, to: metaKeyFor(finalA) },
            { from: b.metaKey, to: metaKeyFor(finalB) },
        ]
    );
}
