import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mod } from '../types/mod';
import type { ModConflict } from '../lib/api';
import { invalidateConflictsInFlight } from '../lib/api';
import { useConflictsStore } from './conflictsStore';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const sampleMods: Mod[] = [
  {
    id: 'mod-a',
    name: 'Mod A',
    fileName: 'pak01_dir.vpk',
    path: '/addons/pak01_dir.vpk',
    metaKey: 'pak01_dir.vpk',
    enabled: true,
    priority: 1,
    size: 100,
    installedAt: '2026-06-01T00:00:00Z',
  },
  {
    id: 'mod-b',
    name: 'Mod B',
    fileName: 'pak02_dir.vpk',
    path: '/addons/pak02_dir.vpk',
    metaKey: 'pak02_dir.vpk',
    enabled: true,
    priority: 2,
    size: 100,
    installedAt: '2026-06-01T00:00:00Z',
  },
];

const sampleConflict: ModConflict = {
  modA: 'mod-a',
  modAName: 'Mod A',
  modB: 'mod-b',
  modBName: 'Mod B',
  modAIdentity: 'local:a',
  modBIdentity: 'local:b',
  ignoreKey: 'local:a::local:b',
  conflictType: 'file',
  details: '1 shared file',
  files: ['materials/shared.vtex_c'],
};

describe('conflictsStore invalidation and race safety', () => {
  let getConflictsMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    getConflictsMock = vi.fn();
    vi.stubGlobal('window', {
      electronAPI: {
        getConflicts: getConflictsMock,
      },
    });
    invalidateConflictsInFlight();
    useConflictsStore.setState({
      conflicts: [],
      conflictMap: new Map(),
      conflictCount: 0,
      modsRef: null,
      ignoreByDefault: null,
      revision: 0,
    });
  });

  afterEach(() => {
    invalidateConflictsInFlight();
    vi.unstubAllGlobals();
  });

  it('refetches conflicts when ignoreConflictsByDefault changes even if mods array reference is unchanged', async () => {
    getConflictsMock.mockResolvedValueOnce([sampleConflict]).mockResolvedValueOnce([]);

    await useConflictsStore.getState().ensureForMods(sampleMods, { ignoreByDefault: false });
    expect(useConflictsStore.getState().conflictCount).toBe(1);
    expect(getConflictsMock).toHaveBeenCalledTimes(1);

    // Same mods reference, same setting: cache hit, 0 extra IPC calls.
    await useConflictsStore.getState().ensureForMods(sampleMods, { ignoreByDefault: false });
    expect(getConflictsMock).toHaveBeenCalledTimes(1);

    // Same mods reference, ignoreByDefault toggled on: must refetch fresh.
    await useConflictsStore.getState().ensureForMods(sampleMods, { ignoreByDefault: true });
    expect(getConflictsMock).toHaveBeenCalledTimes(2);
    expect(useConflictsStore.getState().conflictCount).toBe(0);
  });

  it('discards a stale in-flight conflict response when the library becomes empty mid-scan', async () => {
    const first = deferred<ModConflict[]>();
    getConflictsMock.mockReturnValueOnce(first.promise);

    const pending = useConflictsStore.getState().ensureForMods(sampleMods, { ignoreByDefault: false });
    // Library is cleared before the initial scan resolves.
    await useConflictsStore.getState().ensureForMods([], { ignoreByDefault: false });
    expect(useConflictsStore.getState().conflictCount).toBe(0);

    first.resolve([sampleConflict]);
    await pending;

    expect(useConflictsStore.getState().conflictCount).toBe(0);
    expect(useConflictsStore.getState().conflicts).toEqual([]);
  });

  it('starts a fresh IPC scan on forced post-mutation refresh instead of reusing a pre-mutation in-flight promise', async () => {
    const preMutation = deferred<ModConflict[]>();
    const postMutation = deferred<ModConflict[]>();
    getConflictsMock
      .mockReturnValueOnce(preMutation.promise)
      .mockReturnValueOnce(postMutation.promise);

    const p1 = useConflictsStore.getState().ensureForMods(sampleMods, { ignoreByDefault: false });
    const p2 = useConflictsStore.getState().refresh(sampleMods);

    expect(getConflictsMock).toHaveBeenCalledTimes(2);

    postMutation.resolve([]);
    await p2;
    expect(useConflictsStore.getState().conflictCount).toBe(0);

    // Late resolution of pre-mutation scan must not overwrite post-mutation result.
    preMutation.resolve([sampleConflict]);
    await p1;
    expect(useConflictsStore.getState().conflictCount).toBe(0);
  });
});
