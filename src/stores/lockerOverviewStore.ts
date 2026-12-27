import { create } from 'zustand';
import type { LockerOverview } from '../types/mod';

interface LockerOverviewState {
  overview: LockerOverview | null;
  loaded: boolean;
  load: (opts?: { force?: boolean; throwOnError?: boolean }) => Promise<LockerOverview | null>;
  setOverview: (overview: LockerOverview | null) => void;
  invalidate: () => void;
}

let inFlight: Promise<LockerOverview | null> | null = null;
let generation = 0;

export const useLockerOverviewStore = create<LockerOverviewState>((set, get) => ({
  overview: null,
  loaded: false,

  setOverview: (overview) => {
    generation += 1;
    set({ overview, loaded: overview !== null });
  },

  invalidate: () => {
    generation += 1;
    inFlight = null;
    set({ loaded: false });
  },

  load: async (opts) => {
    if (!opts?.force && get().loaded) {
      return get().overview;
    }
    if (!opts?.force && inFlight) {
      return inFlight;
    }

    const reqGen = ++generation;
    const promise = (async () => {
      try {
        const overview = await window.electronAPI.getLockerOverview();
        if (reqGen === generation) {
          set({ overview, loaded: true });
          return overview;
        }
        return get().overview;
      } catch (err) {
        if (reqGen === generation) {
          set({ overview: null, loaded: false });
        }
        if (opts?.throwOnError) {
          throw err;
        }
        return null;
      }
    })();

    inFlight = promise;
    void promise.finally(() => {
      if (inFlight === promise) inFlight = null;
    });
    return promise;
  },
}));

export function countLockerOverrides(overview: LockerOverview | null): number {
  if (!overview) return 0;
  return (
    overview.cards.length +
    overview.sounds.length +
    overview.colors.length +
    overview.trippySkins.length
  );
}
