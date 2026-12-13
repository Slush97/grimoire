import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mod } from '../types/mod';
import * as api from '../lib/api';
import { planLaunchShuffle } from '../lib/lockerRandomizer';
import { useAppStore } from './appStore';

vi.mock('../i18n', () => ({ default: { t: (key: string) => key }, applyLanguagePreference: vi.fn() }));
vi.mock('../lib/api', () => ({
  reorderPriorityMods: vi.fn(),
  setModsPriorityFolder: vi.fn(),
  getMods: vi.fn(async () => []),
  getGamebananaCategories: vi.fn(async () => []),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function globalMod(id: string, sha256: string, priority: number): Mod {
  return {
    id,
    name: `Mod ${sha256}`,
    fileName: `pak0${priority}_dir.vpk`,
    metaKey: `grimoire/pak0${priority}_dir.vpk`,
    path: `/grimoire/pak0${priority}_dir.vpk`,
    sha256,
    enabled: true,
    priority,
    priorityMod: true,
    size: 100,
    installedAt: '2026-01-01T00:00:00Z',
  };
}

describe('appStore Global queueing and stable identity resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({
      mods: [],
      modsLoaded: true,
      modsError: null,
      modsNotice: null,
      shuffleOnLaunch: false,
      shuffleIncluded: new Set(),
      shuffleVariants: new Map(),
    });
  });

  it('resolves a queued removal to the moved mod new slot id after a swap reuses its old slot', async () => {
    const modA = globalMod('slot-5', 'sha-a', 5);
    const modB = globalMod('slot-6', 'sha-b', 6);
    useAppStore.setState({ mods: [modA, modB] });

    const swapGate = deferred<Mod[]>();
    vi.mocked(api.reorderPriorityMods).mockReturnValueOnce(swapGate.promise);
    const demotedA: Mod = { ...modA, id: 'addons-1', metaKey: 'pak01_dir.vpk', path: '/addons/pak01_dir.vpk', priority: 1, priorityMod: undefined };
    const swappedB: Mod = { ...modB, id: 'slot-5', metaKey: 'grimoire/pak05_dir.vpk', path: '/grimoire/pak05_dir.vpk', priority: 5 };
    vi.mocked(api.setModsPriorityFolder).mockResolvedValueOnce([swappedB, demotedA]);

    // Queue a reorder that swaps slot-5 and slot-6, then immediately queue
    // removing modA using its pre-swap id ('slot-5').
    const reorderPromise = useAppStore.getState().reorderPriorityMods(['slot-6', 'slot-5']);
    const removePromise = useAppStore.getState().setModPriorityFolder('slot-5', false);

    // After the swap lands, modB now occupies 'slot-5' and modA occupies 'slot-6'.
    const swappedA: Mod = { ...modA, id: 'slot-6', metaKey: 'grimoire/pak06_dir.vpk', path: '/grimoire/pak06_dir.vpk', priority: 6 };
    swapGate.resolve([swappedB, swappedA]);

    await Promise.all([reorderPromise, removePromise]);

    // The queued removal must target modA's new id ('slot-6'), never modB ('slot-5').
    expect(api.setModsPriorityFolder).toHaveBeenCalledExactlyOnceWith(['slot-6'], false);
  });

  it('rejects a stale queued priority reorder if an earlier mutation removed one mod from Global', async () => {
    const modA = globalMod('slot-5', 'sha-a', 5);
    const modB = globalMod('slot-6', 'sha-b', 6);
    useAppStore.setState({ mods: [modA, modB] });

    const demoteGate = deferred<Mod[]>();
    vi.mocked(api.setModsPriorityFolder).mockReturnValueOnce(demoteGate.promise);
    const demotedA: Mod = { ...modA, id: 'addons-1', metaKey: 'pak01_dir.vpk', path: '/addons/pak01_dir.vpk', priority: 1, priorityMod: undefined };
    vi.mocked(api.getMods).mockResolvedValueOnce([demotedA, modB]);

    const removePromise = useAppStore.getState().setModPriorityFolder('slot-5', false);
    const reorderPromise = useAppStore.getState().reorderPriorityMods(['slot-6', 'slot-5']);

    demoteGate.resolve([demotedA, modB]);
    await Promise.all([removePromise, reorderPromise]);

    expect(api.reorderPriorityMods).not.toHaveBeenCalled();
    expect(api.getMods).toHaveBeenCalledOnce();
  });

  it('queues strict typed priority edits with Global moves and propagates errors', async () => {
    const modA = globalMod('slot-5', 'sha-a', 5);
    const modB = globalMod('slot-6', 'sha-b', 6);
    useAppStore.setState({ mods: [modA, modB] });

    const swapGate = deferred<Mod[]>();
    vi.mocked(api.reorderPriorityMods).mockReturnValueOnce(swapGate.promise);
    const swappedB: Mod = { ...modB, id: 'slot-5', metaKey: 'grimoire/pak05_dir.vpk', path: '/grimoire/pak05_dir.vpk', priority: 5 };
    const swappedA: Mod = { ...modA, id: 'slot-6', metaKey: 'grimoire/pak06_dir.vpk', path: '/grimoire/pak06_dir.vpk', priority: 6 };
    const demotedA: Mod = { ...modA, id: 'addons-1', metaKey: 'pak01_dir.vpk', path: '/addons/pak01_dir.vpk', priority: 1, priorityMod: undefined };
    vi.mocked(api.setModsPriorityFolder).mockResolvedValueOnce([swappedB, demotedA]);

    const typedEdit = useAppStore.getState().reorderPriorityMods(['slot-6', 'slot-5'], { throwOnError: true });
    const demote = useAppStore.getState().setModPriorityFolder('slot-5', false);
    swapGate.resolve([swappedB, swappedA]);
    await Promise.all([typedEdit, demote]);

    expect(api.setModsPriorityFolder).toHaveBeenCalledExactlyOnceWith(['slot-6'], false);

    useAppStore.setState({ mods: [modA, modB] });
    vi.mocked(api.reorderPriorityMods).mockRejectedValueOnce(new Error('Game is running'));
    vi.mocked(api.getMods).mockResolvedValueOnce([modA, modB]);
    await expect(
      useAppStore.getState().reorderPriorityMods(['slot-6', 'slot-5'], { throwOnError: true })
    ).rejects.toThrow('Game is running');
  });

  it('prunes shuffle keys and excludes absorbed merge sources when promoting a visible sibling', async () => {
    const visibleHud: Mod = {
      id: 'hud-a',
      name: 'HUD A',
      fileName: 'pak01_dir.vpk',
      metaKey: 'pak01_dir.vpk',
      path: '/addons/pak01_dir.vpk',
      sha256: 'sha-hud-a',
      gameBananaId: 50,
      gameBananaFileId: 101,
      globalType: 'hud',
      sourceSection: 'Mod',
      enabled: true,
      priority: 1,
      size: 100,
      installedAt: '2026-01-01T00:00:00Z',
    };
    const absorbedSibling: Mod = {
      id: 'hud-absorbed',
      name: 'HUD B',
      fileName: 'hud_b_dir.vpk',
      metaKey: 'hud_b_dir.vpk',
      path: '/addons/.disabled/hud_b_dir.vpk',
      sha256: 'sha-hud-b',
      gameBananaId: 50,
      gameBananaFileId: 102,
      globalType: 'hud',
      sourceSection: 'Mod',
      enabled: false,
      priority: 0,
      size: 100,
      installedAt: '2026-01-01T00:00:00Z',
    };
    const mergedHost: Mod = {
      id: 'merged-1',
      name: 'Merged Pack',
      fileName: 'pak02_dir.vpk',
      metaKey: 'pak02_dir.vpk',
      path: '/addons/pak02_dir.vpk',
      sha256: 'sha-merged',
      enabled: true,
      priority: 2,
      size: 200,
      installedAt: '2026-01-01T00:00:00Z',
      merged: {
        id: 'merge-id',
        shareCode: 'code',
        createdAt: '2026-01-01T00:00:00Z',
        sources: [{
          fileName: 'hud_b_dir.vpk',
          modName: 'HUD B',
          sha256AtMergeTime: 'sha-hud-b',
          gameBananaId: 50,
          gameBananaFileId: 102,
          enabledAtMergeTime: true,
          priorityAtMergeTime: 2,
        }],
      },
    };
    const shuffleKey = 'bucket:hud:gamebanana:50';
    useAppStore.setState({
      mods: [visibleHud, absorbedSibling, mergedHost],
      shuffleIncluded: new Set([shuffleKey]),
    });

    const promotedHud: Mod = {
      ...visibleHud,
      id: 'grimoire-5',
      metaKey: 'grimoire/pak05_dir.vpk',
      path: '/grimoire/pak05_dir.vpk',
      priority: 5,
      priorityMod: true,
    };
    vi.mocked(api.setModsPriorityFolder).mockResolvedValueOnce([promotedHud, absorbedSibling, mergedHost]);

    await useAppStore.getState().setModPriorityFolder('hud-a', true);
    expect(useAppStore.getState().shuffleIncluded.has(shuffleKey)).toBe(false);

    // Even if the key were still present, planLaunchShuffle must never enable the absorbed source.
    const plan = planLaunchShuffle({
      mods: [promotedHud, absorbedSibling, mergedHost],
      heroList: [],
      included: new Set([shuffleKey]),
      rng: () => 0,
    });
    expect(plan.enableIds).not.toContain('hud-absorbed');
  });
});
