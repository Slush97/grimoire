import { create } from 'zustand';
import type { Profile } from '../types/electron';

interface ProfilesStoreState {
  profiles: Profile[];
  loaded: boolean;
  load: (opts?: { force?: boolean }) => Promise<Profile[]>;
  setProfiles: (profiles: Profile[]) => void;
  invalidate: () => void;
}

let inFlight: Promise<Profile[]> | null = null;
let generation = 0;

export const useProfilesStore = create<ProfilesStoreState>((set, get) => ({
  profiles: [],
  loaded: false,

  setProfiles: (profiles) => {
    generation += 1;
    set({ profiles, loaded: true });
  },

  invalidate: () => {
    generation += 1;
    inFlight = null;
    set({ loaded: false });
  },

  load: async (opts) => {
    if (!opts?.force && get().loaded) {
      return get().profiles;
    }
    if (!opts?.force && inFlight) {
      return inFlight;
    }

    const reqGen = ++generation;
    const promise = (async () => {
      try {
        const list = await window.electronAPI.getProfiles();
        if (reqGen === generation) {
          set({ profiles: list, loaded: true });
        }
        return list;
      } catch (err) {
        if (reqGen === generation && !get().loaded) {
          set({ profiles: [], loaded: false });
        }
        throw err;
      }
    })();

    inFlight = promise;
    void promise.finally(() => {
      if (inFlight === promise) inFlight = null;
    });
    return promise;
  },
}));
