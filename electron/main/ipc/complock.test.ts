import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompLockPreview, CompLockSetup } from '../../../src/types/complock';
import type { PerformancePlanPreview } from '../../../src/types/performance';
import { byteDigest } from '../services/complockCatalog';
import { signedFixture } from '../services/__fixtures__/complock';
import { resolveHardwareProfile } from '../services/performanceHardware';
import './complock';
import './modUpdates';
import './performanceConfig';

const h = vi.hoisted(() => ({
    root: '', active: '', file: '', feed: undefined as ReturnType<typeof signedFixture> | undefined,
    calls: new Map<string, (event: { sender: object }, ...args: unknown[]) => unknown>(), sender: {},
    updates: vi.fn(), picker: vi.fn(),
}));
vi.mock('../index', () => ({ getMainWindow: () => ({ webContents: h.sender }) }));
vi.mock('electron', () => ({
    app: { getPath: () => h.root, isReady: () => false },
    ipcMain: { handle: (key: string, handler: () => unknown) => h.calls.set(key, handler) },
    BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock('../services/settings', () => ({
    getActiveDeadlockPath: () => h.active, loadSettings: () => ({}), isDevModeEnabled: () => false,
}));
vi.mock('../services/launch', () => ({ isDeadlockRunning: async () => false, readStash: async () => null }));
vi.mock('../services/launchOptions', () => ({ readLaunchOptions: async () => ({ currentValue: '-dx11' }) }));
vi.mock('../services/steamRoots', () => ({ getSteamRoots: () => [] }));
vi.mock('../services/externalEditor', () => ({}));
vi.mock('../services/modUpdates', () => ({ modUpdates: {
    runComplock: async (ids: string[], work: (root: string) => unknown) => { h.updates(ids); return work(h.active); },
} }));
vi.mock('../services/dialogs', () => ({
    showOpenDialog: () => { h.picker(); return { canceled: !h.file, filePaths: [h.file] }; },
}));
vi.mock('../services/performanceHardware', async original => ({
    ...(await original<typeof import('../services/performanceHardware')>()),
    getHardwareProfile: async () => resolveHardwareProfile({ platform: 'win32' }),
}));
vi.mock('./complockContext', async original => ({
    ...(await original<typeof import('./complockContext')>()), catalogClient: () => h.feed!.client,
}));

const invoke = async (name: string, ...args: unknown[]) => h.calls.get(name)!({ sender: h.sender }, ...args);
beforeEach(() => {
    h.root = mkdtempSync(join(tmpdir(), 'complock-ipc-'));
    h.active = join(h.root, 'Deadlock');
    h.file = '';
    h.feed = signedFixture(join(h.root, 'cache'));
    h.updates.mockClear();
    h.picker.mockClear();
    const dir = join(h.active, 'game/citadel');
    mkdirSync(join(dir, 'addons'), { recursive: true });
    const text = readFileSync(join(__dirname, '../services/__fixtures__/stock-gameinfo.gi'), 'utf8')
        .replace('Game "citadel"', 'Game "citadel/addons"\n            Game "citadel"');
    writeFileSync(join(dir, 'gameinfo.gi'), text);
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('NETWORK_UNEXPECTED'); }));
});
afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(h.root, { recursive: true, force: true });
});

describe('CompLock IPC boundary', () => {
    it.each(['valid', 'corrupt'])('applies engine plans while leaving a %s external ledger and its VPK untouched', async state => {
        const path = join(h.active, 'game/citadel/addons');
        const bytes = h.feed!.state.feed.vpks['soundcap.vpk'];
        const ledger = state === 'corrupt' ? '{' : JSON.stringify({ files: {
            'pak13_dir.vpk': { src: 'soundcap.vpk', sha256: byteDigest(bytes) },
        } });
        writeFileSync(join(path, 'pak13_dir.vpk'), bytes);
        writeFileSync(join(path, 'complock.json'), ledger);
        expect(await invoke('get-complock-setup')).toMatchObject({ externallyManaged: true });
        for (const [presetId, exact] of [
            ['sqooky-default', false], ['grimoire-clean', false], ['sqooky-default', true],
        ] as const) {
            let plan = await invoke('preview-performance-plan', { presetId, safetyShield: true }) as PerformancePlanPreview;
            if (exact) plan = await invoke('preview-exact-performance-plan', plan.planId) as PerformancePlanPreview;
            expect(await invoke('commit-performance-plan', plan.planId)).toMatchObject({ state: 'applied', appliedPresetId: presetId });
            expect(readFileSync(join(path, 'complock.json'), 'utf8')).toBe(ledger);
            expect(readFileSync(join(path, 'pak13_dir.vpk'))).toEqual(bytes);
        }
        expect(h.feed!.state.requests).toHaveLength(0);
    });

    it('only archives the active installation ledger on a main window request with its current token, offline', async () => {
        const path = join(h.active, 'game/citadel/addons/complock.json');
        const archive = 'archive-external-complock-ledger';
        writeFileSync(path, 'broken');
        const setup = await invoke('get-complock-setup') as CompLockSetup;
        const token = setup.externalLedger!.token;
        await expect(h.calls.get(archive)!({ sender: {} }, token)).rejects.toThrow('COMPLOCK_INVALID_SENDER');
        await expect(invoke(archive, { path })).rejects.toThrow();
        await expect(invoke(archive, '0'.repeat(64))).rejects.toThrow('COMPLOCK_STALE');
        expect(readFileSync(path, 'utf8')).toBe('broken');
        expect(await invoke(archive, token)).toMatchObject({ externallyManaged: false });
        expect(existsSync(path)).toBe(false);
        expect(h.feed!.state.requests).toHaveLength(0);
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it('supports joint reviews and cached counts without accepting arbitrary engine operations', async () => {
        const request = { selections: [{ componentId: 'soundcap' }], performance: {
            presetId: 'grimoire-clean', layers: { audio: false }, replaceLayers: true, safetyShield: true,
        } };
        await expect(invoke('preview-complock-install', { ...request, performance: { additionalSources: [] } })).rejects.toThrow();
        await expect(invoke('get-performance-upstream-diff', 'sqooky-default', false, { operations: [] })).rejects.toThrow();
        const preview = await invoke('preview-complock-install', request) as CompLockPreview;
        expect(preview.performance?.presetId).toBe('grimoire-clean');
        await invoke('commit-complock-plan', preview.id);
        expect(h.updates).toHaveBeenCalledWith(['soundcap']);
        const before = h.feed!.state.requests.length;
        const setup = await invoke('get-complock-setup') as CompLockSetup;
        expect(setup.cachedUpdates).toMatchObject([{ componentId: 'soundcap', state: 'current' }]);
        expect(setup.installed).toMatchObject([{ componentId: 'soundcap', variantTitle: 'Sound cap' }]);
        expect(h.feed!.state.requests.length).toBe(before);
        const disable = await invoke('preview-complock-install', { selections: [], disable: ['soundcap'] }) as CompLockPreview;
        expect(disable.changes).toEqual([{ componentId: 'soundcap', action: 'disable' }]);
        await invoke('cancel-complock-plan', disable.id);
    });

    it('limits offline enable previews to a single disabled managed module at its installed revision', async () => {
        const request = { selections: [{ componentId: 'soundcap' }] };
        const offline = { ...request, installedOnly: true };
        for (const extra of [
            { installedOnly: 'yes' }, { selections: [] }, { selections: [...request.selections, { componentId: 'cloth' }] },
            { selections: [{ componentId: 'soundcap', variantId: 'default' }] },
            { selections: [{ componentId: 'soundcap', fov: '0' }] },
            { performance: { presetId: 'grimoire-clean' } }, { disable: ['cloth'] }, { hudOwnership: 'switch-to-complock' },
        ]) {
            await expect(invoke('preview-complock-install', { ...offline, ...extra })).rejects.toThrow();
        }
        const first = await invoke('preview-complock-install', request) as CompLockPreview;
        await invoke('commit-complock-plan', first.id);
        await expect(invoke('preview-complock-install', offline)).rejects.toThrow('COMPLOCK_STALE');
        const off = await invoke('set-complock-enabled', 'soundcap', false) as CompLockSetup;
        const count = h.feed!.state.requests.length;
        const preview = await invoke('preview-complock-install', offline) as CompLockPreview;
        expect(preview.changes).toEqual([{ componentId: 'soundcap', action: 'enable' }]);
        const on = await invoke('commit-complock-plan', preview.id) as CompLockSetup;
        expect(on.installed[0]).toMatchObject({ enabled: true, catalogRevision: off.installed[0].catalogRevision });
        expect(on.rollbackId).not.toBe(off.rollbackId);
        expect(h.feed!.state.requests).toHaveLength(count);
    });

    it('accepts only component ids for paused previews and valid rollback tokens', async () => {
        for (const invalid of [[], ['../../hud'], [{ componentId: 'hud', path: 'other' }], Array(129).fill('hud')]) {
            await expect(invoke('preview-paused-complock-modules', invalid)).rejects.toThrow();
        }
        await expect(invoke('preview-paused-complock-modules', ['hud'])).rejects.toThrow('COMPLOCK_NOT_PAUSED');
        await expect(invoke('rollback-complock-update', 'invalid')).rejects.toThrow();
    });

    it('never passes the signed engine template, accepts only choices, and binds approvals to previews', async () => {
        const catalog = await invoke('get-complock-catalog', { url: 'https://example.invalid' });
        expect(catalog).not.toHaveProperty('engineTemplate');
        expect(catalog).toMatchObject({ revision: 1, credits: ['HoppCX', 'jcStani', 'Contributor'] });
        const request = { selections: [{ componentId: 'soundcap' }] };
        for (const input of [{ ...request, root: h.root }, { ...request, additionalSources: [] },
            { ...request, publicKey: 'test' }, { ...request, hardware: {} },
            { selections: [{ componentId: 'soundcap', artifact: { url: 'bad' } }] }, { selections: [{ componentId: '../hud' }] }]) {
            await expect(invoke('preview-complock-install', input)).rejects.toThrow();
        }
        const preview = await invoke('preview-complock-install', request) as CompLockPreview;
        await expect(h.calls.get('commit-complock-plan')!({ sender: {} }, preview.id, [])).rejects.toThrow('COMPLOCK_INVALID_SENDER');
        await expect(h.calls.get('resolve-hud-ownership')!({ sender: {} }, 'keep-existing')).rejects.toThrow('COMPLOCK_INVALID_SENDER');
        expect((await invoke('get-complock-setup') as CompLockSetup).installed).toHaveLength(0);
        await expect(invoke('commit-complock-plan', preview.id, ['not-a-fingerprint'])).rejects.toThrow();
        await invoke('cancel-complock-plan', preview.id);
        await expect(invoke('commit-complock-plan', preview.id)).rejects.toThrow('COMPLOCK_STALE');
        const second = await invoke('preview-complock-install', request) as CompLockPreview;
        const setup = await invoke('commit-complock-plan', second.id) as CompLockSetup;
        expect(setup.installed).toMatchObject([{ componentId: 'soundcap', enabled: true }]);
        await expect(invoke('commit-complock-plan', second.id)).rejects.toThrow('COMPLOCK_STALE');
        expect(h.updates).toHaveBeenCalled();
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it('uses the native file picker, routes per-component updates, and runs diagnostics offline', async () => {
        await expect(invoke('import-complock-pack-zip', h.root)).rejects.toThrow();
        expect(h.picker).not.toHaveBeenCalled();
        expect(await invoke('import-complock-pack-zip')).toBeNull();
        expect(h.feed!.state.requests).toHaveLength(0);
        h.file = join(h.root, 'mods.txt');
        writeFileSync(h.file, 'pak07_dir.vpk  Sound cap (soundcap.vpk)');
        const plan = await invoke('import-complock-pack-zip') as CompLockPreview;
        await invoke('commit-complock-plan', plan.id);
        await invoke('set-patch-guard-policy', 'strict');
        expect(await invoke('run-patch-guard')).toMatchObject({ policy: 'strict', findings: [] });
        await invoke('pin-complock-revision', 'soundcap', true);
        expect(await invoke('check-complock-updates')).toMatchObject([{ componentId: 'soundcap', state: 'pinned' }]);
        await invoke('update-complock-components', ['soundcap']);
        expect(h.updates).toHaveBeenLastCalledWith(['soundcap']);
        expect(await invoke('preview-complock-updates')).toBeNull();
        const count = h.feed!.state.requests.length;
        const code = await invoke('export-performance-setup-code');
        expect(await invoke('preview-performance-setup-import', code)).toMatchObject({
            modules: [{ componentId: 'soundcap', state: 'already-installed' }],
        });
        expect(await invoke('diagnose-performance-setup')).toEqual([]);
        expect(h.feed!.state.requests).toHaveLength(count);
        await expect(invoke('set-patch-guard-policy', 'unsafe')).rejects.toThrow();
        await expect(invoke('set-complock-enabled', 'soundcap', 'yes')).rejects.toThrow();
        await expect(invoke('preview-complock-updates', ['../path'])).rejects.toThrow();
    });
});
