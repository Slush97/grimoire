import { promises as fs, existsSync, realpathSync } from 'fs';
import { join, basename, dirname, win32 } from 'path';
import { spawn } from 'child_process';
import { shell } from 'electron';
import { z } from 'zod';
import { inspectVpkSafety, isModSafetyTrusted, moveSafetySnapshot } from './modSafety';
import { moveVdataSnapshot } from './vdataCheck';
import { assertActiveModsSafety, moveToDisabledLibrary } from './modSafetyAudit';
import { runExclusiveModMutation } from './mods';
import { assertSteamIdle } from './gameBuild';
import { runPatchGuard } from './patchGuard';
import { migrateModMetadata } from './metadata';
import { beginVanillaWindow, endVanillaWindow } from './vanillaWindow';
import { getUserDataPath } from '../utils/paths';
import {
    getAddonsPath,
    getDisabledPath,
    getModScanRootPaths,
    getCitadelPath,
    isReservedPriorityVpkArtifact,
    metaKeyFor,
    PRIORITY_FOLDER_NAME,
} from './deadlock';
import { getActiveDeadlockPath, loadSettings } from './settings';
import { writeLaunchOptions, readLaunchOptions, isSteamRunning, resolveLaunchOptionsWrite } from './launchOptions';
import { findBottleForPath } from './steamRoots';
import { launchAppInBottle } from './bottleLaunch';
import {
    getPerformanceConfigStatus, markPerformanceSetupWorking,
    resumePerformanceConfig, suspendPerformanceConfig,
} from './performanceConfig';
import { PerformanceHistory } from './performanceHistory';

// Deadlock's Steam AppID. Used for the steam://rungameid/... URI scheme on
// Windows and Linux, and for steam.exe -applaunch inside a bottle on macOS.
const DEADLOCK_STEAM_APP_ID = 1422450;
const DEADLOCK_PROCESS_NAME = 'deadlock.exe';

// How long we wait for Deadlock.exe to appear after triggering a Steam launch
// before restoring anyway (Steam not installed, user cancelled the prompt, etc.).
const GAME_START_TIMEOUT_MS = 60_000;

// How long we wait after the game process appears before moving VPKs back.
// Gives Source 2 time to finish mounting the (empty) addons folder so the
// restored files don't get picked up in the current session.
const POST_START_GRACE_MS = 10_000;

// Retry configuration for Windows file-lock EBUSY/EACCES errors on rename.
const RESTORE_MAX_ATTEMPTS = 3;
const RESTORE_RETRY_DELAY_MS = 500;

/**
 * On-disk record of a vanilla-launch-in-progress. Written before any files
 * move so that if grimoire crashes mid-move we can still recover on restart.
 *
 * Lifecycle:
 *   - 'pending'  → we intend to move these files but haven't finished yet.
 *                  On recovery we assume some may already be moved and try to
 *                  restore whatever's in disabled/.
 *   - 'active'   → all files successfully stashed; the user is playing vanilla.
 *                  Normal restore path applies.
 */
export interface VanillaStash {
    version: 1;
    status: 'pending' | 'active';
    startedAt: string;
    /** Each stashed VPK plus the enabled-mod root it came from, so restore
     *  returns it to the right place. `folder` is "grimoire", "addons", or an
     *  overflow "addonsN" basename. Absent on stashes written before
     *  multi-folder overflow existed; those are all base addons. */
    mods: Array<{ fileName: string; folder?: string }>;
}

/** Absolute path of an enabled-mod root from the basename recorded in the
 *  stash ("addons" -> base citadel/addons; others are siblings under citadel). */
function originFolderPath(deadlockPath: string, folder: string): string {
    return folder === 'addons'
        ? getAddonsPath(deadlockPath)
        : join(getCitadelPath(deadlockPath), folder);
}

/**
 * Where a stashed VPK lives while parked. Base-addons files stay flat in
 * `.disabled/` (byte-identical to the pre-overflow stash format, so a
 * non-overflow user's vanilla launch is unchanged). Overflow addonsN files go in
 * a per-folder subfolder of `.disabled/` so a pakNN name (which legitimately
 * repeats across folders) can't collide in the shared parking lot.
 */
function stashSlotPath(disabledPath: string, folder: string, fileName: string): string {
    return folder === 'addons'
        ? join(disabledPath, fileName)
        : join(disabledPath, folder, fileName);
}

/** Stashed entries with each `_dir.vpk` carrying its numbered chunks, so an
 *  archive gets one safety verdict and moves as a unit. */
function stashedArchives(stash: VanillaStash): Array<{ fileName: string; folder: string; chunks: string[] }> {
    // Legacy stashes (pre-overflow) carry no folder; they're all base addons.
    const entries = stash.mods.map(({ fileName, folder }) => ({ fileName, folder: folder ?? 'addons', chunks: [] as string[] }));
    const archiveKey = (e: { fileName: string; folder: string }) => `${e.folder}/${e.fileName.slice(0, -8).toLowerCase()}`;
    const dirs = new Map(entries.filter((e) => /_dir\.vpk$/i.test(e.fileName)).map((e) => [archiveKey(e), e]));
    const archives: typeof entries = [];
    for (const entry of entries) {
        const dir = /_\d{3}\.vpk$/i.test(entry.fileName) ? dirs.get(archiveKey(entry)) : undefined;
        if (dir) dir.chunks.push(entry.fileName);
        else archives.push(entry);
    }
    return archives;
}

function getStashPath(): string {
    return join(getUserDataPath(), 'vanilla-stash.json');
}

/**
 * Atomic JSON write (write to temp, then rename) so a crash mid-write can't
 * leave a corrupt stash file.
 */
async function writeStash(stash: VanillaStash): Promise<void> {
    const path = getStashPath();
    const tmp = `${path}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(stash, null, 2), 'utf-8');
    await fs.rename(tmp, path);
}

export async function readStash(): Promise<VanillaStash | null> {
    const path = getStashPath();
    if (!existsSync(path)) return null;
    try {
        const content = await fs.readFile(path, 'utf-8');
        const parsed = JSON.parse(content) as VanillaStash;
        if (parsed?.version !== 1 || !Array.isArray(parsed.mods)) return null;
        return parsed;
    } catch {
        return null;
    }
}

async function deleteStash(): Promise<void> {
    const path = getStashPath();
    if (existsSync(path)) {
        await fs.unlink(path).catch(() => { /* ignore */ });
    }
}

export async function hasActiveVanillaStash(): Promise<boolean> {
    return !!(await readStash());
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

const windowsProcessSchema = z.array(z.object({
    ProcessId: z.number().int().positive().safe(),
    ExecutablePath: z.string().nullable(),
}));

function canonicalWindowsPath(path: string): string {
    try {
        return realpathSync.native(path).toLowerCase();
    } catch {
        return win32.resolve(path).toLowerCase();
    }
}

// A live PID never changes its image path, so each deadlock.exe costs one
// PowerShell query for as long as tasklist keeps listing it.
const windowsExePaths = new Map<number, string>();

async function queryWindowsExePaths(pids: number[]): Promise<void> {
    const filter = `Name = '${DEADLOCK_PROCESS_NAME}' AND (${pids.map((pid) => `ProcessId = ${pid}`).join(' OR ')})`;
    const result = await runCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; " +
        "$ErrorActionPreference = 'Stop'; " +
        `ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -Filter "${filter}" | ` +
        'Select-Object ProcessId, ExecutablePath)',
    ]);
    if (result.code !== 0) throw new Error(result.stderr || 'Could not inspect Deadlock processes.');
    const processes = windowsProcessSchema.parse(JSON.parse(result.stdout.replace(/^\uFEFF/, '')));
    for (const proc of processes) {
        if (proc.ExecutablePath) windowsExePaths.set(proc.ProcessId, canonicalWindowsPath(proc.ExecutablePath));
    }
}

interface WindowsDeadlockProcesses {
    /** Every deadlock.exe, including CSDK's. */
    listed: number[];
    /** The ones running from the configured install, or null when their paths couldn't be read. */
    game: number[] | null;
}

async function inspectWindowsDeadlock(deadlockPath = getActiveDeadlockPath()): Promise<WindowsDeadlockProcesses> {
    if (!deadlockPath) return { listed: [], game: [] };

    // Cheap name check first so an idle poll never starts PowerShell.
    const names = await runCommand('tasklist.exe', ['/FI', `IMAGENAME eq ${DEADLOCK_PROCESS_NAME}`, '/FO', 'CSV', '/NH']);
    if (names.code !== 0) throw new Error(names.stderr || 'Could not list Deadlock processes.');
    const listed = [...names.stdout.matchAll(/^"deadlock\.exe","(\d+)"/gim)].map((match) => Number(match[1]));
    for (const pid of windowsExePaths.keys()) {
        if (!listed.includes(pid)) windowsExePaths.delete(pid);
    }

    // CSDK launches a different deadlock.exe, so a same-named process is only
    // the game once its path matches the configured install.
    const unclassified = listed.filter((pid) => !windowsExePaths.has(pid));
    if (unclassified.length > 0) {
        try {
            await queryWindowsExePaths(unclassified);
        } catch {
            return { listed, game: null };
        }
    }
    const expectedPath = canonicalWindowsPath(win32.join(deadlockPath, 'game', 'bin', 'win64', DEADLOCK_PROCESS_NAME));
    return { listed, game: listed.filter((pid) => windowsExePaths.get(pid) === expectedPath) };
}

/**
 * Check whether Deadlock is running, or null when that can't be read. On
 * Linux/Proton the kernel comm name is truncated to 15 chars and Proton
 * renames its main thread, so exact-comm matching (pgrep -x) misses the game.
 * Match against the full cmdline (pgrep -f) instead, which finds both the game
 * and its Proton wrapper chain.
 */
async function probeDeadlockRunning(deadlockPath?: string): Promise<boolean | null> {
    if (process.platform === 'win32') {
        try {
            const { listed, game } = await inspectWindowsDeadlock(deadlockPath);
            // With paths unreadable (PowerShell or WMI blocked, timeout) match by
            // image name alone: a CSDK false positive beats losing the game.
            return (game ?? listed).length > 0;
        } catch {
            return null;
        }
    }
    try {
        // macOS behaves like Linux here: the game runs as a Windows process
        // under a translation layer (Wine/CrossOver rather than Proton), so the
        // host only ever sees it via the full cmdline.
        if (process.platform === 'linux' || process.platform === 'darwin') {
            const result = await runCommand('pgrep', ['-f', DEADLOCK_PROCESS_NAME]);
            if (result.code === 1) return false;
            return result.code === 0 ? result.stdout.trim().length > 0 : null;
        }
    } catch {
        return null;
    }
    return null;
}

export async function isDeadlockRunning(): Promise<boolean> {
    return (await probeDeadlockRunning()) ?? false;
}

export interface StopDeadlockResult {
    wasRunning: boolean;
    stopped: boolean;
}

interface CommandResult {
    code: number;
    stdout: string;
    stderr: string;
}

function runCommand(command: string, args: string[]): Promise<CommandResult> {
    return new Promise<CommandResult>((resolve, reject) => {
        const proc = spawn(command, args, { windowsHide: true, timeout: 10_000 });
        let stdout = '';
        let stderr = '';
        proc.stdout?.on('data', (chunk) => { stdout += chunk.toString(); });
        proc.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
        // A null code means a signal killed it (the timeout); never read that as success.
        proc.on('close', (code) => {
            resolve({ code: code ?? -1, stdout, stderr });
        });
        proc.on('error', reject);
    });
}

async function requestDeadlockStop(force: boolean): Promise<CommandResult> {
    if (process.platform === 'win32') {
        let pids: number[] | null;
        try {
            pids = (await inspectWindowsDeadlock()).game;
        } catch {
            pids = null;
        }
        if (!pids) {
            return { code: 1, stdout: '', stderr: 'Could not tell which Deadlock process is the game, so nothing was stopped.' };
        }
        if (pids.length === 0) return { code: 0, stdout: '', stderr: '' };
        return runCommand('taskkill.exe', [
            ...(force ? ['/F'] : []),
            ...pids.flatMap((pid) => ['/PID', String(pid)]),
            '/T',
        ]);
    }
    if (process.platform === 'linux' || process.platform === 'darwin') {
        return runCommand('pkill', [force ? '-KILL' : '-TERM', '-f', DEADLOCK_PROCESS_NAME]);
    }
    return { code: 0, stdout: '', stderr: '' };
}

export async function stopDeadlockGame(): Promise<StopDeadlockResult> {
    const wasRunning = await isDeadlockRunning();
    if (!wasRunning) {
        return { wasRunning: false, stopped: true };
    }

    const result = await requestDeadlockStop(false);
    await sleep(750);
    if ((await probeDeadlockRunning()) === false) {
        return { wasRunning: true, stopped: true };
    }

    const forceResult = await requestDeadlockStop(true);
    if (forceResult.code !== 0 && (await probeDeadlockRunning()) !== false) {
        throw new Error(
            (forceResult.stderr || forceResult.stdout || result.stderr || result.stdout || 'Could not stop Deadlock.').trim()
        );
    }

    await sleep(750);
    return { wasRunning: true, stopped: (await probeDeadlockRunning()) === false };
}

/**
 * Stash every user VPK across every enabled-mod root (priority, base addons,
 * and overflow addonsN): record them to the stash file first (so a crash
 * mid-move leaves a recoverable breadcrumb that knows each file's origin),
 * then move the files into disabled/. Locker-managed priority slots pak01-pak04
 * retain their established lifecycle and are deliberately left in place.
 *
 * If a move fails mid-operation, we leave the stash at 'pending' and rethrow.
 * The caller (or next app startup) can then invoke restoreFromStash to
 * reassemble whatever state made it to disk.
 */
export async function stashEnabledMods(deadlockPath: string): Promise<VanillaStash> {
    const disabledPath = getDisabledPath(deadlockPath);

    // Enumerate every enabled-mod root and record each user VPK with its origin
    // BEFORE moving anything, so a crash mid-move leaves a recoverable
    // breadcrumb that knows where each file belongs.
    const mods: Array<{ fileName: string; folder: string }> = [];
    for (const folder of getModScanRootPaths(deadlockPath)) {
        const name = basename(folder);
        let entries: string[];
        try {
            entries = await fs.readdir(folder);
        } catch {
            continue;
        }
        // Stash only VPK files (addon folders may contain other junk).
        for (const fileName of entries) {
            if (!fileName.toLowerCase().endsWith('.vpk')) continue;
            if (
                name.toLowerCase() === PRIORITY_FOLDER_NAME &&
                isReservedPriorityVpkArtifact(fileName)
            ) {
                continue;
            }
            mods.push({ fileName, folder: name });
        }
    }

    const stash: VanillaStash = {
        version: 1,
        status: 'pending',
        startedAt: new Date().toISOString(),
        mods,
    };
    await writeStash(stash);

    for (const { fileName, folder } of mods) {
        const from = join(originFolderPath(deadlockPath, folder), fileName);
        const to = stashSlotPath(disabledPath, folder, fileName);
        if (existsSync(to)) {
            // Parking spot already taken. This shouldn't happen in normal
            // operation (enable/disable handles collisions, and overflow files
            // get a per-folder subfolder), but be safe: skip rather than
            // overwrite the parked copy.
            continue;
        }
        await fs.mkdir(dirname(to), { recursive: true });
        await fs.rename(from, to);
        moveSafetySnapshot(from, to);
        moveVdataSnapshot(from, to);
    }

    stash.status = 'active';
    await writeStash(stash);
    return stash;
}

export interface RestoreResult {
    restored: number;
    skipped: number;
    failed: string[];
}

/**
 * Move stashed VPKs from disabled/ back to each one's origin enabled-mod root
 * (priority, base addons, or overflow addonsN), with retries for transient
 * Windows file locks. Deletes the stash only if every file is accounted for.
 *
 * Hazard notes:
 * - If the game is still running and holds a handle on the _dir.vpk, Windows
 *   will fail the rename with EBUSY/EPERM. We retry a few times then give up
 *   and leave the stash in place so the user can hit "Restore now" after they
 *   quit the game.
 * - If something else took a stashed file's origin slot, we don't clobber it:
 *   the parked file moves into the disabled library with its metadata row.
 * - If the stashed file vanished from disabled/ (user deleted it), we skip.
 * - A stashed archive without an approved safety verdict never returns to a
 *   game folder, and never counts as a failure (the gate can't prompt here, so
 *   it would block every launch). It moves into the disabled library for review.
 *   An incomplete check restores as usual, like the startup audit leaves it
 *   active: the pre-launch gate re-checks and refuses until a check completes.
 */
export async function restoreFromStash(
    deadlockPath: string,
    stash: VanillaStash
): Promise<RestoreResult> {
    const disabledPath = getDisabledPath(deadlockPath);

    let restored = 0;
    let skipped = 0;
    const failed: string[] = [];

    const archives = stashedArchives(stash);
    let handled = 0;

    // The whole restore is one mutation batch so nothing interleaves with it.
    // Nothing inside may call a locked mods.ts function (the lock is not
    // reentrant): moveToDisabledLibrary and migrateModMetadata are plain I/O.
    try {
        await runExclusiveModMutation(async () => {
            for (const [index, archive] of archives.entries()) {
                const { fileName, folder } = archive;
                handled = index;
                const from = stashSlotPath(disabledPath, folder, fileName);
                const targetDir = originFolderPath(deadlockPath, folder);
                const to = join(targetDir, fileName);
                const chunks = archive.chunks.filter((chunk) => existsSync(stashSlotPath(disabledPath, folder, chunk)));
                skipped += archive.chunks.length - chunks.length;

                if (!existsSync(from)) {
                    skipped += 1 + chunks.length;
                    continue;
                }

                const parkInLibrary = async (): Promise<void> => {
                    try {
                        const dest = await moveToDisabledLibrary(
                            deadlockPath,
                            from,
                            chunks.map((chunk) => stashSlotPath(disabledPath, folder, chunk))
                        );
                        migrateModMetadata([{ from: metaKeyFor(from), to: metaKeyFor(dest) }]);
                        skipped += 1 + chunks.length;
                    } catch (err) {
                        console.error(`[launch] Failed to move ${fileName} to the disabled library:`, err);
                        failed.push(fileName);
                    }
                };

                if (existsSync(to)) {
                    // The slot was taken while the mod was parked. Never clobber
                    // it, and never strand the parked file in .disabled/<folder>
                    // with its stash record gone: move it into the library.
                    await parkInLibrary();
                    continue;
                }

                const report = await inspectVpkSafety(from);
                if (report.verdict !== 'incomplete' && !(await isModSafetyTrusted(report))) {
                    await parkInLibrary();
                    continue;
                }
                // The origin folder may have been emptied (overflow) but should still
                // exist; recreate it defensively so the rename lands.
                await fs.mkdir(targetDir, { recursive: true });

                for (const name of [fileName, ...chunks]) {
                    let ok = false;
                    let lastErr: unknown;
                    for (let attempt = 0; attempt < RESTORE_MAX_ATTEMPTS; attempt++) {
                        try {
                            await fs.rename(stashSlotPath(disabledPath, folder, name), join(targetDir, name));
                            moveSafetySnapshot(stashSlotPath(disabledPath, folder, name), join(targetDir, name));
                            moveVdataSnapshot(stashSlotPath(disabledPath, folder, name), join(targetDir, name));
                            ok = true;
                            break;
                        } catch (err) {
                            lastErr = err;
                            if (attempt < RESTORE_MAX_ATTEMPTS - 1) {
                                await sleep(RESTORE_RETRY_DELAY_MS);
                            }
                        }
                    }
                    if (ok) {
                        restored++;
                    } else {
                        console.error(`[launch] Failed to restore ${name}:`, lastErr);
                        failed.push(name);
                    }
                }
            }
        }, { exemptFromVanillaWindow: true });
    } catch (err) {
        console.error('[launch] Vanilla restore batch failed:', err);
        for (const { fileName } of archives.slice(handled)) failed.push(fileName);
    }

    try {
        if (failed.length === 0) {
            await deleteStash();
        }
    } finally {
        endVanillaWindow();
    }

    return { restored, skipped, failed };
}

/**
 * In-memory single-flight lock. Prevents the user from rapidly double-clicking
 * a launch button or interleaving modded/vanilla launches while a prior one's
 * state is still mutating.
 */
let launchInFlight = false;

/**
 * Background task: wait for the game to actually start (polls tasklist), then
 * wait a grace period, then restore. Deliberately fire-and-forget — callers
 * shouldn't await this because we're still technically "done" once Steam has
 * been asked to launch.
 */
function scheduleMidLaunchRestore(
    deadlockPath: string,
    onComplete?: (result: RestoreResult) => void
): void {
    void (async () => {
        const started = Date.now();
        let sawGame = false;
        while (Date.now() - started < GAME_START_TIMEOUT_MS) {
            if (await isDeadlockRunning()) {
                sawGame = true;
                break;
            }
            await sleep(1000);
        }

        // Whether or not the game appeared, grace, then restore. If the user
        // never launched (Steam closed, cancelled the prompt), restoring after
        // the timeout just undoes the stash — that's the correct recovery.
        if (sawGame) {
            await sleep(POST_START_GRACE_MS);
        }

        const stash = await readStash();
        if (!stash) {
            // Already restored (e.g. user clicked Restore now).
            endVanillaWindow();
            return;
        }

        const result = await restoreFromStash(deadlockPath, stash);
        onComplete?.(result);
    })();
}

/**
 * Sync the user's configured launch-options string into Steam's
 * localconfig.vdf for Deadlock. Best-effort: failures are logged and
 * swallowed so a broken Steam config can't block the user from launching.
 *
 * We only write when Steam isn't running — Steam clobbers localconfig.vdf on
 * shutdown, so a write while Steam is up gets undone moments later. The
 * caller (launchModded / launchVanilla) runs this BEFORE invoking the
 * Steam URL, which is the safe window: Steam will pick up our edit when it
 * starts.
 */
async function syncLaunchOptionsToSteam(): Promise<void> {
    const settings = loadSettings();
    const desired = settings.steamLaunchOptions ?? '';
    try {
        if (await isSteamRunning()) {
            console.warn('[launch] Steam already running — skipping launch-options sync to avoid clobber.');
            return;
        }
        // Only write if the value actually differs from what's on disk —
        // avoids a needless backup + rewrite of a multi-megabyte file on
        // every launch.
        const current = await readLaunchOptions();
        const toWrite = resolveLaunchOptionsWrite(desired, settings.steamLaunchOptionsManaged, current?.currentValue ?? null);
        if (toWrite === null) return;
        await writeLaunchOptions(toWrite);
    } catch (err) {
        console.warn('[launch] Failed to sync launch options to Steam:', err);
    }
}

/**
 * Trigger Steam to launch Deadlock. Doesn't wait for the game to actually start.
 *
 * When the install lives inside a CrossOver bottle (the only way Deadlock
 * exists on macOS, since it ships no macOS depot) the steam:// URL is useless:
 * the host handler is the native Steam client, which does not have the game.
 * Drive that bottle's own steam.exe instead.
 */
async function triggerSteamLaunch(deadlockPath: string): Promise<void> {
    if (process.platform === 'darwin') {
        const bottle = findBottleForPath(deadlockPath);
        if (bottle) {
            launchAppInBottle(bottle, DEADLOCK_STEAM_APP_ID);
            return;
        }
    }
    await shell.openExternal(`steam://rungameid/${DEADLOCK_STEAM_APP_ID}`);
}

export interface LaunchOptions {
    deadlockPath: string;
    /** Keep the VPK launch mode independent of managed performance edits. */
    launchWithoutPerformance?: boolean;
    onRestoreComplete?: (result: RestoreResult) => void;
    beforeLaunch?: () => void | Promise<void>;
}

/** Performance files, unlike VPKs, can be rewritten throughout a session.
 *  Wait for exit, including on startup after a Grimoire interruption. Never
 *  interpret a failed process query as a confirmed exit. */
export async function followPerformanceSession(
    deadlockPath: string,
    suspended: boolean,
    digest: string | undefined,
    alreadyRunning = false,
    probe: () => Promise<boolean | null> = () => probeDeadlockRunning(deadlockPath)
): Promise<void> {
    const deadline = Date.now() + GAME_START_TIMEOUT_MS;
    let since: number | null = alreadyRunning ? Date.now() : null;
    for (;;) {
        const running = await probe();
        if (running) {
            since ??= Date.now();
        } else if (running === false && (since !== null || Date.now() >= deadline)) {
            if (suspended) resumePerformanceConfig(deadlockPath);
            else if (digest && since !== null && Date.now() - since >= GAME_START_TIMEOUT_MS) {
                // A sustained session is evidence of a usable launch, not a
                // measurement of FPS. Ignore cancelled and short-lived starts.
                markPerformanceSetupWorking(deadlockPath, digest);
            }
            return;
        }
        await sleep(since === null ? 1000 : 5000);
    }
}

function followSession(deadlockPath: string, suspended: boolean, digest?: string, running = false): void {
    void followPerformanceSession(deadlockPath, suspended, digest, running).catch((error) =>
        console.error('[launch] Performance recovery pending:', error));
}

async function startPerformanceSession(deadlockPath: string, without: boolean, keepCoupled = true): Promise<void> {
    assertSteamIdle(deadlockPath);
    const history = new PerformanceHistory(deadlockPath);
    history.recover();
    if (existsSync(history.suspended)) throw new Error('PERFORMANCE_SUSPENDED');
    if (without && await probeDeadlockRunning(deadlockPath) !== false) throw new Error('PERFORMANCE_GAME_RUNNING');
    const active = without ? undefined : getPerformanceConfigStatus(deadlockPath);
    const digest = active?.state === 'applied' && !active.handEdited && !active.needsSafetyReview
        ? active.approvedDigest : undefined;
    const suspended = without && suspendPerformanceConfig(deadlockPath, keepCoupled);
    try {
        await triggerSteamLaunch(deadlockPath);
    } catch (error) {
        if (suspended) resumePerformanceConfig(deadlockPath);
        throw error;
    }
    if (suspended || digest) followSession(deadlockPath, suspended, digest);
}

/**
 * Launch the game with mods active. If a previous vanilla-launch stash is
 * still on disk (e.g. grimoire crashed during a prior vanilla session), we
 * restore mods first so the user actually gets a modded session.
 */
export async function launchModded({
    deadlockPath,
    launchWithoutPerformance = false,
    onRestoreComplete,
    beforeLaunch,
}: LaunchOptions): Promise<void> {
    if (launchInFlight) {
        throw new Error('Another launch is already in progress');
    }
    launchInFlight = true;
    try {
        assertSteamIdle(deadlockPath);
        const stash = await readStash();
        if (stash) {
            const result = await restoreFromStash(deadlockPath, stash);
            onRestoreComplete?.(result);
            if (result.failed.length > 0) {
                throw new Error(
                    `Couldn't restore ${result.failed.length} mod(s). Make sure Deadlock is fully closed and try again.`
                );
            }
        }
        const guard = await runPatchGuard(deadlockPath);
        if (guard.deferred) throw new Error(guard.deferred === 'steam-updating' ? 'STEAM_UPDATING' : 'COMPLOCK_SESSION_LOCKED');
        await assertActiveModsSafety(deadlockPath);
        await beforeLaunch?.();
        await syncLaunchOptionsToSteam();
        await startPerformanceSession(deadlockPath, launchWithoutPerformance);
    } finally {
        launchInFlight = false;
    }
}

/**
 * Launch the game without user mods active. Stashes every user VPK in the
 * priority/addon roots, triggers Steam, then schedules a background restore
 * after the game mounts. Locker-managed priority artifacts keep their existing
 * lifecycle and are not part of the user-mod stash.
 *
 * If the Steam launch itself fails, we immediately restore from the stash
 * we just wrote, leaving the user in exactly the state they were in before.
 */
export async function launchVanilla({
    deadlockPath,
    launchWithoutPerformance = false,
    onRestoreComplete,
    beforeLaunch,
}: LaunchOptions): Promise<void> {
    assertSteamIdle(deadlockPath);
    if (launchInFlight) {
        throw new Error('Another launch is already in progress');
    }
    launchInFlight = true;

    // If there's already a stash on disk, don't stack. Caller should restore first.
    const existing = await readStash();
    if (existing) {
        launchInFlight = false;
        throw new Error(
            'A previous vanilla launch is still pending restore. Restore or retry first.'
        );
    }

    let stash: VanillaStash;
    try {
        // Inside the lock so batches already running finish first and queued ones see the window.
        stash = await runExclusiveModMutation(
            async () => {
                beginVanillaWindow();
                return stashEnabledMods(deadlockPath);
            },
            { exemptFromVanillaWindow: true }
        );
    } catch (err) {
        // Mid-stash failure — try to restore whatever made it into disabled/
        // before rethrowing, so we don't leave the user with half-moved files.
        try {
            const current = await readStash();
            if (current) {
                await restoreFromStash(deadlockPath, current);
            }
        } finally {
            endVanillaWindow();
            launchInFlight = false;
        }
        throw err;
    }

    try {
        // Vanilla leaves reserved Locker artifacts mounted. Inspect those too.
        await assertActiveModsSafety(deadlockPath);
        await beforeLaunch?.();
        await syncLaunchOptionsToSteam();
        await startPerformanceSession(deadlockPath, launchWithoutPerformance, false);
    } catch (err) {
        // Steam URL failed — immediately restore so the user isn't left with
        // no mods AND no game.
        await restoreFromStash(deadlockPath, stash);
        launchInFlight = false;
        throw err;
    }

    // Release the lock now; the background restore is independent.
    launchInFlight = false;
    scheduleMidLaunchRestore(deadlockPath, onRestoreComplete);
}

/**
 * Called on app startup. If a stash exists:
 *   - If Deadlock isn't running, restore immediately. Most common case: user
 *     quit grimoire during a vanilla session, then reopened it after closing
 *     the game.
 *   - If Deadlock IS running, the game has already mounted the (empty) addons
 *     folder, so it's safe to restore now — the restored files won't be seen
 *     until the next game launch. We still retry if Windows locks the files.
 */
export async function recoverFromStashOnStartup(
    deadlockPath: string
): Promise<RestoreResult | null> {
    try {
        const history = new PerformanceHistory(deadlockPath);
        history.recover();
        if (existsSync(history.suspended)) {
            if (await probeDeadlockRunning(deadlockPath) === false) resumePerformanceConfig(deadlockPath);
            else followSession(deadlockPath, true, undefined, true);
        }
    } catch (error) {
        console.error('[launch] Performance recovery pending:', error);
    }
    const stash = await readStash();
    if (!stash) return null;
    return restoreFromStash(deadlockPath, stash);
}
