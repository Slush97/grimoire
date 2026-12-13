import { beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'fs';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';

const harness = vi.hoisted(() => ({ userData: '', failNextMigrate: false, failBatch: false }));
vi.mock('electron', () => ({ app: { getPath: () => harness.userData } }));
vi.mock('./launch', () => ({
    isDeadlockRunning: async () => false,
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
            if (harness.failBatch) {
                throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
            }
            return actual.applyModMetadataBatch(...args);
        },
    };
});

import {
    PRIORITY_LIMIT_MESSAGE,
    healModFolders,
    reorderPriorityMods,
    scanMods,
    setModPriorityFolder,
    setModsPriorityFolder,
} from './mods';
import { getModMetadata, saveMetadata, setModMetadata } from './metadata';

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

    it('never overwrites an occupied destination when partial reorder rollback fails', async () => {
        const { root, grimoire } = createGame();
        writeFileSync(join(root, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
        writeVpk(join(grimoire, 'pak05_dir.vpk'));
        writeFileSync(join(grimoire, 'pak05_000.vpk'), 'payload-A');
        writeVpk(join(grimoire, 'pak06_dir.vpk'));
        writeFileSync(join(grimoire, 'pak06_000.vpk'), 'payload-B');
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

        // modB must remain intact at pak05 (never overwritten by modA restoring to pak05),
        // and modA must remain safely preserved in its temp file.
        expect(readFileSync(join(grimoire, 'pak05_000.vpk'), 'utf8')).toBe('payload-B');
        const entries = readdirSync(grimoire);
        const tempChunk = entries.find((name) => name.startsWith('tmp') && name.endsWith('_000.vpk'));
        expect(tempChunk).toBeDefined();
        expect(readFileSync(join(grimoire, tempChunk!), 'utf8')).toBe('payload-A');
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
});
// These tests use inert file placeholders; scanner behavior has its own fixtures.
vi.mock('./modSafety', () => ({ assertVpkSafety: vi.fn(async () => {}), moveSafetySnapshot: vi.fn() }));
