import { create } from 'zustand';
import { getConflicts, invalidateConflictsInFlight, type ModConflict } from '../lib/api';
import type { Mod } from '../types/mod';

const EMPTY_CONFLICT_MAP: ReadonlyMap<string, ModConflict[]> = new Map();

function buildConflictMap(conflicts: readonly ModConflict[]): ReadonlyMap<string, ModConflict[]> {
  if (conflicts.length === 0) return EMPTY_CONFLICT_MAP;
  const map = new Map<string, ModConflict[]>();
  for (const conflict of conflicts) {
    const existingA = map.get(conflict.modA);
    if (existingA) existingA.push(conflict);
    else map.set(conflict.modA, [conflict]);

    const existingB = map.get(conflict.modB);
    if (existingB) existingB.push(conflict);
    else map.set(conflict.modB, [conflict]);
  }
  return map;
}

interface ConflictsState {
  conflicts: readonly ModConflict[];
  conflictMap: ReadonlyMap<string, ModConflict[]>;
  conflictCount: number;
  /** Reference identity of the `mods` array these conflicts were computed for. */
  modsRef: readonly Mod[] | null;
  /** Cached ignore-by-default setting value used for the current conflicts. */
  ignoreByDefault: boolean | null;
  revision: number;
  ensureForMods: (mods: readonly Mod[], opts?: { force?: boolean; ignoreByDefault?: boolean }) => Promise<void>;
  refresh: (mods?: readonly Mod[]) => Promise<void>;
  invalidate: () => void;
}

let inFlightRevision = -1;
let inFlightModsRef: readonly Mod[] | null = null;
let inFlightIgnoreByDefault: boolean | null = null;
let inFlightPromise: Promise<void> | null = null;

function clearInFlight(): void {
  inFlightPromise = null;
  inFlightModsRef = null;
  inFlightRevision = -1;
  inFlightIgnoreByDefault = null;
}

export const useConflictsStore = create<ConflictsState>((set, get) => ({
  conflicts: [],
  conflictMap: EMPTY_CONFLICT_MAP,
  conflictCount: 0,
  modsRef: null,
  ignoreByDefault: null,
  revision: 0,

  invalidate: () => {
    clearInFlight();
    invalidateConflictsInFlight();
    set((state) => ({ modsRef: null, revision: state.revision + 1 }));
  },

  ensureForMods: async (mods, opts) => {
    const state = get();
    const nextIgnore = opts?.ignoreByDefault !== undefined ? opts.ignoreByDefault : state.ignoreByDefault;

    if (mods.length === 0) {
      const hadInFlight = inFlightPromise !== null;
      if (
        hadInFlight ||
        state.conflictCount !== 0 ||
        state.modsRef !== mods ||
        state.ignoreByDefault !== nextIgnore
      ) {
        clearInFlight();
        invalidateConflictsInFlight();
        set({
          conflicts: [],
          conflictMap: EMPTY_CONFLICT_MAP,
          conflictCount: 0,
          modsRef: mods,
          ignoreByDefault: nextIgnore,
          revision: state.revision + 1,
        });
      }
      return;
    }

    const settingsChanged =
      opts?.ignoreByDefault !== undefined &&
      state.ignoreByDefault !== null &&
      state.ignoreByDefault !== opts.ignoreByDefault;

    if (!opts?.force && !settingsChanged && state.modsRef === mods) {
      if (opts?.ignoreByDefault !== undefined && state.ignoreByDefault === null) {
        set({ ignoreByDefault: opts.ignoreByDefault });
      }
      return;
    }

    const sameInFlightSettings =
      opts?.ignoreByDefault === undefined ||
      inFlightIgnoreByDefault === null ||
      inFlightIgnoreByDefault === opts.ignoreByDefault;

    if (
      !opts?.force &&
      !settingsChanged &&
      inFlightPromise &&
      inFlightModsRef === mods &&
      inFlightRevision === state.revision &&
      sameInFlightSettings
    ) {
      return inFlightPromise;
    }

    const needsFreshIpc = Boolean(
      opts?.force ||
      settingsChanged ||
      state.modsRef !== null ||
      inFlightPromise !== null,
    );

    const reqRevision = state.revision + 1;
    set({ revision: reqRevision });

    const run = (async () => {
      try {
        const list = await getConflicts({ fresh: needsFreshIpc });
        if (get().revision !== reqRevision) return;
        set({
          conflicts: list,
          conflictMap: buildConflictMap(list),
          conflictCount: list.length,
          modsRef: mods,
          ignoreByDefault: nextIgnore,
        });
      } catch {
        if (get().revision !== reqRevision) return;
        set({
          conflicts: [],
          conflictMap: EMPTY_CONFLICT_MAP,
          conflictCount: 0,
          modsRef: null,
          ignoreByDefault: nextIgnore,
        });
      }
    })();

    inFlightRevision = reqRevision;
    inFlightModsRef = mods;
    inFlightIgnoreByDefault = nextIgnore;
    inFlightPromise = run;
    void run.finally(() => {
      if (inFlightPromise === run) {
        clearInFlight();
      }
    });
    return run;
  },

  refresh: async (mods) => {
    const targetMods = mods ?? get().modsRef;
    if (targetMods) {
      await get().ensureForMods(targetMods, { force: true });
      return;
    }
    clearInFlight();
    const reqRevision = get().revision + 1;
    set({ revision: reqRevision });
    try {
      const list = await getConflicts({ fresh: true });
      if (get().revision !== reqRevision) return;
      set({
        conflicts: list,
        conflictMap: buildConflictMap(list),
        conflictCount: list.length,
      });
    } catch {
      if (get().revision !== reqRevision) return;
      set({
        conflicts: [],
        conflictMap: EMPTY_CONFLICT_MAP,
        conflictCount: 0,
      });
    }
  },
}));
