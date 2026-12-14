/**
 * Integration test for the Global (priority root) placement, run against a real
 * temp sandbox rather than mocks, because every risk in this feature is a
 * filesystem risk: a VPK moved to the wrong folder, a metadata row left behind
 * under the old key, or a slot allocated over one of the Locker's own managed
 * VPKs.
 *
 * The move dep chain is electron/sqlite-free except app.getPath(), so we mock
 * just that (same pattern as dmmMigration.nondestructive.test.ts) and drive the
 * real service.
 *
 * The round trip is the case worth pinning: a Global mod that is disabled lands
 * in .disabled/ under a free-form name with no folder left to read, so the
 * metadata flag is the only thing that can put it back in the priority root on
 * the next enable. Get that wrong and marking a mod Global appears to work
 * until the first time the user toggles it off and on.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const h = vi.hoisted(() => ({ userData: '', gameRunning: false }));
vi.mock('electron', () => ({ app: { getPath: () => h.userData } }));
// The loaded-mod guard asks the real process table (pgrep/tasklist) whether
// Deadlock is running, so an unmocked run fails on any machine where the game
// is open. Pin it to the flag so the blocked-move test can flip it.
vi.mock('./launch', () => ({
  isDeadlockRunning: async () => h.gameRunning,
  readStash: async () => null,
}));

import { healModFolders, scanMods, setModPriorityFolder, disableMod, enableMod, reorderPriorityMods } from './mods';
import { getModMetadata, setModMetadata } from './metadata';
import { getGameinfoStatus } from './system';
import { findSearchPathsBlock, hasActivePath } from './gameinfoSearchPaths';

/** A VPK header the scanner accepts, padded so the file has a plausible size. */
function writeVpk(path: string): void {
  const header = Buffer.alloc(4096);
  header.writeUInt32LE(0x55aa1234, 0); // VPK magic
  header.writeUInt32LE(2, 4); // version
  writeFileSync(path, header);
}

const GRIMOIRE = ['game', 'citadel', 'grimoire'];
const ADDONS = ['game', 'citadel', 'addons'];

describe('setModPriorityFolder', () => {
  let dl: string;
  const names = (parts: string[]) => {
    const dir = join(dl, ...parts);
    return existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.vpk')).sort() : [];
  };

  beforeAll(() => {
    const root = mkdtempSync(join(tmpdir(), 'prio-'));
    dl = join(root, 'dl');
    const userData = join(root, 'userdata');
    const addons = join(dl, ...ADDONS);
    const grimoire = join(dl, ...GRIMOIRE);
    for (const d of [addons, join(addons, '.disabled'), grimoire, userData]) {
      mkdirSync(d, { recursive: true });
    }
    writeFileSync(join(dl, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}\n');
    h.userData = userData;

    // Two ordinary mods in addons, plus the Locker's managed cards VPK
    // occupying the first reserved priority slot.
    writeVpk(join(addons, 'pak01_dir.vpk'));
    writeVpk(join(addons, 'pak02_dir.vpk'));
    writeVpk(join(grimoire, 'pak01_dir.vpk'));
  });

  it('hides the Locker-managed reserved slots from the mod list', async () => {
    const mods = await scanMods(dl);
    // grimoire/pak01 is the managed cards VPK. Surfacing it would invent a mod
    // the user never installed and let them delete a Locker artifact.
    expect(mods.map((m) => m.metaKey).sort()).toEqual(['pak01_dir.vpk', 'pak02_dir.vpk']);
  });

  it('moves a mod into the priority root above the reserved slots', async () => {
    const before = await scanMods(dl);
    const target = before.find((m) => m.metaKey === 'pak02_dir.vpk')!;
    const moved = await setModPriorityFolder(dl, target.id, true);

    expect(moved.metaKey).toBe('grimoire/pak05_dir.vpk');
    // Allocation starts at PRIORITY_FIRST_SLOT, so the managed pak01 survives.
    expect(names(GRIMOIRE)).toEqual(['pak01_dir.vpk', 'pak05_dir.vpk']);
    expect(names(ADDONS)).toEqual(['pak01_dir.vpk']);
  });

  // scanMods is the raw filesystem view; the priorityMod field is projected by
  // enrichMod at the ipc layer. What must hold HERE is that the sidecar row
  // followed the rename to the new key, since that flag is what survives a
  // disable and drives the next enable.
  it('carries the sidecar flag to the new metadata key', async () => {
    const mods = await scanMods(dl);
    const global = mods.find((m) => m.metaKey === 'grimoire/pak05_dir.vpk');
    expect(global?.enabled).toBe(true);
    expect(getModMetadata('grimoire/pak05_dir.vpk')?.priorityMod).toBe(true);
    // and nothing was left behind under the pre-move key
    expect(getModMetadata('pak02_dir.vpk')?.priorityMod).toBeUndefined();
  });

  it('restores the priority root across a disable/enable round trip', async () => {
    const mods = await scanMods(dl);
    const global = mods.find((m) => m.metaKey === 'grimoire/pak05_dir.vpk')!;

    const off = await disableMod(dl, global.id);
    expect(off.enabled).toBe(false);
    // Parked in .disabled/, so the folder no longer says anything about intent.
    expect(names(GRIMOIRE)).toEqual(['pak01_dir.vpk']);

    const back = await enableMod(dl, off.id);
    // The metadata flag, not the folder, is what put it back.
    expect(back.metaKey).toBe('grimoire/pak05_dir.vpk');
    expect(getModMetadata('grimoire/pak05_dir.vpk')?.priorityMod).toBe(true);
    expect(names(GRIMOIRE)).toEqual(['pak01_dir.vpk', 'pak05_dir.vpk']);
  });

  // Regression: the flag write used to run before the game-running guard, so a
  // blocked remove cleared priorityMod while the VPK stayed in the priority
  // root: an unflagged Global mod invisible to the Global surfaces, demoted to
  // addons on its next enable.
  it('a remove blocked by the game-running guard keeps the flag and the file', async () => {
    const mods = await scanMods(dl);
    const global = mods.find((m) => m.metaKey === 'grimoire/pak05_dir.vpk')!;

    h.gameRunning = true;
    try {
      await expect(setModPriorityFolder(dl, global.id, false)).rejects.toThrow('Game is running');
    } finally {
      h.gameRunning = false;
    }
    expect(getModMetadata('grimoire/pak05_dir.vpk')?.priorityMod).toBe(true);
    expect(names(GRIMOIRE)).toEqual(['pak01_dir.vpk', 'pak05_dir.vpk']);
  });

  it('moves a mod back out to the addons folder', async () => {
    const mods = await scanMods(dl);
    const global = mods.find((m) => m.metaKey === 'grimoire/pak05_dir.vpk')!;
    const cleared = await setModPriorityFolder(dl, global.id, false);

    expect(cleared.metaKey).not.toContain('grimoire/');
    expect(getModMetadata(cleared.metaKey)?.priorityMod).toBeUndefined();
    expect(names(GRIMOIRE)).toEqual(['pak01_dir.vpk']);
    expect(names(ADDONS).length).toBe(2);

    // And the flag is really gone: a later disable/enable must not resurrect it.
    const off = await disableMod(dl, cleared.id);
    const back = await enableMod(dl, off.id);
    expect(back.metaKey).not.toContain('grimoire/');
  });

  // healModFolders self-heal: an enabled non-reserved VPK found in the priority root
  // without the flag (stranded by the pre-guard-fix remove path, or hand-placed)
  // gets priorityMod stamped so the Global surfaces see it and the next
  // disable/enable round trip cannot demote it.
  it('heals a flagless resident of the priority root in healModFolders', async () => {
    writeVpk(join(dl, ...GRIMOIRE, 'pak06_dir.vpk'));
    expect(getModMetadata('grimoire/pak06_dir.vpk')?.priorityMod).toBeUndefined();

    const mods = await scanMods(dl);
    expect(mods.some((m) => m.metaKey === 'grimoire/pak06_dir.vpk')).toBe(true);
    expect(getModMetadata('grimoire/pak06_dir.vpk')?.priorityMod).toBeUndefined();

    await healModFolders(dl);
    expect(getModMetadata('grimoire/pak06_dir.vpk')?.priorityMod).toBe(true);
  });

  it('mounts citadel/grimoire in gameinfo.gi when re-enabling a legacy priority mod on an addons-only install', async () => {
    const root = mkdtempSync(join(tmpdir(), 'prio-mount-'));
    const addonsOnlyDl = join(root, 'dl');
    const addons = join(addonsOnlyDl, ...ADDONS);
    const disabled = join(addons, '.disabled');
    mkdirSync(disabled, { recursive: true });
    const addonsOnlyGameinfo = `"GameInfo"\n{\n\t"FileSystem"\n\t{\n\t\t"SearchPaths"\n\t\t{\n\t\t\tGame\t\tcitadel/addons\n\t\t\tMod\t\tcitadel\n\t\t\tWrite\t\tcitadel\n\t\t\tGame\t\tcitadel\n\t\t\tWrite\t\tcore\n\t\t\tMod\t\tcore\n\t\t\tGame\t\tcore\n\t\t\tGame_UILanguage\tcitadel_*LANGUAGE*\n\t\t\tGame_LowViolence\tcitadel_lv\n\t\t}\n\t}\n}\n`;
    const gameinfoPath = join(addonsOnlyDl, 'game', 'citadel', 'gameinfo.gi');
    writeFileSync(gameinfoPath, addonsOnlyGameinfo);
    writeVpk(join(disabled, 'legacy_hud_dir.vpk'));
    setModMetadata('legacy_hud_dir.vpk', { priorityMod: true });

    expect(getGameinfoStatus(addonsOnlyDl).configured).toBe(true);
    expect(getGameinfoStatus(addonsOnlyDl, { requireGrimoireMount: true }).configured).toBe(false);

    const [disabledMod] = await scanMods(addonsOnlyDl);
    const enabled = await enableMod(addonsOnlyDl, disabledMod.id);
    expect(enabled.metaKey).toBe('grimoire/pak05_dir.vpk');
    const body = findSearchPathsBlock(readFileSync(gameinfoPath, 'utf-8'))!.body;
    expect(hasActivePath(body, 'citadel/grimoire')).toBe(true);
    expect(getGameinfoStatus(addonsOnlyDl, { requireGrimoireMount: true }).configured).toBe(true);
  });
});
// These tests use inert file placeholders; scanner behavior has its own fixtures.
vi.mock('./modSafety', () => ({ assertVpkSafety: vi.fn(async () => {}), moveSafetySnapshot: vi.fn() }));

describe('reorderPriorityMods', () => {
  it('reorders only selected Global slots and carries metadata and chunks', async () => {
    const root = mkdtempSync(join(tmpdir(), 'priority-order-'));
    const dl = join(root, 'dl');
    const folder = join(dl, ...GRIMOIRE);
    const addons = join(dl, ...ADDONS);
    h.userData = join(root, 'userdata');
    for (const dir of [folder, addons, join(addons, '.disabled'), h.userData]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(dl, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
    for (const slot of ['01', '05', '07', '09']) writeVpk(join(folder, `pak${slot}_dir.vpk`));
    writeFileSync(join(folder, 'pak05_000.vpk'), 'chunk-five');
    writeFileSync(join(folder, 'pak09_000.vpk'), 'chunk-nine');
    const mods = await scanMods(dl);
    const first = mods.find((mod) => mod.metaKey === 'grimoire/pak05_dir.vpk')!;
    const last = mods.find((mod) => mod.metaKey === 'grimoire/pak09_dir.vpk')!;
    await reorderPriorityMods(dl, [last.id, first.id]);
    expect(readFileSync(join(folder, 'pak05_000.vpk'), 'utf8')).toBe('chunk-nine');
    expect(readFileSync(join(folder, 'pak09_000.vpk'), 'utf8')).toBe('chunk-five');
    expect(existsSync(join(folder, 'pak01_dir.vpk'))).toBe(true);
    expect(existsSync(join(folder, 'pak07_dir.vpk'))).toBe(true);
    expect(getModMetadata('grimoire/pak05_dir.vpk')?.priorityMod).toBe(true);
    expect(getModMetadata('grimoire/pak09_dir.vpk')?.priorityMod).toBe(true);
    await expect(reorderPriorityMods(dl, [last.id, last.id])).rejects.toThrow();

    h.gameRunning = true;
    try {
      const fresh = await scanMods(dl);
      const a = fresh.find((mod) => mod.metaKey === 'grimoire/pak05_dir.vpk')!;
      const b = fresh.find((mod) => mod.metaKey === 'grimoire/pak09_dir.vpk')!;
      await expect(reorderPriorityMods(dl, [b.id, a.id])).rejects.toThrow('Game is running');
    } finally {
      h.gameRunning = false;
    }
  });

  it('allocates distinct slots when equal-priority Global files are reordered', async () => {
    const root = mkdtempSync(join(tmpdir(), 'priority-tie-'));
    const dl = join(root, 'dl');
    const folder = join(dl, ...GRIMOIRE);
    const addons = join(dl, ...ADDONS);
    h.userData = join(root, 'userdata');
    for (const dir of [folder, addons, join(addons, '.disabled'), h.userData]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(dl, 'game', 'citadel', 'gameinfo.gi'), 'GameInfo {}');
    writeVpk(join(folder, 'pak05_dir.vpk'));
    writeVpk(join(folder, 'pak05_alt_dir.vpk'));
    writeVpk(join(folder, 'pak06_dir.vpk'));
    setModMetadata('grimoire/pak05_dir.vpk', { modName: 'Base Five', priorityMod: true });
    setModMetadata('grimoire/pak05_alt_dir.vpk', { modName: 'Alt Five', priorityMod: true });
    setModMetadata('grimoire/pak06_dir.vpk', { modName: 'Untouched Six', priorityMod: true });

    const before = await scanMods(dl);
    const baseFive = before.find((m) => m.metaKey === 'grimoire/pak05_dir.vpk')!;
    const altFive = before.find((m) => m.metaKey === 'grimoire/pak05_alt_dir.vpk')!;
    await reorderPriorityMods(dl, [altFive.id, baseFive.id]);

    const after = await scanMods(dl);
    const first = after.find((m) => m.metaKey === 'grimoire/pak05_dir.vpk')!;
    const sixth = after.find((m) => m.metaKey === 'grimoire/pak06_dir.vpk')!;
    const seventh = after.find((m) => m.metaKey === 'grimoire/pak07_dir.vpk')!;
    expect(first.priority).toBe(5);
    expect(seventh.priority).toBe(7);
    expect(getModMetadata(first.metaKey)?.modName).toBe('Alt Five');
    expect(getModMetadata(sixth.metaKey)?.modName).toBe('Untouched Six');
    expect(getModMetadata(seventh.metaKey)?.modName).toBe('Base Five');
  });
});
