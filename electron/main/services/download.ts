import { existsSync, constants } from 'fs';
import { promises as fs, statSync } from 'fs';
import { join, basename, extname, resolve } from 'path';
import { tmpdir } from 'os';
import { BrowserWindow } from 'electron';
import { assertVpkSafety } from './modSafety';
import { getDisabledPath } from './deadlock';
import { extractArchive, isArchive, checkOneClickOptOut, scanSuspiciousFiles, type ExtractedVpk } from './extract';
import { getCursorPacks, installCursorArchive, setActiveCursorPack, type CursorPackSource } from './cursorPacks';
import { buildVpkIndexBySize } from './vpkVariantIndex';
import { randomUUID } from 'crypto';
import { setModMetadataWithHash, getModMetadata, loadMetadata, hashFileSha256, type ModMetadata } from './metadata';
import { detectModHeroes, isModHeroDetectionEligible } from './modHeroDetection';
import { fetchModDetails, readCachedCategoryPaths, type GameBananaModDetails } from './gamebanana';
import type { CategoryPaths } from '../../../src/lib/categoryPaths';
import { makeDisabledFileName, scanMods, disableMod, enableMod, generateModId, runExclusiveModMutation } from './mods';
import { imprintFreshlyInstalled, imprintOneMod } from './imprintMods';
import { validateDownloadUrl, validateFileSize } from './security';
import { complockBuilderType, COMPLOCK_BUILDER_ORIGIN, forgeFileNameStem } from './forgeProtocol';
import { gameBananaFileServerSelector } from './gamebananaFileServers';
import { downloadTransfer, DownloadSuspendedError, isDownloadSuspended, type DownloadTransferCheckpoint, type DownloadServerStatus } from './downloadTransfer';
import { getActiveDeadlockPath, loadSettings } from './settings';
import { isCopyingModsToDev } from './devMods';
import { getGameBananaDownloadProxyAgent } from './gamebananaDownloadProxy';
import { isSystemDownloadProxyAgent } from './downloadProxyTransport';
import { getVpkLabels, validateImportVpk } from './vpk';
/** Preserve user grouping when another original file of a submission is downloaded. */
function inheritDownloadedGroup(metadata: ModMetadata): ModMetadata {
    const owner = Object.values(loadMetadata()).find(member => member.localImport === false
        && member.localGroupId && member.gameBananaId === metadata.gameBananaId
        && (member.sourceSection ?? 'Mod') === (metadata.sourceSection ?? 'Mod'));
    return owner ? { ...metadata, localGroupId: owner.localGroupId, localImport: false,
        modName: owner.modName || metadata.modName } : metadata;
}

// DownloadModArgs is single-sourced in src/types/electron.ts; re-exported
// because ipc/gamebanana.ts imports it from this service.
import type { DownloadModArgs, DownloadQueueItem } from '../../../src/types/electron';
export type { DownloadModArgs };

const GAMEBANANA_FILECACHE_HOST = /^filecache\d+\.gamebanana\.com$/;

export interface DownloadInstallResult {
    installedVpks: string[];
}

export interface ManagedDownloadHooks {
    beforeStart?: () => Promise<void>;
    /** Promotions can reuse installed files instead of downloading them again. */
    execute?: (signal: AbortSignal) => Promise<DownloadInstallResult>;
    afterInstall: (result: DownloadInstallResult) => Promise<void>;
}

/** Includes cancellation before a queued download starts and picker dismissal. */
export function isDownloadCancelled(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return message === 'CANCELLED_BY_USER'
        || message === 'Cancelled by user'
        || message === 'User cancelled multi-VPK pick'
        || message === 'User cancelled install due to suspicious files';
}

export interface OneClickInstallArgs {
    archiveUrl: string;
    modType?: string;
    modId?: number;
    /** Optional pre-fetched details — avoids re-hitting the GB API. */
    enrichedDetails?: GameBananaModDetails;
}

type DisabledSiblingVariant = { id: string; name: string; fileName: string };

/**
 * Strip the trailing archive extension from a GameBanana filename so we keep
 * a clean stem to use as a label fallback. Case-insensitive; leaves the rest
 * of the name untouched (underscores etc. survive — the picker can prettify).
 */
function stripArchiveExtension(name: string): string {
    return name.replace(/\.(zip|7z|rar|vpk)$/i, '').trim();
}

/**
 * GameBanana's per-file download URLs are `/dl/<fileId>` (or `/mmdl/<fileId>`).
 * The trailing path segment IS the file id, so we can recover it deterministically
 * from the archive URL handed to the 1-click protocol — no enrichment, no header
 * parsing required. Returns undefined when the URL isn't shaped like a GB
 * file-download endpoint.
 */
function extractGameBananaFileIdFromUrl(url: string): number | undefined {
    try {
        const parsed = new URL(url);
        if (!parsed.hostname.endsWith('gamebanana.com')) return undefined;
        const segments = parsed.pathname.split('/').filter(Boolean);
        const last = segments[segments.length - 1];
        if (!last) return undefined;
        const id = parseInt(last, 10);
        return Number.isFinite(id) && id > 0 ? id : undefined;
    } catch {
        return undefined;
    }
}

async function createDownloadWorkDir(): Promise<string> {
    return fs.mkdtemp(join(tmpdir(), 'grimoire-download-'));
}

async function cleanupDownloadWorkDir(workDir: string): Promise<void> {
    try {
        await fs.rm(workDir, { recursive: true, force: true });
    } catch (err) {
        console.warn(`[download] Failed to clean temporary download folder ${workDir}:`, err);
    }
}

function normalizePathForCompare(filePath: string): string {
    const normalized = resolve(filePath);
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/** Detect from each installed payload, after its original archive path is known. */
function readHeroCategoryPaths(metadata: ModMetadata): CategoryPaths | undefined {
    return metadata.categoryId !== undefined && (metadata.sourceSection ?? 'Mod') === 'Mod'
        ? readCachedCategoryPaths() : undefined;
}

function stampVpkHeroDetection<T extends ModMetadata>(base: T, vpkPath: string, categoryPaths?: CategoryPaths): T {
    if (!isModHeroDetectionEligible(base, categoryPaths)) return base;
    const stat = statSync(vpkPath);
    const heroDetection = detectModHeroes({
        path: vpkPath, size: stat.size, installedAt: stat.mtime.toISOString(),
    }, base, categoryPaths);
    return heroDetection ? { ...base, heroDetection } : base;
}

async function moveFileWithoutOverwrite(sourcePath: string, destinationPath: string): Promise<void> {
    if (normalizePathForCompare(sourcePath) === normalizePathForCompare(destinationPath)) {
        return;
    }

    if (existsSync(destinationPath)) {
        throw new Error(`Refusing to overwrite existing mod file: ${basename(destinationPath)}`);
    }

    try {
        await fs.rename(sourcePath, destinationPath);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EXDEV') {
            throw err;
        }

        await fs.copyFile(sourcePath, destinationPath, constants.COPYFILE_EXCL);
        await fs.unlink(sourcePath);
    }
}

// Download queue to prevent race conditions with VPK priority assignment
interface QueuedDownload {
    jobId: string;
    phase: NonNullable<DownloadQueueItem['phase']>;
    progress?: DownloadQueueItem['progress'];
    started: boolean;
    checkpoint: DownloadTransferCheckpoint;
    workDir?: string;
    details?: GameBananaModDetails;
    responseFilename?: string;
    deadlockPath: string;
    args: DownloadModArgs;
    directUrl?: string;
    enrichedDetails?: GameBananaModDetails;
    hooks?: ManagedDownloadHooks;
    mainWindow: BrowserWindow | null;
    resolve: (result: DownloadInstallResult) => void;
    reject: (error: Error) => void;
}

const downloadQueue: QueuedDownload[] = [];
let isProcessingQueue = false;
let currentJob: {
    item: QueuedDownload;
    cancelled: boolean;
    finalizing: boolean;
    abort: AbortController;
    pause: AbortController;
} | null = null;
let priorityJobId: string | null = null;

// Cancellation handle for the in-flight phase of the current download. The
// active phase (HTTP fetch, multi-VPK picker prompt) installs a teardown
// function here; cancelActiveDownload() invokes it. Only one phase is active
// at a time, so a single slot is enough.
let currentCancelHandler: (() => void) | null = null;

/**
 * Get the current download queue state for UI display
 */
export function getDownloadQueue(): DownloadQueueItem[] {
    return downloadQueue.map(toQueueItem);
}

function toQueueItem(item: QueuedDownload): DownloadQueueItem {
    return {
        jobId: item.jobId,
        phase: item.phase,
        ...(item.progress ? { progress: { ...item.progress } } : {}),
        modId: item.args.modId,
        fileId: item.args.fileId,
        fileName: item.args.fileName,
        modName: item.args.modName,
    };
}

/**
 * Get the currently downloading item
 */
export function getCurrentDownload(): DownloadQueueItem | null {
    return currentJob ? toQueueItem(currentJob.item) : null;
}

function newJob(): Pick<QueuedDownload, 'jobId' | 'phase' | 'started' | 'checkpoint'> {
    return { jobId: randomUUID(), phase: 'queued', started: false, checkpoint: {} };
}

function assertDownloadAllowed(): void {
    if (isCopyingModsToDev()) throw new Error('Wait for the developer library copy to finish before downloading mods.');
}

async function cleanupJob(item: QueuedDownload): Promise<void> {
    if (item.workDir) {
        await cleanupDownloadWorkDir(item.workDir);
        item.workDir = undefined;
    }
}

/** Move one waiting job without overwriting concurrent additions. */
export function moveQueuedDownload(jobId: string, beforeJobId: string | null): boolean {
    // Finish the accepted priority handoff before accepting another drag order.
    if (currentJob?.pause.signal.aborted) return false;
    const index = downloadQueue.findIndex(item => item.jobId === jobId);
    if (index === -1 || (beforeJobId !== null && !downloadQueue.some(item => item.jobId === beforeJobId))) return false;
    if (jobId === beforeJobId) return true;
    const [item] = downloadQueue.splice(index, 1);
    const destination = beforeJobId === null ? downloadQueue.length : downloadQueue.findIndex(item => item.jobId === beforeJobId);
    downloadQueue.splice(destination, 0, item);
    emitQueueUpdate();
    return true;
}

/** Start a waiting job now, or next when the active install cannot be interrupted. */
export function prioritizeQueuedDownload(jobId: string): boolean {
    const index = downloadQueue.findIndex(item => item.jobId === jobId);
    if (index === -1) return false;
    const [item] = downloadQueue.splice(index, 1);
    downloadQueue.unshift(item);
    if (currentJob && !currentJob.cancelled && !currentJob.item.hooks?.execute &&
        (currentJob.item.phase === 'preparing' || currentJob.item.phase === 'downloading')) {
        priorityJobId = jobId;
        currentJob.pause.abort();
    }
    emitQueueUpdate();
    void processQueue();
    return true;
}

function setJobPhase(item: QueuedDownload, phase: QueuedDownload['phase']): void {
    if (item.phase === phase) return;
    item.phase = phase;
    emitQueueUpdate();
}

async function transferJob(
    job: QueuedDownload,
    url: string,
    destinationPath: string,
    abort: AbortController,
    pauseSignal: AbortSignal,
): Promise<void> {
    const cancel = () => abort.abort(new Error('CANCELLED_BY_USER'));
    currentCancelHandler = cancel;
    setJobPhase(job, 'downloading');
    try {
        await downloadFile(url, destinationPath, (downloaded, total) => {
            job.progress = { downloaded, total };
            job.mainWindow?.webContents.send('download-progress', {
                jobId: job.jobId, modId: job.args.modId, fileId: job.args.fileId, downloaded, total,
            });
        }, undefined, undefined, name => {
            job.responseFilename = name;
        }, abort.signal, status => {
            job.mainWindow?.webContents.send('download-server-status', {
                jobId: job.jobId, modId: job.args.modId, fileId: job.args.fileId, ...status,
            });
        }, job.checkpoint, pauseSignal);
        if (abort.signal.aborted) throw new Error('CANCELLED_BY_USER');
        if (pauseSignal.aborted) throw new DownloadSuspendedError();
        setJobPhase(job, 'installing');
    } finally {
        if (currentCancelHandler === cancel) currentCancelHandler = null;
    }
}

export function isDownloadTargetQueued(modId: number, fileId: number): boolean {
    return (currentJob?.item.args.modId === modId && currentJob.item.args.fileId === fileId)
        || downloadQueue.some((item) => item.args.modId === modId && item.args.fileId === fileId);
}

/**
 * Remove one queued target (cancel before download starts). fileId remains
 * optional for older callers that intentionally cancel the first row by mod.
 */
export function removeFromQueue(modId: number, fileId?: number, jobId?: string): boolean {
    const index = downloadQueue.findIndex(item =>
        item.args.modId === modId && (fileId === undefined || item.args.fileId === fileId) &&
        (jobId === undefined || item.jobId === jobId)
    );
    if (index !== -1) {
        const removed = downloadQueue.splice(index, 1)[0];
        cancelQueuedJob(removed);
        emitQueueUpdate();
        return true;
    }
    return false;
}

function cancelQueuedJob(item: QueuedDownload): void {
    if (priorityJobId === item.jobId) priorityJobId = null;
    void cleanupJob(item).then(() => item.reject(new Error('Cancelled by user')));
}

/** Remove waiting jobs together without cancelling the active installation. */
export function cancelQueuedDownloads(): void {
    const removed = downloadQueue.splice(0);
    if (removed.length === 0) return;
    removed.forEach(cancelQueuedJob);
    emitQueueUpdate();
}

/** Cancel one exact target regardless of whether it is queued or active. */
export function cancelDownloadTarget(modId: number, fileId: number, jobId?: string): boolean {
    if (currentJob?.item.args.modId === modId && currentJob.item.args.fileId === fileId &&
        (jobId === undefined || currentJob.item.jobId === jobId)) {
        return cancelActiveDownload();
    }
    return removeFromQueue(modId, fileId, jobId);
}

/**
 * Emit queue update event to all windows
 */
function emitQueueUpdate(): void {
    const windows = BrowserWindow.getAllWindows();
    const queueState = getDownloadQueue();
    for (const win of windows) {
        win.webContents.send('download-queue-updated', {
            queue: queueState,
            count: queueState.length,
            currentDownload: getCurrentDownload(),
        });
    }
}

/**
 * Add a download to the queue (public API)
 * Prevents duplicate mods from being queued
 */
export function downloadMod(
    deadlockPath: string,
    args: DownloadModArgs,
    mainWindow: BrowserWindow | null
): Promise<DownloadInstallResult> {
    assertDownloadAllowed();
    // Dedup at (modId, fileId), not modId alone: a single submission can have
    // multiple files (Gold/Silver variants, lite/HD versions) and profile
    // imports legitimately queue several of them back-to-back. Also check the
    // in-progress download — handleConfirm fires its calls in one tick, so
    // call N+1 races against processQueue having already shifted call N out.
    const sameTarget = (q: QueuedDownload) =>
        q.args.modId === args.modId && q.args.fileId === args.fileId;
    if (downloadQueue.some(sameTarget)) {
        console.log(`[downloadMod] Mod ${args.modId} file ${args.fileId} already queued, skipping`);
        return Promise.resolve({ installedVpks: [] });
    }
    if (
        currentJob?.item.args.modId === args.modId &&
        currentJob.item.args.fileId === args.fileId
    ) {
        console.log(`[downloadMod] Mod ${args.modId} file ${args.fileId} already downloading, skipping`);
        return Promise.resolve({ installedVpks: [] });
    }

    return new Promise((resolve, reject) => {
        downloadQueue.push({ ...newJob(), deadlockPath, args, mainWindow, resolve, reject });
        emitQueueUpdate();
        processQueue();
    });
}

/** Queue a replacement and finish its filesystem work before advancing FIFO. */
export function enqueueManagedDownload(
    deadlockPath: string,
    args: DownloadModArgs,
    mainWindow: BrowserWindow | null,
    hooks: ManagedDownloadHooks,
): Promise<DownloadInstallResult> {
    assertDownloadAllowed();
    if (isDownloadTargetQueued(args.modId, args.fileId)) {
        return Promise.reject(new Error('This mod file is already queued or downloading.'));
    }
    return new Promise((resolve, reject) => {
        downloadQueue.push({
            ...newJob(),
            deadlockPath,
            args: { ...args, isReplacement: true },
            mainWindow,
            hooks,
            resolve,
            reject,
        });
        emitQueueUpdate();
        void processQueue();
    });
}

/**
 * Queue a 1-Click install triggered by a `grimoire:` protocol URL.
 * Differs from downloadMod in that the archive URL is already known —
 * we skip the GameBanana file lookup and (optionally) enrich metadata
 * via fetchModDetails when modId+modType were passed in the URL.
 */
export function downloadModFromUrl(
    deadlockPath: string,
    oneClick: OneClickInstallArgs,
    mainWindow: BrowserWindow | null
): Promise<DownloadInstallResult> {
    assertDownloadAllowed();
    validateDownloadUrl(oneClick.archiveUrl);

    const fileName = deriveFileNameFromUrl(oneClick.archiveUrl);
    // Use the real GB modId when available, otherwise a synthetic negative id
    // so the queue/UI can track this install without colliding with real mods.
    const modId = oneClick.modId ?? -Math.floor(Date.now() / 1000);
    const fileId = -1;

    const alreadyQueued = currentJob?.item.directUrl === oneClick.archiveUrl || downloadQueue.some(
        (q) => q.directUrl === oneClick.archiveUrl
    );
    if (alreadyQueued) {
        console.log(`[downloadModFromUrl] Already queued: ${oneClick.archiveUrl}`);
        return Promise.resolve({ installedVpks: [] });
    }

    const args: DownloadModArgs = {
        modId,
        fileId,
        fileName,
        modName: oneClick.enrichedDetails?.name,
        section: oneClick.modType ?? 'Mod',
    };

    return new Promise((resolve, reject) => {
        downloadQueue.push({
            ...newJob(),
            deadlockPath,
            args,
            directUrl: oneClick.archiveUrl,
            enrichedDetails: oneClick.enrichedDetails,
            mainWindow,
            resolve,
            reject,
        });
        emitQueueUpdate();
        processQueue();
    });
}

function deriveFileNameFromUrl(url: string): string {
    try {
        const parsed = new URL(url);
        const segments = parsed.pathname.split('/').filter(Boolean);
        const last = segments[segments.length - 1];
        if (last && /\.(zip|7z|rar|vpk)$/i.test(last)) {
            return decodeURIComponent(last);
        }
        return `gamebanana-mod-${Date.now()}.zip`;
    } catch {
        return `gamebanana-mod-${Date.now()}.zip`;
    }
}

/**
 * Process the download queue one at a time
 */
async function processQueue(): Promise<void> {
    if (isProcessingQueue || downloadQueue.length === 0) return;
    isProcessingQueue = true;
    try {
        while (downloadQueue.length > 0) {
            const item = downloadQueue.shift()!;
            const active = {
                item, cancelled: false, finalizing: false,
                abort: new AbortController(), pause: new AbortController(),
            };
            currentJob = active;
            item.phase = item.hooks?.execute ? 'installing' : 'preparing';
            emitQueueUpdate();
            try {
                if (!item.started) {
                    await item.hooks?.beforeStart?.();
                    item.started = true;
                }
                if (active.cancelled) throw new Error('CANCELLED_BY_USER');
                if (active.pause.signal.aborted) throw new DownloadSuspendedError();
                const result = item.hooks?.execute
                    ? await item.hooks.execute(active.abort.signal)
                    : item.directUrl
                    ? await executeOneClickDownload(item.deadlockPath, item.args, item.directUrl,
                        item.enrichedDetails, item.mainWindow, active.abort, item, active.pause.signal)
                    : await executeDownload(item.deadlockPath, item.args, item.mainWindow,
                        !!item.hooks, active.abort, item, active.pause.signal);
                if (item.hooks) {
                    if (active.cancelled) throw new Error('CANCELLED_BY_USER');
                    active.finalizing = true;
                    currentCancelHandler = null;
                    setJobPhase(item, 'finalizing');
                    await item.hooks.afterInstall(result);
                    item.mainWindow?.webContents.send('download-complete', {
                        jobId: item.jobId, modId: item.args.modId, fileId: item.args.fileId,
                        replacementModIds: item.args.replacementModIds,
                    });
                }
                await cleanupJob(item);
                item.resolve(result);
            } catch (error) {
                if (isDownloadSuspended(error) && !active.cancelled) {
                    item.phase = 'paused';
                    const priorityIndex = downloadQueue.findIndex(queued => queued.jobId === priorityJobId);
                    downloadQueue.splice(priorityIndex >= 0 ? priorityIndex + 1 : 0, 0, item);
                } else {
                    const err = active.cancelled ? new Error('CANCELLED_BY_USER')
                        : error instanceof Error ? error : new Error(String(error));
                    if (isDownloadCancelled(err)) {
                        item.mainWindow?.webContents.send('download-error', {
                            jobId: item.jobId, modId: item.args.modId, fileId: item.args.fileId,
                            errorCode: 'CANCELLED_BY_USER', message: 'Download cancelled.',
                        });
                    }
                    await cleanupJob(item);
                    item.reject(err);
                }
            } finally {
                currentCancelHandler = null;
                currentJob = null;
                priorityJobId = null;
            }
        }
    } finally {
        isProcessingQueue = false;
        emitQueueUpdate();
    }
}

/**
 * Download a file with progress reporting
 * Includes timeouts to prevent indefinite hangs (P1 fix #5)
 */
export async function downloadFile(
    url: string,
    destPath: string,
    onProgress: (downloaded: number, total: number) => void,
    connectionTimeoutMs = 30_000,
    responseTimeoutMs = 600_000,
    onResponseFilename?: (filename: string) => void,
    signal?: AbortSignal,
    onServerStatus?: (status: DownloadServerStatus) => void,
    checkpoint?: DownloadTransferCheckpoint,
    pauseSignal?: AbortSignal,
): Promise<void> {
    const abort = signal ? null : new AbortController();
    const transferSignal = signal ?? abort!.signal;
    const cancel = () => abort?.abort(new Error('CANCELLED_BY_USER'));
    if (abort) currentCancelHandler = cancel;
    try {
        const interruptedSignal = pauseSignal
            ? AbortSignal.any([transferSignal, pauseSignal])
            : transferSignal;
        const agent = await new Promise<Awaited<ReturnType<typeof getGameBananaDownloadProxyAgent>>>((resolve, reject) => {
            if (transferSignal.aborted) { reject(new Error('CANCELLED_BY_USER')); return; }
            if (pauseSignal?.aborted) { reject(new DownloadSuspendedError()); return; }
            let settled = false;
            const onAbort = () => {
                if (settled) return;
                settled = true;
                reject(transferSignal.aborted ? new Error('CANCELLED_BY_USER') : new DownloadSuspendedError());
            };
            interruptedSignal.addEventListener('abort', onAbort, { once: true });
            getGameBananaDownloadProxyAgent(url).then(
                (value) => {
                    if (settled) return;
                    settled = true;
                    interruptedSignal.removeEventListener('abort', onAbort);
                    resolve(value);
                },
                (error) => {
                    if (settled) return;
                    settled = true;
                    interruptedSignal.removeEventListener('abort', onAbort);
                    reject(error);
                },
            );
        });
        let reusedInitialAgent = false;
        await downloadTransfer({
            agent,
            resolveAgent: !agent || isSystemDownloadProxyAgent(agent)
                ? (target) => {
                    if (!reusedInitialAgent && target === url) {
                        reusedInitialAgent = true;
                        return Promise.resolve(agent);
                    }
                    return getGameBananaDownloadProxyAgent(target);
                }
                : undefined,
            candidateUrls: [url], destinationPath: destPath, onProgress,
            onResponseFilename, connectionTimeoutMs,
            stallTimeoutMs: Math.min(responseTimeoutMs, 60_000),
            signal: transferSignal, pauseSignal, checkpoint, onServerStatus,
            resolveRedirectCandidates: async (redirectUrl, selectionSignal) => {
                const redirectHost = new URL(redirectUrl).hostname;
                if (!GAMEBANANA_FILECACHE_HOST.test(redirectHost)) return undefined;
                const canonicalUrl = new URL(redirectUrl);
                canonicalUrl.hostname = 'files.gamebanana.com';
                let candidates: string[];
                try {
                    candidates = await gameBananaFileServerSelector.getCandidates(
                        canonicalUrl.toString(), selectionSignal, redirectHost,
                        loadSettings().gameBananaFileServer,
                    );
                } catch (error) {
                    if (selectionSignal?.aborted) throw error;
                    console.warn('[download] Fileserver selection failed; using GameBanana route:', error);
                    candidates = [];
                }
                const direct = candidates.filter(candidate => {
                    try { return GAMEBANANA_FILECACHE_HOST.test(new URL(candidate).hostname); }
                    catch { return false; }
                });
                if (!direct.some(candidate => new URL(candidate).hostname === redirectHost)) direct.push(redirectUrl);
                return direct;
            },
        });
    } finally {
        if (currentCancelHandler === cancel) currentCancelHandler = null;
    }
}

/**
 * Stage extracted VPKs into the disabled folder under free-form, unique names
 * (async). New mods are installed disabled and a disabled mod holds no pakNN
 * load-order slot, so installs don't consume the 99 enabled slots and the
 * library is effectively uncapped. A real pakNN slot is assigned later, on
 * enable. Returns the final filenames.
 */
interface RenamedVpk {
    /** Final on-disk (disabled) filename. */
    fileName: string;
    /** The archive variant folder this VPK came from, if any. */
    archiveFolder?: string;
    /** The VPK's original basename inside the archive. Combined with
     *  archiveFolder this is a cross-machine-stable identity (unlike fileName,
     *  which gets a random suffix on collision), used to stamp a deterministic
     *  vpkIndex so shared profiles restore the right sibling. */
    sourceFileName: string;
}

/**
 * Cursor mods ship loose BMPs instead of a VPK (see cursorFiles.ts), so an
 * archive with no VPK gets a second look for cursor sets. Applied right away
 * only when downloads auto-enable, like any other mod, except that reinstalling
 * the active pack always reapplies it so the game gets the new files. True
 * when the archive was a cursor mod.
 */
async function installAsCursorMod(
    deadlockPath: string,
    archivePath: string,
    workDir: string,
    source: CursorPackSource,
    autoApply = true,
): Promise<boolean> {
    const packs = await installCursorArchive(archivePath, workDir, source);
    if (packs.length === 0) return false;
    if (!autoApply) return true;
    const { activeId } = await getCursorPacks();
    const target = packs.find((p) => p.id === activeId)
        ?? (loadSettings().autoEnableDownloads === true ? packs[0] : undefined);
    if (target) {
        // The pack is installed either way; failing to apply it (e.g. the game's
        // cursor folder is missing) must not report the download as failed.
        await setActiveCursorPack(deadlockPath, target.id).catch((err) =>
            console.error('[downloadMod] Installed cursor pack could not be applied:', err));
    }
    return true;
}

/** Title-case a variant folder for display: `Tailed_mod_Beard` -> `Tailed Mod Beard`. */
function prettifyVariant(folder: string): string {
    return folder
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\b\w/g, (c) => c.toUpperCase());
}

async function assertDownloadSafety(
    path: string,
    options: Parameters<typeof assertVpkSafety>[1],
    abort?: AbortController,
): Promise<void> {
    if (!abort) return assertVpkSafety(path, options);
    const previous = currentCancelHandler;
    const cancel = () => abort.abort(new Error('CANCELLED_BY_USER'));
    currentCancelHandler = cancel;
    try {
        await assertVpkSafety(path, { ...options, signal: abort.signal });
    } finally {
        if (currentCancelHandler === cancel) currentCancelHandler = previous;
    }
}

async function renameVpksToAvoidConflicts(
    _deadlockPath: string,
    targetPath: string,
    extractedVpks: ExtractedVpk[],
    nameHint?: string,
    abort?: AbortController,
): Promise<RenamedVpk[]> {
    // Validate the entire selection before moving any candidate or replacing peers.
    for (const vpk of extractedVpks) await assertDownloadSafety(vpk.path, { allowUntrusted: true, context: 'installation', name: nameHint }, abort);
    const taken = existsSync(targetPath)
        ? new Set((await fs.readdir(targetPath)).map((n) => n.toLowerCase()))
        : new Set<string>();
    const renamedFiles: RenamedVpk[] = [];

    for (const { path: vpkPath, fileName, archiveFolder } of extractedVpks) {
        // Prefer the extracted VPK's own descriptive name; for bare pakNN
        // downloads fall back to the variant folder (so sibling variants get
        // distinct, readable names) and then the mod's GameBanana name.
        const finalFileName = makeDisabledFileName(fileName, taken, nameHint, archiveFolder);
        taken.add(finalFileName.toLowerCase());

        if (finalFileName !== fileName) {
            console.log(`[renameVpks] Installing ${fileName} as ${finalFileName} (disabled)`);
        }

        await moveFileWithoutOverwrite(vpkPath, join(targetPath, finalFileName));
        renamedFiles.push({ fileName: finalFileName, archiveFolder, sourceFileName: fileName });
    }

    return renamedFiles;
}

async function collectVpkFileSizes(
    targetPath: string,
    installedVpks: string[]
): Promise<Record<string, number>> {
    return Object.fromEntries(
        await Promise.all(
            installedVpks.map(async (vpk) => {
                const stat = await fs.stat(join(targetPath, vpk));
                return [vpk, stat.size] as const;
            })
        )
    );
}

async function enableInstalledVpks(
    deadlockPath: string,
    installedVpks: string[],
    context: string
): Promise<void> {
    if (installedVpks.length === 0) return;

    const refreshed = await scanMods(deadlockPath);
    for (const vpkFileName of installedVpks) {
        const newMod = refreshed.find((m) => m.fileName === vpkFileName);
        if (!newMod || newMod.enabled) continue;
        try {
            await enableMod(deadlockPath, newMod.id);
        } catch (err) {
            console.warn(`[download] Failed to auto-enable ${vpkFileName} (${context}):`, err);
        }
    }
}

async function disableSiblingVariants(
    deadlockPath: string,
    installedVpks: string[],
    modId: number | undefined,
    fileId: number | undefined
): Promise<DisabledSiblingVariant[]> {
    if (installedVpks.length === 0 || modId === undefined || modId <= 0) return [];

    const installedSet = new Set(installedVpks);
    const allMods = await scanMods(deadlockPath);
    // scanMods returns filesystem state only; gameBananaId and gameBananaFileId
    // live in the metadata sidecar. Read them per-mod here or the filter never
    // matches and no sibling variants get disabled.
    const stalePeers = allMods.filter((m) => {
        if (!m.enabled) return false;
        if (installedSet.has(m.fileName)) return false;
        const meta = getModMetadata(m.metaKey);
        return (
            meta?.localImport !== true && meta?.gameBananaId === modId &&
            (fileId === undefined || meta?.gameBananaFileId !== fileId)
        );
    });
    const disabledPeers: DisabledSiblingVariant[] = [];
    for (const peer of stalePeers) {
        console.log(`[download] Auto-disabling sibling variant: ${peer.fileName}`);
        await disableMod(deadlockPath, peer.id);
        disabledPeers.push({ id: peer.id, name: peer.name, fileName: peer.fileName });
    }
    return disabledPeers;
}

interface PostInstallTarget {
    /** GameBanana ids of the freshly installed file; siblings share the mod id. */
    modId: number | undefined;
    fileId: number | undefined;
    /** Ids reported in the mods-auto-disabled event. */
    eventModId: number;
    eventFileId: number;
    /** The install replaces content its caller removes afterwards. */
    isReplacement: boolean;
}

/**
 * Settle which freshly installed VPKs end up enabled.
 *
 * Switching variants: when the user installs a different file of a mod they
 * already have enabled, the previously enabled siblings are disabled and the
 * new pick is enabled, so sibling variants (which usually touch the same game
 * files) don't conflict. That only applies to plain installs (Browse,
 * one-click, collection import). An install that replaces specific files
 * leaves the siblings alone: its caller deletes the replaced files afterwards
 * and restores their enabled and Global state onto the new file, and
 * disabling siblings would switch off the user's other files from the same
 * mod (an announcer pack beside the main file it updated).
 * Opt-out: settings.autoDisableSiblingVariants = false keeps every variant
 * enabled (e.g. a mod page whose separate files are meant to run together).
 */
export async function applyPostInstallEnableRules(
    deadlockPath: string,
    installedVpks: string[],
    target: PostInstallTarget,
    mainWindow: BrowserWindow | null,
    logPrefix: string,
): Promise<void> {
    const settings = loadSettings();
    let enabledInstalledVpks = false;
    if (!target.isReplacement && settings.autoDisableSiblingVariants !== false) {
        try {
            const disabledPeers = await disableSiblingVariants(deadlockPath, installedVpks, target.modId, target.fileId);
            // Downloads land in /disabled by default, so just disabling the
            // previously-enabled sibling would leave the mod entirely off.
            // When we kick an enabled variant, move the freshly-downloaded
            // VPK(s) into the addons folder so the new variant ends up active.
            if (disabledPeers.length > 0 && installedVpks.length > 0) {
                await enableInstalledVpks(deadlockPath, installedVpks, 'sibling-variant');
                enabledInstalledVpks = true;
                mainWindow?.webContents.send('mods-auto-disabled', {
                    reason: 'sibling-variant',
                    modId: target.eventModId,
                    fileId: target.eventFileId,
                    disabled: disabledPeers,
                });
            }
        } catch (err) {
            console.warn(`${logPrefix} Failed to auto-disable sibling variants:`, err);
        }
    }

    if (settings.autoEnableDownloads === true && !enabledInstalledVpks) {
        // The install already succeeded; an enable failure (e.g. scanMods
        // hitting a transient FS error) must not reject the download promise
        // and report the whole download as failed.
        try {
            await enableInstalledVpks(deadlockPath, installedVpks, 'auto-enable-downloads');
        } catch (err) {
            console.warn(`${logPrefix} Failed to auto-enable new downloads:`, err);
        }
    }
}

/**
 * Execute the actual download (internal, called from queue)
 */
async function executeDownload(
    deadlockPath: string,
    args: DownloadModArgs,
    mainWindow: BrowserWindow | null,
    managed: boolean,
    abort: AbortController,
    job: QueuedDownload,
    pauseSignal: AbortSignal,
): Promise<DownloadInstallResult> {
    const { modId, fileId, fileName, section = 'Mod' } = args;

    console.log(`[downloadMod] Starting download: modId=${modId}, fileId=${fileId}, fileName=${fileName}`);

    // Get mod details to find download URL. includeSubmitter so the author
    // name can be stamped into metadata (and later into the imprint).
    const details = job.details ??= await fetchModDetails(modId, section, { includeSubmitter: true });
    if (abort.signal.aborted) throw new Error('CANCELLED_BY_USER');
    if (pauseSignal.aborted) throw new DownloadSuspendedError();

    if (!details.files || details.files.length === 0) {
        throw new Error(
            'This mod has no downloadable files on GameBanana. It may have been ' +
            'revoked (copyright, moderation) or the author removed the file. ' +
            'Open the mod page in Browse to check for a current version.'
        );
    }

    const file = details.files.find((f) => f.id === fileId);
    if (!file) {
        throw new Error(
            'The specific file Grimoire had cached for this mod is no longer on ' +
            'GameBanana (likely revoked or replaced). Open the mod page in Browse ' +
            'and pick a current file, or refresh the catalog.'
        );
    }

    // Validate download URL before proceeding (P0 security fix)
    validateDownloadUrl(file.downloadUrl);

    // Stage downloads before moving them into the disabled folder so an
    // incoming pakNN file cannot overwrite an existing mod before we rename it.
    const targetPath = getDisabledPath(deadlockPath);
    const workDir = job.workDir ??= await createDownloadWorkDir();
    const downloadPath = join(workDir, basename(fileName));

    console.log(`[downloadMod] Downloading to: ${downloadPath}`);

    // Download with progress
    const expectedSize = file.fileSize || 0;
    await transferJob(job, file.downloadUrl, downloadPath, abort, pauseSignal);

    // Verify file size after download (P0 security fix)
    try {
        const actualSize = statSync(downloadPath).size;
        validateFileSize(expectedSize, actualSize);
    } catch (sizeError) {
        // Clean up failed download
        if (existsSync(downloadPath)) {
            await fs.unlink(downloadPath).catch(() => { });
        }
        throw sizeError;
    }

    console.log(`[downloadMod] Download complete, checking for archive...`);

    // Get metadata for later
    const thumbnail = details.previewMedia?.images?.[0];
    const thumbnailUrl = thumbnail
        ? `${thumbnail.baseUrl}/${thumbnail.file530 || thumbnail.file}`
        : undefined;

    // GameBanana lets mod authors label each file (e.g. "Gold w/ alt candle").
    // Persist that header so the variant picker can show meaningful names by
    // default — much friendlier than raw VPK filenames. Trim because the
    // upstream field occasionally has surrounding whitespace.
    const selectedFile = details.files?.find((f) => f.id === fileId);
    const fileDescription = selectedFile?.description?.trim();
    // Many mod authors leave file descriptions blank, so also capture the
    // GB filename stem (e.g. "galaxy_rem_gold.zip" → "galaxy_rem_gold").
    // This becomes the picker's second-line fallback so variants get a
    // meaningful label even when the description is empty.
    const sourceFileNameStem = stripArchiveExtension(fileName);

    const metadata = {
        modName: details.name,  // Store the actual mod name from GameBanana
        author: details.submitter?.name,  // GameBanana submitter, for the imprint
        gameBananaId: modId,
        gameBananaFileId: fileId,  // Store which specific file was downloaded
        categoryId: details.category?.id,  // Get category from mod details, not filter
        categoryName: details.category?.name,  // Also store category name for display
        thumbnailUrl,
        audioUrl: details.previewMedia?.metadata?.audioUrl,  // Persist for Sound mod preview
        sourceSection: section,
        nsfw: details.nsfw,  // Use actual NSFW flag from GameBanana
        isArchived: selectedFile?.isArchived ?? false,
        fileDescription: fileDescription && fileDescription.length > 0 ? fileDescription : undefined,
        sourceFileName: sourceFileNameStem.length > 0 ? sourceFileNameStem : undefined,
    };

    let installedVpks: string[] = [];
    let vpkIndexByFile = new Map<string, number>();
    // Final disabled filename -> prettified variant folder, for multi-variant
    // archives (e.g. Tailed_mod vs Tailed_mod_Beard). Drives the picker label
    // and the persisted variantLabel.
    const variantByFile = new Map<string, string>();
    const archivePathByFile = new Map<string, string>();

    // Extract if archive
    if (isArchive(downloadPath)) {
        console.log(`[downloadMod] Extracting archive...`);
        mainWindow?.webContents.send('download-extracting', { jobId: job.jobId, modId, fileId });

        let extractedVpks: ExtractedVpk[];
        try {
            extractedVpks = await extractArchive(downloadPath, workDir);
        } catch (extractError) {
            const errorMsg = extractError instanceof Error ? extractError.message : String(extractError);

            // The bundled extractors should handle virtually all archives; if they
            // failed, the archive is likely corrupt or uses an exotic format. We
            // still surface 7-Zip as a fallback users can try.
            const is7zError = errorMsg.includes("7z") ||
                errorMsg.includes("7-Zip") ||
                errorMsg.includes("p7zip") ||
                errorMsg.includes("unrar") ||
                errorMsg.includes("RAR extraction failed");

            mainWindow?.webContents.send('download-error', {
                modId,
                fileId,
                errorCode: is7zError ? 'MISSING_7ZIP' : 'EXTRACTION_FAILED',
                message: is7zError
                    ? "Couldn't extract this mod. Install 7-Zip from https://7-zip.org and try again."
                    : `Failed to extract mod: ${errorMsg}`,
                helpUrl: is7zError ? 'https://7-zip.org' : undefined,
            });

            // Clean up failed download
            if (existsSync(downloadPath)) {
                await fs.unlink(downloadPath).catch(() => { });
            }

            throw extractError;
        }
        if (managed && currentJob?.cancelled) throw new Error('CANCELLED_BY_USER');
        console.log(`[downloadMod] Extracted ${extractedVpks.length} VPK files:`, extractedVpks);

        if (extractedVpks.length === 0 && await installAsCursorMod(deadlockPath, downloadPath, workDir, {
            name: details.name,
            gameBananaId: modId,
            gameBananaFileId: fileId,
        }, !managed)) {
            if (!managed) mainWindow?.webContents.send('download-complete', { modId, fileId });
            return { installedVpks: [] };
        }

        // Rename VPKs to avoid conflicts
        const renamed = await renameVpksToAvoidConflicts(deadlockPath, targetPath, extractedVpks, details.name, abort);
        const stableKeyByFile = new Map<string, string>();
        for (const r of renamed) {
            if (r.archiveFolder) variantByFile.set(r.fileName, prettifyVariant(r.archiveFolder));
            // Archive folder + original basename: stable across machines/redownloads.
            stableKeyByFile.set(r.fileName, `${r.archiveFolder ?? ''}\u0000${r.sourceFileName}`);
            archivePathByFile.set(r.fileName, r.archiveFolder ? `${r.archiveFolder}/${r.sourceFileName}` : r.sourceFileName);
        }
        installedVpks = renamed.map((r) => r.fileName);

        // Multi-VPK archive (Warden Remodel et al). Previously kept only
        // the alphabetically-first VPK and silently unlinked the rest —
        // user feedback flagged that as data-loss-feeling. Now we prompt
        // when there's more than one and let the user pick which to keep.
        installedVpks.sort((a, b) => a.localeCompare(b));
        if (installedVpks.length > 1) {
            const vpkFileSizes = await collectVpkFileSizes(targetPath, installedVpks);
            vpkIndexByFile = buildVpkIndexBySize(
                installedVpks.map((f) => ({
                    fileName: f,
                    size: vpkFileSizes[f] ?? 0,
                    stableKey: stableKeyByFile.get(f),
                }))
            );
            const pickRequestId = randomUUID();
            const vpkLabels = getVpkLabels(
                installedVpks.map((vpk) => ({ fileName: vpk, absPath: join(targetPath, vpk) }))
            );
            // The author's variant folder is a more reliable picker label than
            // the heuristic VPK content summary, which returns the same hero for
            // every variant of a skin.
            for (const [vpk, label] of variantByFile) vpkLabels[vpk] = label;
            const pick = await awaitMultiVpkPick(
                pickRequestId,
                details.name ?? fileName,
                installedVpks,
                vpkLabels,
                vpkFileSizes,
                mainWindow
            );
            if (!pick || pick.selected.length === 0) {
                // Cancelled — wipe everything we extracted plus the archive.
                for (const vpk of installedVpks) {
                    const extraPath = join(targetPath, vpk);
                    if (existsSync(extraPath)) {
                        await fs.unlink(extraPath).catch(() => { });
                    }
                }
                if (existsSync(downloadPath)) {
                    await fs.unlink(downloadPath).catch(() => { });
                }
                throw new Error('User cancelled multi-VPK pick');
            }
            const selectedSet = new Set(pick.selected);
            for (const vpk of installedVpks) {
                if (!selectedSet.has(vpk)) {
                    const extraPath = join(targetPath, vpk);
                    if (existsSync(extraPath)) {
                        // Best-effort: a failed unlink of a deselected variant
                        // (Windows lock, already gone) must not fail the install
                        // of the selected VPKs, which are already on disk.
                        await fs.unlink(extraPath).catch(() => { });
                    }
                }
            }
            installedVpks = installedVpks.filter((vpk) => selectedSet.has(vpk));
        }
        // Single-VPK case: nothing to do, keep as-is.

        // Clean up archive
        if (existsSync(downloadPath)) {
            await fs.unlink(downloadPath);
        }
    } else if (extname(downloadPath).toLowerCase() === '.vpk') {
        // Direct VPK download
        const renamed = await renameVpksToAvoidConflicts(
            deadlockPath,
            targetPath,
            [{ path: downloadPath, fileName: basename(downloadPath) }],
            details.name,
            abort
        );
        installedVpks = renamed.map((r) => r.fileName);
    }

    // Save metadata for each installed VPK
    console.log(`[downloadMod] Saving metadata for ${installedVpks.length} VPKs`);
    const heroCategoryPaths = readHeroCategoryPaths(metadata);
    for (const vpkFileName of installedVpks) {
        console.log(`[downloadMod] Saving metadata for: ${vpkFileName}`);
        const vpkPath = join(targetPath, vpkFileName);
        const variantLabel = variantByFile.get(vpkFileName);
        const vpkIndex = vpkIndexByFile.get(vpkFileName);
        const archiveVpkPath = archivePathByFile.get(vpkFileName);
        const perVpkMetadata = stampVpkHeroDetection({ ...metadata, variantLabel, vpkIndex, archiveVpkPath }, vpkPath, heroCategoryPaths);
        await setModMetadataWithHash(vpkFileName, inheritDownloadedGroup(perVpkMetadata), vpkPath);
    }

    // Opt-in self-identifying embed (path B). Imprint each freshly installed VPK in
    // place now, while it is still disabled under its known fileName and its bytes
    // are pristine: the metadata.sha256 just stored IS the pre-imprint original, which
    // imprinting carries forward (never re-stamping it). Done BEFORE the sibling /
    // auto-enable logic below renames the file. Best-effort: an imprint failure must
    // not fail the install (imprintFreshlyInstalled swallows + logs per file).
    if (loadSettings().experimentalVpkImprinting) {
        await imprintFreshlyInstalled(deadlockPath, installedVpks);
    }

    // Review final bytes before any old variant is disabled or an update caller
    // receives success and deletes its previous version.
    for (const name of installedVpks) {
        await assertDownloadSafety(join(targetPath, name), { context: 'installation', name: getModMetadata(name)?.modName }, abort);
    }

    if (!managed) await applyPostInstallEnableRules(
        deadlockPath,
        installedVpks,
        { modId, fileId, eventModId: modId, eventFileId: fileId, isReplacement: !!args.isReplacement },
        mainWindow,
        '[downloadMod]',
    );

    // Managed jobs report completion after replacement finalization.
    if (!managed) mainWindow?.webContents.send('download-complete', { jobId: job.jobId, modId, fileId });
    return { installedVpks };
}

// Promises awaiting the user's decision on a suspicious-file modal. Keyed by
// requestId so the renderer can respond out-of-order or from any window.
const pendingSuspiciousDecisions = new Map<string, (accepted: boolean) => void>();

/** Renderer-facing IPC entry point: deliver the user's modal decision. */
export function resolveSuspiciousFileDecision(requestId: string, accepted: boolean): void {
    const resolver = pendingSuspiciousDecisions.get(requestId);
    if (resolver) {
        resolver(accepted);
        pendingSuspiciousDecisions.delete(requestId);
    }
}

// Multi-VPK picker decisions. The user picks which of N extracted VPKs to
// keep when an archive (e.g. Warden Remodel) contains more than one. Null
// means "cancel — discard everything".
const pendingVpkPicks = new Map<
    string,
    (decision: { selected: string[] } | null) => void
>();

/** Renderer-facing IPC entry point for multi-VPK picker responses. */
export function resolveMultiVpkPick(
    requestId: string,
    decision: { selected: string[] } | null
): void {
    const resolver = pendingVpkPicks.get(requestId);
    if (resolver) {
        resolver(decision);
        pendingVpkPicks.delete(requestId);
    }
}

/**
 * Ask the renderer which VPKs from a multi-VPK archive to keep. Returns the
 * subset the user wants to install, or null if they cancelled. Modal is
 * driven by a `multi-vpk-pick` event keyed on requestId.
 */
function awaitMultiVpkPick(
    requestId: string,
    modName: string,
    vpkFileNames: string[],
    vpkLabels: Record<string, string>,
    vpkFileSizes: Record<string, number>,
    mainWindow: BrowserWindow | null
): Promise<{ selected: string[] } | null> {
    if (currentJob?.cancelled) return Promise.resolve(null);
    return new Promise((resolve) => {
        const wrappedResolve = (decision: { selected: string[] } | null) => {
            currentCancelHandler = null;
            resolve(decision);
        };
        pendingVpkPicks.set(requestId, wrappedResolve);
        // Toast cancel mid-picker resolves the same null-decision path the
        // picker modal's Cancel button uses, so the existing cleanup runs.
        currentCancelHandler = () => {
            pendingVpkPicks.delete(requestId);
            wrappedResolve(null);
        };
        mainWindow?.webContents.send('multi-vpk-pick', {
            requestId,
            modName,
            vpkFileNames,
            vpkLabels,
            vpkFileSizes,
        });
    });
}

/**
 * Cancel the in-flight phase (HTTP fetch, multi-VPK picker or safety review)
 * for the currently-processing queue item. Returns true when a handler was
 * available and invoked. Safe no-op when nothing is in flight or the active
 * phase is non-cancellable (e.g. extracting, writing metadata). A managed job
 * can defer cancellation until installation finishes, before its finalizer.
 */
export function cancelActiveDownload(): boolean {
    if (currentJob) {
        if (currentJob.finalizing || currentJob.cancelled) return false;
        if (!currentJob.item.hooks && currentJob.item.phase === 'installing' && !currentCancelHandler) return false;
        currentJob.cancelled = true;
        currentJob.abort.abort(new Error('CANCELLED_BY_USER'));
        const handler = currentCancelHandler;
        currentCancelHandler = null;
        handler?.();
        return true;
    }
    if (!currentCancelHandler) return false;
    const handler = currentCancelHandler;
    currentCancelHandler = null;
    handler();
    return true;
}

function awaitSuspiciousDecision(
    requestId: string,
    modName: string,
    files: string[],
    mainWindow: BrowserWindow | null
): Promise<boolean> {
    return new Promise((resolve) => {
        pendingSuspiciousDecisions.set(requestId, resolve);
        mainWindow?.webContents.send('one-click-suspicious-files', {
            requestId,
            modName,
            files,
        });
    });
}

/**
 * Sniff archive format from magic bytes so we don't have to trust the URL's
 * extension. GameBanana's `/dl/<id>` redirects don't expose the real filename
 * to the URL parser, so a Bat Mina `.rar` would otherwise be fed to adm-zip.
 */
async function detectArchiveFormat(filePath: string): Promise<'zip' | '7z' | 'rar' | null> {
    const fd = await fs.open(filePath, 'r');
    try {
        const buf = Buffer.alloc(8);
        await fd.read(buf, 0, 8, 0);
        // ZIP: PK\x03\x04 (also empty/single-file variants PK\x05\x06, PK\x07\x08)
        if (buf[0] === 0x50 && buf[1] === 0x4b) return 'zip';
        // RAR4: "Rar!\x1A\x07\x00" / RAR5: "Rar!\x1A\x07\x01\x00" — both start "Rar!"
        if (buf[0] === 0x52 && buf[1] === 0x61 && buf[2] === 0x72 && buf[3] === 0x21) return 'rar';
        // 7z: "7z\xBC\xAF\x27\x1C"
        if (buf[0] === 0x37 && buf[1] === 0x7a && buf[2] === 0xbc && buf[3] === 0xaf) return '7z';
        return null;
    } finally {
        await fd.close();
    }
}

/**
 * Execute a 1-Click install: download a pre-resolved archive URL, run the
 * GameBanana opt-out check, extract VPKs, then optionally enrich the mod
 * metadata via the GB API if a modId was passed in the protocol URL.
 */
async function executeOneClickDownload(
    deadlockPath: string,
    args: DownloadModArgs,
    archiveUrl: string,
    enrichedDetails: GameBananaModDetails | undefined,
    mainWindow: BrowserWindow | null,
    abort: AbortController,
    job: QueuedDownload,
    pauseSignal: AbortSignal,
): Promise<DownloadInstallResult> {
    const { modId, fileId, fileName, section = 'Mod' } = args;

    console.log(
        `[oneClickInstall] Starting: url=${archiveUrl}, modType=${section}, modId=${modId}`
    );

    validateDownloadUrl(archiveUrl);

    const targetPath = getDisabledPath(deadlockPath);
    const workDir = job.workDir ??= await createDownloadWorkDir();
    let downloadPath = join(workDir, basename(fileName));

    // Capture the canonical archive name from Content-Disposition. GB's 1-click
    // URL points at /mmdl/<id> which has no extension, so the URL-derived
    // fileName above is a generic placeholder; the response header carries the
    // real name (e.g. "bozzsilverv2.zip") which we use to match against the
    // mod's file list.
    await transferJob(job, archiveUrl, downloadPath, abort, pauseSignal);
    const responseFilename = job.responseFilename;

    try {
        const actualSize = statSync(downloadPath).size;
        validateFileSize(0, actualSize);
    } catch (sizeError) {
        if (existsSync(downloadPath)) {
            await fs.unlink(downloadPath).catch(() => { });
        }
        throw sizeError;
    }

    // GameBanana's /dl/<id> URLs hide the real filename, so the extension we
    // synthesized from the URL is unreliable. Sniff magic bytes and rename
    // before extractArchive() (which dispatches on extension).
    const detected = await detectArchiveFormat(downloadPath);
    if (detected) {
        const correctExt = `.${detected}`;
        const currentExt = extname(downloadPath).toLowerCase();
        if (currentExt !== correctExt) {
            const renamed =
                (currentExt ? downloadPath.slice(0, -currentExt.length) : downloadPath) +
                correctExt;
            await fs.rename(downloadPath, renamed);
            downloadPath = renamed;
        }
    }

    // Honor GameBanana opt-out markers before touching the archive contents.
    if (isArchive(downloadPath)) {
        const optOut = await checkOneClickOptOut(downloadPath);
        if (optOut.disabled) {
            if (existsSync(downloadPath)) {
                await fs.unlink(downloadPath).catch(() => { });
            }
            mainWindow?.webContents.send('download-error', {
                modId,
                fileId,
                errorCode: 'DISABLED_BY_AUTHOR',
                message: optOut.reason ?? '1-Click install was disabled by the mod author.',
            });
            throw new Error(optOut.reason ?? '1-Click install disabled by mod author');
        }

        // GameBanana 1-Click spec: scan for suspicious files (executables /
        // scripts) and prompt the user before installing. The extract
        // pipeline already filters by extension so these files cannot reach
        // the game folder, but the prompt gives users transparency and the
        // chance to bail on a sketchy archive.
        const suspicious = await scanSuspiciousFiles(downloadPath);
        if (suspicious.length > 0) {
            const requestId = randomUUID();
            const displayName = enrichedDetails?.name ?? fileName;
            const accepted = await awaitSuspiciousDecision(
                requestId,
                displayName,
                suspicious,
                mainWindow
            );
            if (!accepted) {
                if (existsSync(downloadPath)) {
                    await fs.unlink(downloadPath).catch(() => { });
                }
                throw new Error('User cancelled install due to suspicious files');
            }
        }
    }

    // Use pre-fetched details from the protocol handler when present so we
    // don't double-hit the GB API. Fall back to a fetch only when the caller
    // didn't pre-fetch (e.g. future callers, or if the pre-fetch failed).
    let enriched: GameBananaModDetails | null = enrichedDetails ?? null;
    if (!enriched && args.modId !== undefined && args.modId > 0) {
        try {
            enriched = await fetchModDetails(args.modId, section, { includeSubmitter: true });
        } catch (err) {
            console.warn('[oneClickInstall] Metadata enrichment failed:', err);
        }
    }

    const thumbnail = enriched?.previewMedia?.images?.[0];
    const thumbnailUrl = thumbnail
        ? `${thumbnail.baseUrl}/${thumbnail.file530 || thumbnail.file}`
        : undefined;

    const realModId = args.modId !== undefined && args.modId > 0 ? args.modId : undefined;
    // GameBanana's grimoire:// protocol only carries the archive URL + mod id,
    // not the file id. Recover it by matching the URL (and falling back to the
    // filename, then to a sole file row) against the enriched file list so the
    // resulting variant carries the same gameBananaFileId a manual install
    // would. Without this, the file row in ModDetailsModal can't recognise the
    // 1-click variant as installed and a second click silently creates a
    // duplicate. The URL match is fragile in practice: the protocol passes
    // GB's user-facing download endpoint (mmdl/) while _sDownloadUrl is often
    // the file-redirect URL (dl/), so single-file mods fall through to the
    // positional match below.
    const enrichedFiles = enriched?.files ?? [];
    const urlFileId = extractGameBananaFileIdFromUrl(archiveUrl);
    let matchedFile =
        (urlFileId !== undefined
            ? enrichedFiles.find((f) => f.id === urlFileId)
            : undefined) ??
        (responseFilename
            ? enrichedFiles.find((f) => f.fileName === responseFilename)
            : undefined) ??
        enrichedFiles.find((f) => f.downloadUrl === archiveUrl) ??
        enrichedFiles.find((f) => f.fileName === fileName);
    if (!matchedFile && enrichedFiles.length === 1) {
        matchedFile = enrichedFiles[0];
    }
    // If we got the file id from the URL but enrichment was missing/failed,
    // still record it so per-file install state lights up — the label fields
    // will just fall back to URL/header-derived names.
    const resolvedFileId = matchedFile?.id ?? urlFileId;
    if (!matchedFile && enrichedFiles.length > 0) {
        console.warn(
            `[oneClickInstall] Could not match archiveUrl=${archiveUrl} (urlFileId=${urlFileId ?? '<none>'}, response=${responseFilename ?? '<none>'}, fileName=${fileName}) to any of ${enrichedFiles.length} GB file rows; gameBananaFileId=${resolvedFileId ?? '<none>'}.`
        );
    }
    const oneClickFileDescription = matchedFile?.description?.trim();
    const oneClickSourceFileName = stripArchiveExtension(
        matchedFile?.fileName ?? responseFilename ?? fileName
    );
    const oneClickModName = enriched?.name ?? fileName.replace(/\.(zip|7z|rar|vpk)$/i, '');
    const metadata = {
        modName: oneClickModName,
        author: enriched?.submitter?.name,  // GameBanana submitter, for the imprint
        gameBananaId: realModId,
        gameBananaFileId: resolvedFileId,
        categoryId: enriched?.category?.id,
        categoryName: enriched?.category?.name,
        thumbnailUrl,
        audioUrl: enriched?.previewMedia?.metadata?.audioUrl,
        sourceSection: section,
        nsfw: enriched?.nsfw,
        isArchived: matchedFile?.isArchived ?? false,
        fileDescription:
            oneClickFileDescription && oneClickFileDescription.length > 0
                ? oneClickFileDescription
                : undefined,
        sourceFileName: oneClickSourceFileName.length > 0 ? oneClickSourceFileName : undefined,
    };

    let installedVpks: string[] = [];
    let vpkIndexByFile = new Map<string, number>();
    const variantByFile = new Map<string, string>();
    const archivePathByFile = new Map<string, string>();

    if (isArchive(downloadPath)) {
        mainWindow?.webContents.send('download-extracting', { jobId: job.jobId, modId, fileId });

        let extractedVpks: ExtractedVpk[];
        try {
            extractedVpks = await extractArchive(downloadPath, workDir);
        } catch (extractError) {
            const errorMsg =
                extractError instanceof Error ? extractError.message : String(extractError);
            const is7zError =
                errorMsg.includes('7z') ||
                errorMsg.includes('7-Zip') ||
                errorMsg.includes('p7zip') ||
                errorMsg.includes('unrar') ||
                errorMsg.includes('RAR extraction failed');

            mainWindow?.webContents.send('download-error', {
                modId,
                fileId,
                errorCode: is7zError ? 'MISSING_7ZIP' : 'EXTRACTION_FAILED',
                message: is7zError
                    ? "Couldn't extract this mod. Install 7-Zip from https://7-zip.org and try again."
                    : `Failed to extract mod: ${errorMsg}`,
                helpUrl: is7zError ? 'https://7-zip.org' : undefined,
            });

            if (existsSync(downloadPath)) {
                await fs.unlink(downloadPath).catch(() => { });
            }
            throw extractError;
        }

        if (extractedVpks.length === 0 && await installAsCursorMod(deadlockPath, downloadPath, workDir, {
            name: oneClickModName,
            gameBananaId: realModId,
            gameBananaFileId: resolvedFileId,
        })) {
            mainWindow?.webContents.send('download-complete', { modId, fileId });
            return { installedVpks: [] };
        }

        const renamed = await renameVpksToAvoidConflicts(deadlockPath, targetPath, extractedVpks, oneClickModName, abort);
        const stableKeyByFile = new Map<string, string>();
        for (const r of renamed) {
            if (r.archiveFolder) variantByFile.set(r.fileName, prettifyVariant(r.archiveFolder));
            // Archive folder + original basename: stable across machines/redownloads.
            stableKeyByFile.set(r.fileName, `${r.archiveFolder ?? ''}\u0000${r.sourceFileName}`);
            archivePathByFile.set(r.fileName, r.archiveFolder ? `${r.archiveFolder}/${r.sourceFileName}` : r.sourceFileName);
        }
        installedVpks = renamed.map((r) => r.fileName);

        // Multi-VPK 1-Click archive: prompt the user instead of silently
        // dropping all but the first entry. Same shape as the regular
        // download path so behavior is consistent across install entry points.
        installedVpks.sort((a, b) => a.localeCompare(b));
        if (installedVpks.length > 1) {
            const vpkFileSizes = await collectVpkFileSizes(targetPath, installedVpks);
            vpkIndexByFile = buildVpkIndexBySize(
                installedVpks.map((f) => ({
                    fileName: f,
                    size: vpkFileSizes[f] ?? 0,
                    stableKey: stableKeyByFile.get(f),
                }))
            );
            const pickRequestId = randomUUID();
            const vpkLabels = getVpkLabels(
                installedVpks.map((vpk) => ({ fileName: vpk, absPath: join(targetPath, vpk) }))
            );
            for (const [vpk, label] of variantByFile) vpkLabels[vpk] = label;
            const pick = await awaitMultiVpkPick(
                pickRequestId,
                enriched?.name ?? fileName,
                installedVpks,
                vpkLabels,
                vpkFileSizes,
                mainWindow
            );
            if (!pick || pick.selected.length === 0) {
                for (const vpk of installedVpks) {
                    const extraPath = join(targetPath, vpk);
                    if (existsSync(extraPath)) {
                        await fs.unlink(extraPath).catch(() => { });
                    }
                }
                if (existsSync(downloadPath)) {
                    await fs.unlink(downloadPath).catch(() => { });
                }
                throw new Error('User cancelled multi-VPK pick');
            }
            const selectedSet = new Set(pick.selected);
            for (const vpk of installedVpks) {
                if (!selectedSet.has(vpk)) {
                    const extraPath = join(targetPath, vpk);
                    if (existsSync(extraPath)) {
                        // Best-effort: a failed unlink of a deselected variant
                        // (Windows lock, already gone) must not fail the install
                        // of the selected VPKs, which are already on disk.
                        await fs.unlink(extraPath).catch(() => { });
                    }
                }
            }
            installedVpks = installedVpks.filter((vpk) => selectedSet.has(vpk));
        }

        if (existsSync(downloadPath)) {
            await fs.unlink(downloadPath);
        }
    } else if (extname(downloadPath).toLowerCase() === '.vpk') {
        const renamed = await renameVpksToAvoidConflicts(
            deadlockPath,
            targetPath,
            [{ path: downloadPath, fileName: basename(downloadPath) }],
            oneClickModName,
            abort
        );
        installedVpks = renamed.map((r) => r.fileName);
    }

    const heroCategoryPaths = readHeroCategoryPaths(metadata);
    for (const vpkFileName of installedVpks) {
        const vpkPath = join(targetPath, vpkFileName);
        const variantLabel = variantByFile.get(vpkFileName);
        const vpkIndex = vpkIndexByFile.get(vpkFileName);
        const archiveVpkPath = archivePathByFile.get(vpkFileName);
        const perVpkMetadata = stampVpkHeroDetection({ ...metadata, variantLabel, vpkIndex, archiveVpkPath }, vpkPath, heroCategoryPaths);
        await setModMetadataWithHash(vpkFileName, inheritDownloadedGroup(perVpkMetadata), vpkPath);
    }

    // Opt-in self-identifying embed (path B). Same as executeDownload: imprint each
    // freshly installed VPK in place while it is still disabled and pristine,
    // before the sibling / auto-enable logic renames it. Best-effort.
    if (loadSettings().experimentalVpkImprinting) {
        await imprintFreshlyInstalled(deadlockPath, installedVpks);
    }

    for (const name of installedVpks) {
        await assertDownloadSafety(join(targetPath, name), { context: 'installation', name: getModMetadata(name)?.modName }, abort);
    }

    await applyPostInstallEnableRules(
        deadlockPath,
        installedVpks,
        {
            modId: realModId,
            fileId: resolvedFileId,
            eventModId: realModId ?? modId,
            eventFileId: resolvedFileId ?? fileId,
            isReplacement: false,
        },
        mainWindow,
        '[oneClickInstall]',
    );

    mainWindow?.webContents.send('download-complete', { jobId: job.jobId, modId, fileId });
    return { installedVpks };
}

/**
 * Install a VPK that arrived over the DeadlockForge local bridge.
 *
 * Deliberately separate from the download paths above: there is no URL, no
 * archive, no GameBanana record to enrich from, and no queue to contend with
 * (the bridge already serializes on its single-confirmation rule). What is
 * shared is everything after the bytes land: conflict-free naming, metadata
 * stamping, imprinting and the auto-enable policy, so a forge mod behaves
 * exactly like any other install once it is on disk.
 *
 * The caller has already verified the file is a real VPK within the size
 * envelope, and the user has confirmed the install dialog. `sourcePath` is
 * copied, not moved, so the bridge stays the owner of its own temp file.
 */
export async function installForgeVpk(
    deadlockPath: string,
    forge: {
        sourcePath: string;
        name: string;
        author?: string;
        type?: string;
        origin: string;
    },
    mainWindow: BrowserWindow | null
): Promise<DownloadInstallResult> {
    assertDownloadAllowed();
    const builder = forge.origin === COMPLOCK_BUILDER_ORIGIN;
    const componentId = builder ? complockBuilderType(forge.type) : undefined;
    if (builder && (!componentId || !loadSettings().complockBuilderEnabled)) throw new Error('COMPLOCK_BUILDER_DISABLED');
    const devMode = loadSettings().devMode;
    const assertContext = () => {
        if (getActiveDeadlockPath() !== deadlockPath || loadSettings().devMode !== devMode) {
            throw new Error('The active mod installation changed before the Forge mod could be installed.');
        }
    };
    // Synthetic negative id, matching the convention direct-URL installs use:
    // keeps UI events addressable without colliding with real GameBanana ids.
    const modId = -Math.floor(Date.now() / 1000);
    const fileId = -1;

    const targetPath = getDisabledPath(deadlockPath);
    const workDir = await createDownloadWorkDir();

    try {
        // The display name never reaches the filesystem directly: it goes
        // through the same lowercase slug rule as every other install, so a
        // hostile name cannot introduce separators or traversal sequences.
        const stem = forgeFileNameStem(forge.name);
        const stagedPath = join(workDir, `${stem}.vpk`);
        await fs.copyFile(forge.sourcePath, stagedPath);
        if (builder) validateImportVpk(stagedPath);
        const hash = builder ? await hashFileSha256(stagedPath) : undefined;
        // A safety review can wait for the user without holding the mutation queue.
        await assertVpkSafety(stagedPath, { allowUntrusted: !builder, requireReview: builder, context: 'installation', name: forge.name });

        // SoundForge output is hero voice/ability audio, so classify it as a
        // Sound mod: that is what makes stampVpkHeroDetection run its VPK-tree
        // hero inference below and file the mod under the right hero in the
        // Locker. Other forge types have no equivalent signal.
        const section = forge.type === 'sound' || componentId === 'hitsounds' ? 'Sound' : 'Mod';

        const metadata: ModMetadata = {
            modName: forge.name,
            author: forge.author,
            // No thumbnailUrl: forge mods use the bundled DeadlockForge badge,
            // keyed off the forgeInstall block below. Grimoire never fetches a
            // remote image on the strength of an install request.
            sourceSection: section,
            complock: componentId && hash ? {
                componentId, variantId: 'custom-' + hash.slice(0, 16), customVariant: true, catalogRevision: 0,
                installedByteSha256: hash, configDigest: '', patchFragility: 'moderate',
                wantedEnabled: false, pauseState: 'disabled',
            } : undefined,
            forgeInstall: builder ? undefined : {
                name: forge.name,
                author: forge.author,
                type: forge.type,
                origin: forge.origin,
                installedAt: new Date().toISOString(),
            },
        };

        const installedVpks = await runExclusiveModMutation(async () => {
            assertDownloadAllowed();
            assertContext();
            if (builder && (!loadSettings().complockBuilderEnabled || await hashFileSha256(stagedPath) !== hash)) {
                throw new Error('COMPLOCK_STALE');
            }
            const renamed = await renameVpksToAvoidConflicts(
                deadlockPath,
                targetPath,
                [{ path: stagedPath, fileName: basename(stagedPath) }],
                forge.name
            );
            const names = renamed.map((entry) => entry.fileName);
            const heroCategoryPaths = readHeroCategoryPaths(metadata);
            for (const name of names) {
                const vpkPath = join(targetPath, name);
                await setModMetadataWithHash(name, stampVpkHeroDetection(inheritDownloadedGroup(metadata), vpkPath, heroCategoryPaths), vpkPath);
            }
            return names;
        });

        if (loadSettings().experimentalVpkImprinting) {
            for (const name of installedVpks) {
                try {
                    assertDownloadAllowed();
                    assertContext();
                    // Queue the imprint without an intervening scan: its lock
                    // checks the captured mode and path before touching metadata.
                    await imprintOneMod(deadlockPath, generateModId(name));
                } catch (err) {
                    console.warn(`[forgeInstall] Failed to imprint ${name}:`, err);
                }
            }
        }

        for (const name of installedVpks) {
            await assertVpkSafety(join(targetPath, name), { context: 'installation', name: forge.name });
        }

        // Sibling-variant handling is skipped on purpose: it keys off a real
        // GameBanana mod id, and repeat forges of the same sound are legitimate
        // separate mods. They install side by side and conflict detection
        // surfaces the overlap if the user enables both.
        //
        // autoEnableDownloads is deliberately NOT honoured here. It means "enable
        // things I chose to download", and a forge install is pushed by a web
        // page rather than picked from Browse. Landing disabled keeps the second
        // safety layer behind the confirmation dialog intact, and it keeps the
        // dialog's promise ("it installs disabled, so you can review it") true
        // for every user rather than only those with the setting off.

        mainWindow?.webContents.send('download-complete', { modId, fileId });
        console.log(`[forgeInstall] Installed ${installedVpks.length} VPK(s) from ${forge.origin}`);
        return { installedVpks };
    } finally {
        await cleanupDownloadWorkDir(workDir);
    }
}
