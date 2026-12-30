import AdmZip from 'adm-zip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { crc32 } from 'zlib';
import { bars, fixtureFeed, layout, model, original, signedFixture, sound, vpk } from './__fixtures__/complock';
import { byteDigest } from './complockCatalog';
import {
    adoptComplockInstall, archiveExternalComplockLedger, cancelComplockPlan, chooseComplockHud, commitComplockPlan, complockPlanComponents,
    importComplockPackZip, pinComplockRevision,
    previewComplockInstall, previewPausedComplockModules, resolveHudOwnership, rollbackComplockUpdate, setComplockEnabled,
} from './complockInstall';
import { getComplockSetup } from './complockLibrary';
import { checkComplockUpdates, previewComplockUpdates, updateAndRestorePatchPausedModules, updateComplockComponents } from './complockUpdates';
import {
    applyPerformanceConfig, approvedPerformanceSetup, getPerformanceHistory, removePerformanceConfig,
    resumePerformanceConfig, suspendPerformanceConfig, undoLastPerformanceChange,
} from './performanceConfig';
import { getModMetadata, setModMetadata } from './metadata';
import { readGameBuild, stockFingerprints } from './gameBuild';
import { refreshPatchGuard, runPatchGuard, setPatchGuardPolicy } from './patchGuard';
import { deleteMods, disableMod, enableMod, scanModsReadOnly, setModPriority } from './mods';
import { gameSearchPaths } from './gameinfoSearchPaths';
import { parseConfig } from './performancePresetGen';
import { diagnosePerformanceSetup } from './performanceDiagnostics';
import { exportPerformanceSetupCode, previewPerformanceSetupImport } from './performanceShare';
import { resolveHardwareProfile } from './performanceHardware';
import { CompLockTransaction, complockDirectory } from './complockTransaction';
import { modCompatibilityPlan, reviewComplockSafety } from './modCompatibilityPlan';
import { clearLoadedGameMods, captureEmptyGameMods } from './gameSessionMods';
import type { CompLockPreview, CompLockSelection } from '../../../src/types/complock';

const h = vi.hoisted(() => ({ root: '', userData: '', running: false, trusted: new Set<string>(), require: vi.fn() }));
vi.mock('electron', () => ({ app: { getPath: () => h.userData }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('./settings', () => ({
    loadSettings: () => ({ deadlockPath: h.root, devMode: false }), getActiveDeadlockPath: () => h.root, isDevModeEnabled: () => false,
}));
vi.mock('./steamRoots', () => ({ getSteamRoots: () => [] }));
vi.mock('./launch', () => ({ isDeadlockRunning: async () => h.running, readStash: async () => null }));
vi.mock('./modSafety', async () => {
    const { scanModSafety } = await import('./modSafetyScan');
    return {
        inspectVpkSafety: async (path: string, require: boolean) => {
            h.require(require);
            return scanModSafety(path);
        },
        isModSafetyTrusted: async (report: { verdict: string; fingerprint: string }) =>
            report.verdict === 'no-findings' || h.trusted.has(report.fingerprint),
        approveVpkSafety: async (path: string, fingerprint: string) => {
            if ((await scanModSafety(path)).fingerprint !== fingerprint) throw new Error('STALE_REVIEW');
            h.trusted.add(fingerprint);
        },
        assertVpkSafety: async (path: string) => {
            const report = await scanModSafety(path);
            if (report.verdict !== 'no-findings' && !h.trusted.has(report.fingerprint)) throw new Error('REVIEW_REQUIRED');
        },
        forgetSafetySnapshot: vi.fn(), moveSafetySnapshot: vi.fn(),
    };
});

const stockText = readFileSync(join(__dirname, '__fixtures__', 'stock-gameinfo.gi'), 'utf8')
    .replace(/\r\n/g, '\n')
    .replace('Game "citadel"', 'Game "citadel/grimoire"\n            Game "citadel/addons"\n            Game "citadel"')
    .replace(/(ConVars\s*\{)/, '$1\n        custom_player_setting "44"');
let fixture: ReturnType<typeof signedFixture>;
let dir: string, citadel: string, addons: string, gi: string, manifest: string;
const read = () => readFileSync(gi, 'utf8');
const convar = (key: string) => parseConfig(read()).entries.get('ConVars/' + key)?.value;
const setup = () => getComplockSetup(h.root, fixture.client.cached());
const component = async (id: string) => (await setup()).installed.find(c => c.componentId === id)!;
const mods = () => scanModsReadOnly(h.root);
const active = async (id: string) => {
    const installed = await component(id);
    return (await mods()).find(m => m.id === installed.modId)!;
};
const select = (...ids: string[]) => ids.map(componentId => ({ componentId }));
const review = (selections: CompLockSelection[]) => previewComplockInstall(h.root, fixture.client, { selections });
async function commit(preview: CompLockPreview) {
    expect(preview.blockers).toEqual([]);
    return commitComplockPlan(h.root, preview.id, preview.safety.map(s => s.report.fingerprint));
}
async function install(...ids: string[]) { return commit(await review(select(...ids))); }
function patch(build = '100000', client = '2222', flags = 4, hud = 'old') {
    writeFileSync(manifest, `"AppState" { "buildid" "${build}" "LastUpdated" "18000123" "StateFlags" "${flags}" }`);
    writeFileSync(join(citadel, 'steam.inf'), 'ClientVersion=' + client + '\nServerVersion=2222');
    writeFileSync(join(citadel, 'pak01_dir.vpk'), vpk({ [layout]: hud, [sound]: 'original', [model]: 'hero', [bars]: 'default' }));
}
function deploy(revision: number, hudVersion = 1, compatibleClient?: string) {
    fixture.state.feed = fixtureFeed(revision, hudVersion, compatibleClient);
    fixture.state.now += 24 * 60 * 60_000;
}
function putMod(file: string, bytes: Buffer, name: string, folder = addons) {
    writeFileSync(join(folder, file), bytes);
    setModMetadata(file, { modName: name, sha256: byteDigest(bytes), localImport: true });
}

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'grimoire-complock-'));
    h.root = join(dir, 'steamapps', 'common', 'Deadlock');
    h.userData = join(dir, 'data');
    h.running = false;
    h.trusted.clear();
    h.require.mockClear();
    clearLoadedGameMods();
    citadel = join(h.root, 'game', 'citadel');
    addons = join(citadel, 'addons');
    gi = join(citadel, 'gameinfo.gi');
    manifest = join(dir, 'steamapps', 'appmanifest_1422450.acf');
    for (const path of [h.userData, addons, join(citadel, 'grimoire'), join(citadel, 'cfg')]) mkdirSync(path, { recursive: true });
    writeFileSync(gi, stockText);
    patch();
    fixture = signedFixture(h.userData);
    await fixture.client.load();
});
afterEach(() => {
    clearLoadedGameMods();
    rmSync(dir, { recursive: true, force: true });
});

describe('CompLock mixed library transactions', () => {
    it('undoes the first preset and module installation as one change, including the config history', async () => {
        const before = read();
        const preview = await previewComplockInstall(h.root, fixture.client, {
            performance: { presetId: 'grimoire-clean' }, selections: select('cloth', 'soundcap'),
        });
        const result = await commit(preview);
        expect(result.rollbackId).toBeTruthy();
        expect(result.rollbackHistoryId).toBe(getPerformanceHistory(h.root)[0].id);
        expect(read()).not.toBe(before);
        expect((await mods()).filter(m => m.enabled)).toHaveLength(2);
        const restored = await rollbackComplockUpdate(h.root, result.rollbackId);
        expect(restored).toMatchObject({ installed: [], canRollback: false });
        expect(await mods()).toHaveLength(0);
        expect(getPerformanceHistory(h.root)).toEqual([]);
        expect(read()).toBe(before);
    });

    it('refuses an old Undo token after a second module installation', async () => {
        const first = await install('soundcap');
        expect(first.rollbackHistoryId).toBeNull();
        const next = await install('hud');
        expect(first.rollbackId).not.toBe(next.rollbackId);
        await expect(rollbackComplockUpdate(h.root, first.rollbackId)).rejects.toThrow('COMPLOCK_ROLLBACK_STALE');
        expect((await setup()).installed).toHaveLength(2);
        await rollbackComplockUpdate(h.root, next.rollbackId);
        expect((await setup()).installed.map(c => c.componentId)).toEqual(['soundcap']);
    });

    it('binds removal Undo to the history record and leaves independently installed modules in place', async () => {
        await install('soundcap');
        const previous = applyPerformanceConfig(h.root, { presetId: 'grimoire-clean' });
        const removed = removePerformanceConfig(h.root);
        expect(removed.changeId).toBeTruthy();
        expect(removed.changeId).toBe(getPerformanceHistory(h.root)[0].id);
        expect(undoLastPerformanceChange(h.root, previous.changeId).state).toBe('error');
        expect(undoLastPerformanceChange(h.root, removed.changeId).appliedPresetId).toBe('grimoire-clean');
        expect((await component('soundcap')).enabled).toBe(true);
    });

    it.each(['soundcap', 'cloth', 'gameinfo'])('persists both directions of an offline %s toggle with a fresh Undo', async id => {
        const first = await install(id);
        const original = await component(id);
        const enabledConfig = read();
        const disabled = await setComplockEnabled(h.root, id, false);
        expect(disabled.rollbackId).toBeTruthy();
        expect(disabled.rollbackId).not.toBe(first.rollbackId);
        expect((await setup()).rollbackId).toBe(disabled.rollbackId);
        expect(disabled.rollbackHistoryId).toBe(getPerformanceHistory(h.root)[0]?.id ?? null);
        await expect(rollbackComplockUpdate(h.root, first.rollbackId)).rejects.toThrow('COMPLOCK_ROLLBACK_STALE');
        await rollbackComplockUpdate(h.root, disabled.rollbackId);
        expect(await component(id)).toMatchObject({ enabled: true, variantId: original.variantId, catalogRevision: original.catalogRevision });
        expect(read()).toBe(enabledConfig);
        const off = await setComplockEnabled(h.root, id, false);
        const disabledConfig = read();
        const on = await setComplockEnabled(h.root, id, true);
        expect(on.rollbackId).toBeTruthy();
        expect(on.rollbackId).not.toBe(off.rollbackId);
        expect(on.installed[0]).toMatchObject({ enabled: true, variantId: original.variantId, catalogRevision: original.catalogRevision });
        await rollbackComplockUpdate(h.root, on.rollbackId);
        expect(await component(id)).toMatchObject({ enabled: false, wantedEnabled: false, variantId: original.variantId });
        expect(read()).toBe(disabledConfig);
    });

    it('never restores an old hard-blocked engine override with a combined Undo', async () => {
        expect(applyPerformanceConfig(h.root, { presetId: 'grimoire-clean' }).state).toBe('applied');
        const old = read().replace(/(MinStreamingPoolSizeMB\s+"\d+".*)/,
            '$1\n        ExecuteQueuedCommandBuffers "0" // grimoire-perf added');
        expect(old).toContain('ExecuteQueuedCommandBuffers "0"');
        writeFileSync(gi, old);
        const result = await commit(await previewComplockInstall(h.root, fixture.client, {
            performance: { presetId: 'grimoire-clean' }, selections: select('soundcap'),
        }));
        const before = read();
        expect(before).not.toContain('ExecuteQueuedCommandBuffers "0"');
        await expect(rollbackComplockUpdate(h.root, result.rollbackId)).rejects.toThrow('PERFORMANCE_INVALID_BACKUP');
        expect(read()).toBe(before);
        expect((await component('soundcap')).enabled).toBe(true);
    });

    it('keeps the library accessible if the last Undo snapshot is damaged', async () => {
        await install('soundcap');
        writeFileSync(new CompLockTransaction(h.root).rollback, 'invalid');
        expect(await setup()).toMatchObject({ canRollback: false, installed: [{ componentId: 'soundcap' }] });
        await expect(rollbackComplockUpdate(h.root)).rejects.toThrow();
        expect((await component('soundcap')).enabled).toBe(true);
    });

    it('reviews a guided preset and modules as one transaction, including staged disables', async () => {
        await install('cloth');
        const before = read();
        const request = {
            selections: select('soundcap'), disable: ['cloth'],
            performance: { presetId: 'grimoire-clean', layers: { 'draw-distance': false }, replaceLayers: true,
                safetyShield: true, allowDisplayOverrides: false, optIns: [] },
        };
        const preview = await previewComplockInstall(h.root, fixture.client, request);
        expect(complockPlanComponents(preview.id)).toEqual(['cloth', 'soundcap']);
        expect(preview.performance?.presetId).toBe('grimoire-clean');
        expect(preview.performance?.layerSummaries.find(layer => layer.layer === 'draw-distance')?.enabled).toBe(false);
        expect(await component('cloth')).toMatchObject({ enabled: true });
        expect(read()).toBe(before);
        await expect(commitComplockPlan(h.root, preview.id, [], index => {
            if (index === 2) throw new Error('interrupted');
        })).rejects.toThrow('interrupted');
        expect(read()).toBe(before);
        expect(await component('cloth')).toMatchObject({ enabled: true });
        expect(await component('soundcap')).toBeUndefined();
        await commit(await previewComplockInstall(h.root, fixture.client, request));
        expect(await component('cloth')).toMatchObject({ enabled: false, wantedEnabled: false });
        expect(await component('soundcap')).toMatchObject({ enabled: true });
        expect(approvedPerformanceSetup(h.root).presetId).toBe('grimoire-clean');
        const disableOnly = await previewComplockInstall(h.root, fixture.client, { selections: [], disable: ['soundcap'] });
        await commit(disableOnly);
        expect(await component('soundcap')).toMatchObject({ enabled: false });
        expect(approvedPerformanceSetup(h.root).presetId).toBe('grimoire-clean');
    });

    it('keeps the engine conflict visible in the preview and refuses an invalid No Cloth commit', async () => {
        const preview = await previewComplockInstall(h.root, fixture.client, {
            selections: select('cloth'),
            performance: { presetId: 'grimoire-clean', pinnedUpdates: { cloth_update: { value: 'true' } } },
        });
        expect(preview.performance?.blockers).toEqual(['clothConflict']);
        await expect(commitComplockPlan(h.root, preview.id)).rejects.toThrow('COMPLOCK_CLOTH_CONFLICT');
        cancelComplockPlan(preview.id);
        expect(read()).toBe(stockText);
        expect(await mods()).toHaveLength(0);
    });

    it('adopts only standalone matches, retaining the existing file, mount and digest', async () => {
        const bytes = fixture.state.feed.vpks['soundcap.vpk'];
        putMod('pak14_dir.vpk', bytes, 'Sound cap');
        putMod('pak12_dir.vpk', vpk({ 'models/random.vmdl_c': 'unrelated' }), 'Other');
        const preview = await adoptComplockInstall(h.root, fixture.client);
        expect(preview.changes).toEqual([{ componentId: 'soundcap', action: 'adopt' }]);
        expect(await component('soundcap')).toMatchObject({ detected: 'published' });
        await commit(preview);
        expect((await component('soundcap')).detected).toBeUndefined();
        expect(await component('soundcap')).toMatchObject({ enabled: true, priority: 14, installedByteSha256: byteDigest(bytes) });
        expect(readFileSync(join(addons, 'pak14_dir.vpk'))).toEqual(bytes);
        expect(getModMetadata('pak12_dir.vpk')?.complock).toBeUndefined();
        await expect(adoptComplockInstall(h.root, fixture.client)).rejects.toThrow('COMPLOCK_INVALID_EXTERNAL');
    });

    it('retains pack selections through the HUD decision and invalidates the original review', async () => {
        putMod('pak02_dir.vpk', vpk({ [layout]: '<root>QOL</root>' }), 'QOL Lock');
        const archive = new AdmZip();
        const link = 'https://deadlockconfig.com/?pack=hud:hidden,soundcap#build';
        archive.addFile('game/citadel/addons/mods.txt', Buffer.from('This pack in the Pack Builder: ' + link));
        archive.addFile('game/citadel/addons/pak01_dir.vpk', fixture.state.feed.vpks['hud_hidden.vpk']);
        archive.addFile('game/citadel/addons/pak03_dir.vpk', fixture.state.feed.vpks['soundcap.vpk']);
        const zip = join(dir, 'choice.zip');
        archive.writeZip(zip);
        const first = await importComplockPackZip(h.root, fixture.client, zip);
        expect(first.blockers).toContain('COMPLOCK_HUD_CHOICE');
        const next = await chooseComplockHud(h.root, first.id, 'switch-to-complock');
        expect(next.id).not.toBe(first.id);
        expect(next.builderLink).toBe(link);
        expect(next.selections).toEqual(first.selections);
        await expect(commitComplockPlan(h.root, first.id)).rejects.toThrow('COMPLOCK_STALE');
        await commit(next);
        expect(await component('hud')).toMatchObject({ enabled: true, variantId: 'hidden' });
        expect(await component('soundcap')).toMatchObject({ enabled: true });
        expect((await setup()).canRestoreHud).toBe(true);
    });

    it('keeps build, client, state flags, directory CRC, size and targeted SHA separate', () => {
        expect(readGameBuild(h.root)).toEqual({ buildId: '100000', lastUpdated: 18000123, stateFlags: 4,
            updating: false, clientVersion: '2222' });
        const stock = stockFingerprints(h.root, [layout, 'absent', sound], path => path === layout)!;
        expect(stock[layout]).toEqual({ size: 3, crc32: crc32('old'), sha256: byteDigest(Buffer.from('old')) });
        expect(stock.absent).toBeNull();
        expect(stock[sound]?.sha256).toBeUndefined();
        patch('100001', '2222', 1028);
        expect(readGameBuild(h.root).updating).toBe(true);
    });

    it('distinguishes an unreadable stock tree from deleted resources', () => {
        const path = join(citadel, 'pak01_dir.vpk');
        const bytes = readFileSync(path);
        const treeSize = bytes.readUInt32LE(8);
        for (const [version, size] of [[2, 0], [2, 1], [2, treeSize - 1], [3, treeSize]]) {
            bytes.writeUInt32LE(version, 4);
            bytes.writeUInt32LE(size, 8);
            writeFileSync(path, bytes);
            expect(stockFingerprints(h.root, [layout])).toBeUndefined();
        }
    });

    it('recognizes a standalone imprinted soundcap, keeps three identity axes and never enters an outdated loop', async () => {
        const bytes = fixture.state.feed.vpks['soundcap.vpk'];
        putMod('pak12_dir.vpk', bytes, 'Sound cap');
        expect(await component('soundcap')).toMatchObject({ detected: 'published', canonicalSha256: original });
        await install('soundcap');
        expect(getModMetadata('pak12_dir.vpk')).toMatchObject({ sha256: original, complock: {
            publishedArtifactSha256: byteDigest(bytes), installedByteSha256: byteDigest(bytes),
        } });
        const second = await review(select('soundcap'));
        expect(second.changes[0].action).toBe('already-installed');
        await commit(second);
        expect(await mods()).toHaveLength(1);
        deploy(2, 2);
        expect((await checkComplockUpdates(h.root, fixture.client))[0]).toMatchObject({ state: 'current', artifactChanged: false });
    });

    it('uses an embedded publisher hash for duplicate detection without trusting a repacked file', async () => {
        const published = byteDigest(fixture.state.feed.vpks['soundcap.vpk']);
        const local = vpk({ [sound]: 'local imprint' }, true);
        local.write(published, local.indexOf(original), 'ascii');
        putMod('pak02_dir.vpk', local, 'Repacked Sound cap');
        expect(await component('soundcap')).toMatchObject({ canonicalSha256: published, detected: 'embedded', locallyModified: true });
        const preview = await review(select('soundcap'));
        expect(preview.changes).toEqual([{ componentId: 'soundcap', action: 'already-installed' }]);
        expect(preview.safety).toEqual([]);
        await commit(preview);
        expect(getModMetadata('pak02_dir.vpk')?.complock).toBeUndefined();
        expect(h.trusted.size).toBe(0);
        expect(await mods()).toHaveLength(1);
    });

    it('rejects unsafe or inconsistent pack contents before any changes or artifact requests', async () => {
        const path = join(dir, 'bad.zip');
        const bytes = fixture.state.feed.vpks['soundcap.vpk'];
        const description = Buffer.from('This pack in the Pack Builder: https://deadlockconfig.com/?pack=soundcap#build');
        async function reject(entries: Record<string, Buffer>, error: string) {
            const archive = new AdmZip();
            for (const [name, data] of Object.entries(entries)) archive.addFile(name, data);
            archive.writeZip(path);
            await expect(importComplockPackZip(h.root, fixture.client, path)).rejects.toThrow(error);
        }
        await reject({ 'C:/pak01_dir.vpk': bytes }, 'COMPLOCK_UNSAFE_PACK');
        await reject({ 'a/mods.txt': description, 'b/MODS.txt': description }, 'COMPLOCK_INVALID_PACK');
        await reject({ 'mods.txt': description, 'pak01_dir.vpk': bytes }, 'COMPLOCK_PACK_MISMATCH');
        await reject({ 'pak01_dir.vpk': vpk({ [sound]: 'modified' }) }, 'COMPLOCK_UNKNOWN_ARTIFACT');
        await reject({ 'mods.txt': Buffer.from('https://deadlockconfig.com/?pack=soundcap%0A#build') }, 'COMPLOCK_INVALID_LINK');
        const text = join(dir, 'mods.txt');
        writeFileSync(text, 'pak01_dir.vpk HUD++ (hud_hidden.vpk)\n' + description.toString());
        await expect(importComplockPackZip(h.root, fixture.client, text)).rejects.toThrow('COMPLOCK_PACK_MISMATCH');
        expect(await mods()).toHaveLength(0);
        expect(read()).toBe(stockText);
        expect(fixture.state.requests.some(r => r.path.startsWith('/dl/'))).toBe(false);
    });

    it('keeps local settings, preset body, SearchPaths, video and FOV pins through two imports of the same Builder ZIP', async () => {
        const video = join(citadel, 'cfg', 'video.txt');
        const display = '"video.cfg"\n{\n "setting.defaultres" "3440"\n "setting.fps_max" "165"\n}';
        writeFileSync(video, display);
        expect(applyPerformanceConfig(h.root, { pinnedUpdates: { r_aspectratio: { value: '1.9', enabled: true } } }).state).toBe('applied');
        const archive = new AdmZip();
        const { data, vpks } = fixture.state.feed;
        const text = 'CompLock pack, made with the Pack Builder.\r\npak03_dir.vpk  Sound cap  (soundcap.vpk)\r\n' +
            "gameinfo.gi: CompLock's, with\r\nThis pack in the Pack Builder: https://deadlockconfig.com/?pack=hud:hidden,soundcap,ragdolls,ticklines,fov:2.35#build\r\n";
        archive.addFile('game/citadel/addons/mods.txt', Buffer.from(text));
        archive.addFile('game/citadel/gameinfo.gi', Buffer.from(data.gameinfo));
        archive.addFile('game/citadel/addons/pak03_dir.vpk', vpks['soundcap.vpk']);
        archive.addFile('game/citadel/addons/pak01_dir.vpk', vpks['hud_hidden.vpk']);
        const zip = join(dir, 'pack.zip');
        archive.writeZip(zip);
        const preview = await importComplockPackZip(h.root, fixture.client, zip);
        expect(preview.builderLink).toContain('hud:hidden');
        expect(preview.performance?.conflicts).toContainEqual(expect.objectContaining({
            id: 'ConVars/r_aspectratio', winningSourceKind: 'pin', winningValue: '1.9',
            overridden: [{ sourceId: 'complock-gameinfo', sourceKind: 'complock', value: '2.35' }],
        }));
        await commit(preview);
        expect(await mods()).toHaveLength(2);
        expect(convar('r_aspectratio')).toBe('1.9');
        expect(convar('cl_disable_ragdolls')).toBe('true');
        expect(convar('citadel_damage_text_batching_window_individual')).toBe('2');
        expect(convar('citadel_unit_status_breakpoint_line_small_amt')).toBe('1000000');
        expect(convar('custom_player_setting')).toBe('44');
        expect(convar('r_ssao')).toBe('1');
        expect(approvedPerformanceSetup(h.root).presetId).toBe('grimoire-clean');
        expect(gameSearchPaths(read())).toEqual(gameSearchPaths(stockText));
        expect(read()).not.toContain('untrusted');
        expect(readFileSync(video, 'utf8')).toBe(display);
        const before = read();
        const length = getPerformanceHistory(h.root).length;
        await commit(await importComplockPackZip(h.root, fixture.client, zip));
        const txt = join(dir, 'mods.txt');
        writeFileSync(txt, text);
        await commit(await importComplockPackZip(h.root, fixture.client, txt));
        expect(read()).toBe(before);
        expect(getPerformanceHistory(h.root)).toHaveLength(length);
        expect(await mods()).toHaveLength(2);
        expect(fixture.state.requests.some(r => r.path.startsWith('/dl/'))).toBe(false);
    });

    it('couples No Cloth atomically to its convar, including Installed toggles and rollback on an interrupted write', async () => {
        const preview = await review(select('cloth'));
        const fail = (index: number) => { if (index === 2) throw new Error('interrupted'); };
        await expect(commitComplockPlan(h.root, preview.id, preview.safety.map(s => s.report.fingerprint), fail)).rejects.toThrow('interrupted');
        expect(await mods()).toHaveLength(0);
        expect(read()).toBe(stockText);
        expect(getPerformanceHistory(h.root)).toHaveLength(0);
        await install('cloth');
        expect(convar('cloth_update')).toBe('false');
        expect(convar('r_ssao')).toBeUndefined();
        const cloth = await active('cloth');
        const disabled = await disableMod(h.root, cloth.id);
        expect(disabled.enabled).toBe(false);
        expect(read()).toBe(stockText);
        await enableMod(h.root, disabled.id);
        expect(convar('cloth_update')).toBe('false');
        expect((await active('cloth')).path).toBe(cloth.path);
        await setComplockEnabled(h.root, 'cloth', false);
        expect(read()).toBe(stockText);
    });

    it('protects the No Cloth switch across preset changes, temporary sessions, overrides and independent undo', async () => {
        await install('cloth');
        expect(readFileSync(gi + '.grimoire-bak', 'utf8')).toBe(stockText);
        expect(undoLastPerformanceChange(h.root).state).toBe('error');
        expect(applyPerformanceConfig(h.root, { presetId: 'grimoire-clean' }).state).toBe('applied');
        const before = read();
        expect(applyPerformanceConfig(h.root, { pinnedUpdates: { cloth_update: { value: 'true' } } }).state).toBe('error');
        expect(read()).toBe(before);
        expect(suspendPerformanceConfig(h.root)).toBe(true);
        expect(convar('cloth_update')).toBe('false');
        expect(convar('r_ssao')).toBeUndefined();
        resumePerformanceConfig(h.root);
        expect(read()).toBe(before);
        removePerformanceConfig(h.root);
        expect(convar('cloth_update')).toBe('false');
        expect(approvedPerformanceSetup(h.root).presetId).toBe('complock-only');
        await setComplockEnabled(h.root, 'cloth', false);
        expect(read()).toBe(stockText);
    });

    it('keeps matching bytes external until explicit adoption and refuses changed installer files', async () => {
        const bytes = fixture.state.feed.vpks['soundcap.vpk'];
        putMod('pak18_dir.vpk', bytes, 'Existing');
        const json = join(addons, 'complock.json');
        writeFileSync(json, JSON.stringify({ app: 6, files: { 'pak18_dir.vpk': { src: 'soundcap.vpk', sha256: byteDigest(bytes) } } }));
        expect((await setup()).externallyManaged).toBe(true);
        const existing = await active('soundcap');
        await expect(disableMod(h.root, existing.id)).rejects.toThrow('COMPLOCK_EXTERNAL');
        await expect(deleteMods(h.root, [existing])).rejects.toThrow('COMPLOCK_EXTERNAL');
        await expect(setModPriority(h.root, existing.id, 2)).rejects.toThrow('COMPLOCK_EXTERNAL');
        await expect(install('soundcap')).rejects.toThrow('COMPLOCK_EXTERNAL');
        writeFileSync(existing.path, vpk({ [sound]: 'modified' }));
        await expect(adoptComplockInstall(h.root, fixture.client)).rejects.toThrow('COMPLOCK_ADOPTION_MISMATCH');
        writeFileSync(existing.path, bytes);
        const approval = await adoptComplockInstall(h.root, fixture.client);
        expect(existsSync(json)).toBe(true);
        await commit(approval);
        expect(existsSync(json)).toBe(false);
        expect(await component('soundcap')).toMatchObject({ enabled: true, priority: 18 });
        expect(await mods()).toHaveLength(1);
    });

    it('reviews an older installer revision, upgrades only the old bytes and can undo the entire adoption', async () => {
        const old = fixture.state.feed.vpks['hud_hidden.vpk'];
        const current = fixture.state.feed.vpks['soundcap.vpk'];
        const hud = join(addons, 'pak18_dir.vpk');
        const soundPath = join(addons, 'Sound Cap_dir.vpk');
        const json = join(addons, 'complock.json');
        const ledger = '\uFEFF' + JSON.stringify({
            app: 17, revision: 1, digest: fixture.client.cached()!.digest, extra: { field: true },
            files: {
                'PAK18_dir.VPK': { src: 'pack\\v1\\hud_hidden.vpk', sha256: byteDigest(old).toUpperCase(), other: 42 },
                'Sound Cap_dir.vpk': { src: 'pack/soundcap.vpk', sha256: '0'.repeat(64) },
                'gameinfo.gi': { settings: true },
            },
        });
        writeFileSync(hud, old);
        writeFileSync(soundPath, current);
        writeFileSync(json, ledger);
        deploy(2, 2);
        const latest = fixture.state.feed.vpks['hud_hidden.vpk'];
        const preview = await adoptComplockInstall(h.root, fixture.client);
        expect(preview.adoption).toEqual({ revision: 2 });
        expect(preview.changes).toEqual(expect.arrayContaining([
            { componentId: 'hud', action: 'update', fileName: 'pak18_dir.vpk' },
            { componentId: 'soundcap', action: 'adopt' },
        ]));
        expect(fixture.state.requests.filter(r => r.path.endsWith('.z')).map(r => r.path)).toEqual(['/dl/pack/hud_hidden.vpk.z']);
        expect(preview.safety.find(s => s.componentId === 'hud')).toMatchObject({
            signed: true, revision: 2, installedByteSha256: byteDigest(latest),
        });
        expect(readFileSync(hud)).toEqual(old);
        expect(readFileSync(json, 'utf8')).toBe(ledger);
        const result = await commit(preview);
        expect(result.externallyManaged).toBe(false);
        expect(readFileSync(hud)).toEqual(latest);
        expect(readFileSync(soundPath)).toEqual(current);
        expect(readFileSync(join(complockDirectory(h.root), 'adopted.json'), 'utf8')).toBe(ledger);
        expect(await component('hud')).toMatchObject({ variantId: 'hidden', priority: 18, catalogRevision: 2 });
        expect(existsSync(json)).toBe(false);
        await rollbackComplockUpdate(h.root, result.rollbackId);
        expect(readFileSync(hud)).toEqual(old);
        expect(readFileSync(json, 'utf8')).toBe(ledger);
        expect((await setup()).externallyManaged).toBe(true);
    });

    it('skips deleted files and does not reinstall absent defaults or pack selections', async () => {
        const current = fixture.state.feed.vpks['soundcap.vpk'];
        writeFileSync(join(addons, 'pak11_dir.vpk'), current);
        writeFileSync(join(addons, 'complock.json'), JSON.stringify({ pack: 'hud:hidden,particles,soundcap', files: {
            'pak11_dir.vpk': { src: 'pack/soundcap.vpk', sha256: byteDigest(current) },
            'pak12_dir.vpk': { src: 'hud_hidden.vpk' },
            'pak13_dir.vpk': { src: 'particles.vpk' },
            'pak14_dir.vpk': { src: 'retired.vpk' },
        } }));
        const preview = await adoptComplockInstall(h.root, fixture.client);
        expect(preview.selections.map(s => s.componentId).sort()).toEqual(['gameinfo', 'soundcap']);
        expect(fixture.state.requests.some(r => r.path.endsWith('.z'))).toBe(false);
        await commit(preview);
        expect((await mods()).map(m => m.fileName)).toEqual(['pak11_dir.vpk']);
        expect((await setup()).externallyManaged).toBe(false);
    });

    it.each([{}, { files: {} }, { files: { 'pak99_dir.vpk': { src: 'particles.vpk' } } }])(
        'leaves controls available for a stale ledger and archives it without applying the pack (%j)', async data => {
            const json = join(addons, 'complock.json');
            const ledger = JSON.stringify({ app: 8, pack: 'hud:hidden', ...data });
            writeFileSync(json, ledger);
            expect(await setup()).toMatchObject({ externallyManaged: false, externalLedger: { state: 'empty' } });
            const preview = await adoptComplockInstall(h.root, fixture.client);
            expect(preview.changes).toEqual([]);
            expect(preview.performance).toBeUndefined();
            expect(existsSync(json)).toBe(true);
            await commit(preview);
            expect(read()).toBe(stockText);
            expect(existsSync(json)).toBe(false);
            expect(readFileSync(join(complockDirectory(h.root), 'adopted.json'), 'utf8')).toBe(ledger);
            expect(await mods()).toHaveLength(0);
            expect(fixture.state.requests.some(r => r.path.endsWith('.z'))).toBe(false);
        });

    it.each([
        { presetId: 'grimoire-clean', records: true, occupied: true },
        { presetId: 'sqooky-default', records: true, occupied: true },
        { presetId: 'sqooky-default', records: false, occupied: true },
        { presetId: 'grimoire-clean', records: true, occupied: false },
    ])('applies $presetId and adopts a renumbered App 6 install after reset (records $records, occupied $occupied)',
        async ({ presetId, records, occupied }) => {
            deploy(325000001);
            await fixture.client.load();
            const { vpks } = fixture.state.feed;
            const json = join(addons, 'complock.json');
            const files = {
                'pak11_dir.vpk': 'hud.vpk',
                'pak81_dir.vpk': 'particlepruning_stocktracers.vpk',
                'pak82_dir.vpk': 'soundcap.vpk',
                'pak83_dir.vpk': 'hpbars.vpk',
                'pak84_dir.vpk': 'lowdetailmap.vpk',
            };
            const ledger = JSON.stringify({
                app: 6, revision: 325000001, pack: 'soundcap,particles:stock,lowdetailmap,hpbars',
                files: records ? Object.fromEntries(Object.entries(files).map(([slot, src]) =>
                    [slot, { src, sha256: byteDigest(vpks[src]) }])) : files,
                slots: [11, 81, 82, 83, 84], video: true, render_scale: 100, videos: [], mods: [],
            });
            writeFileSync(json, ledger);
            mkdirSync(join(addons, '.disabled'), { recursive: true });
            const surviving: Record<string, Buffer> = {
                '.disabled/pak11_dir.vpk': vpks['hud.vpk'],
                'pak21_dir.vpk': vpks['particlepruning_stocktracers.vpk'],
                'pak22_dir.vpk': vpks['soundcap.vpk'],
                '.disabled/pak83_dir.vpk': vpks['hpbars.vpk'],
                'pak24_dir.vpk': vpks['lowdetailmap.vpk'],
            };
            // Another mod may have taken a claimed slot. Reset must never replace it.
            if (occupied) surviving['pak82_dir.vpk'] = vpk({ 'materials/skin.vmat_c': 'unrelated' });
            for (const [slot, bytes] of Object.entries(surviving)) writeFileSync(join(addons, slot), bytes);
            const before = await setup();
            expect(before).toMatchObject({
                externallyManaged: occupied, externalLedger: { state: occupied ? 'unrecognized' : 'empty' },
            });
            expect(applyPerformanceConfig(h.root, { presetId })).toMatchObject({ state: 'applied', appliedPresetId: presetId });
            const applied = read();
            expect(readFileSync(json, 'utf8')).toBe(ledger);
            if (occupied) {
                await expect(adoptComplockInstall(h.root, fixture.client)).rejects.toThrow(
                    records ? 'COMPLOCK_ADOPTION_MISMATCH' : 'COMPLOCK_INVALID_EXTERNAL');
            }
            const reset = await archiveExternalComplockLedger(h.root, before.externalLedger!.token, fixture.client.cached());
            expect(reset.externallyManaged).toBe(false);
            expect(reset.installed).toHaveLength(5);
            expect(reset.installed.every(m => m.detected === 'published')).toBe(true);
            expect(read()).toBe(applied);
            expect(existsSync(json)).toBe(false);
            expect(readFileSync(join(complockDirectory(h.root), 'adopted.json'), 'utf8')).toBe(ledger);
            const preview = await adoptComplockInstall(h.root, fixture.client);
            expect(preview.changes).toHaveLength(5);
            expect(preview.changes.every(change => change.action === 'adopt')).toBe(true);
            const result = await commit(preview);
            expect(result.installed).toEqual(expect.arrayContaining([
                expect.objectContaining({ componentId: 'hud', enabled: false, wantedEnabled: false }),
                expect.objectContaining({ componentId: 'particles', variantId: 'stock', priority: 21, enabled: true }),
                expect.objectContaining({ componentId: 'soundcap', priority: 22, enabled: true }),
                expect.objectContaining({ componentId: 'hpbars', enabled: false, wantedEnabled: false }),
                expect.objectContaining({ componentId: 'lowdetailmap', priority: 24, enabled: true }),
            ]));
            expect(result.installed.some(m => m.detected || m.externallyManaged)).toBe(false);
            expect(approvedPerformanceSetup(h.root).presetId).toBe(presetId);
            expect(await mods()).toHaveLength(Object.keys(surviving).length);
            for (const [slot, bytes] of Object.entries(surviving)) expect(readFileSync(join(addons, slot))).toEqual(bytes);
            expect(fixture.state.requests.some(r => r.path.endsWith('.z'))).toBe(false);
        });

    it('installs alongside a stale ledger without taking a missing slot or modifying the installer file', async () => {
        const json = join(addons, 'complock.json');
        const ledger = JSON.stringify({ files: { 'pak99_dir.vpk': { src: 'particles.vpk' } } });
        writeFileSync(json, ledger);
        await install('soundcap');
        expect(await component('soundcap')).toMatchObject({ enabled: true, priority: 98 });
        expect((await setup()).externallyManaged).toBe(false);
        expect(readFileSync(json, 'utf8')).toBe(ledger);
        await setComplockEnabled(h.root, 'soundcap', false);
        expect((await component('soundcap')).enabled).toBe(false);
    });

    it('requires explicit replacement of changed files, checks the signed bytes and rejects a stale review', async () => {
        const path = join(addons, 'pak18_dir.vpk');
        const changed = vpk({ [sound]: 'changed locally' });
        const json = join(addons, 'complock.json');
        writeFileSync(path, changed);
        writeFileSync(json, JSON.stringify({ files: { 'pak18_dir.vpk': { src: 'soundcap.vpk', sha256: 'a'.repeat(64) } } }));
        const ledger = (await setup()).externalLedger!;
        expect(ledger.state).toBe('changed');
        await expect(adoptComplockInstall(h.root, fixture.client)).rejects.toThrow('COMPLOCK_ADOPTION_MISMATCH');
        const replace = () => adoptComplockInstall(h.root, fixture.client, undefined, ledger.token);
        const download = vi.spyOn(fixture.client, 'download').mockResolvedValueOnce(changed);
        await expect(replace()).rejects.toThrow('COMPLOCK_INVALID_ARTIFACT');
        download.mockRestore();
        const preview = await replace();
        expect(preview.changes).toEqual([{ componentId: 'soundcap', action: 'replace', fileName: 'pak18_dir.vpk' }]);
        expect(readFileSync(path)).toEqual(changed);
        expect(existsSync(json)).toBe(true);
        const later = vpk({ [sound]: 'edited after review' });
        writeFileSync(path, later);
        await expect(commit(preview)).rejects.toThrow('COMPLOCK_STALE');
        expect(readFileSync(path)).toEqual(later);
        await commit(await replace());
        expect(readFileSync(path)).toEqual(fixture.state.feed.vpks['soundcap.vpk']);
        await rollbackComplockUpdate(h.root);
        expect(readFileSync(path)).toEqual(later);
        expect(existsSync(json)).toBe(true);
    });

    it.each([
        '{bad-json',
        JSON.stringify({ files: { '../pak18_dir.vpk': { src: 'soundcap.vpk' } } }),
        JSON.stringify({ files: { 'pak18_dir.vpk': { src: 'retired.vpk' } } }),
        JSON.stringify({ files: { 'pak18_dir.vpk': { src: 'soundcap.vpk', sha256: 'f'.repeat(64) } } }),
    ])('archives an unusable installer file without adopting or deleting any VPK (%s)', async ledger => {
        const json = join(addons, 'complock.json');
        const path = join(addons, 'pak18_dir.vpk');
        const local = vpk({ [sound]: 'unrelated local file' });
        writeFileSync(path, local);
        writeFileSync(json, ledger);
        const before = await setup();
        expect(before.externallyManaged).toBe(true);
        expect(['changed', 'unrecognized']).toContain(before.externalLedger?.state);
        await expect(adoptComplockInstall(h.root, fixture.client)).rejects.toThrow(/COMPLOCK_(INVALID_EXTERNAL|ADOPTION_MISMATCH)/);
        const after = await archiveExternalComplockLedger(h.root, before.externalLedger!.token, fixture.client.cached());
        expect(after.externallyManaged).toBe(false);
        expect(after.externalLedger).toBeUndefined();
        expect(readFileSync(join(complockDirectory(h.root), 'adopted.json'), 'utf8')).toBe(ledger);
        expect(existsSync(json)).toBe(false);
        expect(readFileSync(path)).toEqual(local);
        expect(read()).toBe(stockText);
        expect(getModMetadata('pak18_dir.vpk')?.complock).toBeUndefined();
        await install('particles');
        await setComplockEnabled(h.root, 'particles', false);
        expect((await component('particles')).enabled).toBe(false);
        expect(readFileSync(path)).toEqual(local);
    });

    it('rejects stale or busy resets and retains previous archives when the installer returns', async () => {
        const json = join(addons, 'complock.json');
        writeFileSync(json, 'broken one');
        const token = (await setup()).externalLedger!.token;
        h.running = true;
        await expect(archiveExternalComplockLedger(h.root, token)).rejects.toThrow('COMPLOCK_GAME_RUNNING');
        h.running = false;
        writeFileSync(json, 'broken two');
        await expect(archiveExternalComplockLedger(h.root, token)).rejects.toThrow('COMPLOCK_STALE');
        expect(readFileSync(json, 'utf8')).toBe('broken two');
        await archiveExternalComplockLedger(h.root, (await setup()).externalLedger!.token);
        writeFileSync(json, 'broken one');
        await archiveExternalComplockLedger(h.root, token);
        const backup = complockDirectory(h.root);
        expect(readdirSync(backup).filter(name => name.startsWith('adopted'))
            .map(name => readFileSync(join(backup, name), 'utf8')).sort()).toEqual(['broken one', 'broken two']);
    });

    it('recovers an interrupted upgrade without partially adopting the VPK or losing the original ledger', async () => {
        const json = join(addons, 'complock.json');
        const path = join(addons, 'pak36_dir.vpk');
        const old = vpk({ [sound]: 'old signed release' });
        const ledger = JSON.stringify({ files: { 'pak36_dir.vpk': { src: 'soundcap.vpk', sha256: byteDigest(old) } } });
        writeFileSync(path, old);
        writeFileSync(json, ledger);
        const preview = await adoptComplockInstall(h.root, fixture.client);
        await expect(commitComplockPlan(h.root, preview.id, [], index => {
            if (index === 3) throw new Error('installer interruption');
        })).rejects.toThrow('installer interruption');
        expect(readFileSync(path)).toEqual(old);
        expect(readFileSync(json, 'utf8')).toBe(ledger);
        expect(existsSync(join(complockDirectory(h.root), 'adopted.json'))).toBe(false);
        expect(getModMetadata('pak36_dir.vpk')?.complock).toBeUndefined();
        expect((await setup()).externallyManaged).toBe(true);
    });

    it('refuses to replace a Grimoire-owned mod through a conflicting installer entry', async () => {
        await install('soundcap');
        const mod = await active('soundcap');
        const bytes = readFileSync(mod.path);
        writeFileSync(join(addons, 'complock.json'), JSON.stringify({
            files: { [mod.fileName]: { src: 'particles.vpk', sha256: byteDigest(bytes) } },
        }));
        const ledger = (await setup()).externalLedger!;
        expect(ledger.state).toBe('unrecognized');
        await expect(adoptComplockInstall(h.root, fixture.client, undefined, ledger.token))
            .rejects.toThrow('COMPLOCK_ADOPTION_MISMATCH');
        await archiveExternalComplockLedger(h.root, ledger.token);
        expect(readFileSync(mod.path)).toEqual(bytes);
        expect(await component('soundcap')).toMatchObject({ enabled: true, modId: mod.id });
        await setComplockEnabled(h.root, 'soundcap', false);
    });

    it.each([{ revision: 2 }, { revision: 1, digest: '0'.repeat(64) }])(
        'offers archiving without downgrading a newer or conflicting external release (%j)', async release => {
            const bytes = fixture.state.feed.vpks['soundcap.vpk'];
            const path = join(addons, 'pak42_dir.vpk');
            writeFileSync(path, bytes);
            writeFileSync(join(addons, 'complock.json'), JSON.stringify({ ...release,
                files: { 'pak42_dir.vpk': { src: 'soundcap.vpk', sha256: byteDigest(bytes) } },
            }));
            const ledger = (await setup()).externalLedger!;
            expect(ledger.state).toBe('unrecognized');
            await expect(adoptComplockInstall(h.root, fixture.client, undefined, ledger.token))
                .rejects.toThrow('COMPLOCK_ADOPTION_MISMATCH');
            expect(readFileSync(path)).toEqual(bytes);
            expect(fixture.state.requests.some(request => request.path.endsWith('.z'))).toBe(false);
        });

    it('can archive an oversized descriptor without parsing its contents', async () => {
        const path = join(addons, 'complock.json');
        const bytes = Buffer.alloc(1024 ** 2 + 1, 0xff);
        writeFileSync(path, bytes);
        const ledger = (await setup()).externalLedger!;
        expect(ledger.state).toBe('unrecognized');
        await archiveExternalComplockLedger(h.root, ledger.token);
        expect(existsSync(path)).toBe(false);
        expect(readFileSync(join(complockDirectory(h.root), 'adopted.json')).equals(bytes)).toBe(true);
    });

    it('does not identify an overflow skin as a component owned by the installer in addons', async () => {
        const bytes = fixture.state.feed.vpks['soundcap.vpk'];
        putMod('pak18_dir.vpk', bytes, 'Sound cap');
        mkdirSync(join(citadel, 'addons1'));
        const skin = join(citadel, 'addons1', 'pak18_dir.vpk');
        writeFileSync(skin, vpk({ [model]: 'Other mod' }));
        writeFileSync(join(addons, 'complock.json'), JSON.stringify({ app: 6,
            files: { 'pak18_dir.vpk': { src: 'soundcap.vpk', sha256: byteDigest(bytes) } } }));
        expect((await setup()).installed).toHaveLength(1);
        await commit(await adoptComplockInstall(h.root, fixture.client));
        expect((await active('soundcap')).path).toBe(join(addons, 'pak18_dir.vpk'));
        expect(existsSync(skin)).toBe(true);
    });

    it('removes the coupled setting when deleting a module from Installed', async () => {
        await install('cloth', 'soundcap');
        const mod = await active('cloth');
        expect(await deleteMods(h.root, [mod])).toEqual({ skipped: [] });
        expect(read()).toBe(stockText);
        expect((await setup()).installed.map(m => m.componentId)).toEqual(['soundcap']);
        expect(existsSync(mod.path)).toBe(false);
    });

    it('can toggle one of several custom variants by library id without confusing its siblings', async () => {
        for (const slot of ['12', '13']) {
            const bytes = vpk({ [bars]: 'custom-' + slot });
            const file = 'pak' + slot + '_dir.vpk';
            putMod(file, bytes, 'Custom ' + slot);
            setModMetadata(file, { modName: 'Custom ' + slot, complock: {
                componentId: 'hpbars', variantId: 'custom-' + slot, catalogRevision: 0, configDigest: '', customVariant: true,
                installedByteSha256: byteDigest(bytes), patchFragility: 'moderate', wantedEnabled: true, pauseState: 'active',
            } });
        }
        const original = (await mods()).find(m => m.priority === 13)!;
        const disabled = await disableMod(h.root, original.id);
        expect((await mods()).filter(m => m.enabled).map(m => m.priority)).toEqual([12]);
        expect((await enableMod(h.root, disabled.id)).path).toBe(original.path);
        expect((await setup()).installed.map(m => m.variantId).sort()).toEqual(['custom-12', 'custom-13']);
    });

    it('ignores metadata, ranks global Locker and normal cosmetics ahead of performance, and dry-runs HUD ownership', async () => {
        const skin = vpk({ [model]: 'skin' });
        putMod('pak02_dir.vpk', skin, 'Ivy skin');
        writeFileSync(join(citadel, 'grimoire', 'pak01_dir.vpk'), vpk({ 'particles/ivy.vpcf_c': 'Locker' }));
        const preview = await review(select('hud', 'hpbars', 'cloth', 'particles'));
        expect(preview.compatibility.filter(f => f.componentId === 'hud')).toEqual([{ componentId: 'hud', kind: 'none', paths: [] }]);
        expect(preview.compatibility).toContainEqual(expect.objectContaining({ componentId: 'cloth', kind: 'asset-overlap', winner: 'existing' }));
        expect(preview.compatibility).toContainEqual(expect.objectContaining({ componentId: 'particles', locker: true, winner: 'existing' }));
        expect(await mods()).toHaveLength(2);
        await commit(preview);
        expect((await active('cloth')).priority).toBeGreaterThan(2);
        expect(readFileSync(join(addons, 'pak02_dir.vpk'))).toEqual(skin);
        expect(h.require).toHaveBeenCalledWith(true);
    });

    it('blocks a base module that would shadow a skin already in the last mounted slot', async () => {
        putMod('pak99_dir.vpk', vpk({ [model]: 'skin' }), 'Ivy skin');
        const preview = await review(select('cloth'));
        expect(preview.blockers).toContain('COMPLOCK_NO_LOWER_SLOT:cloth');
        cancelComplockPlan(preview.id);
        expect(read()).toBe(stockText);
        expect(await mods()).toHaveLength(1);
    });

    it('requires a choice for coupled HUDs and restores the exact previous combination and order', async () => {
        const old = vpk({ [layout]: '<root>QOL</root>' });
        const other = vpk({ [layout]: '<root>another</root>' });
        putMod('pak02_dir.vpk', old, 'QOL Lock');
        putMod('pak06_dir.vpk', other, 'Other HUD');
        const preview = await review(select('hud'));
        expect(preview.compatibility.filter(f => f.kind === 'coupled-hud')).toHaveLength(2);
        await expect(commitComplockPlan(h.root, preview.id)).rejects.toThrow('COMPLOCK_HUD_CHOICE');
        cancelComplockPlan(preview.id);
        const keep = await previewComplockInstall(h.root, fixture.client, { selections: select('hud'), hudOwnership: 'keep-existing' });
        await commit(keep);
        expect((await mods()).filter(m => m.enabled)).toHaveLength(2);
        await resolveHudOwnership(h.root, fixture.client, 'switch-to-complock', 'cumulative', preview.safety.map(s => s.report.fingerprint));
        expect((await mods()).filter(m => m.enabled)).toHaveLength(1);
        expect((await setup()).canRestoreHud).toBe(true);
        await resolveHudOwnership(h.root, fixture.client, 'keep-existing');
        expect((await mods()).filter(m => m.enabled).map(m => m.priority)).toEqual([2, 6]);
        expect(readFileSync(join(addons, 'pak02_dir.vpk'))).toEqual(old);
        expect(readFileSync(join(addons, 'pak06_dir.vpk'))).toEqual(other);
        expect(getModMetadata('pak02_dir.vpk')?.modName).toBe('QOL Lock');
        await resolveHudOwnership(h.root, fixture.client, 'switch-to-complock', 'hidden');
        await resolveHudOwnership(h.root, fixture.client, 'keep-existing');
        await resolveHudOwnership(h.root, fixture.client, 'switch-to-complock');
        expect(await component('hud')).toMatchObject({ variantId: 'hidden', enabled: true });
    });

    it('previews a disabled HUD offline, retaining its pinned revision through consent, cancellation and Undo', async () => {
        fixture.state.feed = fixtureFeed(2, 1, undefined, '$.Msg("hello");');
        fixture.state.now += 24 * 60 * 60_000;
        putMod('pak02_dir.vpk', vpk({ [layout]: '<root>QOL</root>' }), 'QOL Lock');
        const first = await review([{ componentId: 'hud', variantId: 'hidden' }]);
        await commit(await chooseComplockHud(h.root, first.id, 'switch-to-complock'));
        await pinComplockRevision(h.root, 'hud', true);
        const disabled = await setComplockEnabled(h.root, 'hud', false);
        const enabledNames = async () => (await mods()).filter(m => m.enabled).map(m => getModMetadata(m.metaKey)?.modName);
        expect(await enabledNames()).toEqual(['QOL Lock']);
        await rollbackComplockUpdate(h.root, disabled.rollbackId);
        expect((await setup()).canRestoreHud).toBe(true);
        await setComplockEnabled(h.root, 'hud', false);
        const previous = await component('hud');
        h.trusted.clear();
        deploy(previous.catalogRevision + 1, 2);
        const requests = fixture.state.requests.length;
        const enable = () => previewComplockInstall(h.root, fixture.client, { installedOnly: true, selections: select('hud') });
        const conflict = await enable();
        expect(conflict.blockers).toContain('COMPLOCK_HUD_CHOICE');
        expect(conflict.compatibility).toContainEqual(expect.objectContaining({ name: 'QOL Lock', kind: 'coupled-hud' }));
        const proposal = await chooseComplockHud(h.root, conflict.id, 'switch-to-complock');
        expect(proposal.safety[0].trusted).toBe(false);
        expect(await enabledNames()).toEqual(['QOL Lock']);
        cancelComplockPlan(proposal.id);
        await expect(commitComplockPlan(h.root, proposal.id)).rejects.toThrow('COMPLOCK_STALE');
        expect(await enabledNames()).toEqual(['QOL Lock']);
        const confirmed = await chooseComplockHud(h.root, (await enable()).id, 'switch-to-complock');
        const result = await commit(confirmed);
        expect(await component('hud')).toMatchObject({
            enabled: true, variantId: 'hidden', pinnedRevision: previous.catalogRevision,
            catalogRevision: previous.catalogRevision, installedByteSha256: previous.installedByteSha256,
        });
        expect(fixture.state.requests).toHaveLength(requests);
        await rollbackComplockUpdate(h.root, result.rollbackId);
        expect(await enabledNames()).toEqual(['QOL Lock']);
    });

    it('distinguishes identical, unsupported, unknown and changed resources', async () => {
        const bytes = vpk({ [model]: 'skin' });
        putMod('pak11_dir.vpk', bytes, 'Prior');
        const candidate = join(dir, 'cand_dir.vpk');
        writeFileSync(candidate, bytes);
        const input = [{ path: candidate, name: 'Candidate', componentId: 'cloth', destination: join(addons, 'pak99_dir.vpk'),
            unsupportedWith: ['Prior'], gameChanged: [model] }];
        expect((await modCompatibilityPlan(h.root, input)).map(f => f.kind)).toEqual(
            expect.arrayContaining(['identical', 'documented-unsupported', 'game-changed']));
        writeFileSync(candidate, 'bad');
        expect((await modCompatibilityPlan(h.root, input)).map(f => f.kind)).toContain('unreadable');
    });
});

describe('CompLock updates and recovery', () => {
    it('updates changed settings without fetching or rewriting the locally imprinted VPK', async () => {
        await install('hud');
        const hud = await active('hud');
        const meta = getModMetadata(hud.metaKey)!.complock!;
        const local = vpk({ [layout]: '<root/><!--1-->', 'grimoire.txt': 'local metadata' }, true);
        writeFileSync(hud.path, local);
        setModMetadata(hud.metaKey, { complock: { ...meta, installedByteSha256: byteDigest(local) } });
        const stamp = statSync(hud.path).mtimeMs;
        deploy(2);
        fixture.state.feed.data.base[0].choice![0].gameinfo.citadel_damage_text_batching_window_individual = '3';
        expect(await checkComplockUpdates(h.root, fixture.client)).toMatchObject([
            { componentId: 'hud', state: 'available', artifactChanged: false, configChanged: true },
        ]);
        fixture.state.requests.length = 0;
        const preview = await previewComplockUpdates(h.root, fixture.client);
        expect(preview?.safety[0]).toMatchObject({ signed: false, installedByteSha256: byteDigest(local),
            publishedArtifactSha256: meta.publishedArtifactSha256 });
        await commit(preview!);
        expect(fixture.state.requests).toHaveLength(0);
        expect(statSync(hud.path).mtimeMs).toBe(stamp);
        expect(readFileSync(hud.path)).toEqual(local);
        expect(convar('citadel_damage_text_batching_window_individual')).toBe('3');
        expect((await checkComplockUpdates(h.root, fixture.client))[0].state).toBe('current');
    });

    it('updates only the selected HUD variant, respects pins and custom bars, and keeps rollback across restarts', async () => {
        const custom = vpk({ [bars]: 'mine' });
        putMod('pak21_dir.vpk', custom, 'My HP bars');
        setModMetadata('pak21_dir.vpk', { modName: 'My HP bars', complock: {
            componentId: 'hpbars', variantId: 'custom', catalogRevision: 0, configDigest: '', customVariant: true,
            installedByteSha256: byteDigest(custom), patchFragility: 'moderate', wantedEnabled: true, pauseState: 'active',
        } });
        await commit(await review([{ componentId: 'hud', variantId: 'hidden' }, { componentId: 'soundcap' }]));
        const hud = await active('hud');
        const cap = await active('soundcap');
        const capTime = statSync(cap.path).mtimeMs;
        const originalHud = readFileSync(hud.path);
        const before = read();
        await pinComplockRevision(h.root, 'hud', true);
        deploy(2, 2);
        expect(await checkComplockUpdates(h.root, fixture.client)).toEqual(expect.arrayContaining([
            expect.objectContaining({ componentId: 'soundcap', state: 'current' }),
            expect.objectContaining({ componentId: 'hud', state: 'pinned' }),
            expect.objectContaining({ componentId: 'hpbars', state: 'custom' }),
        ]));
        expect(await previewComplockUpdates(h.root, fixture.client)).toBeNull();
        await pinComplockRevision(h.root, 'hud', false);
        fixture.state.requests.length = 0;
        await updateComplockComponents(h.root, fixture.client);
        expect(fixture.state.requests.map(r => r.path)).toEqual(['/dl/pack/hud_hidden.vpk.z']);
        expect(await component('hud')).toMatchObject({ variantId: 'hidden', catalogRevision: 2 });
        expect(readFileSync(hud.path)).toEqual(fixture.state.feed.vpks['hud_hidden.vpk']);
        expect(readFileSync(join(addons, 'pak21_dir.vpk'))).toEqual(custom);
        expect(statSync(cap.path).mtimeMs).toBe(capTime);
        expect(convar('citadel_damage_text_batching_window_individual')).toBe('2');
        const tx = new CompLockTransaction(h.root);
        const old = new Date(Date.now() - 7 * 86400_000);
        utimesSync(tx.rollback, old, old);
        expect((await setup()).canRollback).toBe(true);
        await rollbackComplockUpdate(h.root);
        expect(readFileSync(hud.path)).toEqual(originalHud);
        expect((await component('hud')).catalogRevision).toBe(1);
        expect(read()).toBe(before);
        expect((await setup()).canRollback).toBe(false);
    });

    it('restores a partially published update and recovers a persisted journal after Steam goes idle', async () => {
        await install('hud', 'soundcap');
        const hud = await active('hud');
        const oldBytes = readFileSync(hud.path);
        const oldConfig = read();
        deploy(2, 2);
        const first = (await previewComplockUpdates(h.root, fixture.client, ['hud']))!;
        await expect(commitComplockPlan(h.root, first.id, [], i => {
            if (i === 1) throw new Error('interrupted');
        })).rejects.toThrow('interrupted');
        expect(readFileSync(hud.path)).toEqual(oldBytes);
        expect((await component('hud')).catalogRevision).toBe(1);
        const next = (await previewComplockUpdates(h.root, fixture.client))!;
        await expect(commitComplockPlan(h.root, next.id, [], i => {
            if (i === 1) patch('100000', '2222', 1028);
        })).rejects.toThrow('STEAM_UPDATING');
        const tx = new CompLockTransaction(h.root);
        expect(existsSync(tx.pending)).toBe(true);
        await expect(tx.recover()).rejects.toThrow('STEAM_UPDATING');
        patch();
        await tx.recover();
        expect(existsSync(tx.pending)).toBe(false);
        expect(readFileSync(hud.path)).toEqual(oldBytes);
        expect((await component('hud')).catalogRevision).toBe(1);
        expect(read()).toBe(oldConfig);
        expect(await mods()).toHaveLength(2);
    });

    it('keeps local changes and rejects an install reviewed before the library changed', async () => {
        await install('soundcap');
        const before = await review(select('cloth'));
        writeFileSync((await active('soundcap')).path, vpk({ [sound]: 'local' }));
        await expect(commitComplockPlan(h.root, before.id)).rejects.toThrow('COMPLOCK_STALE');
        expect((await checkComplockUpdates(h.root, fixture.client))[0].state).toBe('modified');
        expect(await previewComplockUpdates(h.root, fixture.client)).toBeNull();
        expect(read()).toBe(stockText);
    });

    it('compares Panorama risks with an approved report and still requires review of changed bytes', async () => {
        const path = join(dir, 'hud_dir.vpk');
        const script = 'panorama/scripts/hud.js';
        const reviewScript = async (js: string, previous?: Awaited<ReturnType<typeof reviewComplockSafety>>['report']) => {
            const bytes = vpk({ [script]: js });
            writeFileSync(path, bytes);
            return reviewComplockSafety(path, 'hud', 2, byteDigest(bytes), previous);
        };
        const one = await reviewScript('$.Msg("start");');
        expect(one.report.findings.length).toBeGreaterThan(0);
        h.trusted.add(one.report.fingerprint);
        const two = await reviewScript('$.Msg("end");', one.report);
        expect(two).toMatchObject({ signed: true, trusted: false, unchangedProfile: true, added: [], removed: [] });
        const three = await reviewScript('eval("a()");', one.report);
        expect(three.unchangedProfile).toBe(false);
        expect(three.added.length).toBeGreaterThan(0);
        expect(h.require).toHaveBeenCalledWith(true);
    });
});

describe('Deadlock Patch Guard', () => {
    it('enables the installed variant offline for this patch only without changing policy or engine settings', async () => {
        await commit(await review([{ componentId: 'hud', variantId: 'hidden' }]));
        const hud = await active('hud');
        const originalBytes = readFileSync(hud.path);
        await pinComplockRevision(h.root, 'hud', true);
        const before = read();
        patch('100001', '2223', 4, 'new');
        await runPatchGuard(h.root);
        deploy(2, 2);
        fixture.state.requests.length = 0;
        fixture.state.offline = true;
        const preview = await previewPausedComplockModules(h.root, fixture.client, ['hud']);
        expect(preview.changes).toEqual([{ componentId: 'hud', action: 'enable' }]);
        expect(preview.safety).toHaveLength(1);
        expect(preview.performance).toBeUndefined();
        expect((await component('hud')).enabled).toBe(false);
        const result = await commit(preview);
        expect(result.policy).toBe('protective');
        expect(await component('hud')).toMatchObject({ enabled: true, pauseState: 'active', variantId: 'hidden',
            pinnedRevision: 1, validatedBuildId: '100001', validatedClientVersion: '2223' });
        expect(readFileSync(hud.path)).toEqual(originalBytes);
        expect(read()).toBe(before);
        expect(fixture.state.requests).toEqual([]);
        expect((await runPatchGuard(h.root)).findings).toEqual([]);
        await expect(previewPausedComplockModules(h.root, fixture.client, ['hud'])).rejects.toThrow('COMPLOCK_NOT_PAUSED');
        patch('100002', '2224', 4, 'next');
        expect((await runPatchGuard(h.root)).findings).toEqual([
            { componentId: 'hud', paused: true, paths: [layout], reason: 'resource-changed' },
        ]);
    });

    it('still checks HUD ownership and rejects changed bytes when enabling a paused module', async () => {
        await install('hud');
        patch('100001', '2223', 4, 'new');
        await runPatchGuard(h.root);
        putMod('pak03_dir.vpk', vpk({ [layout]: 'another HUD' }), 'QOL Lock');
        const preview = await previewPausedComplockModules(h.root, fixture.client, ['hud']);
        expect(preview.blockers).toContain('COMPLOCK_HUD_CHOICE');
        await expect(commitComplockPlan(h.root, preview.id, [])).rejects.toThrow();
        expect((await component('hud')).enabled).toBe(false);
        const paused = await active('hud');
        writeFileSync(paused.path, vpk({ [layout]: 'edited' }));
        await expect(previewPausedComplockModules(h.root, fixture.client, ['hud'])).rejects.toThrow('COMPLOCK_LOCALLY_MODIFIED');
        expect((await component('hud')).enabled).toBe(false);
    });

    it('refreshes after an unreadable directory is repaired even if Steam keeps the same build id', async () => {
        await install('hud');
        patch('100001');
        writeFileSync(join(citadel, 'pak01_dir.vpk'), Buffer.alloc(12));
        expect((await refreshPatchGuard(h.root)).findings).toMatchObject([{ paused: false, reason: 'stock-unreadable' }]);
        patch('100001', '2222', 4, 'repaired');
        const results = await Promise.all([refreshPatchGuard(h.root), refreshPatchGuard(h.root)]);
        expect(results[0]).toEqual(results[1]);
        expect(results[0].findings).toMatchObject([{ paused: true, paths: [layout] }]);
        expect((await component('hud')).enabled).toBe(false);
    });

    it('pauses only the soundstack owner after a sound-only update', async () => {
        await install('hud', 'soundcap');
        patch('100001');
        writeFileSync(join(citadel, 'pak01_dir.vpk'), vpk({ [layout]: 'old', [sound]: 'updated' }));
        expect((await runPatchGuard(h.root)).findings).toEqual([
            { componentId: 'soundcap', paused: true, paths: [sound], reason: 'resource-changed' },
        ]);
        expect((await component('hud')).enabled).toBe(true);
        expect((await component('soundcap')).enabled).toBe(false);
    });

    it('pauses only the changed HUD, then restores the exact variant and load order with signed compatibility', async () => {
        putMod('pak03_dir.vpk', vpk({ [model]: 'skin' }), 'Skin');
        await commit(await review([{ componentId: 'hud', variantId: 'hidden' }, { componentId: 'soundcap' }]));
        const hud = await active('hud');
        const cap = await active('soundcap');
        const before = read();
        patch('100001', '2223', 4, 'new');
        const report = await runPatchGuard(h.root);
        expect(report.findings).toEqual([{ componentId: 'hud', paused: true, paths: [layout], reason: 'resource-changed' }]);
        expect(await component('hud')).toMatchObject({ enabled: false, wantedEnabled: true, pauseState: 'paused-patch',
            pausedAtBuild: '100001', pausedReason: 'resource-changed', previousMount: { fileName: hud.fileName } });
        expect((await active('hud')).path).toContain('.disabled');
        expect((await active('soundcap')).path).toBe(cap.path);
        expect((await mods()).filter(m => m.enabled)).toHaveLength(2);
        expect(read()).toBe(before);
        expect((await runPatchGuard(h.root)).findings).toEqual(report.findings);
        await expect(setComplockEnabled(h.root, 'hud', true)).rejects.toThrow('COMPLOCK_RESTORE_REQUIRED');
        deploy(2, 2);
        await updateAndRestorePatchPausedModules(h.root, fixture.client);
        expect((await component('hud')).enabled).toBe(false);
        deploy(3, 3, '2223');
        await updateAndRestorePatchPausedModules(h.root, fixture.client);
        expect((await active('hud')).path).toBe(hud.path);
        expect(await component('hud')).toMatchObject({ enabled: true, variantId: 'hidden', pauseState: 'active',
            validatedBuildId: '100001', validatedClientVersion: '2223' });
        expect(readFileSync(hud.path)).toEqual(fixture.state.feed.vpks['hud_hidden.vpk']);
        expect((await runPatchGuard(h.root)).findings).toEqual([]);
    });

    it('clears restore intent on a manual disable even when the VPK is already in disabled storage', async () => {
        await install('hud');
        patch('100001', '2223', 4, 'new');
        await runPatchGuard(h.root);
        const mod = await active('hud');
        await disableMod(h.root, mod.id);
        expect(await component('hud')).toMatchObject({ enabled: false, wantedEnabled: false, pauseState: 'disabled' });
        deploy(2, 2, '2223');
        await updateAndRestorePatchPausedModules(h.root, fixture.client);
        expect((await component('hud')).enabled).toBe(false);
        expect((await active('hud')).path).toBe(mod.path);
    });

    it('tracks independent build identifiers and distinguishes strict, protective and warn-only', async () => {
        await install('hud', 'soundcap');
        patch('100001', '2222');
        expect((await runPatchGuard(h.root)).findings).toEqual([]);
        expect((await component('hud')).validatedBuildId).toBe('100001');
        await setPatchGuardPolicy(h.root, 'warn-only');
        patch('100001', '2223', 4, 'new');
        expect((await runPatchGuard(h.root)).findings).toMatchObject([{ componentId: 'hud', paused: false }]);
        expect((await component('hud')).enabled).toBe(true);
        patch('100001', '2223');
        await setPatchGuardPolicy(h.root, 'strict');
        expect((await runPatchGuard(h.root)).findings).toMatchObject([
            { componentId: 'hud', paused: true, reason: 'unvalidated-build' },
        ]);
        expect((await component('soundcap')).enabled).toBe(true);
    });

    it('defers all moves during active updates, tracked game sessions and externally started games', async () => {
        await install('hud');
        const path = (await active('hud')).path;
        patch('100002', '2224', 1028, 'new');
        expect((await runPatchGuard(h.root)).deferred).toBe('steam-updating');
        await expect(setComplockEnabled(h.root, 'hud', false)).rejects.toThrow('STEAM_UPDATING');
        patch('100002', '2224', 4, 'new');
        captureEmptyGameMods();
        expect((await runPatchGuard(h.root)).deferred).toBe('game-running');
        clearLoadedGameMods();
        h.running = true;
        expect((await runPatchGuard(h.root)).deferred).toBe('game-running');
        expect(existsSync(path)).toBe(true);
        h.running = false;
        expect((await runPatchGuard(h.root)).findings[0].paused).toBe(true);
        expect(readdirSync(addons)).not.toContain('quarantine');
    });
});

describe('Setup diagnostics and portable reviews', () => {
    const hardware = resolveHardwareProfile({
        platform: 'win32', launchOptions: '-dx11', physicalCores: 8, ramMB: 65536,
        adapters: [{ vendorId: 0x1002, deviceId: 123, vramMB: 8192, model: 'PrivateGPU', source: 'windows-cim' }],
        display: { width: 3440, height: 1440, refreshHz: 165 },
    });

    it('ignores both Valve timing baselines on a fresh install and after auto-tuning Sqooky', async () => {
        const input = { hardware, launchOptions: null };
        expect(await diagnosePerformanceSetup(h.root, input)).toEqual([]);
        const current = stockText.replace(/cl_tickpacket_desired_queuelength\s+"0"/,
            '"cl_tickpacket_desired_queuelength" "1"\n        "cl_interp_parallel" "1"\n        "net_gather_child_fields_only" "1"');
        writeFileSync(gi, current);
        expect(convar('cl_tickpacket_desired_queuelength')).toBe('1');
        expect(await diagnosePerformanceSetup(h.root, input)).toEqual([]);
        expect(applyPerformanceConfig(h.root, { presetId: 'sqooky-default', hardware }).state).toBe('applied');
        expect(await diagnosePerformanceSetup(h.root, input)).toEqual([]);
    });

    it.each(['.grimoire-bak', '.grimoire-backup'])(
        'exempts only unchanged gameinfo values from %s, never an explicit autoexec override', async suffix => {
            const input = { hardware, launchOptions: null };
            const original = stockText.replace('custom_player_setting "44"', 'Thread_Pool_Option "4"');
            writeFileSync(gi + suffix, original);
            writeFileSync(gi, original.replace('Thread_Pool_Option "4"', 'thread_pool_option "4.0"'));
            expect(await diagnosePerformanceSetup(h.root, input)).toEqual([]);
            writeFileSync(join(citadel, 'cfg', 'autoexec.cfg'), 'thread_pool_option 4');
            writeFileSync(gi, original.replace('Thread_Pool_Option "4"', 'thread_pool_option "5"'));
            expect(await diagnosePerformanceSetup(h.root, input)).toEqual([{
                reasonKey: 'performance.diagnostics.riskyEngine', severity: 'warning', action: 'review-setting',
                evidence: [
                    { source: 'gameinfo.gi', key: 'thread_pool_option', value: '5' },
                    { source: 'autoexec.cfg', key: 'thread_pool_option', value: '4' },
                ],
            }]);
        });

    it('groups all genuine timing overrides into one finding, retaining sources and effective values', async () => {
        writeFileSync(gi, stockText.replace(/cl_tickpacket_desired_queuelength\s+"0"/, 'cl_tickpacket_desired_queuelength "3"'));
        writeFileSync(join(citadel, 'cfg', 'autoexec.cfg'), 'cl_interp_parallel 1; cl_interp_parallel 0\nnet_gather_child_fields_only 1\n');
        expect(await diagnosePerformanceSetup(h.root, { hardware, launchOptions: '-threads 7' })).toEqual([{
            reasonKey: 'performance.diagnostics.riskyEngine', severity: 'warning', action: 'review-setting',
            evidence: [
                { source: 'gameinfo.gi', key: 'cl_tickpacket_desired_queuelength', value: '3' },
                { source: 'autoexec.cfg', key: 'cl_interp_parallel', value: '0' },
                { source: 'autoexec.cfg', key: 'net_gather_child_fields_only', value: '1' },
                { source: 'launchOptions', key: 'threads', value: '7' },
            ],
        }]);
    });

    it('reads all cap sources and active settings, warns about readability and reports effective shadowing', async () => {
        putMod('pak02_dir.vpk', vpk({ [model]: 'skin' }), 'Skin');
        await install('cloth');
        const before = read().replace('custom_player_setting "44"', 'custom_player_setting "44"\n' +
            '        r_texture_stream_mip_bias "6"\n        r_texture_pool_size "64"\n' +
            '        vulkan_dynamic_rendering "1"\n        thread_pool_option "4"');
        writeFileSync(gi, before);
        writeFileSync(join(citadel, 'cfg', 'video.txt'), '"setting.fps_max" "144"\n');
        writeFileSync(join(citadel, 'cfg', 'autoexec.cfg'), '// fps_max 8\nfps_max "120"; nv_low_latency_mode 2 // fps_max 22\n' +
            'bind "F2" "say hi; fps_max 30"\n');
        const input = { hardware, launchOptions: '-dx11 +fps_max "180" -threads 7 +connect PRIVATE' };
        const findings = await diagnosePerformanceSetup(h.root, input);
        expect(findings.map(f => f.reasonKey)).toEqual(expect.arrayContaining([
            'performance.diagnostics.frameCaps', 'performance.diagnostics.textureStarvation',
            'performance.diagnostics.riskyEngine', 'performance.diagnostics.vendorMismatch',
            'performance.diagnostics.rendererMismatch', 'performance.diagnostics.sinnersLights',
            'performance.diagnostics.shadowedModule',
        ]));
        expect(findings.find(f => f.reasonKey.endsWith('frameCaps'))).toMatchObject({
            action: 'review-frame-cap', evidence: [
                { source: 'video.txt', value: '144' }, { source: 'autoexec.cfg', value: '120' },
                { source: 'launchOptions', value: '180' },
            ],
        });
        expect(findings.find(f => f.reasonKey.endsWith('shadowedModule'))?.componentId).toBe('cloth');
        expect(JSON.stringify(findings)).not.toContain('PRIVATE');
        expect(read()).toBe(before);
        putMod('pak04_dir.vpk', vpk({ 'materials/lights.vmat_c': 'fix' }), "Sinner's Light Fix");
        const partial = await diagnosePerformanceSetup(h.root, { ...input, hardware: {
            ...hardware, gpu: { ...hardware.gpu, vramMB: 4096 },
        } });
        expect(partial.some(f => /sinnersLights|textureStarvation/.test(f.reasonKey))).toBe(false);
    });

    it('shares choices only, protects local pins, reports different hardware, HUD owners and duplicate modules', async () => {
        const donor = applyPerformanceConfig(h.root, {
            presetId: 'optilock-ultra-potato', hardware, layers: { 'textures-memory': true, audio: false },
            safetyShield: false, allowDisplayOverrides: true, optIns: ['r_aspectratio'],
            pinnedUpdates: {
                r_aspectratio: { value: '2.3', enabled: true }, fps_max: { value: '165', enabled: true },
                mat_setvideomode: { value: '3440', enabled: true }, my_account: { value: '76561199000000000', enabled: true },
            },
        });
        expect(donor.state).toBe('applied');
        await install('soundcap');
        const code = await exportPerformanceSetupCode(h.root, fixture.client.cached());
        expect(code).toMatch(/^GRIM-PERF-1:[\w-]+$/);
        const json = Buffer.from(code.split(':')[1], 'base64url').toString();
        const payload = JSON.parse(json);
        expect(payload).toMatchObject({
            presetId: 'optilock-ultra-potato', revision: approvedPerformanceSetup(h.root).revision,
            layers: { 'textures-memory': true, audio: false }, pins: { r_aspectratio: { value: '2.3', enabled: true } },
            modules: [{ componentId: 'soundcap', catalogRevision: 1 }],
        });
        expect(json).not.toMatch(/Deadlock|USER|76561199|3440|fps_max|mat_setvideomode|PrivateGPU|65536|safetyShield|allowDisplay|path|video/i);
        putMod('pak15_dir.vpk', vpk({ [layout]: '<root/>' }), 'QOL Lock');
        expect(applyPerformanceConfig(h.root, { presetId: 'grimoire-clean', hardware,
            pinnedUpdates: { r_aspectratio: { value: '1.97' } } }).state).toBe('applied');
        const before = read();
        const review = await previewPerformanceSetupImport(h.root, code, fixture.client.cached(), hardware);
        expect(review.existingHud).toMatchObject([{ name: 'QOL Lock' }]);
        expect(review.modules).toMatchObject([{ componentId: 'soundcap', state: 'already-installed' }]);
        expect(review.hardwareMismatches.some(h => h.reason === 'textureBudget')).toBe(true);
        expect(review.localPinsKept).toEqual(['r_aspectratio']);
        expect(review.performance.effectiveConvars).toContainEqual(['r_aspectratio', '1.97']);
        expect(review.performance.effectiveConvars.some(([key]) => key === 'fps_max')).toBe(false);
        expect(read()).toBe(before);
        const tamper = (extra: object) => 'GRIM-PERF-1:' + Buffer.from(JSON.stringify({ ...payload, ...extra })).toString('base64url');
        for (const bad of [tamper({ path: gi }), tamper({ pins: { fps_max: { value: '0', enabled: true } } }),
            tamper({ allowedKeys: ['ConVars/cloth_update'] }), code + '=', 'GRIM-PERF-2:AAAA', 'A'.repeat(30000)]) {
            await expect(previewPerformanceSetupImport(h.root, bad, fixture.client.cached(), hardware))
                .rejects.toThrow('PERFORMANCE_INVALID_CODE');
        }
    });
});
