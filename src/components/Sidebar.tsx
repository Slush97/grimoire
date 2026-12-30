import { useEffect, useState, useMemo, useCallback, useRef, useLayoutEffect, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Boxes,
  Compass,
  Globe2,
  Server,
  Vault,
  Hammer,
  Target,
  ScrollText,
  Activity,
  Blend,
  BookMarked,
  Settings2,
  AlertTriangle,
  ArrowRight,
  ArrowRightLeft,
  Download,
  Play,
  Wand2,
  RotateCcw,
  Loader2,
  Menu,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  getGameRunningStatus,
  getVanillaStashStatus,
  launchModded,
  launchVanilla,
  onVanillaRestoreComplete,
  restoreVanillaStash,
  socialListProfiles,
  stopGame,
  type VanillaStashStatus,
  type VanillaRestoreResult,
} from '../lib/api';
import { useConflictsStore } from '../stores/conflictsStore';

import { shouldBlurNsfw } from '../lib/appSettings';
import { getAssetPath } from '../lib/assetPath';
import {
  advanceDiscoverLastSeen,
  countUnseenProfiles,
  newestProfileCreatedAt,
  readDiscoverLastSeen,
  shouldCheckDiscoverBadgeOnStart,
  writeDiscoverLastSeen,
} from '../lib/discoverNotifications';
import { rollMemeTooltip } from '../lib/easterEggs';
import { DEFAULT_SIDEBAR_HERO, getSidebarHeroImageStyle, getHeroRenderPath, resolveAppearanceBg } from '../lib/lockerUtils';
import { useAppStore } from '../stores/appStore';
import { usePerformanceDraftStore, type PendingPerformanceDraft } from '../stores/performanceDraftStore';
import PerformanceLaunchDialog from './performance/PerformanceLaunchDialog';
import UpdateModal from './UpdateModal';
import { CrashLaunchIndicator } from './CrashAdvisories';
import { useCrashLaunchSuspect } from '../stores/crashAdvisoryStore';
import Tx from './translation/Tx';
import { knockOnLogo } from '../lib/loaderToy';
import { SidebarActiveBackdrop, SurfaceBackdrop } from './sidebar/surfaceArt';

const COLLAPSED_KEY = 'grimoire:sidebar-collapsed';
const LAUNCH_MODE_KEY = 'grimoire:launch-mode';
const LABEL_TRANSITION_MS = 180;
const PREVIEW_VOLUME_HIDE_DELAY_MS = 60 * 1000;
const GRIMOIRE_TITLE_ICON = getAssetPath('/grimoire-title-icon.svg');
const LAUNCH_MODDED_BG = getAssetPath('/locker/launch-modded-bg.webp');
const LAUNCH_VANILLA_BG = getAssetPath('/locker/launch-vanilla-bg.jpg');
const PREVIEW_VOLUME_BG = getAssetPath('/sidebar/preview-volume-bg.jpg');

function readCollapsedPreference(): boolean {
  if (typeof window === 'undefined') return false;
  return localStorage.getItem(COLLAPSED_KEY) === '1';
}

// Which mode the single dual-use launch button fires (issue: unify launch
// buttons). Persisted like the collapse preference; defaults to modded.
type LaunchMode = 'modded' | 'vanilla';

function readLaunchModePreference(): LaunchMode {
  if (typeof window === 'undefined') return 'modded';
  return localStorage.getItem(LAUNCH_MODE_KEY) === 'vanilla' ? 'vanilla' : 'modded';
}

function writeSidebarWidthVariable(collapsed: boolean): void {
  if (typeof document === 'undefined') return;
  document.documentElement.style.setProperty(
    '--grimoire-sidebar-width',
    collapsed ? '4rem' : '14rem'
  );
}

function formatBadgeCount(count: number): string {
  return count > 999 ? '999+' : String(count);
}

function GrimoireTitleIcon() {
  return (
    <img
      src={GRIMOIRE_TITLE_ICON}
      alt=""
      aria-hidden
      draggable={false}
      className="h-6 w-6 flex-shrink-0 opacity-90 light:invert"
    />
  );
}

export default function Sidebar() {
  const { t } = useTranslation();
  const conflictCount = useConflictsStore((state) => state.conflictCount);
  const [discoverNotificationCount, setDiscoverNotificationCount] = useState(0);
  const [appVersion, setAppVersion] = useState('');
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const settings = useAppStore((state) => state.settings);
  const appearanceImages = useAppStore((state) => state.appearanceImages);
  const mods = useAppStore((state) => state.mods);
  const loadMods = useAppStore((state) => state.loadMods);
  const runLaunchShuffle = useAppStore((state) => state.runLaunchShuffle);
  const soundVolume = useAppStore((state) => state.soundVolume);
  const setSoundVolume = useAppStore((state) => state.setSoundVolume);
  const previewAudioPlaying = useAppStore((state) => state.previewAudioPlaying);
  const navigate = useNavigate();
  const location = useLocation();

  const installedCount = mods.length;

  const [stashStatus, setStashStatus] = useState<VanillaStashStatus>({ active: false });
  const stashStatusRef = useRef(stashStatus);
  const [launchPending, setLaunchPending] = useState<'modded' | 'vanilla' | null>(null);
  const draftBusy = usePerformanceDraftStore(s => s.pending && s.busy);
  const [launchMode, setLaunchMode] = useState<LaunchMode>(readLaunchModePreference);
  const [gameRunning, setGameRunning] = useState(false);
  const gameRunningRef = useRef(gameRunning);
  const [stopPending, setStopPending] = useState(false);
  const [restorePending, setRestorePending] = useState(false);
  // Toasts can carry an optional action button (used for "Enable" after a
  // fresh download and "Re-enable" after a sibling auto-disable). The action
  // closes the toast when invoked.
  const [toast, setToast] = useState<{
    kind: 'info' | 'error';
    text: string;
    action?: { label: string; onClick: () => void | Promise<void> };
  } | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  // One-shot "spin into place" for the Settings gear on click. Cleared on
  // animationend so a re-click can restart it. Hover does a lighter rotate via
  // CSS; this is the punchier nav-commit flourish.
  const [gearSpinning, setGearSpinning] = useState(false);

  // Persisted via localStorage so it survives reloads without round-tripping
  // through the main-process settings file. This is pure UI state.
  const [collapsed, setCollapsed] = useState<boolean>(readCollapsedPreference);
  const [memeTooltip, setMemeTooltip] = useState<{ to: string; text: string } | null>(null);
  const [labelsVisible, setLabelsVisible] = useState<boolean>(() => !readCollapsedPreference());
  const [labelMounted, setLabelMounted] = useState<boolean>(() => !readCollapsedPreference());
  const [showPreviewVolume, setShowPreviewVolume] = useState(false);
  const collapseTimerRef = useRef<number | null>(null);
  const previewVolumeHideTimerRef = useRef<number | null>(null);
  const labelFrameRef = useRef<number | null>(null);
  const asideRef = useRef<HTMLElement | null>(null);
  const navScrollRef = useRef<HTMLElement | null>(null);
  const navListRef = useRef<HTMLUListElement | null>(null);
  const navItemRefs = useRef<Array<HTMLLIElement | null>>([]);
  const settingsItemRef = useRef<HTMLButtonElement | null>(null);
  // Measured relative to the <aside> (not the nav list) so the single sliding
  // highlight can travel between a nav tab and the footer Settings button, which
  // live in different containers with different padding. Hence left/width too.
  const [activeNavMetrics, setActiveNavMetrics] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
  } | null>(null);

  const clearCollapseTimer = useCallback(() => {
    if (collapseTimerRef.current !== null) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
    if (labelFrameRef.current !== null) {
      window.cancelAnimationFrame(labelFrameRef.current);
      labelFrameRef.current = null;
    }
  }, []);

  const clearPreviewVolumeHideTimer = useCallback(() => {
    if (previewVolumeHideTimerRef.current !== null) {
      window.clearTimeout(previewVolumeHideTimerRef.current);
      previewVolumeHideTimerRef.current = null;
    }
  }, []);

  const toggleCollapsed = useCallback(() => {
    clearCollapseTimer();
    if (collapsed) {
      writeSidebarWidthVariable(false);
      setCollapsed(false);
      setLabelMounted(true);
      setLabelsVisible(false);
      labelFrameRef.current = window.requestAnimationFrame(() => {
        labelFrameRef.current = window.requestAnimationFrame(() => {
          setLabelsVisible(true);
          labelFrameRef.current = null;
        });
      });
    } else {
      writeSidebarWidthVariable(true);
      setLabelMounted(true);
      setLabelsVisible(false);
      setCollapsed(true);
      collapseTimerRef.current = window.setTimeout(() => {
        setLabelMounted(false);
        collapseTimerRef.current = null;
      }, LABEL_TRANSITION_MS);
    }
  }, [clearCollapseTimer, collapsed]);

  useEffect(() => clearCollapseTimer, [clearCollapseTimer]);

  useEffect(() => {
    clearPreviewVolumeHideTimer();
    if (previewAudioPlaying) {
      setShowPreviewVolume(true);
      return clearPreviewVolumeHideTimer;
    }
    if (showPreviewVolume) {
      previewVolumeHideTimerRef.current = window.setTimeout(() => {
        setShowPreviewVolume(false);
        previewVolumeHideTimerRef.current = null;
      }, PREVIEW_VOLUME_HIDE_DELAY_MS);
    }
    return clearPreviewVolumeHideTimer;
  }, [clearPreviewVolumeHideTimer, previewAudioPlaying, showPreviewVolume]);

  const labelTransitionClass = `sidebar-collapsible-label ${
    labelsVisible ? 'sidebar-collapsible-label--visible' : 'sidebar-collapsible-label--hidden'
  }`;
  const titleTransitionClass = `sidebar-title-text ${
    labelsVisible ? 'sidebar-title-text--visible' : 'sidebar-title-text--hidden'
  }`;
  const navLabelClass = `flex-1 ${labelTransitionClass}`;
  const actionLabelClass = `flex-1 text-left ${labelTransitionClass}`;
  const crashSuspect = useCrashLaunchSuspect();
  const actionIconClass = 'flex h-full w-10 flex-shrink-0 items-center justify-center';
  // Resolve each customizable surface's background (issue: unify launcher
  // backgrounds). resolveAppearanceBg owns the default + legacy fallback rules.
  const launchModdedBg = resolveAppearanceBg(settings, 'launchModded');
  const launchVanillaBg = resolveAppearanceBg(settings, 'launchVanilla');
  const volumeBg = resolveAppearanceBg(settings, 'volume');
  const activeTabBg = resolveAppearanceBg(settings, 'activeTab');
  // The active-tab highlight either paints an image (a framed/baked surface, or a
  // live hero render) or the plain accent glow (default). A baked image wins for
  // any kind; otherwise a hero render; otherwise null keeps the accent-border state.
  const activeTabBaked = appearanceImages.activeTab ?? null;
  const sidebarHeroHighlightSrc =
    activeTabBaked ??
    (activeTabBg.kind === 'hero' ? getHeroRenderPath(activeTabBg.hero ?? DEFAULT_SIDEBAR_HERO) : null);
  const sidebarHeroImageStyle: CSSProperties =
    !activeTabBaked && activeTabBg.kind === 'hero'
      ? getSidebarHeroImageStyle(activeTabBg.hero ?? DEFAULT_SIDEBAR_HERO)
      : { objectPosition: 'center' };
  const settingsActive = location.pathname.startsWith('/settings');
  const discoverActive = location.pathname.startsWith('/discover');

  useLayoutEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
    } catch { /* quota / private mode */ }
    writeSidebarWidthVariable(collapsed);
  }, [collapsed]);

  const refreshStashStatus = useCallback(async () => {
    let next: VanillaStashStatus;
    try {
      next = await getVanillaStashStatus();
    } catch {
      next = { active: false };
    }
    // Polling usually returns the same status. Skip the setter entirely so
    // unchanged ticks do not schedule React work, even with other pending state.
    const prev = stashStatusRef.current;
    if (
      prev.active === next.active &&
      prev.startedAt === next.startedAt &&
      prev.modCount === next.modCount
    ) return;
    stashStatusRef.current = next;
    setStashStatus(next);
  }, []);

  const refreshGameStatus = useCallback(async () => {
    try {
      const status = await getGameRunningStatus();
      useAppStore.getState().setLoadedGameModIds(status.lockedModIds);
      if (gameRunningRef.current === status.running) return;
      gameRunningRef.current = status.running;
      setGameRunning(status.running);
    } catch (error) {
      console.warn('[launch] Failed to refresh game status:', error);
    }
  }, []);

  useEffect(() => {
    window.electronAPI.updater.getVersion().then(v => setAppVersion(`v${v}`)).catch(() => setAppVersion('v???'));
    window.electronAPI.updater.getStatus().then(status => {
      if (status) setUpdateAvailable(status.downloaded || (status.available && !status.olderStable));
    });
    const unsub = window.electronAPI.updater.onStatus((status) => {
      setUpdateAvailable(status.downloaded || (status.available && !status.olderStable));
    });
    return unsub;
  }, []);

  // A fresh install waits for the welcome screen, which offers the same switch.
  const autoCheckAppUpdates = settings?.autoCheckAppUpdates && settings.hasCompletedSetup;
  useEffect(() => {
    if (autoCheckAppUpdates) window.electronAPI.updater.checkForUpdates().catch(() => { });
  }, [autoCheckAppUpdates]);

  // Refresh the conflict badge whenever the mods list changes, which already
  // covers every install / toggle / delete / reorder. No periodic polling: the
  // old 10s setInterval re-ran a full VPK-directory parse for every enabled
  // mod, and in dev that repeatedly-opening-and-closing of file handles was
  // triggering a Windows system sound every tick.
  //
  // Also listens for `grimoire:conflicts-changed` (dispatched by the Conflicts
  // page after ignore/unignore). Those actions don't touch the mods list, so
  // without this the badge stayed stuck at the pre-ignore count until restart.
  const refreshConflictCount = useCallback(async () => {
    await useConflictsStore.getState().refresh(useAppStore.getState().mods);
  }, []);

  // Hoisted out of the callback below so its dep array can stay narrow: reading
  // the whole `settings` object inside would make the callback churn on every
  // unrelated settings change.
  const blurNsfw = shouldBlurNsfw(settings);
  const discoverActiveRef = useRef(discoverActive);
  const latestDiscoverCreatedAtRef = useRef(0);

  // Check for unseen Discover profiles once on startup (or when social / NSFW
  // preference toggles), with no background polling interval. Users can
  // refresh manually inside Discover.
  const refreshDiscoverNotifications = useCallback(async () => {
    const enabled = Boolean(settings?.experimentalSocial);
    if (!enabled) {
      setDiscoverNotificationCount(0);
      return;
    }

    if (!shouldCheckDiscoverBadgeOnStart({ enabled, discoverActive: discoverActiveRef.current })) {
      return;
    }

    try {
      const res = await socialListProfiles({
        sort: 'new',
        hideNsfw: blurNsfw,
        page: 1,
      });
      const newest = newestProfileCreatedAt(res.profiles);
      if (!newest) {
        setDiscoverNotificationCount(0);
        return;
      }
      latestDiscoverCreatedAtRef.current = Math.max(latestDiscoverCreatedAtRef.current, newest);

      if (discoverActiveRef.current) {
        advanceDiscoverLastSeen(newest);
        setDiscoverNotificationCount(0);
        return;
      }

      const lastSeen = readDiscoverLastSeen();
      if (lastSeen === null) {
        writeDiscoverLastSeen(newest);
        setDiscoverNotificationCount(0);
        return;
      }

      setDiscoverNotificationCount(countUnseenProfiles(res.profiles, lastSeen));
    } catch {
      // Keep the previous badge value during transient social API failures.
    }
  }, [settings?.experimentalSocial, blurNsfw]);

  const ignoreConflictsByDefault = settings?.ignoreConflictsByDefault ?? false;
  useEffect(() => {
    void useConflictsStore.getState().ensureForMods(mods, { ignoreByDefault: ignoreConflictsByDefault });
  }, [mods, ignoreConflictsByDefault]);

  useEffect(() => {
    const handler = () => void refreshConflictCount();
    window.addEventListener('grimoire:conflicts-changed', handler);
    return () => window.removeEventListener('grimoire:conflicts-changed', handler);
  }, [refreshConflictCount]);

  useEffect(() => {
    discoverActiveRef.current = discoverActive;
    if (discoverActive) {
      if (latestDiscoverCreatedAtRef.current > 0) {
        advanceDiscoverLastSeen(latestDiscoverCreatedAtRef.current);
      }
      setDiscoverNotificationCount(0);
    }
  }, [discoverActive]);

  useEffect(() => {
    if (!settings?.experimentalSocial) {
      setDiscoverNotificationCount(0);
      return;
    }

    void refreshDiscoverNotifications();
  }, [refreshDiscoverNotifications, settings?.experimentalSocial]);

  useEffect(() => {
    refreshStashStatus();
    // Poll so the indicator disappears once the background restore finishes.
    const interval = setInterval(refreshStashStatus, 5000);
    return () => clearInterval(interval);
  }, [refreshStashStatus]);

  useEffect(() => {
    refreshGameStatus();
    // Mirrors the real Deadlock process, including game exits outside Grimoire.
    const interval = setInterval(refreshGameStatus, 3000);
    return () => clearInterval(interval);
  }, [refreshGameStatus]);

  useEffect(() => {
    const unsub = onVanillaRestoreComplete((result: VanillaRestoreResult) => {
      if (result.failed.length > 0) {
        setToast({
          kind: 'error',
          text: t('sidebar.toast.restoreFailedRetry', { count: result.failed.length }),
        });
      } else if (result.restored > 0) {
        setToast({
          kind: 'info',
          text: t('sidebar.toast.restoredAfterVanilla', { count: result.restored }),
        });
      }
      refreshStashStatus();
      loadMods();
    });
    return unsub;
  }, [refreshStashStatus, loadMods, t]);

  useEffect(() => {
    if (!toast) return;
    // Stickier when there's an action so the user has time to actually
    // notice and tap it.
    const lifetime = toast.action ? 10000 : 6000;
    const t = setTimeout(() => setToast(null), lifetime);
    return () => clearTimeout(t);
  }, [toast]);

  // Surface auto-disabled sibling variants. The download backend silently
  // moves older variants of the same GB mod into disabled/ on re-download; this
  // toast tells the user what happened so it doesn't look like data loss.
  useEffect(() => {
    const unsub = window.electronAPI.onModsAutoDisabled((data) => {
      if (!data.disabled.length) return;
      const names = data.disabled.map((m) => m.name);
      const head = names.slice(0, 2).join(', ');
      const tail = names.length > 2 ? t('sidebar.toast.andMore', { count: names.length - 2 }) : '';
      setToast({
        kind: 'info',
        text: t('sidebar.toast.disabledVariants', { count: names.length, names: `${head}${tail}` }),
        action: {
          label: t('common.view'),
          onClick: () => navigate('/'),
        },
      });
      loadMods();
    });
    return unsub;
  }, [loadMods, navigate, t]);

  const navItems = useMemo(() => {
    type BadgeTone = 'muted' | 'warning' | 'info';
    type NavItem = {
      to: string;
      icon: typeof Boxes;
      labelKey: string;
      label: string;
      tooltip: string;
      experimental?: 'crosshair' | 'stats' | 'social' | 'servers' | 'foundry';
      tone?: 'test';
      badge?: number;
      badgeTone?: BadgeTone;
    };
    const items: NavItem[] = [
      { to: '/', icon: Boxes, labelKey: 'nav.installed', label: t('nav.installed'), tooltip: t('sidebar.tooltip.installed'), badge: installedCount, badgeTone: 'muted' },
      { to: '/browse', icon: Compass, labelKey: 'nav.browse', label: t('nav.browse'), tooltip: t('sidebar.tooltip.browse') },
      {
        to: '/discover',
        icon: Globe2,
        labelKey: 'nav.discover',
        label: t('nav.discover'),
        tooltip: discoverNotificationCount > 0
          ? t('sidebar.tooltip.discoverNew', { count: discoverNotificationCount })
          : t('sidebar.tooltip.discover'),
        experimental: 'social',
        badge: discoverNotificationCount,
        badgeTone: 'info',
      },
      { to: '/servers', icon: Server, labelKey: 'nav.servers', label: t('nav.servers'), tooltip: t('sidebar.tooltip.servers'), experimental: 'servers' },
      { to: '/locker', icon: Vault, labelKey: 'nav.locker', label: t('nav.locker'), tooltip: t('sidebar.tooltip.locker') },
      { to: '/foundry', icon: Hammer, labelKey: 'nav.foundry', label: t('nav.foundry'), tooltip: t('sidebar.tooltip.foundry'), experimental: 'foundry' },
      { to: '/crosshair', icon: Target, labelKey: 'nav.crosshair', label: t('nav.crosshair'), tooltip: t('sidebar.tooltip.crosshair'), experimental: 'crosshair' },
      { to: '/autoexec', icon: ScrollText, labelKey: 'nav.autoexec', label: t('nav.autoexec'), tooltip: t('sidebar.tooltip.autoexec') },
      { to: '/stats', icon: Activity, labelKey: 'nav.stats', label: t('nav.stats'), tooltip: t('sidebar.tooltip.stats'), experimental: 'stats' },
      { to: '/overlap', icon: Blend, labelKey: 'nav.overlap', label: t('nav.overlap'), tooltip: t('sidebar.tooltip.overlap'), badge: conflictCount, badgeTone: 'muted' },
      { to: '/profiles', icon: BookMarked, labelKey: 'nav.profiles', label: t('nav.profiles'), tooltip: t('sidebar.tooltip.profiles') },
    ];

    return items.filter((item) => {
      if (item.experimental === 'stats') return settings?.experimentalStats;
      if (item.experimental === 'crosshair') return settings?.experimentalCrosshair;
      if (item.experimental === 'social') return settings?.experimentalSocial;
      if (item.experimental === 'servers') return settings?.experimentalDeadworksServers;
      if (item.experimental === 'foundry') return settings?.experimentalFoundry;
      return true;
    });
  }, [t, settings?.experimentalStats, settings?.experimentalCrosshair, settings?.experimentalSocial, settings?.experimentalDeadworksServers, settings?.experimentalFoundry, conflictCount, discoverNotificationCount, installedCount]);

  // Optimistic nav highlight. The router wraps navigation in startTransition,
  // so location.pathname (and any highlight derived from it) only updates
  // once the destination page finishes rendering: on heavy pages like
  // Installed that's 100ms+ after the click, which reads as the sidebar
  // lagging. Track the clicked target locally and treat it as active right
  // away; cleared as soon as the location catches up.
  const [pendingNavPath, setPendingNavPath] = useState<string | null>(null);
  useEffect(() => {
    setPendingNavPath(null);
  }, [location.pathname]);
  const effectiveNavPath = pendingNavPath ?? location.pathname;

  const activeNavIndex = useMemo(
    () =>
      navItems.findIndex(({ to }) =>
        to === '/'
          ? effectiveNavPath === '/'
          : effectiveNavPath === to || effectiveNavPath.startsWith(`${to}/`)
      ),
    [effectiveNavPath, navItems]
  );
  const activeNavTone = activeNavIndex >= 0 ? navItems[activeNavIndex]?.tone : undefined;

  // Cache every nav target's aside-relative coordinates on resize/scroll/layout
  // changes so route switches read cached rects with zero synchronous
  // getBoundingClientRect() layout thrash.
  type NavRect = { top: number; left: number; width: number; height: number };
  const cachedNavMetricsRef = useRef<{ items: Map<number, NavRect>; settings: NavRect | null }>({
    items: new Map(),
    settings: null,
  });

  const applyActiveNavMetrics = useCallback((next: NavRect | null) => {
    if (!next) {
      setActiveNavMetrics(null);
      return;
    }
    setActiveNavMetrics((prev) =>
      prev &&
      prev.top === next.top &&
      prev.left === next.left &&
      prev.width === next.width &&
      prev.height === next.height
        ? prev
        : next
    );
  }, []);

  const refreshCachedNavMetrics = useCallback(() => {
    const aside = asideRef.current;
    if (!aside) {
      cachedNavMetricsRef.current = { items: new Map(), settings: null };
      setActiveNavMetrics(null);
      return;
    }
    const asideRect = aside.getBoundingClientRect();
    const items = new Map<number, NavRect>();
    for (let i = 0; i < navItemRefs.current.length; i++) {
      const el = navItemRefs.current[i];
      if (!el) continue;
      const r = el.getBoundingClientRect();
      items.set(i, {
        top: r.top - asideRect.top,
        left: r.left - asideRect.left,
        width: r.width,
        height: r.height,
      });
    }
    const settingsEl = settingsItemRef.current;
    const settingsRect = settingsEl
      ? (() => {
          const r = settingsEl.getBoundingClientRect();
          return {
            top: r.top - asideRect.top,
            left: r.left - asideRect.left,
            width: r.width,
            height: r.height,
          };
        })()
      : null;
    cachedNavMetricsRef.current = { items, settings: settingsRect };
    const active = settingsActive
      ? settingsRect
      : activeNavIndex >= 0
        ? items.get(activeNavIndex) ?? null
        : null;
    applyActiveNavMetrics(active);
  }, [activeNavIndex, settingsActive, applyActiveNavMetrics]);

  // Keep latest refreshCachedNavMetrics in a ref so resize/scroll listeners stay
  // stable across route switches instead of detaching and re-observing on every tab change.
  const refreshCachedNavMetricsRef = useRef(refreshCachedNavMetrics);
  refreshCachedNavMetricsRef.current = refreshCachedNavMetrics;

  // Measure all nav targets only when structural layout changes (item count or collapse).
  useLayoutEffect(() => {
    refreshCachedNavMetricsRef.current();
  }, [navItems.length, collapsed]);

  // On route switches, look up the pre-measured rect without triggering layout.
  useLayoutEffect(() => {
    const cached = settingsActive
      ? cachedNavMetricsRef.current.settings
      : activeNavIndex >= 0
        ? cachedNavMetricsRef.current.items.get(activeNavIndex) ?? null
        : null;
    if (cached) {
      applyActiveNavMetrics(cached);
    } else {
      refreshCachedNavMetricsRef.current();
    }
  }, [activeNavIndex, settingsActive, applyActiveNavMetrics]);

  // Enable the glide transition only briefly around an active-target change, so
  // selecting a tab/settings animates the highlight, while nav-list scrolling
  // (same target, new position) tracks instantly with no trailing ease.
  const indicatorRef = useRef<HTMLDivElement | null>(null);
  const indicatorVisible = !!activeNavMetrics && activeNavTone !== 'test';
  useEffect(() => {
    const indicator = indicatorRef.current;
    if (!indicator) return;
    // Only this DOM class changes when the transition expires. Updating React
    // state here used to render every nav item twice for each navigation.
    indicator.classList.add('sidebar-active-indicator--sliding');
    const timer = window.setTimeout(() => {
      indicator.classList.remove('sidebar-active-indicator--sliding');
    }, 300);
    return () => window.clearTimeout(timer);
  }, [activeNavIndex, settingsActive, indicatorVisible]);

  useEffect(() => {
    const aside = asideRef.current;
    if (!aside || typeof ResizeObserver === 'undefined') return;

    const onLayoutChange = () => refreshCachedNavMetricsRef.current();
    const observer = new ResizeObserver(onLayoutChange);
    observer.observe(aside);
    const nav = navScrollRef.current;
    if (nav) observer.observe(nav);
    nav?.addEventListener('scroll', onLayoutChange, { passive: true });
    window.addEventListener('resize', onLayoutChange);

    return () => {
      observer.disconnect();
      nav?.removeEventListener('scroll', onLayoutChange);
      window.removeEventListener('resize', onLayoutChange);
    };
  }, [collapsed, navItems.length]);

  const handleLaunchModded = () => {
    if (launchPending || stopPending || draftBusy) return;
    if (usePerformanceDraftStore.getState().pending) {
      usePerformanceDraftStore.setState({ launchRequested: true });
      return;
    }
    void startModded();
  };

  const startModded = async (apply?: PendingPerformanceDraft['apply']) => {
    if (launchPending || stopPending) return;
    setLaunchPending('modded');
    setToast(null);
    try {
      if (apply && await apply() !== 'applied') return;
      // Re-roll the shuffled skins (no-op unless "Shuffle on launch" is armed)
      // before the game mounts addons. Skipped when a vanilla stash is pending:
      // launchModded restores that stash first, so a shuffle here would operate
      // on the stashed-out files and get overwritten by the restore. Guarded so
      // a failed shuffle never blocks the launch.
      if (!stashStatus.active) {
        try {
          const { failures } = await runLaunchShuffle();
          if (failures > 0) {
            // The shuffle half-applied (a locked VPK, antivirus, the enable
            // cap). Warn so a hero that silently fell back to vanilla isn't a
            // mystery; the launch still proceeds.
            setToast({ kind: 'error', text: t('sidebar.toast.shufflePartial', { count: failures }) });
          }
        } catch (err) {
          console.warn('[launch] shuffle skipped:', err);
        }
      }
      await launchModded();
      if (stashStatus.active) {
        // Modded path did an auto-restore as part of the launch.
        loadMods();
      }
    } catch (err) {
      setToast({ kind: 'error', text: String(err).replace(/^Error:\s*/, '') });
    } finally {
      setLaunchPending(null);
      refreshStashStatus();
      refreshGameStatus();
    }
  };

  const handleLaunchVanilla = async () => {
    if (launchPending || stopPending) return;
    setLaunchPending('vanilla');
    setToast(null);
    try {
      await launchVanilla();
      refreshStashStatus();
      loadMods();
    } catch (err) {
      setToast({ kind: 'error', text: String(err).replace(/^Error:\s*/, '') });
    } finally {
      setLaunchPending(null);
      refreshGameStatus();
    }
  };

  const handleStopGame = async () => {
    if (stopPending) return;
    setStopPending(true);
    setToast(null);
    try {
      const result = await stopGame();
      const restoreResult = result.restoreResult;
      if (restoreResult?.failed.length) {
        setToast({
          kind: 'error',
          text: t('sidebar.toast.stoppedRestoreFailed', { count: restoreResult.failed.length }),
        });
      } else {
        const restored = restoreResult?.restored ?? 0;
        const restoreText = restored > 0
          ? ` ${t('sidebar.toast.restoredStashed', { count: restored })}`
          : '';
        const base = result.wasRunning ? t('sidebar.toast.stopped') : t('sidebar.toast.notRunning');
        setToast({
          kind: 'info',
          text: `${base}${restoreText}`,
        });
      }
      if (restoreResult) {
        loadMods();
      }
    } catch (err) {
      setToast({ kind: 'error', text: String(err).replace(/^Error:\s*/, '') });
    } finally {
      setStopPending(false);
      refreshGameStatus();
      refreshStashStatus();
    }
  };

  const handleRestoreNow = async () => {
    if (restorePending) return;
    setRestorePending(true);
    setToast(null);
    try {
      const result = await restoreVanillaStash();
      if (result.failed.length > 0) {
        setToast({
          kind: 'error',
          text: t('sidebar.toast.restoreFailedRunning', { count: result.failed.length }),
        });
      } else {
        setToast({
          kind: 'info',
          text: t('sidebar.toast.restored', { count: result.restored }),
        });
      }
    } catch (err) {
      setToast({ kind: 'error', text: String(err).replace(/^Error:\s*/, '') });
    } finally {
      setRestorePending(false);
      refreshStashStatus();
      loadMods();
    }
  };

  const canLaunch = !!settings?.deadlockPath || !!settings?.devDeadlockPath;

  // Opt-in: combine the two launch buttons into one dual-use button. Off by
  // default, so the sidebar keeps the stacked Launch Modded / Launch Vanilla
  // buttons unless the user turns this on from Appearance.
  const unifiedLaunch = settings?.unifiedLaunchButton ?? false;

  // Opt-in: drop the sidebar's panel background so the rail sits flush with the
  // page. Anything that fakes a cutout against that panel (the collapsed status
  // dot's ring) has to follow, or it leaves a halo on the darker background.
  const transparentSidebar = settings?.sidebarTransparent ?? false;

  // Single dual-use launch button (issue: unify launch buttons): one persisted
  // mode drives the icon, label, art, handler, and enable/disable rules. The
  // trailing swap control and right-click both flip between Modded and Vanilla.
  const swapLaunchMode = useCallback(() => {
    setLaunchMode((prev) => {
      const next = prev === 'modded' ? 'vanilla' : 'modded';
      try {
        localStorage.setItem(LAUNCH_MODE_KEY, next);
      } catch {
        /* quota / private mode */
      }
      return next;
    });
  }, []);

  const isModdedLaunch = launchMode === 'modded';
  const LaunchIcon = isModdedLaunch ? Wand2 : Play;
  const launchConfig = isModdedLaunch
    ? {
        onLaunch: handleLaunchModded,
        labelKey: 'sidebar.launchModded',
        bg: launchModdedBg,
        defaultSrc: LAUNCH_MODDED_BG,
        defaultPosition: 'center 45%',
        warm: false,
        customSrc: appearanceImages.launchModded,
        // Modded is always available; it auto-restores a stash on the way in.
        disabled: !canLaunch || !!launchPending || stopPending || draftBusy,
        title: !canLaunch
          ? t('sidebar.launch.noPath')
          : stashStatus.active
            ? t('sidebar.launch.moddedStash')
            : t('sidebar.launch.moddedDefault'),
        switchTitle: t('sidebar.launch.switchToVanilla'),
      }
    : {
        onLaunch: handleLaunchVanilla,
        labelKey: 'sidebar.launchVanilla',
        bg: launchVanillaBg,
        defaultSrc: LAUNCH_VANILLA_BG,
        defaultPosition: 'center 48%',
        warm: true,
        customSrc: appearanceImages.launchVanilla,
        // Vanilla is disabled while a stash is already active (restore first; the
        // banner above explains it). Right-click can still swap back to Modded.
        disabled: !canLaunch || !!launchPending || stopPending || stashStatus.active,
        title: !canLaunch
          ? t('sidebar.launch.noPath')
          : stashStatus.active
            ? t('sidebar.launch.vanillaStash')
            : t('sidebar.launch.vanillaDefault'),
        switchTitle: t('sidebar.launch.switchToModded'),
      };

  return (
    <aside
      ref={asideRef}
      data-collapsed={collapsed}
      className={`grimoire-sidebar relative border-r border-border flex flex-col h-full min-h-0 shrink-0 overflow-hidden ${
        transparentSidebar ? 'bg-transparent' : 'bg-bg-secondary'
      }`}
    >
      {/* Single sliding highlight, positioned against the <aside> so it can glide
          between a nav tab and the footer Settings button. Sits at z-0 behind the
          nav list (z-10) and the footer buttons (which paint later in the DOM), so
          their transparent active surfaces reveal it. */}
      {activeNavMetrics && activeNavTone !== 'test' && (
        <div
          ref={indicatorRef}
          aria-hidden
          className="sidebar-active-indicator pointer-events-none absolute left-0 top-0 z-0 overflow-hidden rounded-sm"
          style={{
            width: activeNavMetrics.width,
            height: activeNavMetrics.height,
            transform: `translate3d(${activeNavMetrics.left}px, ${activeNavMetrics.top}px, 0)`,
          }}
        >
          <SidebarActiveBackdrop
            heroSrc={sidebarHeroHighlightSrc}
            heroImageStyle={sidebarHeroImageStyle}
          />
        </div>
      )}
      <div className="relative flex h-11 flex-shrink-0 items-center overflow-hidden border-b border-border px-3">
        {labelMounted && !collapsed && (
          <div
            className="sidebar-title-shell pointer-events-none absolute inset-y-0 left-0 right-9 flex items-center justify-center"
          >
            <span
              className={`flex items-center gap-1.5 text-2xl text-text-primary/85 leading-none ${titleTransitionClass}`}
              style={{ fontFamily: "'IM Fell English', serif" }}
              aria-hidden={!labelsVisible}
            >
              {/* Easter egg: knocking on the logo opens the news computer (LoaderToy). */}
              <span className="pointer-events-auto" onClick={(event) => {
                // It answers each knock a little more than the last, which is what brings the next one.
                const knocks = knockOnLogo();
                if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
                  event.currentTarget.animate([{ rotate: '0deg', scale: '1' }, { rotate: `${-5 * knocks}deg`, scale: `${1 + 0.06 * knocks}` },
                    { rotate: `${4 * knocks}deg`, scale: `${1 + 0.04 * knocks}` }, { rotate: '0deg', scale: '1' }], { duration: 260 + 30 * knocks, easing: 'ease-out' });
                }
              }}><GrimoireTitleIcon /></span>
              {t('sidebar.brand')}
            </span>
          </div>
        )}
        <button
          type="button"
          onClick={toggleCollapsed}
          title={collapsed ? t('sidebar.expandSidebar') : t('sidebar.collapseSidebar')}
          aria-label={collapsed ? t('sidebar.expandSidebar') : t('sidebar.collapseSidebar')}
          className={`sidebar-collapse-toggle absolute top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-sm text-text-secondary hover:text-text-primary hover:bg-bg-tertiary cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 ${
            collapsed ? 'right-[18px]' : 'right-2'
          }`}
        >
          {collapsed ? (
            <GrimoireTitleIcon />
          ) : (
            <Menu className="w-4 h-4" strokeWidth={1.9} />
          )}
        </button>
      </div>

      <nav
        ref={navScrollRef}
        className={`flex-1 min-h-0 overflow-y-auto p-2 ${
          transparentSidebar ? 'scrollbar-track-transparent' : ''
        }`}
      >
        <div className="relative">
          <ul ref={navListRef} className="relative z-10 space-y-0.5">
            {navItems.map(({ to, icon: Icon, labelKey, label, tooltip, tone, badge, badgeTone }, index) => {
              // Style from the optimistic index, not the router's isActive:
              // isActive trails the click by the destination page's render
              // time (see pendingNavPath above).
              const active = index === activeNavIndex;
              return (
              <li
                key={to}
                ref={(node) => {
                  navItemRefs.current[index] = node;
                }}
              >
                <NavLink
                  to={to}
                  title={
                    memeTooltip?.to === to
                      ? memeTooltip.text
                      : collapsed
                        ? `${label}: ${tooltip}`
                        : tooltip
                  }
                  onMouseEnter={() => {
                    const meme = rollMemeTooltip(to);
                    setMemeTooltip(meme ? { to, text: meme } : null);
                  }}
                  onMouseLeave={() => setMemeTooltip((cur) => (cur?.to === to ? null : cur))}
                  onClick={() => setPendingNavPath(to)}
                  className={`group relative flex items-center h-10 overflow-hidden leading-5 rounded-sm text-sm transition-colors duration-200 cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 border ${
                      collapsed ? '' : 'pr-3'
                    } ${
                      tone === 'test'
                        ? active
                          ? 'border-state-danger/80 bg-state-danger/25 text-state-danger font-bold hover:bg-state-danger/30'
                          : 'border-state-danger/45 bg-state-danger/10 text-state-danger font-bold hover:border-state-danger/75 hover:bg-state-danger/20 hover:text-text-primary'
                        : active
                        ? sidebarHeroHighlightSrc
                          ? 'always-dark border-hl/15 text-text-primary font-semibold shadow-[inset_0_0_0_1px_rgba(255,255,255,0.03)]'
                          : 'border-accent/40 text-text-primary font-medium hover:border-accent/60'
                        : 'border-transparent text-text-primary/80 font-medium hover:bg-accent/5 hover:border-accent/25 hover:text-text-primary'
                    }`
                  }
                >
                  <>
                      <span className="relative z-10 flex h-full w-[46px] flex-shrink-0 items-center justify-center">
                        <Icon
                          className={`w-5 h-5 flex-shrink-0 ${
                            tone === 'test' ? 'text-state-danger group-hover:text-text-primary' : 'text-text-primary/70 group-hover:text-text-primary'
                          }`}
                          strokeWidth={active ? 2 : 1.75}
                        />
                      </span>
                      {labelMounted && (
                        <span className={`relative z-10 ${navLabelClass}`} aria-hidden={!labelsVisible}>
                          <Tx k={labelKey} fallback={label} />
                        </span>
                      )}
                      {badge !== undefined && badge > 0 && (
                        collapsed ? (
                          // In collapsed mode, only surface action/status badges.
                          // The Installed count is informational, so it shouldn't
                          // crowd the rail.
                          badgeTone !== 'muted' ? (
                            <span
                              aria-hidden
                              className={`absolute top-1 right-1 w-2 h-2 rounded-sm ring-2 ${
                                transparentSidebar ? 'ring-bg-primary' : 'ring-bg-secondary'
                              } ${badgeTone === 'warning' ? 'bg-state-warning' : 'bg-accent'}`}
                            />
                          ) : null
                        ) : (
                          <span
                            className={`inline-flex h-5 min-w-[1.25rem] shrink-0 items-center justify-center rounded-sm px-1 text-2xs font-semibold tabular-nums leading-none transition-opacity duration-150 ${
                              labelsVisible ? 'opacity-100' : 'opacity-0'
                            } relative z-10 ${
                              badgeTone === 'warning'
                                ? 'border border-state-warning/60 bg-state-warning/10 text-state-warning'
                                : badgeTone === 'info'
                                  ? 'border border-accent/60 bg-accent/15 text-accent'
                                  : 'border border-text-primary/50 text-text-primary/80'
                            }`}
                          >
                            {formatBadgeCount(badge)}
                          </span>
                        )
                      )}
                  </>
                </NavLink>
              </li>
              );
            })}
          </ul>
        </div>
      </nav>

      <div className="flex-shrink-0 border-t border-border p-3 space-y-2">
        {stashStatus.active && (
          collapsed ? (
            <button
              onClick={handleRestoreNow}
              disabled={restorePending}
              title={t('sidebar.vanilla.collapsedTitle', { count: stashStatus.modCount ?? 0 })}
              className="w-full flex items-center justify-center h-10 rounded-sm border border-state-warning/40 bg-state-warning/10 text-state-warning hover:bg-state-warning/20 transition-colors disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
            >
              {restorePending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <AlertTriangle className="w-4 h-4" />
              )}
            </button>
          ) : (
            <div className="rounded-sm border border-state-warning/40 bg-state-warning/10 px-2.5 py-2 text-xs text-state-warning flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
              <span className="flex-1 leading-tight">
                {t('sidebar.vanilla.stashed', { count: stashStatus.modCount ?? 0 })}
              </span>
              <button
                onClick={handleRestoreNow}
                disabled={restorePending}
                title={t('sidebar.vanilla.restoreNowTitle')}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded-sm bg-state-warning/20 hover:bg-state-warning/30 disabled:opacity-60 transition-colors cursor-pointer disabled:cursor-not-allowed font-medium"
              >
                {restorePending ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <RotateCcw className="w-3 h-3" />
                )}
                {t('sidebar.vanilla.restore')}
              </button>
            </div>
          )
        )}

        {/* Toasts need horizontal room to read, so suppress in collapsed mode. */}
        {toast && labelMounted && !collapsed && (
          <div
            className={`rounded-sm px-2.5 py-1.5 text-xs leading-snug ${
              toast.kind === 'error'
                ? 'border border-state-danger/40 bg-state-danger/10 text-state-danger'
                : 'border border-accent/40 bg-accent/10 text-accent'
            }`}
          >
            <div>{toast.text}</div>
            {toast.action && (
              <button
                type="button"
                onClick={async () => {
                  const action = toast.action;
                  if (!action) return;
                  // Dismiss immediately so a slow handler doesn't leave a
                  // stale toast on screen.
                  setToast(null);
                  try {
                    await action.onClick();
                  } catch (err) {
                    console.warn('[Sidebar] toast action failed:', err);
                  }
                }}
                className={`mt-1.5 text-xs font-medium underline-offset-2 hover:underline cursor-pointer ${
                  toast.kind === 'error' ? 'text-state-danger' : 'text-accent-hover'
                }`}
              >
                {toast.action.label}
              </button>
            )}
          </div>
        )}

        {/* flex+gap matches the footer rail's space-y-2 rhythm: the launch
            buttons, update flag, and Settings all sit 8px apart. */}
        <div className="flex flex-col gap-2">
          {showPreviewVolume && (collapsed ? (
            <button
              type="button"
              onClick={() => setSoundVolume(soundVolume > 0 ? 0 : 0.7)}
              title={t('sidebar.previewVolume.levelLabel', { percent: Math.round(soundVolume * 100) })}
              aria-label={t('sidebar.previewVolume.levelLabel', { percent: Math.round(soundVolume * 100) })}
              className="group relative flex h-8 w-full items-center justify-center overflow-hidden rounded-sm border border-hl/10 bg-bg-tertiary text-text-primary/85 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] transition-colors hover:border-accent/35 hover:text-text-primary cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 animate-fade-in"
            >
              <SurfaceBackdrop bg={volumeBg} defaultSrc={PREVIEW_VOLUME_BG} defaultPosition="center 43%" customSrc={appearanceImages.volume} />
              {soundVolume > 0 ? (
                <Volume2 className="relative z-10 h-4 w-4 drop-shadow-[0_1px_3px_rgba(0,0,0,0.7)]" />
              ) : (
                <VolumeX className="relative z-10 h-4 w-4 drop-shadow-[0_1px_3px_rgba(0,0,0,0.7)]" />
              )}
            </button>
          ) : (
            <div className="group relative flex h-10 w-full items-center overflow-hidden rounded-sm border border-hl/10 bg-bg-tertiary text-text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] animate-fade-in">
              <SurfaceBackdrop bg={volumeBg} defaultSrc={PREVIEW_VOLUME_BG} defaultPosition="center 43%" customSrc={appearanceImages.volume} />
              <button
                type="button"
                onClick={() => setSoundVolume(soundVolume > 0 ? 0 : 0.7)}
                title={soundVolume > 0 ? t('sidebar.previewVolume.mute') : t('sidebar.previewVolume.unmute')}
                aria-label={soundVolume > 0 ? t('sidebar.previewVolume.mute') : t('sidebar.previewVolume.unmute')}
                className="relative z-10 flex h-full w-10 flex-shrink-0 items-center justify-center text-text-primary/85 transition-colors hover:text-text-primary cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
              >
                {soundVolume > 0 ? (
                  <Volume2 className="h-4 w-4 drop-shadow-[0_1px_3px_rgba(0,0,0,0.7)]" />
                ) : (
                  <VolumeX className="h-4 w-4 drop-shadow-[0_1px_3px_rgba(0,0,0,0.7)]" />
                )}
              </button>
              <input
                type="range"
                min="0"
                max="100"
                value={Math.round(soundVolume * 100)}
                onChange={(e) => setSoundVolume(parseInt(e.target.value, 10) / 100)}
                title={t('sidebar.previewVolume.levelLabel', { percent: Math.round(soundVolume * 100) })}
                aria-label={t('sidebar.previewVolume.label')}
                className="relative z-10 mr-3 h-1.5 min-w-0 flex-1 cursor-pointer accent-accent"
              />
            </div>
          ))}

          {gameRunning || stopPending ? (
            <button
              onClick={handleStopGame}
              disabled={stopPending || !!launchPending}
              title={t('sidebar.launch.stopTitle')}
              className={`flex w-full items-center overflow-hidden rounded-sm bg-state-danger/10 text-state-danger ring-1 ring-state-danger/40 hover:bg-state-danger/20 hover:ring-state-danger/50 text-sm font-semibold tracking-wide transition-colors duration-200 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                collapsed ? 'h-10' : 'h-11'
              }`}
            >
              <span className={actionIconClass}>
                {stopPending ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Square className="w-5 h-5" strokeWidth={2} />
                )}
              </span>
              {labelMounted && (
                <span className={actionLabelClass} aria-hidden={!labelsVisible}>
                  {t('sidebar.stopGame')}
                </span>
              )}
            </button>
          ) : !unifiedLaunch ? (
            // Default: the two stacked launch buttons. Each paints its own
            // appearance surface (issue: unify launcher backgrounds); the old
            // right-click "hide art" menu is gone (the Appearance surfaces own
            // that now).
            <>
              <div className="relative min-w-0">
              <button
                data-launch-modded=""
                onClick={handleLaunchModded}
                disabled={!canLaunch || !!launchPending || stopPending || draftBusy}
                title={
                  !canLaunch
                    ? t('sidebar.launch.noPath')
                    : stashStatus.active
                      ? t('sidebar.launch.moddedStash')
                      : t('sidebar.launch.moddedDefault')
                }
                className="group relative flex w-full h-10 items-center overflow-hidden rounded-sm bg-bg-tertiary text-text-primary ring-1 ring-hl/10 hover:ring-hl/25 text-sm font-semibold tracking-wide transition-colors duration-200 cursor-pointer focus:outline-none focus-visible:ring-hl/35 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <SurfaceBackdrop
                  bg={launchModdedBg}
                  defaultSrc={LAUNCH_MODDED_BG}
                  defaultPosition="center 45%"
                  customSrc={appearanceImages.launchModded}
                />
                <span className={`relative z-10 ${actionIconClass}`}>
                  {launchPending === 'modded' ? (
                    <Loader2 className="w-[18px] h-[18px] animate-spin" />
                  ) : (
                    <Wand2 className="w-[18px] h-[18px]" strokeWidth={2} />
                  )}
                </span>
                {labelMounted && (
                  <span className={`relative z-10 drop-shadow-[0_1px_4px_rgba(0,0,0,0.75)] ${actionLabelClass} ${crashSuspect ? 'min-w-0 truncate pr-8' : ''}`} aria-hidden={!labelsVisible}>
                    {t('sidebar.launchModded')}
                  </span>
                )}
              </button>
              <CrashLaunchIndicator compact={!labelMounted} />
              </div>

              <button
                onClick={handleLaunchVanilla}
                disabled={!canLaunch || !!launchPending || stopPending || stashStatus.active}
                title={
                  !canLaunch
                    ? t('sidebar.launch.noPath')
                    : stashStatus.active
                      ? t('sidebar.launch.vanillaStash')
                      : t('sidebar.launch.vanillaDefault')
                }
                className="group relative flex w-full h-8 items-center overflow-hidden rounded-sm bg-bg-tertiary text-text-primary/85 ring-1 ring-hl/10 hover:text-text-primary hover:ring-hl/35 text-xs font-medium tracking-wide transition-colors duration-200 cursor-pointer focus:outline-none focus-visible:ring-accent/40 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <SurfaceBackdrop
                  bg={launchVanillaBg}
                  defaultSrc={LAUNCH_VANILLA_BG}
                  defaultPosition="center 48%"
                  warm
                  customSrc={appearanceImages.launchVanilla}
                />
                <span className={`relative z-10 ${actionIconClass}`}>
                  {launchPending === 'vanilla' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Play className="w-4 h-4" strokeWidth={2} />
                  )}
                </span>
                {labelMounted && (
                  <span className={`relative z-10 drop-shadow-[0_1px_4px_rgba(0,0,0,0.75)] ${actionLabelClass}`} aria-hidden={!labelsVisible}>
                    {t('sidebar.launchVanilla')}
                  </span>
                )}
              </button>
            </>
          ) : (
            <div className="relative min-w-0">
            <div
              className="group/launch relative min-w-0 flex-1"
              onContextMenu={(e) => {
                e.preventDefault();
                if (launchPending || stopPending) return;
                swapLaunchMode();
              }}
            >
              <button
                data-launch-modded={isModdedLaunch ? '' : undefined}
                onClick={launchConfig.onLaunch}
                disabled={launchConfig.disabled}
                title={launchConfig.title}
                className="group relative flex w-full h-10 items-center overflow-hidden rounded-sm bg-bg-tertiary text-text-primary ring-1 ring-hl/10 hover:ring-hl/25 text-sm font-semibold tracking-wide transition-colors duration-200 cursor-pointer focus:outline-none focus-visible:ring-hl/35 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <SurfaceBackdrop
                  bg={launchConfig.bg}
                  defaultSrc={launchConfig.defaultSrc}
                  defaultPosition={launchConfig.defaultPosition}
                  warm={launchConfig.warm}
                  customSrc={launchConfig.customSrc}
                />
                <span className={`relative z-10 ${actionIconClass}`}>
                  {launchPending ? (
                    <Loader2 className="w-[18px] h-[18px] animate-spin" />
                  ) : (
                    <LaunchIcon className="w-[18px] h-[18px]" strokeWidth={2} />
                  )}
                </span>
                {labelMounted && (
                  <span
                    className={`relative z-10 drop-shadow-[0_1px_4px_rgba(0,0,0,0.75)] ${actionLabelClass} ${isModdedLaunch && crashSuspect ? 'min-w-0 truncate pr-16' : ''}`}
                    aria-hidden={!labelsVisible}
                  >
                    {t(launchConfig.labelKey)}
                  </span>
                )}
              </button>

              {/* Swap affordance (issue: unify launch buttons). Expanded: a faint
                  trailing icon that brightens on hover and flips the mode WITHOUT
                  launching (it sits in its own zone, so it never eats a launch
                  click). Collapsed: a hover-only hint glyph; the swap itself is the
                  wrapper's right-click. Right-click anywhere always swaps. */}
              {labelMounted ? (
                <button
                  type="button"
                  onClick={swapLaunchMode}
                  disabled={!!launchPending || stopPending}
                  title={launchConfig.switchTitle}
                  aria-label={launchConfig.switchTitle}
                  className="absolute right-1.5 top-1/2 z-20 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-sm text-text-primary/45 opacity-70 drop-shadow-[0_1px_3px_rgba(0,0,0,0.85)] transition-all duration-200 hover:bg-black/30 hover:text-text-primary hover:opacity-100 group-hover/launch:opacity-100 focus:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 disabled:cursor-not-allowed disabled:opacity-30 cursor-pointer"
                >
                  <ArrowRightLeft className="h-3.5 w-3.5" />
                </button>
              ) : (
                <span
                  aria-hidden
                  className="pointer-events-none absolute right-0.5 top-0.5 z-20 text-text-primary/0 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)] transition-colors duration-200 group-hover/launch:text-text-primary/70"
                >
                  <ArrowRightLeft className="h-3 w-3" />
                </span>
              )}
            </div>
            {isModdedLaunch && <CrashLaunchIndicator compact={!labelMounted} unified />}
            </div>
          )}
        </div>

        {/* Update flag: kept separate from the Settings button so it reads as an
            unmistakable "act now" row. Only mounted when an update is actually
            available. Wears the same `update-stripes` texture as Installed cards
            with a pending update: a neutral surface under animated white diagonal
            stripes, so the two read as the same "needs update" language without
            leaning on the (user-configurable) accent color. */}
        {updateAvailable && (
          <button
            type="button"
            onClick={() => setUpdateModalOpen(true)}
            title={t('sidebar.updateAvailableTitle')}
            className="group update-stripes flex w-full h-10 items-center overflow-hidden rounded-sm border border-hl/[0.08] bg-bg-tertiary text-text-primary hover:bg-bg-secondary hover:border-hl/[0.14] text-sm font-semibold tracking-wide transition-colors duration-200 cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
          >
            <span className={actionIconClass}>
              <Download className="w-[18px] h-[18px]" strokeWidth={2} />
            </span>
            {labelMounted && (
              <span className={actionLabelClass} aria-hidden={!labelsVisible}>
                {t('sidebar.updateAvailable')}
              </span>
            )}
            {labelMounted && (
              <span
                className={`flex h-full w-10 flex-shrink-0 items-center justify-center transition-opacity duration-200 ${
                  labelsVisible ? 'opacity-100' : 'opacity-0'
                }`}
                aria-hidden={!labelsVisible}
              >
                <ArrowRight className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
              </span>
            )}
          </button>
        )}

        {/* Settings shortcut + version. A bordered button (not muted text) so it
            reads as a real control; the app version sits on the trailing edge.
            Always visible, including collapsed (gear only), since it's now the
            bottom rail's anchor rather than an afterthought. */}
        <button
          ref={settingsItemRef}
          type="button"
          onClick={() => {
            setGearSpinning(true);
            navigate('/settings');
          }}
          title={memeTooltip?.to === '/settings' ? memeTooltip.text : t('sidebar.openSettings')}
          onMouseEnter={() => {
            const meme = rollMemeTooltip('/settings');
            setMemeTooltip(meme ? { to: '/settings', text: meme } : null);
          }}
          onMouseLeave={() => setMemeTooltip((cur) => (cur?.to === '/settings' ? null : cur))}
          aria-current={settingsActive ? 'page' : undefined}
          className={`group relative flex w-full h-10 items-center overflow-hidden rounded-sm border text-sm transition-colors duration-200 cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 ${
            settingsActive
              ? sidebarHeroHighlightSrc
                ? 'always-dark border-hl/15 bg-transparent text-text-primary font-semibold shadow-[inset_0_0_0_1px_rgba(255,255,255,0.03)]'
                : 'border-accent/40 bg-transparent text-text-primary font-semibold hover:border-accent/60'
              : transparentSidebar
                ? 'border-accent/25 bg-transparent text-text-primary/90 hover:bg-accent/10 hover:border-accent/45 hover:text-text-primary'
                : 'border-accent/25 bg-bg-tertiary text-text-primary/90 hover:bg-accent/10 hover:border-accent/45 hover:text-text-primary'
          }`}
        >
          <span className={`relative z-10 ${actionIconClass}`}>
            <Settings2
              className={`settings-gear w-[18px] h-[18px] ${gearSpinning ? 'settings-gear--spin' : ''}`}
              strokeWidth={settingsActive ? 2 : 1.75}
              onAnimationEnd={() => setGearSpinning(false)}
            />
          </span>
          {labelMounted && (
            <span className={`relative z-10 font-medium ${actionLabelClass}`} aria-hidden={!labelsVisible}>
              {t('nav.settings')}
            </span>
          )}
          {labelMounted && (
            <span
              className={`relative z-10 flex h-full flex-shrink-0 items-center pr-3 text-2xs tabular-nums transition-opacity duration-200 ${
                labelsVisible ? 'opacity-100' : 'opacity-0'
              } ${settingsActive ? 'text-text-primary/70' : 'text-text-secondary/70'}`}
              aria-hidden={!labelsVisible}
              title={appVersion}
            >
              {appVersion.includes('-nightly.') ? `${appVersion.split('-nightly.')[0]} ${t('settings.updates.nightly')}` : appVersion || 'v...'}
            </span>
          )}
        </button>
      </div>

      <PerformanceLaunchDialog onLaunch={startModded} />
      {updateModalOpen && <UpdateModal onClose={() => setUpdateModalOpen(false)} />}
    </aside>
  );
}
