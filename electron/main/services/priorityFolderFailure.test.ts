import { beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'fs';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';

const harness = vi.hoisted(() => ({ userData: '', failNextMigrate: false, failBatch: false, failBatchOnce: false, gameRunning: false }));
vi.mock('electron', () => ({ app: { getPath: () => harness.userData } }));
vi.mock('./launch', () => ({
    isDeadlockRunning: async () => harness.gameRunning,
    readStash: async () => null,
}));
vi.mock('./metadata', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./metadata')>();
    return {
        ...actual,
        migrateModMetadata: (...args: Parameters<typeof actual.migrateModMetadata>) => {
            if (harness.failNextMigrate) {
                harness.failNextMigrate = false;
                throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
            }
            return actual.migrateModMetadata(...args);
        },
        applyModMetadataBatch: (...args: Parameters<typeof actual.applyModMetadataBatch>) => {
            if (harness.failBatchOnce) {
                harness.failBatchOnce = false;
                throw Object.assign(new Error('ENOSPC: transient metadata failure'), { code: 'ENOSPC' });
            }
            if (harness.failBatch) {
                throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
            }
            return actual.applyModMetadataBatch(...args);
        },
    };
});

import {
    PRIORITY_LIMIT_MESSAGE,
    deleteMods,
    enableMod,
    hasPendingMetadataRecovery,
    healModFolders,
    reorderMods,
    reorderPriorityMods,
    resetPendingMetadataRecoveryCacheForTests,
    scanMods,
    scanModsAfterMutations,
    setModPriorityFolder,
    setModsEnabledBatch,
    setModsPriorityFolder,
    swapEnabledMods,
    swapModPriority,
} from './mods';
import { getMetadataPath, getModMetadata, saveMetadata, setModMetadata } from './metadata';
import { clearLoadedGameMods } from './gameSessionMods';

function writeVpk(path: string): void {
    const header = Buffer.alloc(64);
    header.writeUInt32LE(0x55aa1234, 0);
    header.writeUInt32LE(2, 4);
    writeFileSync(path, header);
}

function createGame(): { root: string; addons: string; grimoire: string } {
    const root = mkdtempSync(join(tmpdir(), 'priority-failure-'));
    const addons = join(root, 'game', 'citadel', 'addons');
    const grimoire = join(root, 'game', 'citadel', 'grimoire');
    mkdirSync(join(addons, '.disabled'), { recursive: true });
    mkdirSync(grimoire, { recursive: true });
    return { root, addons, grimoire };
}

describe('setModPriorityFolder failure atomicity', () => {
    beforeEach(() => {
        harness.userData = mkdtempSync(join(tmpdir(), 'priority-failure-userdata-'));
        harness.failNextMigrate = false;
        harness.failBatch = false;
        harness.failBatchOnce = false;
        harness.gameRunning = false;
        clearLoadedGameMods();
        resetPendingMetadataRecoveryCacheForTests();
        saveMetadata({});
        vi.restoreAllMocks();
    });

    it('does not set the flag when the Global root is full', async () => {
        const { root, addons, grimoire } = createGame();
        const source = join(addons, 'pak01_dir.vpk');
        writeVpk(source);
        for (let slot = 5; slot <= 99; slot++) {
            writeVpk(join(grimoire, `pak${String(slot).padStart(2, '0')}_dir.vpk`));
        }
        const target = (await scanMods(root)).find((mod) => mod.path === source)!;

        await expect(setModPriorityFolder(root, target.id, true)).rejects.toThrow(
            PRIORITY_LIMIT_MESSAGE
        );

        expect(existsSync(source)).toBe(true);
        expect(getModMetadata(target.metaKey)?.priorityMod).toBeUndefined();
    });

    it('leaves an addons mod unflagged when the move into Global fails', async () => {
        const { root, addons } = createGame();
        const source = join(addons, 'pak01_dir.vpk');
        writeVpk(source);
        const target = (await scanMods(root)).find((mod) => mod.path === source)!;
        vi.spyOn(fs, 'rename').mockRejectedValueOnce(
            Object.assign(new Error('rename failed'), { code: 'EIO' })
        );

        await expect(setModPriorityFolder(root, target.id, true)).rejects.toThrow('rename failed');

        expect(existsSync(source)).toBe(true);
        expect(getModMetadata(target.metaKey)?.priorityMod).toBeUndefined();
    });

    it('leaves the file and metadata in place when the safety gate rejects it', async () => {
        const { assertVpkSafety } = await import('./modSafety');
        const { root, addons } = createGame();
        const source = join(addons, 'pak01_dir.vpk');
        writeVpk(source);
        const target = (await scanMods(root)).find(mod => mod.path === source)!;
        vi.mocked(assertVpkSafety).mockRejectedValueOnce(new Error('MOD_SAFETY_BLOCKED'));
        await expect(setModPriorityFolder(root, target.id, true)).rejects.toThrow('MOD_SAFETY_BLOCKED');
        expect(existsSync(source)).toBe(true);
        expect(getModMetadata(target.metaKey)?.priorityMod).toBeUndefined();
    });

    it('restores the flag when the move out of Global fails', async () => {
        const { root, grimoire } = createGame();
        const source = join(grimoire, 'pak05_dir.vpk');
        writeVpk(source);
        await healModFolders(root);
        const target = (await scanMods(root)).find((mod) => mod.path === source)!;
        expect(getModMetadata(target.metaKey)?.priorityMod).toBe(true);
        vi.spyOn(fs, 'rename').mockRejectedValueOnce(
            Object.assign(new Error('rename failed'), { code: 'EIO' })
        );

        await expect(setModPriorityFolder(root, target.id, false)).rejects.toThrow('rename failed');

        expect(existsSync(source)).toBe(true);
        expect(getModMetadata(target.metaKey)?.priorityMod).toBe(true);
    });

    it('rolls back VPKs and chunks when reorderPriorityMods metadata migration fails', async () => {
        const { root, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(grimoire, 'pak05_dir.vpk'));
        writeFileSync(join(grimoire, 'pak05_000.vpk'), 'chunk-a');
        writeVpk(join(grimoire, 'pak06_dir.vpk'));
        writeFileSync(join(grimoire, 'pak06_000.vpk'), 'chunk-b');
        setModMetadata('grimoire/pak05_dir.vpk', { modName: 'Mod A', priorityMod: true });
        setModMetadata('grimoire/pak06_dir.vpk', { modName: 'Mod B', priorityMod: true });
        const mods = await scanMods(root);
        const modA = mods.find((m) => m.metaKey === 'grimoire/pak05_dir.vpk')!;
        const modB = mods.find((m) => m.metaKey === 'grimoire/pak06_dir.vpk')!;

        harness.failNextMigrate = true;
        await expect(reorderPriorityMods(root, [modB.id, modA.id])).rejects.toThrow('ENOSPC');

        expect(readFileSync(join(grimoire, 'pak05_000.vpk'), 'utf8')).toBe('chunk-a');
        expect(readFileSync(join(grimoire, 'pak06_000.vpk'), 'utf8')).toBe('chunk-b');
        expect(getModMetadata('grimoire/pak05_dir.vpk')?.modName).toBe('Mod A');
        expect(getModMetadata('grimoire/pak06_dir.vpk')?.modName).toBe('Mod B');
    });

    it('rejects a batch promotion atomically when Global capacity is insufficient', async () => {
        const { root, addons, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        const first = join(addons, 'pak01_dir.vpk');
        const second = join(addons, 'pak02_dir.vpk');
        writeVpk(first);
        writeVpk(second);
        // Leave only 1 free Global slot (pak99) while requesting 2 promotions.
        for (let slot = 5; slot <= 98; slot++) {
            writeVpk(join(grimoire, `pak${String(slot).padStart(2, '0')}_dir.vpk`));
        }
        const mods = await scanMods(root);
        const a = mods.find((m) => m.path === first)!;
        const b = mods.find((m) => m.path === second)!;

        await expect(setModsPriorityFolder(root, [a.id, b.id], true)).rejects.toThrow(PRIORITY_LIMIT_MESSAGE);

        expect(existsSync(first)).toBe(true);
        expect(existsSync(second)).toBe(true);
        expect(existsSync(join(grimoire, 'pak99_dir.vpk'))).toBe(false);
        expect(getModMetadata(a.metaKey)?.priorityMod).toBeUndefined();
        expect(getModMetadata(b.metaKey)?.priorityMod).toBeUndefined();
    });

    it('rolls back an earlier batch move if a later sibling fails to rename', async () => {
        const { root, addons, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        const first = join(addons, 'pak01_dir.vpk');
        const second = join(addons, 'pak02_dir.vpk');
        writeVpk(first);
        writeVpk(second);
        setModMetadata('pak01_dir.vpk', { modName: 'First' });
        setModMetadata('pak02_dir.vpk', { modName: 'Second' });
        const mods = await scanMods(root);
        const a = mods.find((m) => m.path === first)!;
        const b = mods.find((m) => m.path === second)!;

        const origRename = fs.rename.bind(fs);
        let calls = 0;
        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            calls += 1;
            if (calls === 2) throw Object.assign(new Error('second rename failed'), { code: 'EIO' });
            return origRename(from, to);
        });

        await expect(setModsPriorityFolder(root, [a.id, b.id], true)).rejects.toThrow('second rename failed');

        expect(existsSync(first)).toBe(true);
        expect(existsSync(second)).toBe(true);
        expect(existsSync(join(grimoire, 'pak05_dir.vpk'))).toBe(false);
        expect(getModMetadata('pak01_dir.vpk')?.modName).toBe('First');
        expect(getModMetadata('pak01_dir.vpk')?.priorityMod).toBeUndefined();
        expect(getModMetadata('pak02_dir.vpk')?.priorityMod).toBeUndefined();
    });

    it('leaves metadata untouched and rolls back files when batch metadata save fails persistently', async () => {
        const { root, addons, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        const first = join(addons, 'pak01_dir.vpk');
        const second = join(addons, 'pak02_dir.vpk');
        writeVpk(first);
        writeFileSync(join(addons, 'pak01_000.vpk'), 'chunk-first');
        writeVpk(second);
        setModMetadata('pak01_dir.vpk', { modName: 'First', gameBananaId: 111 });
        setModMetadata('pak02_dir.vpk', { modName: 'Second', gameBananaId: 222 });
        const mods = await scanMods(root);
        const a = mods.find((m) => m.path === first)!;
        const b = mods.find((m) => m.path === second)!;

        harness.failBatch = true;
        await expect(setModsPriorityFolder(root, [a.id, b.id], true)).rejects.toThrow('ENOSPC');

        expect(existsSync(first)).toBe(true);
        expect(readFileSync(join(addons, 'pak01_000.vpk'), 'utf8')).toBe('chunk-first');
        expect(existsSync(second)).toBe(true);
        expect(readdirSync(grimoire)).toEqual([]);
        expect(getModMetadata('pak01_dir.vpk')?.modName).toBe('First');
        expect(getModMetadata('pak02_dir.vpk')?.modName).toBe('Second');
        expect(getModMetadata('grimoire/pak05_dir.vpk')).toBeUndefined();
        expect(getModMetadata('grimoire/pak06_dir.vpk')).toBeUndefined();
    });

    it('never overwrites an occupied destination and keeps identities aligned after heal when partial reorder rollback fails', async () => {
        const { root, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(grimoire, 'pak05_dir.vpk'));
        writeFileSync(join(grimoire, 'pak05_000.vpk'), 'payload-A');
        writeVpk(join(grimoire, 'pak06_dir.vpk'));
        writeFileSync(join(grimoire, 'pak06_000.vpk'), 'payload-B');
        setModMetadata('grimoire/pak05_dir.vpk', { modName: 'Mod A', gameBananaId: 111, priorityMod: true });
        setModMetadata('grimoire/pak06_dir.vpk', { modName: 'Mod B', gameBananaId: 222, priorityMod: true });
        const mods = await scanMods(root);
        const modA = mods.find((m) => m.metaKey === 'grimoire/pak05_dir.vpk')!;
        const modB = mods.find((m) => m.metaKey === 'grimoire/pak06_dir.vpk')!;

        const origRename = fs.rename.bind(fs);
        let phase2Failed = false;
        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            const fromStr = String(from);
            const toStr = String(to);
            // targets = [modB -> pak05, modA -> pak06].
            // Phase 1 stages both. Phase 2 places modB at pak05, fails modA's
            // placement at pak06, then fails all rollbacks of modB out of pak05.
            const fromBase = basename(fromStr);
            const toBase = basename(toStr);
            if (fromBase.startsWith('tmp') && toBase === 'pak06_dir.vpk') {
                phase2Failed = true;
                throw Object.assign(new Error('second placement failed'), { code: 'EIO' });
            }
            if (phase2Failed && fromBase === 'pak05_dir.vpk') {
                throw Object.assign(new Error('first rollback failed'), { code: 'EIO' });
            }
            return origRename(from, to);
        });

        await expect(reorderPriorityMods(root, [modB.id, modA.id])).rejects.toThrow(/partial rollback preserved file/);
        vi.restoreAllMocks();
        await healModFolders(root);

        // modB remains intact at pak05 with Mod B metadata; modA remains preserved
        // in its temp file with Mod A metadata even after folder heal.
        expect(readFileSync(join(grimoire, 'pak05_000.vpk'), 'utf8')).toBe('payload-B');
        expect(getModMetadata('grimoire/pak05_dir.vpk')).toMatchObject({ modName: 'Mod B', gameBananaId: 222, priorityMod: true });
        const entries = readdirSync(grimoire);
        const tempDir = entries.find((name) => name.startsWith('tmp') && name.endsWith('_dir.vpk'));
        const tempChunk = entries.find((name) => name.startsWith('tmp') && name.endsWith('_000.vpk'));
        expect(tempDir).toBeDefined();
        expect(tempChunk).toBeDefined();
        expect(readFileSync(join(grimoire, tempChunk!), 'utf8')).toBe('payload-A');
        expect(getModMetadata(`grimoire/${tempDir!}`)).toMatchObject({ modName: 'Mod A', gameBananaId: 111, priorityMod: true });
    });

    it('treats mixed-case PAK##_DIR.VPK and chunk files as occupying their slot', async () => {
        const { root, addons, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(grimoire, 'PAK05_DIR.VPK'));
        writeFileSync(join(grimoire, 'PAK05_000.VPK'), 'uppercase-five');
        writeVpk(join(addons, 'pak01_dir.vpk'));
        writeFileSync(join(addons, 'pak01_000.vpk'), 'incoming-one');

        const mods = await scanMods(root);
        const incoming = mods.find((m) => m.metaKey === 'pak01_dir.vpk')!;
        await setModsPriorityFolder(root, [incoming.id], true);

        expect(readFileSync(join(grimoire, 'PAK05_000.VPK'), 'utf8')).toBe('uppercase-five');
        expect(readFileSync(join(grimoire, 'pak06_000.vpk'), 'utf8')).toBe('incoming-one');
        const grimoireEntries = readdirSync(grimoire);
        expect(grimoireEntries).toContain('PAK05_DIR.VPK');
        expect(grimoireEntries).toContain('pak06_dir.vpk');
        expect(grimoireEntries).not.toContain('pak05_dir.vpk');
    });

    it('rejects duplicate mixed-case sibling chunks before staging so neither payload is overwritten', async () => {
        const { root, addons, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(addons, 'pak01_dir.vpk'));
        writeFileSync(join(addons, 'pak01_000.vpk'), 'lower-chunk');
        writeFileSync(join(addons, 'PAK01_000.VPK'), 'upper-chunk');
        // On case-insensitive filesystems both writes hit one file; skip duplicate check there.
        if (readdirSync(addons).filter((name) => name.toLowerCase() === 'pak01_000.vpk').length < 2) return;

        const mods = await scanMods(root);
        const target = mods.find((m) => m.metaKey === 'pak01_dir.vpk')!;
        await expect(setModsPriorityFolder(root, [target.id], true)).rejects.toThrow(/Duplicate staging path/);

        expect(readFileSync(join(addons, 'pak01_000.vpk'), 'utf8')).toBe('lower-chunk');
        expect(readFileSync(join(addons, 'PAK01_000.VPK'), 'utf8')).toBe('upper-chunk');
        expect(readdirSync(grimoire)).toEqual([]);
    });

    it('reports failed cross-folder rollback and keeps stranded mod metadata attached', async () => {
        const { root, addons, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        const first = join(addons, 'pak01_dir.vpk');
        const second = join(addons, 'pak02_dir.vpk');
        writeVpk(first);
        writeVpk(second);
        setModMetadata('pak01_dir.vpk', { modName: 'Mod A', gameBananaId: 101 });
        setModMetadata('pak02_dir.vpk', { modName: 'Mod B', gameBananaId: 202 });
        const mods = await scanMods(root);
        const modA = mods.find((m) => m.path === first)!;
        const modB = mods.find((m) => m.path === second)!;

        const origRename = fs.rename.bind(fs);
        let bPlacementFailed = false;
        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            const fromBase = basename(String(from));
            const toBase = basename(String(to));
            // Place A at grimoire/pak05, fail B placement at grimoire/pak06,
            // then fail BOTH temp rollback AND direct rollback of A from grimoire/pak05.
            if (fromBase.startsWith('tmp') && toBase === 'pak06_dir.vpk') {
                bPlacementFailed = true;
                throw Object.assign(new Error('B placement failed'), { code: 'EIO' });
            }
            if (bPlacementFailed && fromBase === 'pak05_dir.vpk') {
                throw Object.assign(new Error('A rollback failed'), { code: 'EIO' });
            }
            return origRename(from, to);
        });

        await expect(setModsPriorityFolder(root, [modA.id, modB.id], true)).rejects.toThrow(/partial rollback preserved file/);

        // B returned to addons; A stayed stranded at grimoire/pak05 and its metadata
        // followed it so a subsequent folder heal cannot prune Mod A's metadata.
        expect(existsSync(second)).toBe(true);
        expect(existsSync(join(grimoire, 'pak05_dir.vpk'))).toBe(true);
        expect(getModMetadata('grimoire/pak05_dir.vpk')).toMatchObject({ modName: 'Mod A', gameBananaId: 101, priorityMod: true });
        expect(getModMetadata('pak02_dir.vpk')).toMatchObject({ modName: 'Mod B', gameBananaId: 202 });
        expect(getModMetadata('pak01_dir.vpk')).toBeUndefined();
    });

    it('rejects duplicate mixed-case chunks in single-mod promotion and enabling a disabled Global mod', async () => {
        const { root, addons, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(addons, 'pak01_dir.vpk'));
        writeFileSync(join(addons, 'pak01_000.vpk'), 'single-lower');
        writeFileSync(join(addons, 'PAK01_000.VPK'), 'single-upper');
        if (readdirSync(addons).filter((name) => name.toLowerCase() === 'pak01_000.vpk').length < 2) return;

        const disabledDir = join(addons, '.disabled');
        writeVpk(join(disabledDir, 'skin_dir.vpk'));
        writeFileSync(join(disabledDir, 'skin_000.vpk'), 'disabled-lower');
        writeFileSync(join(disabledDir, 'SKIN_000.VPK'), 'disabled-upper');

        const mods = await scanMods(root);
        const single = mods.find((m) => m.metaKey === 'pak01_dir.vpk')!;
        const disabled = mods.find((m) => m.metaKey === 'skin_dir.vpk')!;

        await expect(setModPriorityFolder(root, single.id, true)).rejects.toThrow(/Duplicate destination path/);
        expect(readFileSync(join(addons, 'pak01_000.vpk'), 'utf8')).toBe('single-lower');
        expect(readFileSync(join(addons, 'PAK01_000.VPK'), 'utf8')).toBe('single-upper');

        await setModPriorityFolder(root, disabled.id, true);
        await expect(enableMod(root, disabled.id)).rejects.toThrow(/Duplicate destination path/);
        expect(readFileSync(join(disabledDir, 'skin_000.vpk'), 'utf8')).toBe('disabled-lower');
        expect(readFileSync(join(disabledDir, 'SKIN_000.VPK'), 'utf8')).toBe('disabled-upper');
        expect(readdirSync(grimoire)).toEqual([]);
    });

    it('reconciles metadata for stranded staging temp files and failed post-metadata reverse renames', async () => {
        // Case A: stage A -> tmp, fail staging B, fail restoring A from tmp -> addons.
        const caseA = createGame();
        writeFileSync(join(caseA.root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(caseA.addons, 'pak01_dir.vpk'));
        writeVpk(join(caseA.addons, 'pak02_dir.vpk'));
        setModMetadata('pak01_dir.vpk', { modName: 'Staged A', gameBananaId: 301 });
        setModMetadata('pak02_dir.vpk', { modName: 'Staged B', gameBananaId: 302 });
        const modsA = await scanMods(caseA.root);
        const a1 = modsA.find((m) => m.metaKey === 'pak01_dir.vpk')!;
        const a2 = modsA.find((m) => m.metaKey === 'pak02_dir.vpk')!;

        const origRename = fs.rename.bind(fs);
        let stageBFailed = false;
        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            const fromBase = basename(String(from));
            const toBase = basename(String(to));
            if (fromBase === 'pak02_dir.vpk' && toBase.startsWith('tmp')) {
                stageBFailed = true;
                throw Object.assign(new Error('stage B failed'), { code: 'EIO' });
            }
            if (stageBFailed && fromBase.startsWith('tmp') && toBase === 'pak01_dir.vpk') {
                throw Object.assign(new Error('restore A from tmp failed'), { code: 'EIO' });
            }
            return origRename(from, to);
        });

        await expect(setModsPriorityFolder(caseA.root, [a1.id, a2.id], true)).rejects.toThrow(/partial rollback preserved file/);
        vi.restoreAllMocks();
        await healModFolders(caseA.root);

        const strandedTemp = readdirSync(caseA.grimoire).find((n) => n.startsWith('tmp') && n.endsWith('_dir.vpk'));
        expect(strandedTemp).toBeDefined();
        expect(getModMetadata(`grimoire/${strandedTemp!}`)).toMatchObject({ modName: 'Staged A', gameBananaId: 301, priorityMod: true });
        expect(getModMetadata('pak02_dir.vpk')).toMatchObject({ modName: 'Staged B', gameBananaId: 302 });

        // Case B: both promotions place, metadata save fails once, then reverse rename fails.
        const caseB = createGame();
        writeFileSync(join(caseB.root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(caseB.addons, 'pak01_dir.vpk'));
        writeVpk(join(caseB.addons, 'pak02_dir.vpk'));
        setModMetadata('pak01_dir.vpk', { modName: 'Meta A', gameBananaId: 401 });
        setModMetadata('pak02_dir.vpk', { modName: 'Meta B', gameBananaId: 402 });
        const modsB = await scanMods(caseB.root);
        const b1 = modsB.find((m) => m.metaKey === 'pak01_dir.vpk')!;
        const b2 = modsB.find((m) => m.metaKey === 'pak02_dir.vpk')!;

        harness.failBatchOnce = true;
        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            if (basename(String(from)) === 'pak05_dir.vpk') {
                throw Object.assign(new Error('reverse rename failed'), { code: 'EIO' });
            }
            return origRename(from, to);
        });

        await expect(setModsPriorityFolder(caseB.root, [b1.id, b2.id], true)).rejects.toThrow(/filesystem rollback failed/);
        vi.restoreAllMocks();
        await healModFolders(caseB.root);

        expect(getModMetadata('grimoire/pak05_dir.vpk')).toMatchObject({ modName: 'Meta A', gameBananaId: 401, priorityMod: true });
        expect(getModMetadata('grimoire/pak06_dir.vpk')).toMatchObject({ modName: 'Meta B', gameBananaId: 402, priorityMod: true });
    });

    it('never restores a directory VPK onto a slot with a stranded chunk from a failed rollback', async () => {
        const { root, addons, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(grimoire, 'pak05_dir.vpk'));
        writeVpk(join(grimoire, 'pak06_dir.vpk'));
        writeFileSync(join(grimoire, 'pak06_000.vpk'), 'payload-B-chunk');
        setModMetadata('grimoire/pak05_dir.vpk', { modName: 'Mod A', gameBananaId: 501, priorityMod: true });
        setModMetadata('grimoire/pak06_dir.vpk', { modName: 'Mod B', gameBananaId: 502, priorityMod: true });
        const mods = await scanMods(root);
        const modA = mods.find((m) => m.metaKey === 'grimoire/pak05_dir.vpk')!;
        const modB = mods.find((m) => m.metaKey === 'grimoire/pak06_dir.vpk')!;

        const origRename = fs.rename.bind(fs);
        let dirFailed = false;
        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            const fromBase = basename(String(from));
            const toBase = basename(String(to));
            // Reorder [B -> pak05, A -> pak06]. Phase 1 stages both.
            // Phase 2 moves B's chunk to pak05_000.vpk, fails B's dir placement at pak05_dir.vpk,
            // then fails rolling back B's chunk out of pak05_000.vpk.
            if (fromBase.startsWith('tmp') && toBase === 'pak05_dir.vpk') {
                dirFailed = true;
                throw Object.assign(new Error('B dir placement failed'), { code: 'EIO' });
            }
            if (dirFailed && fromBase === 'pak05_000.vpk') {
                throw Object.assign(new Error('B chunk rollback failed'), { code: 'EIO' });
            }
            return origRename(from, to);
        });

        await expect(reorderPriorityMods(root, [modB.id, modA.id])).rejects.toThrow(/partial rollback preserved file/);
        vi.restoreAllMocks();
        await healModFolders(root);

        // Mod A must NOT be restored onto pak05_dir.vpk beside B's stranded pak05_000.vpk.
        expect(existsSync(join(grimoire, 'pak05_dir.vpk'))).toBe(false);
        expect(readFileSync(join(grimoire, 'pak05_000.vpk'), 'utf8')).toBe('payload-B-chunk');

        // Deleting A must leave B's stranded chunk untouched.
        const afterScan = await scanMods(root);
        const modAAfter = afterScan.find((m) => getModMetadata(m.metaKey)?.modName === 'Mod A')!;
        expect(modAAfter).toBeDefined();
        const deleteResult = await deleteMods(root, [{
            id: modAAfter.id,
            size: modAAfter.size,
            installedAt: modAAfter.installedAt,
        }]);
        expect(deleteResult.skipped).toEqual([]);
        expect(existsSync(modAAfter.path)).toBe(false);
        expect(readFileSync(join(grimoire, 'pak05_000.vpk'), 'utf8')).toBe('payload-B-chunk');

        // Promoting another mod must skip slot 05 (reserved by B's stranded chunk).
        writeVpk(join(addons, 'pak01_dir.vpk'));
        const incoming = (await scanMods(root)).find((m) => m.metaKey === 'pak01_dir.vpk')!;
        const promoted = await setModPriorityFolder(root, incoming.id, true);
        expect(promoted.fileName).toBe('pak06_dir.vpk');
        expect(readFileSync(join(grimoire, 'pak05_000.vpk'), 'utf8')).toBe('payload-B-chunk');
    });

    it('reconciles metadata and surfaces rollback error when single-mod reverse rename fails', async () => {
        const { root, addons, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(addons, 'pak01_dir.vpk'));
        setModMetadata('pak01_dir.vpk', { modName: 'Single Global', gameBananaId: 601 });
        const target = (await scanMods(root)).find((m) => m.metaKey === 'pak01_dir.vpk')!;

        const origRename = fs.rename.bind(fs);
        harness.failBatchOnce = true;
        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            if (basename(String(from)) === 'pak05_dir.vpk') {
                throw Object.assign(new Error('single reverse rename failed'), { code: 'EIO' });
            }
            return origRename(from, to);
        });

        await expect(setModPriorityFolder(root, target.id, true)).rejects.toThrow(/filesystem rollback failed/);
        vi.restoreAllMocks();
        await healModFolders(root);

        expect(existsSync(join(grimoire, 'pak05_dir.vpk'))).toBe(true);
        expect(getModMetadata('grimoire/pak05_dir.vpk')).toMatchObject({
            modName: 'Single Global',
            gameBananaId: 601,
            priorityMod: true,
        });
        expect(getModMetadata('pak01_dir.vpk')).toBeUndefined();
    });

    it('defers and retries metadata recovery when metadata stays unwritable through reconciliation', async () => {
        // Case 1: Global reorder swap where metadata stays unwritable through reconciliation.
        const swapGame = createGame();
        writeFileSync(join(swapGame.root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(swapGame.grimoire, 'pak05_dir.vpk'));
        writeFileSync(join(swapGame.grimoire, 'pak05_000.vpk'), 'bytes-A');
        writeVpk(join(swapGame.grimoire, 'pak06_dir.vpk'));
        writeFileSync(join(swapGame.grimoire, 'pak06_000.vpk'), 'bytes-B');
        setModMetadata('grimoire/pak05_dir.vpk', { modName: 'Mod A', gameBananaId: 701, priorityMod: true });
        setModMetadata('grimoire/pak06_dir.vpk', { modName: 'Mod B', gameBananaId: 702, priorityMod: true });
        const swapMods = await scanMods(swapGame.root);
        const modA = swapMods.find((m) => m.metaKey === 'grimoire/pak05_dir.vpk')!;
        const modB = swapMods.find((m) => m.metaKey === 'grimoire/pak06_dir.vpk')!;

        const origRename = fs.rename.bind(fs);
        harness.failNextMigrate = true;
        harness.failBatch = true;
        let forwardDone = false;
        let renameCount = 0;
        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            renameCount += 1;
            // Forward swap of 2 sets with 1 chunk each = 8 renames (4 stage + 4 place).
            if (renameCount > 8) {
                forwardDone = true;
                throw Object.assign(new Error('reverse rename failed'), { code: 'EIO' });
            }
            return origRename(from, to);
        });

        await expect(reorderPriorityMods(swapGame.root, [modB.id, modA.id])).rejects.toThrow(/filesystem rollback failed/);
        expect(forwardDone).toBe(true);
        vi.restoreAllMocks();

        // While metadata is still unwritable, heal must not prune and mutations must refuse to proceed.
        await healModFolders(swapGame.root);
        await expect(reorderPriorityMods(swapGame.root, [modA.id, modB.id])).rejects.toThrow(/Pending mod metadata recovery/);

        // Once writability returns, heal flushes deferred reconciliation and aligns identities with on-disk bytes.
        harness.failBatch = false;
        await healModFolders(swapGame.root);
        expect(readFileSync(join(swapGame.grimoire, 'pak05_000.vpk'), 'utf8')).toBe('bytes-B');
        expect(readFileSync(join(swapGame.grimoire, 'pak06_000.vpk'), 'utf8')).toBe('bytes-A');
        expect(getModMetadata('grimoire/pak05_dir.vpk')).toMatchObject({ modName: 'Mod B', gameBananaId: 702, priorityMod: true });
        expect(getModMetadata('grimoire/pak06_dir.vpk')).toMatchObject({ modName: 'Mod A', gameBananaId: 701, priorityMod: true });

        // Case 2: Cross-folder promotion where metadata stays unwritable through reconciliation.
        const promoGame = createGame();
        writeFileSync(join(promoGame.root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(promoGame.addons, 'pak01_dir.vpk'));
        writeVpk(join(promoGame.addons, 'pak02_dir.vpk'));
        setModMetadata('pak01_dir.vpk', { modName: 'Promo A', gameBananaId: 801 });
        setModMetadata('pak02_dir.vpk', { modName: 'Promo B', gameBananaId: 802 });
        const promoMods = await scanMods(promoGame.root);
        const p1 = promoMods.find((m) => m.metaKey === 'pak01_dir.vpk')!;
        const p2 = promoMods.find((m) => m.metaKey === 'pak02_dir.vpk')!;

        harness.failBatch = true;
        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            if (basename(String(from)) === 'pak05_dir.vpk') {
                throw Object.assign(new Error('promo reverse rename failed'), { code: 'EIO' });
            }
            return origRename(from, to);
        });

        await expect(setModsPriorityFolder(promoGame.root, [p1.id, p2.id], true)).rejects.toThrow(/filesystem rollback failed/);
        vi.restoreAllMocks();

        // Healing while unwritable must preserve original rows instead of pruning them.
        await healModFolders(promoGame.root);
        expect(getModMetadata('pak01_dir.vpk')).toMatchObject({ modName: 'Promo A', gameBananaId: 801 });
        expect(getModMetadata('pak02_dir.vpk')).toMatchObject({ modName: 'Promo B', gameBananaId: 802 });

        // Restoring writability and healing applies deferred recovery so both mods keep their identities.
        harness.failBatch = false;
        await healModFolders(promoGame.root);
        expect(getModMetadata('grimoire/pak05_dir.vpk')).toMatchObject({ modName: 'Promo A', gameBananaId: 801, priorityMod: true });
        expect(getModMetadata('grimoire/pak06_dir.vpk')).toMatchObject({ modName: 'Promo B', gameBananaId: 802, priorityMod: true });
        expect(getModMetadata('pak01_dir.vpk')).toBeUndefined();
        expect(getModMetadata('pak02_dir.vpk')).toBeUndefined();
    });

    it('resolves pending recovery on reads and refuses stale-target deletion after recovery', async () => {
        const { root, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(grimoire, 'pak05_dir.vpk'));
        writeFileSync(join(grimoire, 'pak05_000.vpk'), 'bytes-A');
        writeVpk(join(grimoire, 'pak06_dir.vpk'));
        writeFileSync(join(grimoire, 'pak06_000.vpk'), 'bytes-B-longer-payload');
        setModMetadata('grimoire/pak05_dir.vpk', { modName: 'Mod A', gameBananaId: 901, priorityMod: true });
        setModMetadata('grimoire/pak06_dir.vpk', { modName: 'Mod B', gameBananaId: 902, priorityMod: true });
        const initial = await scanMods(root);
        const modA = initial.find((m) => m.metaKey === 'grimoire/pak05_dir.vpk')!;
        const modB = initial.find((m) => m.metaKey === 'grimoire/pak06_dir.vpk')!;

        const origRename = fs.rename.bind(fs);
        harness.failNextMigrate = true;
        harness.failBatch = true;
        let renameCount = 0;
        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            renameCount += 1;
            if (renameCount > 8) {
                throw Object.assign(new Error('reverse rename failed'), { code: 'EIO' });
            }
            return origRename(from, to);
        });

        await expect(reorderPriorityMods(root, [modB.id, modA.id])).rejects.toThrow(/filesystem rollback failed/);
        vi.restoreAllMocks();

        // While metadata stays unwritable, scanModsAfterMutations must refuse to expose mismatched identities.
        await expect(scanModsAfterMutations(root)).rejects.toThrow(/Pending mod metadata recovery/);

        // Capture physical file stats of pak05 (which holds B on disk while stale metadata still says A).
        const rawSlot5 = (await scanMods(root)).find((m) => m.metaKey === 'grimoire/pak05_dir.vpk')!;

        // Restore writability, then attempt to delete pak05 with stale pre-recovery targets.
        // The mutation lock must flush recovery AND reject the stale target instead of deleting B.
        harness.failBatch = false;
        await expect(
            deleteMods(root, [{ id: rawSlot5.id, size: rawSlot5.size, installedAt: rawSlot5.installedAt }])
        ).rejects.toThrow(/identities were just recovered/i);

        // Both mods remain intact on disk with reconciled identities.
        expect(existsSync(join(grimoire, 'pak05_dir.vpk'))).toBe(true);
        expect(existsSync(join(grimoire, 'pak06_dir.vpk'))).toBe(true);
        expect(readFileSync(join(grimoire, 'pak05_000.vpk'), 'utf8')).toBe('bytes-B-longer-payload');
        expect(getModMetadata('grimoire/pak05_dir.vpk')).toMatchObject({ modName: 'Mod B', gameBananaId: 902, priorityMod: true });
        expect(getModMetadata('grimoire/pak06_dir.vpk')).toMatchObject({ modName: 'Mod A', gameBananaId: 901, priorityMod: true });

        // Subsequent scanModsAfterMutations succeeds cleanly with aligned identities.
        const refreshed = await scanModsAfterMutations(root);
        expect(refreshed).toHaveLength(2);
    });

    it('rejects ambiguous case-variant directory VPKs so promoting one cannot steal another mod chunks', async () => {
        const { root, addons, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(addons, 'pak05_dir.vpk'));
        writeFileSync(join(addons, 'pak05_000.vpk'), 'lowercase-owner-chunk');
        writeVpk(join(addons, 'PAK05_dir.vpk'));
        if (readdirSync(addons).filter((n) => n.toLowerCase() === 'pak05_dir.vpk').length < 2) return;

        const mods = await scanMods(root);
        const upperOnly = mods.find((m) => m.fileName === 'PAK05_dir.vpk')!;
        expect(upperOnly).toBeDefined();

        await expect(setModPriorityFolder(root, upperOnly.id, true)).rejects.toThrow(/Ambiguous case-variant VPK/);
        await expect(setModsPriorityFolder(root, [upperOnly.id], true)).rejects.toThrow(/Ambiguous case-variant VPK/);

        expect(readFileSync(join(addons, 'pak05_000.vpk'), 'utf8')).toBe('lowercase-owner-chunk');
        expect(readdirSync(grimoire)).toEqual([]);
    });

    it('makes recovery journal replay idempotent across restarts even if journal unlink failed', async () => {
        const { root, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(grimoire, 'pak05_dir.vpk'));
        writeFileSync(join(grimoire, 'pak05_000.vpk'), 'bytes-A');
        writeVpk(join(grimoire, 'pak06_dir.vpk'));
        writeFileSync(join(grimoire, 'pak06_000.vpk'), 'bytes-B');
        setModMetadata('grimoire/pak05_dir.vpk', { modName: 'Mod A', gameBananaId: 1001, priorityMod: true });
        setModMetadata('grimoire/pak06_dir.vpk', { modName: 'Mod B', gameBananaId: 1002, priorityMod: true });
        const mods = await scanMods(root);
        const modA = mods.find((m) => m.metaKey === 'grimoire/pak05_dir.vpk')!;
        const modB = mods.find((m) => m.metaKey === 'grimoire/pak06_dir.vpk')!;

        const origRename = fs.rename.bind(fs);
        harness.failNextMigrate = true;
        harness.failBatch = true;
        let renameCount = 0;
        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            renameCount += 1;
            if (renameCount > 8) {
                throw Object.assign(new Error('reverse rename failed'), { code: 'EIO' });
            }
            return origRename(from, to);
        });

        await expect(reorderPriorityMods(root, [modB.id, modA.id])).rejects.toThrow(/filesystem rollback failed/);
        vi.restoreAllMocks();

        const journalPath = `${getMetadataPath()}.recovery.json`;
        expect(existsSync(journalPath)).toBe(true);
        const savedJournal = readFileSync(journalPath, 'utf8');

        // Apply recovery once.
        harness.failBatch = false;
        await healModFolders(root);
        expect(getModMetadata('grimoire/pak05_dir.vpk')).toMatchObject({ modName: 'Mod B', gameBananaId: 1002, priorityMod: true });
        expect(getModMetadata('grimoire/pak06_dir.vpk')).toMatchObject({ modName: 'Mod A', gameBananaId: 1001, priorityMod: true });

        // Simulate crash/failed unlink before journal cleanup + process restart.
        writeFileSync(journalPath, savedJournal, 'utf8');
        resetPendingMetadataRecoveryCacheForTests();

        await healModFolders(root);
        // Replaying the leftover journal must be a no-op, never swapping identities back.
        expect(getModMetadata('grimoire/pak05_dir.vpk')).toMatchObject({ modName: 'Mod B', gameBananaId: 1002, priorityMod: true });
        expect(getModMetadata('grimoire/pak06_dir.vpk')).toMatchObject({ modName: 'Mod A', gameBananaId: 1001, priorityMod: true });
        expect(existsSync(journalPath)).toBe(false);
    });

    it('preserves demotion priorityMod clearing across a restart before deferred recovery runs', async () => {
        const { root, addons, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(grimoire, 'pak05_dir.vpk'));
        setModMetadata('grimoire/pak05_dir.vpk', { modName: 'Demoted Mod', gameBananaId: 1101, priorityMod: true });
        const target = (await scanMods(root)).find((m) => m.metaKey === 'grimoire/pak05_dir.vpk')!;

        const origRename = fs.rename.bind(fs);
        harness.failBatch = true;
        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            if (basename(String(from)) === 'pak01_dir.vpk') {
                throw Object.assign(new Error('demote reverse rename failed'), { code: 'EIO' });
            }
            return origRename(from, to);
        });

        await expect(setModsPriorityFolder(root, [target.id], false)).rejects.toThrow(/filesystem rollback failed/);
        vi.restoreAllMocks();

        // Simulate restart: clear in-memory cache so recovery must reload from the JSON journal on disk.
        resetPendingMetadataRecoveryCacheForTests();
        harness.failBatch = false;
        await healModFolders(root);

        expect(existsSync(join(addons, 'pak01_dir.vpk'))).toBe(true);
        const demotedMeta = getModMetadata('pak01_dir.vpk');
        expect(demotedMeta).toMatchObject({ modName: 'Demoted Mod', gameBananaId: 1101 });
        expect(demotedMeta?.priorityMod).toBeUndefined();
        expect(getModMetadata('grimoire/pak05_dir.vpk')).toBeUndefined();
    });

    it('reconciles stranded metadata on partial chunk rollback during ordinary reorderMods', async () => {
        const { root, addons } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(addons, 'pak01_dir.vpk'));
        writeVpk(join(addons, 'pak02_dir.vpk'));
        writeFileSync(join(addons, 'pak02_000.vpk'), 'ordinary-B-chunk');
        setModMetadata('pak01_dir.vpk', { modName: 'Ordinary A', gameBananaId: 1201 });
        setModMetadata('pak02_dir.vpk', { modName: 'Ordinary B', gameBananaId: 1202 });
        const mods = await scanMods(root);
        const modA = mods.find((m) => m.metaKey === 'pak01_dir.vpk')!;
        const modB = mods.find((m) => m.metaKey === 'pak02_dir.vpk')!;

        const origRename = fs.rename.bind(fs);
        let dirFailed = false;
        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            const fromBase = basename(String(from));
            const toBase = basename(String(to));
            if (fromBase.startsWith('tmp') && toBase === 'pak01_dir.vpk') {
                dirFailed = true;
                throw Object.assign(new Error('ordinary dir placement failed'), { code: 'EIO' });
            }
            if (dirFailed && fromBase === 'pak01_000.vpk') {
                throw Object.assign(new Error('ordinary chunk rollback failed'), { code: 'EIO' });
            }
            return origRename(from, to);
        });

        await expect(reorderMods(root, [modB.id, modA.id])).rejects.toThrow(/partial rollback preserved file/);
        vi.restoreAllMocks();
        await healModFolders(root);

        expect(existsSync(join(addons, 'pak01_dir.vpk'))).toBe(false);
        expect(readFileSync(join(addons, 'pak01_000.vpk'), 'utf8')).toBe('ordinary-B-chunk');
        const surviving = await scanMods(root);
        expect(surviving.some((m) => getModMetadata(m.metaKey)?.modName === 'Ordinary A')).toBe(true);
        expect(surviving.some((m) => getModMetadata(m.metaKey)?.modName === 'Ordinary B')).toBe(true);
    });

    it('re-checks running-game protection after safety review completes', async () => {
        const { assertVpkSafety } = await import('./modSafety');
        const { root, addons, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        const source = join(addons, 'pak01_dir.vpk');
        writeVpk(source);
        const target = (await scanMods(root)).find((m) => m.path === source)!;

        // Deadlock starts while the safety review prompt is open: batch promotion must refuse.
        vi.mocked(assertVpkSafety).mockImplementationOnce(async () => {
            harness.gameRunning = true;
        });
        await expect(setModsPriorityFolder(root, [target.id], true)).rejects.toThrow(/Game is running/i);
        expect(existsSync(source)).toBe(true);
        expect(readdirSync(grimoire)).toEqual([]);

        // Reset running state and repeat for single-mod promotion.
        harness.gameRunning = false;
        clearLoadedGameMods();
        vi.mocked(assertVpkSafety).mockImplementationOnce(async () => {
            harness.gameRunning = true;
        });
        await expect(setModPriorityFolder(root, target.id, true)).rejects.toThrow(/Game is running/i);
        expect(existsSync(source)).toBe(true);
        expect(readdirSync(grimoire)).toEqual([]);
    });

    it('rejects deleting a suffix-only case-variant directory VPK when chunk ownership is ambiguous', async () => {
        const { root, addons } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(addons, 'pak05_dir.vpk'));
        writeFileSync(join(addons, 'pak05_000.vpk'), 'owner-chunk');
        writeVpk(join(addons, 'pak05_DIR.vpk'));
        if (readdirSync(addons).filter((n) => n.toLowerCase() === 'pak05_dir.vpk').length < 2) return;

        const mods = await scanMods(root);
        const upperSuffix = mods.find((m) => m.fileName === 'pak05_DIR.vpk')!;
        expect(upperSuffix).toBeDefined();

        await expect(
            deleteMods(root, [{ id: upperSuffix.id, size: upperSuffix.size, installedAt: upperSuffix.installedAt }])
        ).rejects.toThrow(/Ambiguous case-variant VPK/);

        expect(existsSync(join(addons, 'pak05_dir.vpk'))).toBe(true);
        expect(existsSync(join(addons, 'pak05_DIR.vpk'))).toBe(true);
        expect(readFileSync(join(addons, 'pak05_000.vpk'), 'utf8')).toBe('owner-chunk');
    });

    it('does not overwrite a stranded replacement during swapEnabledMods rollback', async () => {
        const { root, addons } = createGame();
        const disabledDir = join(addons, '.disabled');
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(addons, 'pak01_dir.vpk'));
        writeFileSync(join(addons, 'pak01_000.vpk'), 'payload-A');
        writeVpk(join(disabledDir, 'mod_b_dir.vpk'));
        writeFileSync(join(disabledDir, 'mod_b_000.vpk'), 'payload-B');
        setModMetadata('pak01_dir.vpk', { modName: 'Mod A', gameBananaId: 1301 });
        setModMetadata('mod_b_dir.vpk', { modName: 'Mod B', gameBananaId: 1302 });
        const mods = await scanMods(root);
        const modA = mods.find((m) => m.metaKey === 'pak01_dir.vpk')!;
        const modB = mods.find((m) => m.metaKey === 'mod_b_dir.vpk')!;

        const origRename = fs.rename.bind(fs);
        let placedIntoPak01 = false;
        let failedPlacementReverse = false;
        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            const fromBase = basename(String(from));
            const toBase = basename(String(to));
            // 1) B enables into pak02, 2) A disables, 3) B moves pak02 -> pak01.
            if (fromBase === 'pak02_dir.vpk' && toBase === 'pak01_dir.vpk') {
                placedIntoPak01 = true;
                harness.failNextMigrate = true;
                return origRename(from, to);
            }
            // Fail B's reverse rename pak01 -> pak02 AND outer rollback pak01 -> pak02
            // so B stays stranded at pak01 while outer rollback tries to restore A to pak01.
            if (placedIntoPak01 && fromBase === 'pak01_dir.vpk' && toBase === 'pak02_dir.vpk') {
                failedPlacementReverse = true;
                throw Object.assign(new Error('reverse rename failed'), { code: 'EIO' });
            }
            return origRename(from, to);
        });

        await expect(
            swapEnabledMods(root, [modB.id], [modA.id], { incomingId: modB.id, outgoingId: modA.id })
        ).rejects.toThrow();
        expect(failedPlacementReverse).toBe(true);
        vi.restoreAllMocks();

        // B's payload must survive at pak01 and A's payload must survive in .disabled (no overwrite).
        expect(readFileSync(join(addons, 'pak01_000.vpk'), 'utf8')).toBe('payload-B');
        const disabledChunks = readdirSync(disabledDir).filter((name) => name.endsWith('_000.vpk'));
        expect(disabledChunks).toHaveLength(1);
        expect(readFileSync(join(disabledDir, disabledChunks[0]), 'utf8')).toBe('payload-A');
    });

    it('aborts setModsEnabledBatch immediately when a disable leaves metadata recovery pending', async () => {
        const { root, addons } = createGame();
        const disabledDir = join(addons, '.disabled');
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(addons, 'pak01_dir.vpk'));
        writeVpk(join(disabledDir, 'mod_b_dir.vpk'));
        setModMetadata('pak01_dir.vpk', { modName: 'Mod A', gameBananaId: 1401 });
        setModMetadata('mod_b_dir.vpk', { modName: 'Mod B', gameBananaId: 1402 });
        const mods = await scanMods(root);
        const modA = mods.find((m) => m.metaKey === 'pak01_dir.vpk')!;
        const modB = mods.find((m) => m.metaKey === 'mod_b_dir.vpk')!;

        const origRename = fs.rename.bind(fs);
        harness.failNextMigrate = true;
        harness.failBatch = true;
        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            if (basename(String(to)) === 'pak01_dir.vpk') {
                throw Object.assign(new Error('disable reverse rename failed'), { code: 'EIO' });
            }
            return origRename(from, to);
        });

        await expect(setModsEnabledBatch(root, { disable: [modA.id], enable: [modB.id] })).rejects.toThrow(
            /Pending mod metadata recovery/
        );
        vi.restoreAllMocks();

        // B must NOT have been enabled into pak01 while A's recovery was pending.
        expect(existsSync(join(addons, 'pak01_dir.vpk'))).toBe(false);
        expect(existsSync(join(disabledDir, 'mod_b_dir.vpk'))).toBe(true);

        // Once writability returns, healing preserves both A's and B's identities cleanly.
        harness.failBatch = false;
        await healModFolders(root);
        const disabledEntries = readdirSync(disabledDir).filter((name) => name.endsWith('_dir.vpk'));
        const modADisabled = disabledEntries.find((name) => name !== 'mod_b_dir.vpk')!;
        expect(getModMetadata(modADisabled)).toMatchObject({ modName: 'Mod A', gameBananaId: 1401 });
        expect(getModMetadata('mod_b_dir.vpk')).toMatchObject({ modName: 'Mod B', gameBananaId: 1402 });
    });

    it('keeps scanModsAfterMutations waiting behind an active filesystem transaction past its timeout', async () => {
        const { root, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(grimoire, 'pak05_dir.vpk'));
        writeFileSync(join(grimoire, 'pak05_000.vpk'), 'payload-A');
        writeVpk(join(grimoire, 'pak06_dir.vpk'));
        writeFileSync(join(grimoire, 'pak06_000.vpk'), 'payload-B');
        setModMetadata('grimoire/pak05_dir.vpk', { modName: 'Mod A', gameBananaId: 1501, priorityMod: true });
        setModMetadata('grimoire/pak06_dir.vpk', { modName: 'Mod B', gameBananaId: 1502, priorityMod: true });
        const mods = await scanMods(root);
        const modA = mods.find((m) => m.metaKey === 'grimoire/pak05_dir.vpk')!;
        const modB = mods.find((m) => m.metaKey === 'grimoire/pak06_dir.vpk')!;

        const origRename = fs.rename.bind(fs);
        let releasePause!: () => void;
        const paused = new Promise<void>((resolve) => { releasePause = resolve; });
        let hitMidSwap = false;
        let resolveHit!: () => void;
        const midSwapReached = new Promise<void>((resolve) => { resolveHit = resolve; });

        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            const fromBase = basename(String(from));
            const toBase = basename(String(to));
            if (fromBase.startsWith('tmp') && toBase === 'pak06_dir.vpk') {
                hitMidSwap = true;
                resolveHit();
                await paused;
            }
            return origRename(from, to);
        });

        const swapPromise = reorderPriorityMods(root, [modB.id, modA.id]);
        await midSwapReached;
        expect(hitMidSwap).toBe(true);

        // Request a read with a short 25ms timeout while the swap transaction is mid-flight.
        let readSettled = false;
        const readPromise = scanModsAfterMutations(root, 25).then((res) => {
            readSettled = true;
            return res;
        });

        await new Promise((resolve) => setTimeout(resolve, 60));
        // Must NOT have abandoned the queue during an active filesystem+metadata transaction.
        expect(readSettled).toBe(false);

        releasePause();
        await swapPromise;
        const postSwapMods = await readPromise;
        expect(postSwapMods).toHaveLength(2);
        expect(getModMetadata('grimoire/pak05_dir.vpk')).toMatchObject({ modName: 'Mod B', gameBananaId: 1502 });
        expect(getModMetadata('grimoire/pak06_dir.vpk')).toMatchObject({ modName: 'Mod A', gameBananaId: 1501 });
    });

    it('fails closed when the recovery journal or metadata sidecar cannot be read and retries once readable', async () => {
        const { root, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(grimoire, 'pak05_dir.vpk'));
        writeVpk(join(grimoire, 'pak06_dir.vpk'));
        setModMetadata('grimoire/pak05_dir.vpk', { modName: 'Mod A', gameBananaId: 1601, priorityMod: true });
        setModMetadata('grimoire/pak06_dir.vpk', { modName: 'Mod B', gameBananaId: 1602, priorityMod: true });
        const mods = await scanMods(root);
        const modA = mods.find((m) => m.metaKey === 'grimoire/pak05_dir.vpk')!;
        const modB = mods.find((m) => m.metaKey === 'grimoire/pak06_dir.vpk')!;

        const origRename = fs.rename.bind(fs);
        harness.failNextMigrate = true;
        harness.failBatch = true;
        let renameCount = 0;
        vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
            renameCount += 1;
            if (renameCount > 4) {
                throw Object.assign(new Error('reverse rename failed'), { code: 'EIO' });
            }
            return origRename(from, to);
        });

        await expect(reorderPriorityMods(root, [modB.id, modA.id])).rejects.toThrow(/filesystem rollback failed/);
        vi.restoreAllMocks();
        harness.failBatch = false;

        const journalPath = `${getMetadataPath()}.recovery.json`;
        const metaPath = getMetadataPath();
        const savedJournal = readFileSync(journalPath, 'utf8');

        // Case A: simulate restart where the recovery journal is temporarily malformed/unreadable.
        writeFileSync(journalPath, '{not-valid-json', 'utf8');
        resetPendingMetadataRecoveryCacheForTests();
        expect(hasPendingMetadataRecovery(root)).toBe(true);
        await expect(scanModsAfterMutations(root)).rejects.toThrow(/Pending mod metadata recovery/);

        // Restore valid journal: recovery must not have cached an empty list and must now succeed.
        writeFileSync(journalPath, savedJournal, 'utf8');

        // Case B: make mod-metadata.json temporarily unreadable while journal is readable.
        // Skip chmod assertion if running as root where mode 000 is still readable.
        const savedMeta = readFileSync(metaPath, 'utf8');
        let unreadableWorked = false;
        try {
            chmodSync(metaPath, 0o000);
            try {
                readFileSync(metaPath, 'utf8');
            } catch {
                unreadableWorked = true;
            }
            if (unreadableWorked) {
                await healModFolders(root);
                expect(hasPendingMetadataRecovery(root)).toBe(true);
            }
        } finally {
            chmodSync(metaPath, 0o644);
        }
        if (unreadableWorked) {
            // Sidecar must NOT have been replaced with an empty map during the unreadable read.
            expect(readFileSync(metaPath, 'utf8')).toBe(savedMeta);
        }

        // Now both journal and sidecar are readable: heal applies deferred recovery cleanly.
        await healModFolders(root);
        expect(hasPendingMetadataRecovery(root)).toBe(false);
        expect(getModMetadata('grimoire/pak05_dir.vpk')).toMatchObject({ modName: 'Mod B', gameBananaId: 1602, priorityMod: true });
        expect(getModMetadata('grimoire/pak06_dir.vpk')).toMatchObject({ modName: 'Mod A', gameBananaId: 1601, priorityMod: true });
    });

    it('refuses cross-placement direct swaps that could move a Global mod into a reserved Locker slot', async () => {
        const { root, addons, grimoire } = createGame();
        const disabledDir = join(addons, '.disabled');
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(grimoire, 'pak05_dir.vpk'));
        writeVpk(join(disabledDir, 'PAK01_dir.vpk'));
        setModMetadata('grimoire/pak05_dir.vpk', { modName: 'Global Five', priorityMod: true });
        setModMetadata('PAK01_dir.vpk', { modName: 'Legacy Disabled One' });
        const mods = await scanMods(root);
        const globalFive = mods.find((m) => m.metaKey === 'grimoire/pak05_dir.vpk')!;
        const disabledOne = mods.find((m) => m.metaKey === 'PAK01_dir.vpk')!;

        await expect(swapModPriority(root, globalFive.id, disabledOne.id)).rejects.toThrow(
            /Cannot swap priority between a Global mod and a non-Global mod/
        );

        expect(existsSync(join(grimoire, 'pak05_dir.vpk'))).toBe(true);
        expect(existsSync(join(grimoire, 'pak01_dir.vpk'))).toBe(false);
        expect(existsSync(join(disabledDir, 'PAK01_dir.vpk'))).toBe(true);
    });
});
// These tests use inert file placeholders; scanner behavior has its own fixtures.
vi.mock('./modSafety', () => ({ assertVpkSafety: vi.fn(async () => {}), moveSafetySnapshot: vi.fn(), forgetSafetySnapshot: vi.fn() }));
