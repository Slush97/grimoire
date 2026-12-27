import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadEventData } from '../types/electron';
import type { AppSettings } from '../types/mod';

vi.mock('../i18n', () => ({ default: { t: (key: string) => key }, applyLanguagePreference: vi.fn() }));

import { listenForDownloadLibraryChanges } from './downloadLibrarySync';
import { useAppStore } from '../stores/appStore';
import { useCursorPackStore } from '../stores/cursorPackStore';

describe('app-level download library sync and cursorPackStore invalidation', () => {
  let listeners: Set<(data: DownloadEventData) => void>;
  let getCursorPacksMock: ReturnType<typeof vi.fn>;
  let loadModsSpy: ReturnType<typeof vi.fn>;
  const originalLoadMods = useAppStore.getState().loadMods;

  beforeEach(() => {
    listeners = new Set();
    getCursorPacksMock = vi.fn().mockResolvedValue({
      packs: [{ id: 'cursor-1', name: 'Cursor 1', files: [], active: false }],
      activeId: null,
    });
    loadModsSpy = vi.fn().mockResolvedValue(undefined);

    vi.stubGlobal('window', {
      electronAPI: {
        onDownloadComplete: (cb: (data: DownloadEventData) => void) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        getCursorPacks: getCursorPacksMock,
      },
    });

    useAppStore.setState({
      settings: { deadlockPath: '/deadlock', devMode: false } as unknown as AppSettings,
      modsLoaded: true,
      loadMods: loadModsSpy as unknown as typeof originalLoadMods,
    });
    useCursorPackStore.setState({ packs: [], activeId: null, loaded: false, busy: false });
  });

  afterEach(() => {
    useAppStore.setState({ loadMods: originalLoadMods });
    vi.unstubAllGlobals();
  });

  it('refreshes installed mods with afterCurrent and reloads cursor packs on any route when a download completes', async () => {
    const stop = listenForDownloadLibraryChanges();
    try {
      await useCursorPackStore.getState().load();
      expect(getCursorPacksMock).toHaveBeenCalledTimes(1);
      expect(useCursorPackStore.getState().loaded).toBe(true);

      // Simulate a download completing while on Settings/Profiles (no Installed/Browse/Locker mounted).
      for (const listener of listeners) {
        listener({ modId: 42, fileId: 99, jobId: 'job-1' } as DownloadEventData);
      }

      expect(loadModsSpy).toHaveBeenCalledExactlyOnceWith({ afterCurrent: true, silent: true });
      await vi.waitFor(() => expect(getCursorPacksMock).toHaveBeenCalledTimes(2));
    } finally {
      stop();
    }
  });

  it('invalidates cursorPackStore without eagerly fetching if it was not yet loaded', async () => {
    const stop = listenForDownloadLibraryChanges();
    try {
      expect(useCursorPackStore.getState().loaded).toBe(false);
      for (const listener of listeners) {
        listener({ modId: 42, fileId: 99, jobId: 'job-2' } as DownloadEventData);
      }
      expect(loadModsSpy).toHaveBeenCalledExactlyOnceWith({ afterCurrent: true, silent: true });
      expect(getCursorPacksMock).not.toHaveBeenCalled();
      expect(useCursorPackStore.getState().loaded).toBe(false);

      // Subsequent visit loads fresh cursor packs.
      await useCursorPackStore.getState().load();
      expect(getCursorPacksMock).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });

  it('schedules a replacement reload when downloads finish during an in-flight cursor-pack load or back-to-back', async () => {
    const resolvers: Array<(value: { packs: Array<{ id: string; name: string; files: string[]; active: boolean }>; activeId: string | null }) => void> = [];
    getCursorPacksMock.mockImplementation(
      () => new Promise((resolve) => {
        resolvers.push(resolve);
      }),
    );

    const stop = listenForDownloadLibraryChanges();
    try {
      // Start initial load (still in flight: loaded is false).
      const initialLoad = useCursorPackStore.getState().load();
      expect(getCursorPacksMock).toHaveBeenCalledTimes(1);
      expect(useCursorPackStore.getState().loaded).toBe(false);

      // Download 1 completes while initial load is in flight -> must schedule replacement read.
      for (const listener of listeners) {
        listener({ modId: 42, fileId: 100, jobId: 'job-race-1' } as DownloadEventData);
      }
      expect(getCursorPacksMock).toHaveBeenCalledTimes(2);

      // Download 2 completes immediately after -> must schedule a third read rather than dropping refresh.
      for (const listener of listeners) {
        listener({ modId: 43, fileId: 101, jobId: 'job-race-2' } as DownloadEventData);
      }
      expect(getCursorPacksMock).toHaveBeenCalledTimes(3);

      // Resolving the stale first two requests must not populate stale data or mark loaded.
      resolvers[0]({ packs: [], activeId: null });
      resolvers[1]({ packs: [{ id: 'stale', name: 'Stale', files: [], active: false }], activeId: null });
      await initialLoad;
      expect(useCursorPackStore.getState().loaded).toBe(false);

      // Resolving the latest request populates fresh packs.
      resolvers[2]({ packs: [{ id: 'fresh-pack', name: 'Fresh Pack', files: [], active: true }], activeId: 'fresh-pack' });
      await vi.waitFor(() => {
        expect(useCursorPackStore.getState().loaded).toBe(true);
        expect(useCursorPackStore.getState().packs.map((p) => p.id)).toEqual(['fresh-pack']);
      });
    } finally {
      stop();
    }
  });
});
