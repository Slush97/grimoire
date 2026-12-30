import { ipcMain } from 'electron';
import type { GameRunningStatus } from '../../../src/types/electron';
import { getActiveDeadlockPath, loadSettings } from '../services/settings';
import { readGameBuild } from '../services/gameBuild';
import { refreshPatchGuard } from '../services/patchGuard';
import {
    launchModded,
    launchVanilla,
    isDeadlockRunning,
    readStash,
    restoreFromStash,
    recoverFromStashOnStartup,
    stopDeadlockGame,
    type RestoreResult,
    type StopDeadlockResult,
} from '../services/launch';
import { readLaunchOptions, isSteamRunning } from '../services/launchOptions';
import { healLockerVpks } from '../services/lockerVpk';
import { reconcileCursorPack } from '../services/cursorPacks';
import { ensureReplayFolderLink } from '../services/replayFolder';
import { getMainWindow } from '../index';
import { scanMods } from '../services/mods';
import { recordCrashLaunchConfiguration, recordVanillaCrashLaunch } from '../services/crashAdvisories';
import { auditInstalledSafety } from '../services/modSafetyAudit';
import { pruneModQuarantine, pruneModSafetyPathCache } from '../services/modSafety';
import {
    captureEmptyGameMods,
    captureLoadedGameMods,
    clearLoadedGameMods,
    hasRunningGameModSnapshot,
    getLoadedGameModIds,
    markLaunchGrace,
    syncKnownRunningGameModSnapshot,
} from '../services/gameSessionMods';

function emitRestore(result: RestoreResult): void {
    const win = getMainWindow();
    win?.webContents.send('vanilla-restore-complete', result);
}

ipcMain.handle('launch-modded', async (_event, withoutPerformance?: boolean): Promise<void> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    try {
        await launchModded({
            deadlockPath,
            launchWithoutPerformance: withoutPerformance === true,
            onRestoreComplete: emitRestore,
            beforeLaunch: async () => {
                await reconcileCursorPack(deadlockPath).catch((err) =>
                    console.error('[launch] Cursor pack reconcile failed:', err));
                const mods = await scanMods(deadlockPath);
                captureLoadedGameMods(mods);
                recordCrashLaunchConfiguration(deadlockPath, mods);
                markLaunchGrace();
            },
        });
    } catch (err) {
        clearLoadedGameMods();
        throw err;
    }
});

ipcMain.handle('launch-vanilla', async (): Promise<void> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    try {
        await launchVanilla({
            deadlockPath,
            onRestoreComplete: emitRestore,
            beforeLaunch: () => {
                captureEmptyGameMods();
                markLaunchGrace();
                recordVanillaCrashLaunch(deadlockPath);
            },
        });
    } catch (err) {
        clearLoadedGameMods();
        throw err;
    }
});

ipcMain.handle('get-game-running-status', async (): Promise<GameRunningStatus> => {
    const running = await isDeadlockRunning();
    const deadlockPath = running ? getActiveDeadlockPath() : null;
    const mods = deadlockPath && !hasRunningGameModSnapshot() ? await scanMods(deadlockPath) : [];
    if (!running || deadlockPath) {
        syncKnownRunningGameModSnapshot(running, mods);
    }
    return { running, lockedModIds: getLoadedGameModIds() };
});

ipcMain.handle('stop-game', async (): Promise<StopDeadlockResult & {
    restoreResult?: RestoreResult;
}> => {
    const stopResult = await stopDeadlockGame();
    if (stopResult.stopped) {
        clearLoadedGameMods();
    }
    const deadlockPath = getActiveDeadlockPath();
    const stash = await readStash();

    if (!deadlockPath || !stash || !stopResult.stopped) {
        return stopResult;
    }

    const restoreResult = await restoreFromStash(deadlockPath, stash);
    return { ...stopResult, restoreResult };
});

ipcMain.handle('get-vanilla-stash-status', async (): Promise<{
    active: boolean;
    startedAt?: string;
    modCount?: number;
}> => {
    const stash = await readStash();
    if (!stash) return { active: false };
    return {
        active: true,
        startedAt: stash.startedAt,
        modCount: stash.mods.length,
    };
});

ipcMain.handle('get-steam-launch-options-status', async (): Promise<{
    available: boolean;
    configPath: string | null;
    currentValue: string | null;
    steamRunning: boolean;
}> => {
    const [lookup, running] = await Promise.all([
        readLaunchOptions(),
        isSteamRunning(),
    ]);
    if (!lookup) {
        return { available: false, configPath: null, currentValue: null, steamRunning: running };
    }
    return {
        available: true,
        configPath: lookup.configPath,
        currentValue: lookup.currentValue,
        steamRunning: running,
    };
});

ipcMain.handle('restore-vanilla-stash', async (): Promise<RestoreResult> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    const stash = await readStash();
    if (!stash) {
        return { restored: 0, skipped: 0, failed: [] };
    }
    return restoreFromStash(deadlockPath, stash);
});

/**
 * Called from main on app startup to auto-recover a half-finished vanilla
 * session. Exposed here so index.ts has somewhere to hang the call.
 */
export async function runStartupRecovery(): Promise<void> {
    await pruneModQuarantine().catch(err => console.warn('[mod-safety] Could not prune quarantine:', err));
    void pruneModSafetyPathCache();
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath || readGameBuild(deadlockPath).updating) return;
    try {
        const result = await refreshPatchGuard(deadlockPath);
        if (result.deferred === 'steam-updating') return;
    } catch (error) {
        console.error('[complock] Startup recovery deferred:', error);
        return;
    }
    if (loadSettings().experimentalModSafety) {
        try {
            await auditInstalledSafety(deadlockPath);
        } catch (err) {
            // The prelaunch gate still fails closed if startup enumeration fails.
            console.error('[mod-safety] Startup inspection failed:', err);
        }
    }
    try {
        const result = await recoverFromStashOnStartup(deadlockPath);
        if (result) {
            await refreshPatchGuard(deadlockPath);
            console.log('[launch] Startup recovery:', result);
            // Notify the renderer once it's ready.
            const win = getMainWindow();
            if (win) {
                // Delay slightly so renderer has mounted listeners.
                setTimeout(() => emitRestore(result), 2000);
            }
        }
    } catch (err) {
        console.error('[launch] Startup recovery failed:', err);
    }

    // After any vanilla stash is restored, make sure the Locker-managed VPKs are
    // enabled and pinned to the front. healLockerVpks no-ops while a stash is
    // still active (recovery failed, game holding file locks), so this can't
    // un-stash a live vanilla session.
    try {
        await healLockerVpks(deadlockPath);
    } catch (err) {
        console.error('[launch] Locker VPK heal failed:', err);
    }

    try {
        await reconcileCursorPack(deadlockPath);
    } catch (err) {
        console.error('[launch] Cursor pack reconcile failed:', err);
    }

    // Replay downloads land in whichever mod folder gameinfo lists first, so the
    // links that keep them decompressible have to exist before the user plays,
    // not only after they happen to press Fix Configuration.
    try {
        ensureReplayFolderLink(deadlockPath);
    } catch (err) {
        console.error('[launch] Replay folder link failed:', err);
    }
}
