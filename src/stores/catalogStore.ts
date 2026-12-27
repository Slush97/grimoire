import { create } from 'zustand';
import type { SyncProgressData } from '../types/electron';

// Row count below which the local catalog mirror is treated as unusable.
export const LOCAL_CACHE_MIN_ROWS = 100;

interface CatalogState {
  hasLocalCache: boolean;
  catalogSyncing: boolean;
  catalogChecked: boolean;
  syncedSections: string[];
  dirty: boolean;
  refresh: (reason?: string) => Promise<void>;
  ensureLoaded: (reason?: string) => Promise<void>;
  invalidate: () => void;
  setCatalogSyncing: (inProgress: boolean) => void;
}

let generation = 0;
let inFlight: { generation: number; promise: Promise<void> } | null = null;

function traceCatalog(message: string): void {
  try {
    window.electronAPI?.traceDiagnostic?.('Browse', message);
  } catch {
    // Tracing must never break catalog checks.
  }
}

export const useCatalogStore = create<CatalogState>((set, get) => ({
  hasLocalCache: false,
  catalogSyncing: false,
  catalogChecked: false,
  syncedSections: [],
  dirty: true,

  invalidate: () => {
    generation += 1;
    inFlight = null;
    set({
      hasLocalCache: false,
      catalogSyncing: false,
      catalogChecked: false,
      syncedSections: [],
      dirty: true,
    });
  },

  setCatalogSyncing: (inProgress) => {
    set((state) => (
      state.catalogSyncing === inProgress && !inProgress
        ? state
        : { catalogSyncing: inProgress, dirty: inProgress ? true : state.dirty }
    ));
  },

  refresh: async (reason = 'refresh') => {
    if (inFlight && inFlight.generation === generation) {
      return inFlight.promise;
    }

    const reqGen = ++generation;
    const promise = (async () => {
      try {
        const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
        if (!api) return;
        const [count, status, inProgress] = await Promise.all([
          api.getLocalModCount(),
          api.getSyncStatus(),
          typeof api.isSyncInProgress === 'function'
            ? api.isSyncInProgress().catch(() => get().catalogSyncing)
            : Promise.resolve(get().catalogSyncing),
        ]);
        if (reqGen !== generation) return;
        const ready = count >= LOCAL_CACHE_MIN_ROWS;
        const synced = Object.keys(status).filter((key) => (status[key]?.lastSync ?? 0) > 0);
        set((prev) => ({
          hasLocalCache: ready,
          syncedSections: prev.syncedSections.join() === synced.join() ? prev.syncedSections : synced,
          catalogSyncing: inProgress,
          catalogChecked: true,
          dirty: false,
        }));
        traceCatalog(
          `catalog check (${reason}): count=${count} threshold=${LOCAL_CACHE_MIN_ROWS} ready=${ready} synced=${synced.join(',')}`,
        );
      } catch (err) {
        if (reqGen !== generation) return;
        set({
          hasLocalCache: false,
          syncedSections: [],
          catalogChecked: true,
          dirty: true,
        });
        traceCatalog(`catalog check (${reason}) failed: ${String(err)}`);
      }
    })();

    inFlight = { generation: reqGen, promise };
    void promise.finally(() => {
      if (inFlight?.promise === promise) inFlight = null;
    });
    return promise;
  },

  ensureLoaded: async (reason = 'ensure') => {
    const state = get();
    if (state.catalogChecked && !state.dirty) return;
    await state.refresh(reason);
  },
}));

type SyncProgressApi = {
  onSyncProgress: (callback: (data: SyncProgressData) => void) => () => void;
};

let syncListenerCount = 0;
let stopSyncListener: (() => void) | null = null;
let boundSyncApi: SyncProgressApi | null = null;

/**
 * Shared ref-counted listener for catalog sync progress. Mounted at App root
 * so sync completion updates shared catalog availability even while Browse is
 * unmounted, and also safely callable from Browse in isolated component tests.
 */
export function listenForCatalogSyncChanges(api?: SyncProgressApi): () => void {
  const targetApi = api ?? (typeof window !== 'undefined' ? window.electronAPI : undefined);
  if (!targetApi || typeof targetApi.onSyncProgress !== 'function') {
    return () => {};
  }

  // If a test swaps window.electronAPI between runs, rebind cleanly.
  if (boundSyncApi && boundSyncApi !== targetApi) {
    stopSyncListener?.();
    stopSyncListener = null;
    syncListenerCount = 0;
    boundSyncApi = null;
  }

  if (syncListenerCount === 0) {
    boundSyncApi = targetApi;
    stopSyncListener = targetApi.onSyncProgress((data) => {
      const store = useCatalogStore.getState();
      if (data.phase === 'fetching') {
        store.setCatalogSyncing(true);
        return;
      }
      // Force a fresh generation check so a terminal phase supersedes any earlier read.
      generation += 1;
      inFlight = null;
      void store.refresh(`sync ${data.phase} ${data.section}`);
    });
  }
  syncListenerCount += 1;

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    syncListenerCount = Math.max(0, syncListenerCount - 1);
    if (syncListenerCount === 0) {
      stopSyncListener?.();
      stopSyncListener = null;
      boundSyncApi = null;
    }
  };
}
