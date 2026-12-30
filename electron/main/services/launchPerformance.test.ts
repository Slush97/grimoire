import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { tmpdir } from 'os';
import { getGameinfoPath } from './deadlock';
import { followPerformanceSession, launchModded, recoverFromStashOnStartup } from './launch';
import {
    applyPerformanceConfig, getPerformanceConfigStatus, getPerformanceHistory, suspendPerformanceConfig,
} from './performanceConfig';

const h = vi.hoisted(() => ({ root: '', open: vi.fn(), inspectFailed: false }));
vi.mock('electron', () => ({ app: { getPath: () => h.root }, shell: { openExternal: h.open } }));
vi.mock('./steamRoots', () => ({ getSteamRoots: () => [], findBottleForPath: () => null }));
vi.mock('./settings', () => ({ getActiveDeadlockPath: () => h.root, loadSettings: () => ({}), isDevModeEnabled: () => false }));
vi.mock('./modSafetyAudit', () => ({ assertActiveModsSafety: async () => {} }));
vi.mock('./mods', () => ({ runExclusiveModMutation: (run: () => unknown) => run() }));
vi.mock('./launchOptions', () => ({ isSteamRunning: async () => true }));
vi.mock('child_process', () => ({
    spawn: (name: string) => ({
        on: (event: string, cb: (value: number) => void) => {
            if (event === 'close') cb(h.inspectFailed ? 2 : name === 'pgrep' ? 1 : 0);
        },
    }),
}));

const stock = readFileSync(join(__dirname, '__fixtures__', 'stock-gameinfo.gi'), 'utf8');
const read = () => readFileSync(getGameinfoPath(h.root), 'utf8');
let installed: string;
let digest: string;

beforeEach(() => {
    h.root = mkdtempSync(join(tmpdir(), 'performance-launch-'));
    mkdirSync(dirname(getGameinfoPath(h.root)), { recursive: true });
    writeFileSync(getGameinfoPath(h.root), stock);
    expect(applyPerformanceConfig(h.root).state).toBe('applied');
    digest = getPerformanceConfigStatus(h.root).approvedDigest!;
    installed = read();
    h.open.mockReset();
    h.inspectFailed = false;
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
    rmSync(h.root, { recursive: true, force: true });
});

describe('launching without managed performance settings', () => {
    it('refuses the launch before touching the game or Steam while Steam is updating', async () => {
        const root = join(h.root, 'steamapps', 'common', 'Deadlock');
        mkdirSync(dirname(getGameinfoPath(root)), { recursive: true });
        writeFileSync(getGameinfoPath(root), installed);
        writeFileSync(join(h.root, 'steamapps', 'appmanifest_1422450.acf'), '"AppState" { "StateFlags" "1028" }');
        const beforeLaunch = vi.fn();
        await expect(launchModded({ deadlockPath: root, launchWithoutPerformance: true, beforeLaunch }))
            .rejects.toThrow('STEAM_UPDATING');
        expect(h.open).not.toHaveBeenCalled();
        expect(beforeLaunch).not.toHaveBeenCalled();
        expect(readFileSync(getGameinfoPath(root), 'utf8')).toBe(installed);
    });

    it('keeps settings out until a confirmed exit, even when a process query fails', async () => {
        expect(suspendPerformanceConfig(h.root)).toBe(true);
        const probe = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
            .mockResolvedValueOnce(null).mockResolvedValueOnce(true).mockResolvedValue(false);
        const session = followPerformanceSession(h.root, true, undefined, false, probe);
        await vi.advanceTimersByTimeAsync(15_999);
        expect(read()).toBe(stock);
        await vi.advanceTimersByTimeAsync(1);
        await session;
        expect(read()).toBe(installed);
    });

    it('restores an interrupted temporary setup on startup when the game is closed', async () => {
        expect(suspendPerformanceConfig(h.root)).toBe(true);
        await recoverFromStashOnStartup(h.root);
        expect(read()).toBe(installed);
        expect(h.open).not.toHaveBeenCalled();
    });

    it('rolls back immediately after a failed Steam launch', async () => {
        h.open.mockImplementationOnce(async () => {
            expect(read()).toBe(stock);
            throw new Error('test launch failed');
        });
        await expect(launchModded({ deadlockPath: h.root, launchWithoutPerformance: true }))
            .rejects.toThrow('test launch failed');
        expect(read()).toBe(installed);
    });

    it('undoes a cancelled launch after the startup timeout', async () => {
        await launchModded({ deadlockPath: h.root, launchWithoutPerformance: true });
        expect(h.open).toHaveBeenCalledOnce();
        expect(read()).toBe(stock);
        await vi.advanceTimersByTimeAsync(61_000);
        expect(read()).toBe(installed);
    });

    it('leaves files alone if the game may already be running', async () => {
        h.inspectFailed = true;
        await expect(launchModded({ deadlockPath: h.root, launchWithoutPerformance: true }))
            .rejects.toThrow('PERFORMANCE_GAME_RUNNING');
        expect(read()).toBe(installed);
        expect(h.open).not.toHaveBeenCalled();
    });

    it('does not confirm a launch if the managed file was edited during play', async () => {
        const start = Date.now();
        const session = followPerformanceSession(h.root, false, digest, true, async () => Date.now() - start < 60_000);
        writeFileSync(getGameinfoPath(h.root), installed + '// changed outside Grimoire\n');
        await vi.advanceTimersByTimeAsync(60_000);
        await session;
        expect(getPerformanceHistory(h.root)[0].working).toBe(false);
    });

    it('only marks the unchanged approval after a sustained game process', async () => {
        const quick = followPerformanceSession(h.root, false, digest, true, async () => false);
        await quick;
        expect(getPerformanceHistory(h.root)[0].working).toBe(false);
        const start = Date.now();
        const normal = followPerformanceSession(h.root, false, digest, false, async () => Date.now() - start < 60_000);
        await vi.advanceTimersByTimeAsync(60_000);
        await normal;
        expect(getPerformanceHistory(h.root)[0].working).toBe(true);

        const different = followPerformanceSession(h.root, false, digest, true, async () => Date.now() - start < 120_000);
        expect(applyPerformanceConfig(h.root, { pinnedUpdates: { r_aspectratio: { value: '1.6' } } }).state).toBe('applied');
        await vi.advanceTimersByTimeAsync(60_000);
        await different;
        expect(getPerformanceHistory(h.root)[0].working).toBe(false);
        expect(getPerformanceHistory(h.root)[1].working).toBe(true);
    });
});
