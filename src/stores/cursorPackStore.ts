import { create } from 'zustand';
import type { CursorPacksState } from '../types/electron';

// Cursor packs live outside the VPK mod list (loose BMPs the game loads via
// SDL), so they get their own small store. Shared by the Locker's Cursor tab,
// the Global gallery count and Browse's installed markers.

interface CursorPackStore extends CursorPacksState {
  loaded: boolean;
  /** A write to the game's cursor folder is in flight. */
  busy: boolean;
  load: (opts?: { force?: boolean }) => Promise<void>;
  invalidate: () => void;
  /** Invalidate any cached or in-flight read and schedule a fresh load if the
   *  store was already populated or actively loading. */
  invalidateAndReload: () => Promise<void>;
  setActive: (id: string | null) => Promise<void>;
  remove: (id: string) => Promise<void>;
  importPaths: (paths: string[]) => Promise<void>;
}

export const useCursorPackStore = create<CursorPackStore>((set, get) => {
  let generation = 0;
  let inFlight: Promise<void> | null = null;

  const mutate = async (run: () => Promise<CursorPacksState>) => {
    if (get().busy) return;
    set({ busy: true });
    generation += 1;
    inFlight = null;
    try {
      const next = await run();
      generation += 1;
      set({ ...next, loaded: true });
    } finally {
      set({ busy: false });
    }
  };

  return {
    packs: [],
    activeId: null,
    loaded: false,
    busy: false,
    invalidate: () => {
      generation += 1;
      inFlight = null;
      set({ loaded: false });
    },
    invalidateAndReload: () => {
      const shouldReload = get().loaded || inFlight !== null;
      generation += 1;
      inFlight = null;
      set({ loaded: false });
      if (shouldReload) {
        return get().load({ force: true });
      }
      return Promise.resolve();
    },
    load: async (opts) => {
      if (!opts?.force && get().loaded) return;
      if (!opts?.force && inFlight) return inFlight;
      const reqGen = ++generation;
      const promise = (async () => {
        const next = await window.electronAPI.getCursorPacks();
        if (reqGen === generation) {
          set({ ...next, loaded: true });
        }
      })();
      inFlight = promise;
      void promise.finally(() => {
        if (inFlight === promise) inFlight = null;
      });
      return promise;
    },
    setActive: (id) => mutate(() => window.electronAPI.setActiveCursorPack(id)),
    remove: (id) => mutate(() => window.electronAPI.deleteCursorPack(id)),
    importPaths: (paths) => mutate(() => window.electronAPI.importCursorPack(paths)),
  };
});
