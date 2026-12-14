import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compareSemver } from './updaterChannels';

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const realExecPath = Object.getOwnPropertyDescriptor(process, 'execPath')!;

const h = vi.hoisted(() => ({
    version: '1.31.0',
    savedChannel: 'stable',
    handlers: new Map<string, (value?: unknown) => void>(),
    persist: vi.fn(),
    send: vi.fn(),
    updater: {
        on: vi.fn(),
        checkForUpdates: vi.fn(),
        downloadUpdate: vi.fn(),
        quitAndInstall: vi.fn(),
        channel: '',
        allowPrerelease: false,
        allowDowngrade: false,
        fullChangelog: false,
        autoInstallOnAppQuit: true,
        // electron-updater's SemVer for the installed build. RANK orders the fixture versions.
        currentVersion: { compare: (other: string) => Math.sign(RANK[h.version] - RANK[other]) },
    },
}));

vi.mock('electron-updater', () => ({ default: { autoUpdater: h.updater } }));
vi.mock('electron', () => ({ app: { getVersion: () => h.version } }));
vi.mock('electron-log', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), transports: { file: {} } } }));
vi.mock('./settings', () => ({
    loadSettings: () => ({ updateChannel: h.savedChannel, language: 'ru' }),
    saveSettings: (settings: { updateChannel: string }) => {
        h.persist(settings);
        h.savedChannel = settings.updateChannel;
    },
}));

const nightly = { version: '1.31.1-nightly.20261009123000.42.gabcdef0', files: [], releaseDate: '2026-10-09' };
const RANK: Record<string, number> = { '1.31.0': 0, [nightly.version]: 1, '1.32.0': 2 };
function emit(name: string, value?: unknown) { h.handlers.get(name)?.(value); }

beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    vi.stubEnv('APPIMAGE', '/tmp/Grimoire.AppImage');
    vi.resetModules();
    vi.clearAllMocks();
    h.version = '1.31.0';
    h.savedChannel = 'stable';
    h.handlers.clear();
    h.persist.mockReset();
    h.updater.on.mockImplementation((name, handler) => { h.handlers.set(name, handler); });
    h.updater.checkForUpdates.mockReset();
    h.updater.checkForUpdates.mockImplementation(async () => {
        emit('checking-for-update');
        emit('update-available', nightly);
        return { isUpdateAvailable: true, updateInfo: nightly };
    });
    h.updater.downloadUpdate.mockReset();
    h.updater.downloadUpdate.mockImplementation(async () => { emit('update-downloaded', nightly); });
    h.updater.autoInstallOnAppQuit = true;
});

afterEach(() => {
    Object.defineProperty(process, 'platform', realPlatform);
    Object.defineProperty(process, 'execPath', realExecPath);
    vi.unstubAllEnvs();
});

async function init() {
    const service = await import('./updater');
    service.initUpdater({ isDestroyed: () => false, webContents: { send: h.send } } as never);
    return service;
}

describe.each(['win32', 'linux'] as const)('Stable / Nightly updates (%s)', platform => {
    beforeEach(() => {
        Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    });

    it('starts on stable without claiming an update check succeeded', async () => {
        const service = await init();
        expect(h.updater.channel).toBe('latest');
        expect(h.updater.allowPrerelease).toBe(false);
        expect(h.updater.allowDowngrade).toBe(false);
        expect(service.getUpdateStatus().checked).toBe(false);
    });

    it('persists nightly without overwriting unrelated settings and restores it on launch', async () => {
        const service = await init();
        expect(service.setUpdateChannel('nightly')).toEqual({ updateChannel: 'nightly', language: 'ru' });
        expect(h.updater.channel).toBe('nightly');
        expect(h.updater.allowPrerelease).toBe(true);
        expect(h.updater.allowDowngrade).toBe(false);
        expect(h.updater.fullChangelog).toBe(false);
        vi.resetModules();
        await init();
        expect(h.updater.channel).toBe('nightly');
    });

    it('allows returning to an older stable release only from an installed nightly', async () => {
        h.version = nightly.version;
        h.savedChannel = 'nightly';
        const service = await init();
        service.setUpdateChannel('stable');
        expect(h.updater.channel).toBe('latest');
        expect(h.updater.allowPrerelease).toBe(false);
        expect(h.updater.allowDowngrade).toBe(true);
        expect(h.updater.fullChangelog).toBe(false);
        h.version = '1.31.0';
        service.syncUpdaterWithSettings();
        expect(h.updater.allowDowngrade).toBe(false);
    });

    it('flags only a stable offer older than the installed nightly', async () => {
        h.version = nightly.version;
        const service = await init();
        emit('update-available', { ...nightly, version: '1.31.0' });
        expect(service.getUpdateStatus()).toMatchObject({ available: true, olderStable: true });
        emit('update-downloaded', { ...nightly, version: '1.31.0' });
        expect(service.getUpdateStatus()).toMatchObject({ downloaded: true, olderStable: true });
        emit('update-available', { ...nightly, version: '1.32.0' });
        expect(service.getUpdateStatus().olderStable).toBe(false);
        emit('update-available', { ...nightly, version: '1.31.0' });
        emit('update-not-available');
        expect(service.getUpdateStatus().olderStable).toBe(false);
    });

    it('rejects invalid channels and preserves the old channel when persistence fails', async () => {
        const service = await init();
        expect(() => service.setUpdateChannel('beta')).toThrow('Invalid update channel');
        expect(h.persist).not.toHaveBeenCalled();
        h.persist.mockImplementation(() => { throw new Error('disk full'); });
        expect(() => service.setUpdateChannel('nightly')).toThrow('disk full');
        expect(h.savedChannel).toBe('stable');
        expect(h.updater.channel).toBe('latest');
    });

    it('deduplicates checks and blocks channel changes throughout an in-flight check', async () => {
        let finish!: (value: null) => void;
        h.updater.checkForUpdates.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        const service = await init();
        const first = service.checkForUpdates();
        const second = service.checkForUpdates();
        expect(h.updater.checkForUpdates).toHaveBeenCalledTimes(1);
        expect(() => service.setUpdateChannel('nightly')).toThrow('Wait for');
        finish(null);
        await Promise.all([first, second]);
        expect(() => service.setUpdateChannel('nightly')).not.toThrow();
    });

    it('reports a missing nightly and releases the channel lock when a check fails', async () => {
        const service = await init();
        service.setUpdateChannel('nightly');
        h.updater.checkForUpdates.mockImplementation(async () => {
            emit('checking-for-update');
            throw Object.assign(new Error('No published versions on GitHub'), { code: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' });
        });
        await expect(service.checkForUpdates()).rejects.toThrow('No published versions');
        expect(service.getUpdateStatus()).toMatchObject({ checking: false, available: false, errorCode: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' });
        expect(() => service.setUpdateChannel('stable')).not.toThrow();
        expect(service.getUpdateStatus().errorCode).toBeNull();
    });

    it('blocks switching before the first download-progress event', async () => {
        let finish!: () => void;
        h.updater.downloadUpdate.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
        const service = await init();
        service.setUpdateChannel('nightly');
        await service.checkForUpdates();
        const downloading = service.downloadUpdate();
        expect(() => service.setUpdateChannel('stable')).toThrow('Wait for');
        emit('update-downloaded', nightly);
        finish();
        await downloading;
        expect(() => service.setUpdateChannel('stable')).not.toThrow();
    });

    it('discards an old-channel download and prevents stale download/install actions', async () => {
        const service = await init();
        service.setUpdateChannel('nightly');
        await service.checkForUpdates();
        await service.downloadUpdate();
        expect(service.getUpdateStatus().downloaded).toBe(true);
        expect(h.updater.autoInstallOnAppQuit).toBe(true);
        service.setUpdateChannel('stable');
        expect(service.getUpdateStatus()).toMatchObject({ checked: false, downloaded: false, available: false, updateInfo: null });
        expect(h.updater.autoInstallOnAppQuit).toBe(false);
        service.quitAndInstall();
        await service.downloadUpdate();
        expect(h.updater.quitAndInstall).not.toHaveBeenCalled();
        expect(h.updater.downloadUpdate).toHaveBeenCalledTimes(1);
        await service.checkForUpdates();
        await service.downloadUpdate();
        service.quitAndInstall();
        expect(h.updater.autoInstallOnAppQuit).toBe(true);
        expect(h.updater.quitAndInstall).toHaveBeenCalledOnce();
    });

    it('allows channel selection again after a rejected download', async () => {
        const service = await init();
        await service.checkForUpdates();
        h.updater.downloadUpdate.mockRejectedValue(new Error('connection failed'));
        await expect(service.downloadUpdate()).rejects.toThrow('connection failed');
        expect(service.getUpdateStatus().downloading).toBe(false);
        expect(() => service.setUpdateChannel('nightly')).not.toThrow();
    });

    it('does not recheck while a verified installer is waiting to be installed', async () => {
        const service = await init();
        await service.checkForUpdates();
        await service.downloadUpdate();
        await service.checkForUpdates();
        expect(h.updater.checkForUpdates).toHaveBeenCalledTimes(1);
        expect(service.getUpdateStatus().downloaded).toBe(true);
    });

    it('keeps nightly release notes out of the stable changelog', async () => {
        const stable = { ...nightly, version: '1.32.0', releaseNotes: [{ version: nightly.version, note: 'test build' }, { version: '1.32.0', note: 'official release' }] };
        const service = await init();
        emit('update-available', stable);
        expect(service.getUpdateStatus().updateInfo?.releaseNotes).toEqual([{ version: '1.32.0', note: 'official release' }]);
        emit('update-downloaded', stable);
        expect(service.getUpdateStatus().updateInfo?.releaseNotes).toEqual([{ version: '1.32.0', note: 'official release' }]);
    });

    it('offers a newer stable release on Nightly without flashing intermediate events', async () => {
        h.version = nightly.version;
        h.savedChannel = 'nightly';
        const stableRelease = { ...nightly, version: '1.32.0' };
        h.updater.checkForUpdates.mockImplementation(async () => {
            emit('checking-for-update');
            if (h.updater.channel === 'latest') {
                expect(h.updater.allowPrerelease).toBe(false);
                expect(h.updater.allowDowngrade).toBe(false);
                emit('update-available', stableRelease);
                return { isUpdateAvailable: true, updateInfo: stableRelease };
            }
            expect(h.updater.allowPrerelease).toBe(true);
            expect(h.updater.allowDowngrade).toBe(false);
            emit('update-not-available', nightly);
            return { isUpdateAvailable: false, updateInfo: nightly };
        });

        const service = await init();
        h.send.mockClear();
        const offered = await service.checkForUpdates();

        expect(offered).toEqual(stableRelease);
        expect(service.getUpdateStatus()).toMatchObject({
            checked: true,
            checking: false,
            available: true,
            olderStable: false,
            error: null,
            updateInfo: stableRelease,
        });
        expect(h.updater.channel).toBe('nightly');
        expect(h.updater.allowPrerelease).toBe(true);
        expect(h.updater.allowDowngrade).toBe(false);
        expect(h.send).toHaveBeenCalledTimes(2);
        expect(h.send.mock.calls[0][1]).toMatchObject({ checking: true });
        expect(h.send.mock.calls[1][1]).toMatchObject({ checking: false, available: true, updateInfo: stableRelease });
    });

    it('clears stale available state if a nightly re-check fails', async () => {
        const service = await init();
        service.setUpdateChannel('nightly');
        await service.checkForUpdates();
        expect(service.getUpdateStatus().available).toBe(true);

        h.updater.checkForUpdates.mockRejectedValue(Object.assign(new Error('network down'), { code: 'ERR_NETWORK' }));
        await expect(service.checkForUpdates()).rejects.toThrow('network down');
        expect(service.getUpdateStatus()).toMatchObject({
            checking: false,
            available: false,
            updateInfo: null,
            errorCode: 'ERR_NETWORK',
        });
    });

    it('resets checking state on Nightly when the updater is inactive (dev builds)', async () => {
        const service = await init();
        service.setUpdateChannel('nightly');
        h.updater.checkForUpdates.mockResolvedValue(null);
        expect(await service.checkForUpdates()).toBeNull();
        expect(service.getUpdateStatus().checking).toBe(false);
        expect(service.getUpdateStatus().checked).toBe(false);
    });

    it('does not clobber an in-flight stable probe when unrelated settings sync', async () => {
        h.version = nightly.version;
        h.savedChannel = 'nightly';
        const stableRelease = { ...nightly, version: '1.32.0' };
        let resumeStableProbe!: () => void;
        let sawStableConfigAfterSync = false;

        h.updater.checkForUpdates.mockImplementation(async () => {
            if (h.updater.channel === 'latest') {
                await new Promise<void>(resolve => { resumeStableProbe = resolve; });
                sawStableConfigAfterSync = h.updater.channel === 'latest' && !h.updater.allowPrerelease;
                return { isUpdateAvailable: true, updateInfo: stableRelease };
            }
            return { isUpdateAvailable: false, updateInfo: nightly };
        });

        const service = await init();
        const pending = service.checkForUpdates();
        // Simulate an unrelated set-settings IPC call while the stable probe is awaiting HTTP.
        service.syncUpdaterWithSettings();
        resumeStableProbe();

        const offered = await pending;
        expect(sawStableConfigAfterSync).toBe(true);
        expect(offered).toEqual(stableRelease);
        expect(service.getUpdateStatus()).toMatchObject({ available: true, updateInfo: stableRelease });
        expect(h.updater.channel).toBe('nightly');
        expect(h.updater.allowPrerelease).toBe(true);
    });
});

describe('compareSemver', () => {
    it('orders stable and nightly versions per SemVer 2.0.0', () => {
        expect(compareSemver('1.36.0', '1.35.2-nightly.20261213234948.211.ga31896f')).toBe(1);
        expect(compareSemver('1.36.0', '1.36.0-nightly.20261213234948.211.ga31896f')).toBe(1);
        expect(compareSemver('1.36.1-nightly.20261214120000.212.gabcdef0', '1.36.0')).toBe(1);
        expect(compareSemver('1.36.1-nightly.20261214120000.99.gabcdef0', '1.36.1-nightly.20261214120000.212.gabcdef0')).toBe(-1);
        expect(compareSemver('v1.36.0+build.1', '1.36.0')).toBe(0);
    });
});

describe('installation sources', () => {
    it('keeps package-managed Linux installs out of the in-app updater', async () => {
        Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
        Object.defineProperty(process, 'execPath', { value: '/usr/bin/grimoire', configurable: true });
        vi.stubEnv('APPIMAGE', '');
        const service = await init();
        expect(service.getInstallSource()).toBe('managed');
        expect(service.canSelfInstall()).toBe(false);
        expect(() => service.setUpdateChannel('nightly')).toThrow('package manager');
        await service.checkForUpdates();
        expect(h.updater.checkForUpdates).not.toHaveBeenCalled();
    });

    it('allows macOS to select and check channels without installing in place', async () => {
        Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
        const service = await init();
        expect(service.getInstallSource()).toBe('manual');
        expect(service.canSelfInstall()).toBe(false);
        service.setUpdateChannel('nightly');
        await service.checkForUpdates();
        expect(service.getUpdateStatus().available).toBe(true);
        await service.downloadUpdate();
        expect(h.updater.downloadUpdate).not.toHaveBeenCalled();
    });
});
