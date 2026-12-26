import { Suspense, useEffect, useState } from 'react';
import { useTranslation, Trans } from 'react-i18next';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import Sidebar from './Sidebar';
import WelcomeModal from './WelcomeModal';
import SyncIndicator from './SyncIndicator';
import DownloadQueueIndicator from './DownloadQueueIndicator';
import { ModUpdateNotices, ModUpdateReplacementHost } from './mods/ModUpdatesHost';
import { listenForModUpdates, useModUpdatesStore } from '../stores/modUpdatesStore';
import { getDownloadQueueActivitySnapshot } from '../lib/downloadActivity';
import AppUpdateBanner from './AppUpdateBanner';
import { ConfirmModal } from './common/PageComponents';
import { ToastStack } from './common/ToastStack';
import { showToast } from '../stores/toastStore';
import { getSettings } from '../lib/api';
import { useGameinfoStore } from '../stores/gameinfoStore';
import GameinfoBanner from './GameinfoBanner';
import { ModSafetyBanner } from './ModSafety';
import { CrashAdvisoryHost } from './CrashAdvisories';
import { getActiveDeadlockPath } from '../lib/appSettings';
import { applyAccentColor } from '../lib/accentColor';
import { applyBackgroundGradient } from '../lib/backgroundGradient';
import { applyTheme } from '../lib/applyTheme';
import { useAppStore } from '../stores/appStore';
import { useCategoryStore } from '../stores/categoryStore';
import type {
  OneClickSuspiciousFilesData,
  MultiVpkPickData,
  ForgeInstallRequestData,
} from '../types/electron';
import MultiVpkPickerModal from './MultiVpkPickerModal';
import ForgeInstallModal from './ForgeInstallModal';
import ImportCustomModsModal from './ImportCustomModsModal';
import type { ImportCustomModResult } from '../lib/api';
import DiscordPresence from './DiscordPresence';
import { RequirementsHost } from './requirements/RequirementsHost';
import { InstalledIssuesController } from './installed/InstalledIssuesController';
import { LockerViewerHost } from './locker/LockerViewerHost';

export default function Layout() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(listenForModUpdates, []);
  // Keyed on the top-level route only, so sub-routes (/locker/<hero>, /settings/<section>)
  // swap content in place instead of remounting the whole page.
  const outletKey = location.pathname.split('/')[1];
  const [showWelcome, setShowWelcome] = useState(false);
  const [loading, setLoading] = useState(true);
  // Normal one-click download progress is handled by DownloadQueueIndicator.
  // This only catches failures before a download can be queued.
  const [suspiciousPrompt, setSuspiciousPrompt] = useState<OneClickSuspiciousFilesData | null>(null);
  const [multiVpkPrompt, setMultiVpkPrompt] = useState<MultiVpkPickData | null>(null);
  // A DeadlockForge install awaiting the user's confirmation. Only ever one at
  // a time: the bridge drops extra requests while one is outstanding, so a page
  // cannot stack prompts to fish for a stray click.
  const [forgePrompt, setForgePrompt] = useState<ForgeInstallRequestData | null>(null);
  // Opt-in prompt for the DeadlockForge bridge, raised when the site asks
  // Grimoire to start and the feature is still switched off.
  const [forgeEnablePrompt, setForgeEnablePrompt] = useState(false);
  // Shown when GameBanana starts returning 429s (the main process debounces the
  // event so a burst of rejected requests surfaces one warning, not a flood).

  // Re-theme the app whenever the stored accent color changes. We pull
  // settings into the global store on mount so the value is available before
  // any page renders — otherwise the first paint flashes the default orange
  // even when the user has picked a different accent.
  const accentColor = useAppStore((s) => s.settings?.accentColor);
  const backgroundGradient = useAppStore((s) => s.settings?.backgroundGradient);
  const wallpaper = useAppStore((s) => s.appearanceImages.wallpaper);
  const wallpaperOpacity = useAppStore((s) => s.settings?.wallpaperOpacity ?? 34);
  const wallpaperBlur = useAppStore((s) => s.settings?.wallpaperBlur ?? 0);
  const wallpaperOverlay = useAppStore((s) => s.settings?.wallpaperOverlay ?? 48);
  const theme = useAppStore((s) => s.settings?.theme);
  const loadStoreSettings = useAppStore((s) => s.loadSettings);
  const loadAppearanceImages = useAppStore((s) => s.loadAppearanceImages);
  const activeDeadlockPath = useAppStore((s) => getActiveDeadlockPath(s.settings));

  // Batch local import. Hosted here rather than on Installed because that page
  // early-returns an empty state with no mods: a first-ever import flips it to
  // non-empty mid-batch, which would unmount the dialog and throw away the rows
  // a partly-failed batch still needs in order to retry just the leftovers.
  const batchImportOpen = useAppStore((s) => s.batchImportOpen);
  const batchImportPendingPaths = useAppStore((s) => s.batchImportPendingPaths);
  const consumeBatchImportPaths = useAppStore((s) => s.consumeBatchImportPaths);
  const setBatchImportBusy = useAppStore((s) => s.setBatchImportBusy);
  const closeBatchImport = useAppStore((s) => s.closeBatchImport);
  const importCustomMods = useAppStore((s) => s.importCustomMods);
  useEffect(() => {
    loadStoreSettings();
    loadAppearanceImages();
  }, [loadStoreSettings, loadAppearanceImages]);
  useEffect(() => {
    if (activeDeadlockPath) {
      const state = useAppStore.getState();
      void state.loadMods({ silent: state.modsLoaded });
    }
  }, [activeDeadlockPath]);
  useEffect(() => window.electronAPI.onGamebananaCategoriesChanged((model) => {
    const categories = useCategoryStore.getState();
    void categories.load(model, { afterCurrent: true }).catch(() => {});
    const state = useAppStore.getState();
    if (getActiveDeadlockPath(state.settings)) {
      void state.loadMods({ afterCurrent: true, silent: true });
    }
  }), []);
  useEffect(() => {
    applyAccentColor(accentColor);
  }, [accentColor]);
  useEffect(() => {
    applyBackgroundGradient(backgroundGradient);
  }, [backgroundGradient]);
  // main.tsx seeds the theme attribute from the preload before first paint, so
  // hold off until settings actually arrive: applying the undefined value here
  // would strip the seed and reintroduce the startup flash.
  useEffect(() => {
    if (theme === undefined) return;
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    const checkFirstRun = async () => {
      try {
        const settings = await getSettings();
        const activePath = getActiveDeadlockPath(settings);
        if (activePath) await useGameinfoStore.getState().refresh();
        if (!settings.hasCompletedSetup) {
          setShowWelcome(true);
        } else {
          // Auto-sync if database needs it (first launch or stale data).
          // Otherwise still top up the head of each section: the full sync only
          // fires past a 24h staleness threshold, so without this a user who
          // opens Grimoire daily browses a mirror that is always a day behind
          // (visible to anyone whose filters route to the local catalog, which
          // includes everyone with a hidden creator).
          const needsSync = await window.electronAPI.needsSync();
          if (needsSync) {
            console.log('[Layout] Database needs sync, starting in background...');
            window.electronAPI.syncAllMods().catch(err => {
              console.error('[Layout] Background sync failed:', err);
            });
          } else {
            window.electronAPI.refreshCatalogHead().catch(err => {
              console.error('[Layout] Catalog head refresh failed:', err);
            });
          }
        }
      } catch (err) {
        console.error('Failed to check first-run status:', err);
      } finally {
        setLoading(false);
      }
    };

    checkFirstRun();
  }, []);

  // Silent mod refresh when the window regains focus. Covers the case where
  // the user drops a VPK into addons/ from a file manager while Grimoire is
  // in the background — alt-tabbing back triggers a re-scan so the new file
  // shows up without forcing a navigation. Throttled so rapid focus/blur
  // (some WMs flicker on tooltip hover) doesn't spam the backend.
  useEffect(() => {
    let lastRun = 0;
    const onFocus = () => {
      const state = useAppStore.getState();
      if (!getActiveDeadlockPath(state.settings)) return;
      if (state.modsLoading) return;
      const updates = useModUpdatesStore.getState();
      const downloads = getDownloadQueueActivitySnapshot();
      // Completed jobs refresh the library. Refocusing mid-transfer should not
      // start another full scan alongside that work, especially for large libraries.
      if (updates.submittingModIds.size > 0 || updates.state.preparing ||
        (updates.state.busy && (downloads.current || downloads.queue.length > 0 || downloads.requested.length > 0))) return;
      const now = Date.now();
      if (now - lastRun < 1500) return;
      lastRun = now;
      state.loadMods({ silent: true });
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  useEffect(() => {
    const unsubscribe = window.electronAPI.onOneClickInstall((data) => {
      if (data.error) {
        showToast(`${data.modName ?? 'mod'}: ${data.error}`, { tone: 'error', duration: 8000 });
        return;
      }
      navigate('/');
    });
    return unsubscribe;
  }, [navigate]);

  useEffect(() => {
    const unsubscribe = window.electronAPI.onOneClickSuspiciousFiles((data) => {
      setSuspiciousPrompt(data);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    const unsubscribe = window.electronAPI.onMultiVpkPick((data) => {
      setMultiVpkPrompt(data);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    const unsubscribe = window.electronAPI.onForgeInstallRequest((data) => {
      setForgePrompt(data);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    const unsubscribe = window.electronAPI.onForgeEnableRequest(() => {
      setForgeEnablePrompt(true);
    });
    return unsubscribe;
  }, []);

  useEffect(
    () => window.electronAPI.onModVdataChecked(() => {
      void useAppStore.getState().loadMods({ force: true, silent: true });
    }),
    []
  );

  // Surface GameBanana rate limiting app-wide. The heavy "Fix Unknown"
  // auto-detect is the usual trigger, but any tab can hit it, so the warning
  // lives here rather than inside one page.
  useEffect(() => {
    const unsubscribe = window.electronAPI.onGameBananaRateLimited(() => {
      showToast(t('layout.rateLimited'), {
        tone: 'warning',
        duration: 8000,
        dismissable: true,
      });
    });
    return unsubscribe;
  }, [t]);

  const respondToSuspicious = async (accepted: boolean) => {
    if (!suspiciousPrompt) return;
    await window.electronAPI.respondToOneClickSuspiciousFiles(
      suspiciousPrompt.requestId,
      accepted
    );
    setSuspiciousPrompt(null);
  };

  const respondToMultiVpk = async (selected: string[] | null) => {
    if (!multiVpkPrompt) return;
    await window.electronAPI.respondToMultiVpkPick(multiVpkPrompt.requestId, selected);
    setMultiVpkPrompt(null);
  };

  const respondToForgeInstall = async (accepted: boolean) => {
    if (!forgePrompt) return;
    await window.electronAPI.respondToForgeInstall(forgePrompt.requestId, accepted);
    setForgePrompt(null);
  };

  const respondToForgeEnable = async (accepted: boolean) => {
    await window.electronAPI.respondToForgeEnable(accepted);
    setForgeEnablePrompt(false);
    if (accepted) {
      // Pull the saved setting back into the store so the Settings toggle and
      // the status line agree with what just happened.
      const settings = await getSettings();
      useAppStore.setState({ settings });
    }
  };

  // Summary toast for a finished batch. The dialog keeps the failed rows and
  // their per-row reasons; this is the at-a-glance count, and the only feedback
  // at all when every source landed and the dialog closed itself.
  const reportBatchImport = (results: ImportCustomModResult[]) => {
    const imported = results.reduce((total, r) => total + (r.ok ? r.imported : 0), 0);
    const failed = results.filter((r) => !r.ok);
    if (imported > 0) {
      showToast(t('installed.batchImport.importedToast', { count: imported }), { tone: 'success' });
    }
    if (failed.length > 0) {
      showToast(
        t('installed.batchImport.failedToast', {
          count: failed.length,
          error: failed[0].error ?? '',
        }),
        { tone: 'error', duration: 9000 }
      );
    }
  };

  const handleSetupComplete = async () => {
    try {
      const settings = await getSettings();
      // Through the store, so the Sidebar's launch update check sees the flag.
      await useAppStore.getState().saveSettings({ ...settings, hasCompletedSetup: true });
      setShowWelcome(false);
      // Navigate to Browse tab after first-time setup
      navigate('/browse');
      // Start initial database sync in background
      console.log('[Layout] First setup complete, starting initial sync...');
      window.electronAPI.syncAllMods().catch(err => {
        console.error('[Layout] Initial sync failed:', err);
      });
    } catch (err) {
      console.error('Failed to save setup completion:', err);
    }
  };

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-bg-primary">
        <Loader2 className="w-8 h-8 animate-spin text-accent" />
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col">
      {wallpaper && wallpaperOpacity > 0 && (
        <>
          {wallpaper.startsWith('data:video/') ? (
            <video
              aria-hidden
              autoPlay
              muted
              loop
              playsInline
              className="pointer-events-none fixed -inset-6 z-0 h-[calc(100%+3rem)] w-[calc(100%+3rem)] object-cover"
              src={wallpaper}
              style={{ opacity: Math.max(0, Math.min(100, wallpaperOpacity)) / 100, filter: `blur(${Math.max(0, Math.min(20, wallpaperBlur))}px)` }}
            />
          ) : (
            <div
              aria-hidden
              className="pointer-events-none fixed -inset-6 z-0"
              style={{ backgroundImage: `url("${wallpaper}")`, backgroundSize: 'cover', backgroundPosition: 'center', backgroundRepeat: 'no-repeat', opacity: Math.max(0, Math.min(100, wallpaperOpacity)) / 100, filter: `blur(${Math.max(0, Math.min(20, wallpaperBlur))}px)` }}
            />
          )}
          <div aria-hidden className="pointer-events-none fixed inset-0 z-0 bg-black" style={{ opacity: Math.max(0, Math.min(85, wallpaperOverlay)) / 100 }} />
        </>
      )}
      {/* Ambient corner glow. Always mounted and driven purely by CSS vars (empty
          when no gradient is picked), so Settings can live-preview a color while
          dragging the picker. `main` stays transparent for it: body already
          paints the same bg-primary base underneath. */}
      <div
        aria-hidden
        className="pointer-events-none fixed inset-0 z-0"
        style={{ background: 'var(--app-bg-glow, none)', opacity: 'var(--app-bg-glow-opacity, 0)' }}
      />
      <div className="relative z-10 flex min-h-0 flex-1">
      {/* Headless: drives opt-in Discord Rich Presence from the active route. */}
      <DiscordPresence />
      <CrashAdvisoryHost />
      <LockerViewerHost />
      <Sidebar />
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <GameinfoBanner />
        <AppUpdateBanner />
        <ModSafetyBanner />
        <Suspense fallback={null}>
          <div key={outletKey} data-app-content-viewport className="min-h-0 flex-1 overflow-auto animate-fade-in [scrollbar-gutter:stable]">
            <Outlet />
          </div>
        </Suspense>
      </main>
      </div>
      {/* Status indicators stack in the bottom-right corner. */}
      <div className="fixed bottom-4 right-4 z-50 flex flex-col items-end gap-2">
        <ModUpdateNotices />
        <DownloadQueueIndicator />
        <SyncIndicator />
      </div>
      <ToastStack />
      <ModUpdateReplacementHost />
      <ConfirmModal
        isOpen={!!suspiciousPrompt}
        title={t('layout.suspicious.title')}
        variant="danger"
        confirmLabel={t('layout.suspicious.installAnyway')}
        cancelLabel={t('common.actions.cancel')}
        onConfirm={() => respondToSuspicious(true)}
        onCancel={() => respondToSuspicious(false)}
        message={
          suspiciousPrompt ? (
            <div className="space-y-3">
              <p>
                <Trans
                  i18nKey="layout.suspicious.body"
                  values={{ modName: suspiciousPrompt.modName }}
                  components={{ name: <span className="font-semibold text-text-primary" /> }}
                />
              </p>
              <ul className="max-h-40 overflow-y-auto rounded-sm border border-border bg-bg-tertiary px-3 py-2 text-xs font-mono text-yellow-200">
                {suspiciousPrompt.files.slice(0, 30).map((f) => (
                  <li key={f}>{f}</li>
                ))}
                {suspiciousPrompt.files.length > 30 && (
                  <li className="text-text-secondary">
                    {t('layout.suspicious.andMore', { count: suspiciousPrompt.files.length - 30 })}
                  </li>
                )}
              </ul>
              <p className="text-xs">
                <Trans
                  i18nKey="layout.suspicious.extractsNote"
                  components={{ code: <code className="rounded bg-bg-tertiary px-1" /> }}
                />
              </p>
            </div>
          ) : null
        }
      />
      <ConfirmModal
        isOpen={forgeEnablePrompt}
        title={t('forge.enable.title')}
        confirmLabel={t('forge.enable.confirm')}
        cancelLabel={t('forge.enable.decline')}
        onConfirm={() => respondToForgeEnable(true)}
        onCancel={() => respondToForgeEnable(false)}
        message={
          <div className="space-y-2">
            <p>{t('forge.enable.body')}</p>
            <p className="text-xs">{t('forge.enable.note')}</p>
          </div>
        }
      />
      {forgePrompt && (
        <ForgeInstallModal
          key={forgePrompt.requestId}
          data={forgePrompt}
          needsGamePath={!getActiveDeadlockPath(useAppStore.getState().settings)}
          onRespond={respondToForgeInstall}
        />
      )}
      {multiVpkPrompt && (
        <MultiVpkPickerModal
          key={multiVpkPrompt.requestId}
          data={multiVpkPrompt}
          onConfirm={(selected) => respondToMultiVpk(selected)}
          onCancel={() => respondToMultiVpk(null)}
        />
      )}
      {batchImportOpen && (
        <ImportCustomModsModal
          onClose={closeBatchImport}
          onImport={importCustomMods}
          onFinished={reportBatchImport}
          pendingPaths={batchImportPendingPaths}
          onConsumedPaths={consumeBatchImportPaths}
          onSubmittingChange={setBatchImportBusy}
        />
      )}
      <InstalledIssuesController />
      <RequirementsHost />
      {showWelcome && <WelcomeModal onComplete={handleSetupComplete} />}
    </div>
  );
}
