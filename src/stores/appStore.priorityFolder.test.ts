import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mod } from '../types/mod';
import * as api from '../lib/api';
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
});
