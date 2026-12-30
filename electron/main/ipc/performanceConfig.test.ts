import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { tmpdir } from 'os';
import { getGameinfoPath } from '../services/deadlock';
import type { PerformancePlanPreview } from '../../../src/types/performance';
import './performanceConfig';

const h = vi.hoisted(() => ({
    root: '', active: '', args: '-dx11',
    handlers: new Map<string, (event: null, ...args: unknown[]) => unknown>(),
}));
vi.mock('electron', () => ({
    app: { getPath: () => h.root, isReady: () => false },
    ipcMain: { handle: (key: string, handler: () => unknown) => h.handlers.set(key, handler) },
}));
vi.mock('../utils/paths', () => ({ getUserDataPath: () => join(h.root, 'user-data') }));
vi.mock('../services/steamRoots', () => ({ getSteamRoots: () => [] }));
vi.mock('../services/settings', () => ({ getActiveDeadlockPath: () => h.active, loadSettings: () => ({}) }));
vi.mock('../services/launchOptions', () => ({ readLaunchOptions: () => ({ currentValue: h.args }) }));
vi.mock('../services/externalEditor', () => ({}));
vi.mock('../services/rateLimiter', () => ({ githubRateLimiter: { acquire: vi.fn() } }));
vi.mock('child_process', () => ({ execFile: () => { throw new Error('headless'); } }));

const stock = readFileSync(join(__dirname, '../services/__fixtures__/stock-gameinfo.gi'), 'utf8');
const invoke = async (name: string, ...args: unknown[]) => h.handlers.get(name)!(null, ...args);
const read = () => readFileSync(getGameinfoPath(h.root), 'utf8');
const preview = async (request: unknown) => (await invoke('preview-performance-plan', request)) as PerformancePlanPreview;

beforeEach(() => {
    h.root = mkdtempSync(join(tmpdir(), 'performance-ipc-'));
    h.active = h.root;
    h.args = '-dx11';
    mkdirSync(dirname(getGameinfoPath(h.root)), { recursive: true });
    writeFileSync(getGameinfoPath(h.root), stock);
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('unexpected network request'); }));
});

afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(h.root, { recursive: true, force: true });
});

describe('main-process performance contract', () => {
    it('registers all recovery and planning calls and allows offline settings changes', async () => {
        expect([...h.handlers.keys()]).toEqual(expect.arrayContaining([
            'get-hardware-profile', 'preview-performance-plan', 'commit-performance-plan',
            'get-performance-upstream-diff', 'get-performance-history', 'undo-last-performance-change',
            'restore-last-working-performance-setup', 'repair-performance-with-shield',
        ]));
        expect(await invoke('get-hardware-profile')).toMatchObject({ renderer: 'dx11', display: null });
        const plan = await preview({ layers: { 'shadows-fog': false }, pinnedUpdates: { r_aspectratio: { value: '1.6' } } });
        expect(plan.presetId).toBe('grimoire-clean');
        expect(plan.effectiveConvars).toContainEqual(['r_aspectratio', '1.6']);
        expect(plan.effectiveConvars).not.toContainEqual(['r_ssao', '0']);
        expect(read()).toBe(stock);
        expect(await invoke('commit-performance-plan', plan.planId)).toMatchObject({ state: 'applied' });
        expect(await invoke('get-performance-history')).toHaveLength(1);
        expect(await invoke('get-performance-upstream-diff', 'grimoire-clean')).toMatchObject({ hasUpdate: false });
        expect(await invoke('undo-last-performance-change')).toMatchObject({ state: 'not-applied' });
        expect(read()).toBe(stock);
        expect(await invoke('apply-performance-config', 'sqooky-default', [])).toMatchObject({ state: 'applied' });
        expect(await invoke('repair-performance-with-shield')).toMatchObject({ state: 'applied' });
        expect(fetch).not.toHaveBeenCalled();
    });

    it.each([
        { additionalSources: [] }, { hardware: { gpu: { vramMB: 128 } } },
        { path: 'other' }, { approvedDigest: 'untrusted' }, { layers: { unknown: true } },
        { allowDisplayOverrides: 'true' }, { safetyShield: 0 }, { pinnedUpdates: { test: { value: 'a\nb' } } },
    ])('rejects renderer-controlled evidence, paths, and invalid requests: %j', async (input) => {
        await expect(preview(input)).rejects.toThrow();
        expect(read()).toBe(stock);
        expect(await invoke('get-performance-history')).toHaveLength(0);
    });

    it('accepts only a matching local preview for exact mode and binds Undo to the written history entry', async () => {
        const plan = await preview({ presetId: 'sqooky-default' });
        await expect(invoke('preview-exact-performance-plan', plan)).rejects.toThrow();
        const exact = await invoke('preview-exact-performance-plan', plan.planId) as PerformancePlanPreview;
        expect(exact.warnings).toContain('shieldOff');
        expect(read()).toBe(stock);
        const result = await invoke('commit-performance-plan', exact.planId) as { changeId: string };
        expect(result.changeId).toMatch(/^[0-9a-f]{64}$/);
        await expect(invoke('undo-last-performance-change', 'wrong id')).rejects.toThrow();
        expect(await invoke('undo-last-performance-change', '0'.repeat(64))).toMatchObject({ state: 'error', errorKey: 'stale' });
        expect(await invoke('undo-last-performance-change', result.changeId)).toMatchObject({ state: 'not-applied' });
        expect(read()).toBe(stock);
    });

    it('cannot redirect a preview to a different installation or commit an unreviewed object', async () => {
        const plan = await preview({});
        expect(await invoke('commit-performance-plan', plan)).toMatchObject({ state: 'error', errorKey: 'stale' });
        h.active = join(h.root, 'other');
        await expect(invoke('preview-exact-performance-plan', plan.planId)).rejects.toThrow('PERFORMANCE_PLAN_STALE');
        expect(await invoke('commit-performance-plan', plan.planId)).toMatchObject({ state: 'error', errorKey: 'stale' });
        expect(read()).toBe(stock);
    });

    it('re-probes the mutable renderer selection before committing the reviewed operations', async () => {
        const plan = await preview({ pinnedUpdates: { r_dx11_test_setting: { value: '1' } } });
        expect(plan.effectiveConvars).toContainEqual(['r_dx11_test_setting', '1']);
        h.args = '-vulkan';
        expect(await invoke('commit-performance-plan', plan.planId)).toMatchObject({ state: 'error', errorKey: 'stale' });
        expect(read()).toBe(stock);
    });
});
