import type { DownloadEventData } from '../types/electron';
import { getActiveDeadlockPath } from './appSettings';
import { useAppStore } from '../stores/appStore';
import { useCursorPackStore } from '../stores/cursorPackStore';

interface DownloadCompletionApi {
  onDownloadComplete: (callback: (data: DownloadEventData) => void) => () => void;
}

/**
 * Persistent app-level listener for completed downloads. Ensures the installed
 * mod library and cursor pack store stay fresh even when a download finishes
 * while the user is on Settings, Profiles, or another route.
 */
export function listenForDownloadLibraryChanges(api?: DownloadCompletionApi): () => void {
  const targetApi = api ?? (typeof window !== 'undefined' ? window.electronAPI : undefined);
  if (!targetApi || typeof targetApi.onDownloadComplete !== 'function') {
    return () => {};
  }

  return targetApi.onDownloadComplete(() => {
    const appState = useAppStore.getState();
    if (getActiveDeadlockPath(appState.settings)) {
      void appState.loadMods({ afterCurrent: true, silent: true });
    } else if (appState.modsLoaded) {
      useAppStore.setState({ modsLoaded: false });
    }

    void useCursorPackStore.getState().invalidateAndReload();
  });
}
