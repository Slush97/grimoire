import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncProgressData } from '../types/electron';
import { listenForCatalogSyncChanges, useCatalogStore } from './catalogStore';

describe('catalogStore cross-route sync and cache wipe invalidation', () => {
  let localCount: number;
  let syncStatus: Record<string, { lastSync: number; count?: number }>;
  let syncing: boolean;
  let listeners: Set<(data: SyncProgressData) => void>;

  beforeEach(() => {
    localCount = 0;
    syncStatus = {};
    syncing = false;
    listeners = new Set();

    vi.stubGlobal('window', {
      electronAPI: {
        getLocalModCount: vi.fn(async () => localCount),
        getSyncStatus: vi.fn(async () => syncStatus),
        isSyncInProgress: vi.fn(async () => syncing),
        onSyncProgress: (cb: (data: SyncProgressData) => void) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        traceDiagnostic: vi.fn(),
      },
    });

    useCatalogStore.getState().invalidate();
  });

  afterEach(() => {
    useCatalogStore.getState().invalidate();
    vi.unstubAllGlobals();
  });

  it('updates shared catalog availability when sync finishes while Browse is unmounted', async () => {
    const stop = listenForCatalogSyncChanges();
    try {
      await useCatalogStore.getState().ensureLoaded('initial');
      expect(useCatalogStore.getState().hasLocalCache).toBe(false);
      expect(useCatalogStore.getState().syncedSections).toEqual([]);

      // Simulate background sync running and completing while user is on Settings.
      syncing = true;
      for (const listener of listeners) {
        listener({ phase: 'fetching', section: 'Mod' } as SyncProgressData);
      }
      expect(useCatalogStore.getState().catalogSyncing).toBe(true);

      localCount = 500;
      syncStatus = { Mod: { lastSync: Date.now(), count: 500 } };
      syncing = false;
      for (const listener of listeners) {
        listener({ phase: 'complete', section: 'Mod' } as SyncProgressData);
      }

      await vi.waitFor(() => {
        expect(useCatalogStore.getState().hasLocalCache).toBe(true);
        expect(useCatalogStore.getState().syncedSections).toEqual(['Mod']);
        expect(useCatalogStore.getState().catalogSyncing).toBe(false);
        expect(useCatalogStore.getState().dirty).toBe(false);
      });
    } finally {
      stop();
    }
  });

  it('clears cached availability on invalidate (maintenance wipe) so returning to Browse refreshes', async () => {
    localCount = 500;
    syncStatus = { Mod: { lastSync: Date.now(), count: 500 } };
    await useCatalogStore.getState().refresh('initial');
    expect(useCatalogStore.getState().hasLocalCache).toBe(true);

    // MaintenanceSection wipes cache and invalidates shared catalog state.
    localCount = 0;
    syncStatus = {};
    useCatalogStore.getState().invalidate();
    expect(useCatalogStore.getState().hasLocalCache).toBe(false);
    expect(useCatalogStore.getState().dirty).toBe(true);

    await useCatalogStore.getState().ensureLoaded('return-to-browse');
    expect(useCatalogStore.getState().hasLocalCache).toBe(false);
    expect(useCatalogStore.getState().syncedSections).toEqual([]);
    expect(useCatalogStore.getState().catalogChecked).toBe(true);
    expect(useCatalogStore.getState().dirty).toBe(false);
  });
});
