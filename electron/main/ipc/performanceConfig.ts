import { ipcMain } from 'electron';
import { existsSync } from 'fs';
import { z } from 'zod';
import { getUserDataPath } from '../utils/paths';
import { configurePerformanceHistory } from '../services/performanceHistory';
import { getHardwareProfile } from '../services/performanceHardware';
import { catalogClient, complockRoot } from './complockContext';
import { diagnosePerformanceSetup } from '../services/performanceDiagnostics';
import { exportPerformanceSetupCode, previewPerformanceSetupImport } from '../services/performanceShare';
import { performanceRequest } from './performanceRequest';
import { getActiveDeadlockPath, loadSettings } from '../services/settings';
import { getGameinfoPath } from '../services/deadlock';
import { listEditorCandidates, openInEditor } from '../services/externalEditor';
import {
    applyPerformanceConfig,
    commitPerformancePlan,
    getPerformanceConfigStatus,
    getPerformanceHistory,
    getPerformanceUpstreamDiff,
    listPerformancePresets,
    previewExactPerformancePlan,
    previewPerformancePlan,
    repairPerformanceWithShield,
    restoreLastWorkingPerformanceSetup,
    restorePerformanceHistoryEntry,
    undoLastPerformanceChange,
    reapplyWipedPerformanceConfig,
    removePerformanceConfig,
    resetPerformanceConfigOverrides,
    restorePerformanceConfigBackup,
    setPerformanceConvarOverride,
    setPerformanceConvarOverrideEnabled,
} from '../services/performanceConfig';
// Importing the service also registers its preset resolver with
// performanceConfig, so markers written by a track-latest apply resolve.
import { checkPerformanceLatest, getPerformanceLatestInfo } from '../services/performanceLatest';
import type {
    EditorCandidate,
    PerformanceConfigStatus,
    PerformanceLatestInfo,
    PerformancePresetSummary,
} from '../../../src/types/electron';

configurePerformanceHistory(getUserDataPath);

async function profiledPath(): Promise<string | null> {
    const path = getActiveDeadlockPath();
    if (path) await getHardwareProfile(path);
    if (path !== getActiveDeadlockPath()) throw new Error('PERFORMANCE_PLAN_STALE');
    return path;
}

ipcMain.handle('get-hardware-profile', () => getHardwareProfile(getActiveDeadlockPath()));
ipcMain.handle('diagnose-performance-setup', async () =>
    diagnosePerformanceSetup(await complockRoot(false), { catalog: catalogClient().cached() }));
ipcMain.handle('export-performance-setup-code', async () =>
    exportPerformanceSetupCode(await complockRoot(false), catalogClient().cached()));
ipcMain.handle('preview-performance-setup-import', async (_, code: unknown) =>
    previewPerformanceSetupImport(await complockRoot(false), z.string().max(24 * 1024).parse(code), catalogClient().cached()));
ipcMain.handle('preview-performance-plan', async (_event, request: unknown = {}) =>
    previewPerformancePlan(await profiledPath(), performanceRequest.parse(request)));
ipcMain.handle('preview-exact-performance-plan', async (_, id: unknown) =>
    previewExactPerformancePlan(await profiledPath(), z.string().regex(/^[a-f0-9]{64}$/).parse(id)));
ipcMain.handle('commit-performance-plan', async (_event, id: string) =>
    commitPerformancePlan(await profiledPath(), String(id)));
ipcMain.handle('get-performance-upstream-diff', async (_event, id: string, bundledOnly?: boolean, draft?: unknown) =>
    getPerformanceUpstreamDiff(await profiledPath(), String(id), bundledOnly === true, performanceRequest.optional().parse(draft)));
ipcMain.handle('get-performance-history', () => getPerformanceHistory(getActiveDeadlockPath()));
ipcMain.handle('undo-last-performance-change', async (_, id?: unknown) =>
    undoLastPerformanceChange(await profiledPath(), z.string().regex(/^[a-f0-9]{64}$/).optional().parse(id)));
ipcMain.handle('restore-last-working-performance-setup', async () => restoreLastWorkingPerformanceSetup(await profiledPath()));
ipcMain.handle('restore-performance-history-entry', async (_, id: unknown) =>
    restorePerformanceHistoryEntry(await profiledPath(), z.string().regex(/^[a-f0-9]{64}$/).parse(id)));
ipcMain.handle('repair-performance-with-shield', async () => repairPerformanceWithShield(await profiledPath()));

// The preset and opt-in selection the renderer passes in are only a request:
// the service validates the preset id and drops opt-in keys the chosen preset
// does not define, so a stale renderer can never write an unknown convar.
//
// Both halves fall back to the saved settings, and they fall back together: a
// caller that names a preset without naming optional settings gets that
// preset's saved choices. If no choices have ever been saved, undefined flows
// through to the service and means "creator defaults"; an explicitly saved []
// still means the user disabled every optional gameplay setting.
// `version` falls back the same way. An unknown version is not rejected here:
// the service resolves it to the newest release, which is what should happen
// when a saved pick names a release that has since aged out of the bundle.
// `videoVariant` too: one the release does not ship means its default.
function selection(
    presetId?: string,
    optIns?: string[],
    version?: string | null,
    videoVariant?: string | null
) {
    const settings = loadSettings();
    const id = presetId ?? settings.performanceConfigPresetId;
    return {
        presetId: id,
        optIns: optIns ?? (id ? settings.performanceConfigOptIns?.[id] : undefined),
        version: version ?? (id ? settings.performanceConfigVersions?.[id] : undefined) ?? null,
        videoVariant:
            videoVariant ?? (id ? settings.performanceVideoVariants?.[id] : undefined) ?? null,
    };
}

// get-performance-config-status
ipcMain.handle('get-performance-config-status', async (): Promise<PerformanceConfigStatus> => {
    return getPerformanceConfigStatus(await profiledPath());
});

// list-performance-presets
ipcMain.handle('list-performance-presets', (): PerformancePresetSummary[] => {
    return listPerformancePresets();
});

// apply-performance-config
ipcMain.handle(
    'apply-performance-config',
    async (
        _event,
        presetId?: string,
        optIns?: string[],
        version?: string | null,
        restoreVideo?: boolean,
        videoVariant?: string | null
    ): Promise<PerformanceConfigStatus> => {
        return applyPerformanceConfig(await profiledPath(), {
            ...selection(presetId, optIns, version, videoVariant),
            restoreVideo,
        });
    }
);

// remove-performance-config
ipcMain.handle('remove-performance-config', (): PerformanceConfigStatus => {
    return removePerformanceConfig(getActiveDeadlockPath());
});

// reset-performance-config-overrides (reapply the pure preset, dropping the
// user's saved hand-edit overrides)
ipcMain.handle(
    'reset-performance-config-overrides',
    async (
        _event,
        presetId?: string,
        optIns?: string[],
        version?: string | null,
        videoVariant?: string | null
    ): Promise<PerformanceConfigStatus> => {
        return resetPerformanceConfigOverrides(
            await profiledPath(),
            selection(presetId, optIns, version, videoVariant)
        );
    }
);

// set-performance-convar-override (pin one convar to a value for the applied
// preset, or clear the pin with null; applies immediately)
ipcMain.handle(
    'set-performance-convar-override',
    async (_event, key: string, value: string | null): Promise<PerformanceConfigStatus> => {
        return setPerformanceConvarOverride(await profiledPath(), String(key), value === null ? null : String(value));
    }
);

// set-performance-convar-override-enabled (switch a global pin on or off while
// keeping its value)
ipcMain.handle(
    'set-performance-convar-override-enabled',
    async (_event, key: string, enabled: boolean): Promise<PerformanceConfigStatus> => {
        return setPerformanceConvarOverrideEnabled(await profiledPath(), String(key), enabled === true);
    }
);

// get-performance-latest-info (what the track-latest cache already knows; no
// network)
ipcMain.handle(
    'get-performance-latest-info',
    (_event, presetId: string): PerformanceLatestInfo => {
        return getPerformanceLatestInfo(String(presetId));
    }
);

// check-performance-latest (resolve + fetch the newest upstream release of a
// preset and cache it; throttled inside the service, network only here and
// only on user actions)
ipcMain.handle(
    'check-performance-latest',
    (_event, presetId: string, force?: boolean): Promise<PerformanceLatestInfo> => {
        return checkPerformanceLatest(String(presetId), force === true, getActiveDeadlockPath());
    }
);

// reapply-wiped-performance-config (the gameinfo banner's one-click repair
// after a game update)
ipcMain.handle('reapply-wiped-performance-config', async (): Promise<PerformanceConfigStatus> => {
    return reapplyWipedPerformanceConfig(await profiledPath());
});

// restore-performance-config-backup (recover an emptied/corrupt gameinfo.gi
// from the Grimoire backup, so Apply can run again)
ipcMain.handle('restore-performance-config-backup', (): PerformanceConfigStatus => {
    return restorePerformanceConfigBackup(getActiveDeadlockPath());
});

// open-performance-config-file (power users hand-tune the applied preset in
// the editor they picked; the editor path is read from settings here, never
// passed in from the renderer)
ipcMain.handle('open-performance-config-file', async (): Promise<void> => {
    const deadlockPath = getActiveDeadlockPath();
    if (!deadlockPath) {
        throw new Error('No Deadlock path configured');
    }
    const gameinfoPath = getGameinfoPath(deadlockPath);
    if (!existsSync(gameinfoPath)) {
        throw new Error('gameinfo.gi not found');
    }
    await openInEditor(gameinfoPath, loadSettings().externalEditorPath);
});

// list-editor-candidates
ipcMain.handle('list-editor-candidates', (): EditorCandidate[] => {
    return listEditorCandidates();
});
