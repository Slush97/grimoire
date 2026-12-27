import ShufflePool from '../components/locker/ShufflePool';
import { lazy, memo, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type SVGProps } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowDownToLine, ArrowLeft, ArrowUpToLine, Box, ChevronDown, ChevronsDownUp, ChevronsUpDown, ExternalLink, Filter, Ghost, Images, Layers, Music, Palette, Shield, Shirt, Shuffle, Sparkles, Star, Trash2 } from 'lucide-react';
import { useAppStore } from '../stores/appStore';
import { showToast } from '../stores/toastStore';
import { useShallow } from 'zustand/react/shallow';
import {
  getGamebananaCategories,
  getHeroColorSupport,
  getLockerOverview,
} from '../lib/api';
import { getActiveDeadlockPath, shouldBlurNsfw } from '../lib/appSettings';
import { generalPropModel } from '../lib/categoryPaths';
import { modRestoreKey } from '../lib/soloRestore';
import { installedVariantGroupKey } from '../lib/localVariantEligibility';
import { visibleInstalledMods } from '../lib/visibleMods';
import { getAssetPath } from '../lib/assetPath';
import { shakeElement } from '../lib/shakeElement';
import HeroSkinsPanel, { SkinLoadOrderStrip } from '../components/locker/HeroSkinsPanel';
import GlobalModPicker from '../components/locker/GlobalModPicker';
import CursorPackPane, { CursorImportButton } from '../components/locker/CursorPackPane';
import { ModFavoriteButton, ShuffleIncludeButton, LockerCardAction, LockerCardHeader, LockerGeneralCard, LOCKER_CARD_GRID_CLASS, LOCKER_CARD_MEDIA_CLASS, LOCKER_CARD_TITLE_CLASS } from '../components/locker/ShuffleControls';
import { modPreferenceKey, useModFavorites } from '../lib/disabledModPrefs';
import { LockerHeroView } from './LockerHero';
import { LockerViewerPanel } from '../components/locker/LockerViewerHost';
import { getLockerHeroNeighbors } from '../lib/lockerHeroNavigation';
import ModThumbnail from '../components/ModThumbnail';
import { ErrorBoundary } from '../components/common/ErrorBoundary';
import { FloatingPanelArea } from '../components/common/FloatingPanelArea';

// Heavy (three.js): only pulled in when the soul-container type is viewed.
import { SoulRegistryProvider } from '../components/locker/SoulRegistryProvider';
const SoulContainerTile = lazy(() => import('../components/locker/SoulContainerTile'));
const SoulContainerCanvas = lazy(() => import('../components/locker/SoulContainerCanvas'));
// Heavy (three.js): only pulled in when the user opens the soul-container GLB
// import from the global Locker tab, mirroring the Installed-page trigger.
const SoulContainerImportModal = lazy(() => import('../components/locker/SoulContainerImportModal'));
const SpiritUrnImportModal = lazy(() => import('../components/locker/SpiritUrnImportModal'));
import AudioPreviewPlayer from '../components/AudioPreviewPlayer';
import type { GameBananaCategoryNode } from '../types/gamebanana';
import type { GlobalModType, LockerOverview, Mod } from '../types/mod';
import { ViewModeToggle, EmptyState, ConfirmModal } from '../components/common/PageComponents';
import { Button, ToggleIndicator } from '../components/common/ui';
import { Skeleton } from '../components/common/Skeleton';
import {
  FAVORITE_HEROES_KEY,
  globalModTypeLabel,
  GLOBAL_MOD_TYPE_ORDER,
  activeLockerSkin,
  buildHeroList,
  canonicalHeroName,
  countLockerSkins,
  getLockerSkinKey,
  getEffectiveGlobalType,
  getHeroFacePosition,
  getHeroNamePath,
  getHeroRenderPath,
  getHeroWikiUrl,
  groupGlobalMods,
  groupLockerSkins,
  groupModsByCategory,
  heroListMissesRoster,
  isLockerManagedMod,
  isLockerManagedSound,
  isPropContainerType,
  modLoadOrder,
  readStoredFavorites,
  sortLockerMods,
  type GlobalModGroups,
  type HeroCategory,
} from '../lib/lockerUtils';
import {
  getManualOnlyShuffleKeys,
  shuffleExclusionKey,
  shuffleGroupKind,
  shufflePoolKey,
  shuffleSkinKey,
  type VariantChoice,
} from '../lib/lockerRandomizer';
import { useCursorPackStore } from '../stores/cursorPackStore';
import {
  appendHeroTypeaheadCharacter,
  backspaceHeroTypeahead,
  expireHeroTypeaheadQuery,
  isHeroTypeaheadKey,
  reconcileHeroTypeaheadHeroes,
  type HeroTypeaheadState,
} from '../lib/lockerHeroTypeahead';

// Route changes flip the overlay state instantly, which unmounts the hero or
// global panel on the next frame with no exit transition. Retain the last
// value for the fade-out duration so the panel can animate away first.
const OVERLAY_EXIT_MS = 200;
const HERO_TYPEAHEAD_FADE_DELAY_MS = 700;
const HERO_TYPEAHEAD_EXPIRE_MS = 2_200;
const EMPTY_HERO_TYPEAHEAD: HeroTypeaheadState = {
  query: '',
  highlightedHeroIds: null,
};

function useOverlayExit<T>(value: T | null): { item: T | null; closing: boolean } {
  const [retained, setRetained] = useState<T | null>(null);
  // Render-time adjustment (not an effect) so the retained value tracks the
  // live one without an extra commit.
  if (value !== null && value !== retained) {
    setRetained(value);
  }
  useEffect(() => {
    if (value !== null) return;
    const timer = window.setTimeout(() => setRetained(null), OVERLAY_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [value]);
  return {
    item: value ?? retained,
    closing: value === null && retained !== null,
  };
}

let lockerPageScrollTop = 0;
let lockerCategoriesCache: GameBananaCategoryNode[] | null = null;
const lockerLoadedImageUrls = new Set<string>();
const lockerLoadingImageUrls = new Set<string>();
const lockerImageListeners = new Set<() => void>();

function rememberLockerImageLoaded(src: string | undefined) {
  if (!src || lockerLoadedImageUrls.has(src)) return;
  lockerLoadedImageUrls.add(src);
  for (const listener of lockerImageListeners) listener();
}

function prewarmLockerImage(src: string | undefined) {
  if (!src || typeof window === 'undefined') return;
  if (lockerLoadedImageUrls.has(src) || lockerLoadingImageUrls.has(src)) return;
  lockerLoadingImageUrls.add(src);
  const image = new Image();
  image.decoding = 'async';
  image.onload = () => {
    lockerLoadingImageUrls.delete(src);
    rememberLockerImageLoaded(src);
  };
  image.onerror = () => {
    lockerLoadingImageUrls.delete(src);
  };
  image.src = src;
}

function RainbowPaletteIcon({ className = '', title }: { className?: string; title?: string }) {
  const gradientId = `rainbow-palette-${useId().replace(/:/g, '')}`;

  return (
    <Palette
      className={className}
      stroke={`url(#${gradientId})`}
      aria-label={title}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
    >
      <defs>
        <linearGradient id={gradientId} x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ff4d6d" />
          <stop offset="22%" stopColor="#ffb703" />
          <stop offset="44%" stopColor="#3ddc97" />
          <stop offset="66%" stopColor="#38bdf8" />
          <stop offset="84%" stopColor="#818cf8" />
          <stop offset="100%" stopColor="#f472b6" />
        </linearGradient>
      </defs>
    </Palette>
  );
}

// The per-hero customization axes surfaced as gallery-card indicator icons,
// mirroring the hero detail view's section nav (Skins/Sounds/Cards/Effects) so
// the icon language is the same in both places. 'skin'/'sound' come from the
// hero's enabled mods; 'card'/'effect' come from the Locker-managed override
// manifests (applied hero card art, ability recolors / trippy paints).
type HeroFacetKey = 'skin' | 'sound' | 'card' | 'effect';
// 'active' = something is applied in-game right now (enabled mod or an applied
// override). 'installed' = mods exist for this axis but none are enabled.
type HeroFacetState = 'active' | 'installed';
type HeroFacets = Partial<Record<HeroFacetKey, HeroFacetState>>;

// Narrow icon contract shared by the lucide glyphs and the custom solid note
// below, so both can live in HERO_FACET_ICONS. We only ever pass these props.
type FacetIcon = ComponentType<{
  className?: string;
  fill?: string;
  strokeWidth?: number;
  'aria-hidden'?: boolean;
}>;

// Solid eighth-note glyph (Material's `music_note`): a single closed path that
// fills cleanly with the sheen gradient. lucide's `Music` is an open
// note-bar-plus-two-heads outline that turns into an unreadable blob when
// filled, so the Sounds axis uses this instead. 24x24 viewBox to size with the
// lucide icons; stroke=currentColor so it picks up the same hardening rim.
function SolidMusicIcon({ className, fill, strokeWidth, ...rest }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill={fill}
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      {...rest}
    >
      <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
    </svg>
  );
}

const HERO_FACET_ORDER: readonly HeroFacetKey[] = ['skin', 'sound', 'card', 'effect'];
const HERO_FACET_ICONS: Record<HeroFacetKey, FacetIcon> = {
  skin: Shirt,
  sound: SolidMusicIcon,
  card: Images,
  effect: Sparkles,
};

// Vertical sheen gradient used to fill the *active* customization-indicator
// glyphs so they read as polished chips rather than flat white. Defined once as
// a shared <defs> (FacetSheenDefs) and referenced by id from every gallery card,
// the same url(#id) technique as RainbowPaletteIcon.
const FACET_SHEEN_ID = 'locker-facet-sheen';

function FacetSheenDefs() {
  return (
    <svg width="0" height="0" aria-hidden focusable="false" className="absolute">
      <defs>
        <linearGradient id={FACET_SHEEN_ID} x1="0" y1="0" x2="0" y2="1">
          {/* Bright crown, a crisp highlight break across the middle, then a
              cool steel falloff: a subtle gloss without looking garish. */}
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="46%" stopColor="#f1f4f8" />
          <stop offset="54%" stopColor="#d7dde7" />
          <stop offset="100%" stopColor="#aab3c2" />
        </linearGradient>
      </defs>
    </svg>
  );
}

export default function Locker() {
  const [heroViewport, setHeroViewport] = useState<HTMLDivElement | null>(null);
  const { t } = useTranslation();
  const { settings, mods, modsLoading, modsError, loadSettings, loadMods, toggleMod, reorderMods, reorderPriorityMods, deleteMods, setModsPriorityFolder, setBrowseUi, setLockerHeroName, lockerModImages, lockerHideHeroName, lockerModThumbnails, lockerThumbHideHeroName, loadLockerModImages, shuffleOnLaunch, setShuffleOnLaunch, shuffleIncluded, toggleShuffleIncluded, shuffleVariants, setShuffleVariant } =
    useAppStore(useShallow((s) => ({
      settings: s.settings,
      mods: s.mods,
      modsLoading: s.modsLoading,
      modsError: s.modsError,
      loadSettings: s.loadSettings,
      loadMods: s.loadMods,
      toggleMod: s.toggleMod,
      reorderMods: s.reorderMods,
      reorderPriorityMods: s.reorderPriorityMods,
      deleteMods: s.deleteMods,
      setModsPriorityFolder: s.setModsPriorityFolder,
      setBrowseUi: s.setBrowseUi,
      setLockerHeroName: s.setLockerHeroName,
      lockerModImages: s.lockerModImages,
      lockerHideHeroName: s.lockerHideHeroName,
      lockerModThumbnails: s.lockerModThumbnails,
      lockerThumbHideHeroName: s.lockerThumbHideHeroName,
      loadLockerModImages: s.loadLockerModImages,
      shuffleOnLaunch: s.shuffleOnLaunch,
      setShuffleOnLaunch: s.setShuffleOnLaunch,
      shuffleIncluded: s.shuffleIncluded,
      toggleShuffleIncluded: s.toggleShuffleIncluded,
      shuffleVariants: s.shuffleVariants,
      setShuffleVariant: s.setShuffleVariant,
    })));
  const activeDeadlockPath = getActiveDeadlockPath(settings);
  const [categories, setCategories] = useState<GameBananaCategoryNode[]>(
    () => lockerCategoriesCache ?? []
  );
  const [categoriesLoading, setCategoriesLoading] = useState(false);
  const [categoriesError, setCategoriesError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'gallery' | 'list'>(() => {
    const stored = localStorage.getItem('lockerViewMode');
    return stored === 'list' ? 'list' : 'gallery';
  });
  // When on, heroes without any assigned skins/sounds are hidden so the grid
  // only shows the heroes you've actually customized. Favorited heroes stay
  // visible regardless. Persisted alongside viewMode.
  const [hideEmptyHeroes, setHideEmptyHeroes] = useState(
    () => localStorage.getItem('lockerHideEmpty') === 'true'
  );
  const [heroTypeahead, setHeroTypeahead] =
    useState<HeroTypeaheadState>(EMPTY_HERO_TYPEAHEAD);
  const [heroTypeaheadFading, setHeroTypeaheadFading] = useState(false);
  const [abilityRecolorSupport, setAbilityRecolorSupport] = useState<Record<string, boolean>>({});
  // Soul-container GLB import (lazy three.js modal), openable from the global
  // Locker tab. Mirrors the Installed-page trigger.
  const [soulImportOpen, setSoulImportOpen] = useState(false);
  // Spirit Urn GLB import (lazy three.js modal), openable from the global Locker
  // tab. Mirrors the soul-container trigger.
  const [urnImportOpen, setUrnImportOpen] = useState(false);
  // "Add mods to Global" picker modal, openable from Locker > General > Global.
  const [globalPickerOpen, setGlobalPickerOpen] = useState(false);
  // Enabled soul-container imports (they override the same model), so the modal
  // can warn + offer to replace rather than silently stack two.
  const existingSoulImports = useMemo(
    () => mods.filter((m) => m.enabled && m.globalType === 'soul-container'),
    [mods]
  );
  // Enabled spirit-urn imports (single in-game slot), same warn-or-replace flow.
  const existingUrnImports = useMemo(
    () => mods.filter((m) => m.enabled && m.globalType === 'spirit-urn'),
    [mods]
  );
  // List-view accordion state. The Settings preference decides the initial
  // state; after that, manual expand/collapse stays under the user's control.
  const [expandedHeroes, setExpandedHeroes] = useState<Set<number>>(() => new Set());
  const appliedExpansionDefaultRef = useRef<boolean | null>(null);
  const toggleHeroExpanded = useCallback((heroId: number) => {
    setExpandedHeroes((prev) => {
      const next = new Set(prev);
      if (next.has(heroId)) {
        next.delete(heroId);
      } else {
        next.add(heroId);
      }
      return next;
    });
  }, []);
  // Seed from localStorage synchronously so the value is present on the very
  // first render. A useEffect-driven load would race against the save effect
  // under StrictMode: the save closure captures `[]`, clobbers localStorage,
  // and StrictMode's replayed load reads the empty value and wins.
  const [favoriteHeroes, setFavoriteHeroes] = useState<number[]>(() =>
    readStoredFavorites()
  );
  // Applied Locker overrides (hero card art + ability sounds + ability recolors
  // + trippy paints), keyed by hero name. Lives off the mod list, so it's
  // fetched separately and feeds the per-hero card/effect indicator icons.
  const [lockerOverview, setLockerOverview] = useState<LockerOverview | null>(null);
  const refreshLockerOverview = useCallback(async () => {
    try {
      setLockerOverview(await getLockerOverview());
    } catch {
      setLockerOverview(null);
    }
  }, []);
  const lockerScrollRef = useRef<HTMLDivElement | null>(null);
  const latestLockerScrollTopRef = useRef(lockerPageScrollTop);
  const heroTypeaheadRef = useRef(heroTypeahead);
  const heroTypeaheadFadeTimerRef = useRef<number | null>(null);
  const heroTypeaheadExpireTimerRef = useRef<number | null>(null);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  // Issue #208: per-mod (per-skin) Locker view images (display only).
  useEffect(() => {
    loadLockerModImages();
  }, [loadLockerModImages]);

  useEffect(() => {
    if (activeDeadlockPath) {
      loadMods({ silent: useAppStore.getState().modsLoaded });
    }
  }, [activeDeadlockPath, loadMods]);

  const cursorPackCount = useCursorPackStore((s) => s.packs.length);
  const loadCursorPacks = useCursorPackStore((s) => s.load);

  // Refresh on any completed download so a newly-installed mod (and its
  // freshly-classified globalType) surfaces here without leaving the page,
  // matching the Installed page's behavior.
  useEffect(() => {
    if (!activeDeadlockPath) return;
    const unsubscribe = window.electronAPI.onDownloadComplete(() => {
      loadMods();
      void loadCursorPacks();
    });
    return unsubscribe;
  }, [activeDeadlockPath, loadMods, loadCursorPacks]);

  useEffect(() => {
    void loadCursorPacks();
  }, [loadCursorPacks]);

  useEffect(() => {
    let active = true;
    const loadCategories = async () => {
      const hasCache = lockerCategoriesCache !== null;
      if (!hasCache) setCategoriesLoading(true);
      setCategoriesError(null);
      try {
        const data = await getGamebananaCategories('ModCategory');
        lockerCategoriesCache = data;
        if (!active) return;
        setCategories(data);
        if (heroListMissesRoster(buildHeroList(data))) {
          // Main throttles this to hourly and falls back to the cached tree.
          const fresh = await getGamebananaCategories('ModCategory', { revalidate: true });
          lockerCategoriesCache = fresh;
          if (active) setCategories(fresh);
        }
      } catch (err) {
        if (active) {
          setCategoriesError(String(err));
        }
      } finally {
        if (active && !hasCache) {
          setCategoriesLoading(false);
        }
      }
    };

    loadCategories();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    localStorage.setItem(FAVORITE_HEROES_KEY, JSON.stringify(favoriteHeroes));
  }, [favoriteHeroes]);

  useEffect(() => {
    localStorage.setItem('lockerViewMode', viewMode);
  }, [viewMode]);

  useEffect(() => {
    localStorage.setItem('lockerHideEmpty', String(hideEmptyHeroes));
  }, [hideEmptyHeroes]);

  const navigate = useNavigate();
  const location = useLocation();
  const goToHero = useCallback(
    (hero: HeroCategory) => navigate(`/locker/hero/${hero.id}`),
    [navigate]
  );
  const toggleFavoriteHero = useCallback((hero: HeroCategory) => {
    setFavoriteHeroes((prev) =>
      prev.includes(hero.id)
        ? prev.filter((id) => id !== hero.id)
        : [...prev, hero.id]
    );
  }, []);
  const openHeroInBrowse = useCallback(
    (hero: HeroCategory) => {
      setBrowseUi({
        section: 'Mod',
        heroCategoryId: hero.id,
        categoryId: 'all',
        search: '',
        // Leave artist mode: it persists in the session store and would
        // otherwise override the hero filter this entry point asks for.
        submitter: undefined,
      });
      navigate('/browse');
    },
    [navigate, setBrowseUi]
  );
  const selectedHeroRouteParam = useMemo(() => {
    const match = location.pathname.match(/^\/locker\/hero\/([^/]+)\/?$/);
    return match ? match[1] : null;
  }, [location.pathname]);
  const selectedHeroId = useMemo(() => {
    if (selectedHeroRouteParam === null || !/^\d+$/.test(selectedHeroRouteParam)) {
      return null;
    }
    return Number(selectedHeroRouteParam);
  }, [selectedHeroRouteParam]);
  const globalSelected = useMemo(
    () => /^\/locker\/global\/?$/.test(location.pathname),
    [location.pathname]
  );

  // Hero cards and ability effects can only be applied from inside a hero
  // drill-in, so the override overview is fresh enough if we (re)load it on
  // mount and whenever the user returns to the grid (no overlay open).
  useEffect(() => {
    if (selectedHeroId === null && !globalSelected) void refreshLockerOverview();
  }, [selectedHeroId, globalSelected, refreshLockerOverview]);

  // Build basic hero list first (needed for mod categorization)
  const baseHeroList = useMemo(() => buildHeroList(categories), [categories]);
  const heroNamesForColorSupport = useMemo(
    () => Array.from(new Set(baseHeroList.map((hero) => hero.name))).sort((a, b) => a.localeCompare(b)),
    [baseHeroList]
  );

  useEffect(() => {
    let active = true;
    if (heroNamesForColorSupport.length === 0) {
      setAbilityRecolorSupport({});
      return () => {
        active = false;
      };
    }

    Promise.all(
      heroNamesForColorSupport.map(async (heroName) => ({
        heroName,
        supported: await getHeroColorSupport(heroName),
      }))
    )
      .then((entries) => {
        if (!active) return;
        const next: Record<string, boolean> = {};
        for (const entry of entries) next[entry.heroName] = entry.supported;
        setAbilityRecolorSupport(next);
      })
      .catch((err) => {
        if (active) console.warn('[Locker] Failed to load ability color support:', err);
      });

    return () => {
      active = false;
    };
  }, [heroNamesForColorSupport]);

  // Global-typed mods live on their own axis (the Global card / drill-in), so
  // keep them out of the hero grouping entirely. Without this a fuzzy name
  // match would file e.g. "Lowpoly Holliday Soul Container" into Holliday's
  // pile instead of Soul Containers. Filter absorbed merge sources up front so
  // Locker categories, Global tab, and shuffle never see hidden merge sources.
  const visibleMods = useMemo(() => visibleInstalledMods(mods), [mods]);
  const excludedShuffleKeys = useMemo(() => getManualOnlyShuffleKeys(visibleMods), [visibleMods]);
  const lockerMods = useMemo(
    () => visibleMods.filter((m) => isLockerManagedMod(m) && !getEffectiveGlobalType(m)),
    [visibleMods]
  );
  // Non-hero sounds live in General; hero sounds keep their hero placement.
  const lockerSounds = useMemo(
    () => visibleMods.filter((m) => isLockerManagedSound(m) && !getEffectiveGlobalType(m)),
    [visibleMods]
  );
  const globalGroups = useMemo(() => groupGlobalMods(visibleMods), [visibleMods]);
  // Calculate heroMods, passing heroList for name-based category inference
  const heroMods = useMemo(() => {
    return groupModsByCategory(lockerMods, baseHeroList);
  }, [lockerMods, baseHeroList]);
  const heroSounds = useMemo(() => {
    return groupModsByCategory(lockerSounds, baseHeroList);
  }, [lockerSounds, baseHeroList]);
  const priorityMods = useMemo(
    () =>
      visibleMods
        .filter((mod) => !!mod.priorityMod)
        .sort((a, b) => {
          if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
          if (a.enabled) return modLoadOrder(a) - modLoadOrder(b);
          return a.name.localeCompare(b.name);
        }),
    [visibleMods]
  );
  const otherMods = useMemo(() => {
    const assigned = new Set([
      ...[...heroMods.map.values(), ...heroSounds.map.values()].flat().map(mod => mod.id),
      ...GLOBAL_MOD_TYPE_ORDER.flatMap(type => globalGroups[type].map(mod => mod.id)),
    ]);
    return visibleMods.filter(mod => !assigned.has(mod.id));
  }, [visibleMods, heroMods, heroSounds, globalGroups]);
  const globalCount = useMemo(
    () => new Set([
      ...GLOBAL_MOD_TYPE_ORDER.flatMap(type => globalGroups[type].map(mod => mod.id)),
      ...priorityMods.map(mod => mod.id),
      ...otherMods.map(mod => mod.id),
    ]).size + cursorPackCount,
    [globalGroups, priorityMods, otherMods, cursorPackCount]
  );
  const globalTypeCount = useMemo(
    () =>
      GLOBAL_MOD_TYPE_ORDER.filter(type => globalGroups[type].length > 0).length
      + (cursorPackCount > 0 ? 1 : 0)
      + (priorityMods.length > 0 ? 1 : 0)
      + (otherMods.length > 0 ? 1 : 0),
    [globalGroups, priorityMods.length, otherMods.length, cursorPackCount]
  );
  // Expand any selected mod to its full variant group (both GameBanana and
  // local groups) over visible mods so Locker never splits a group's Global
  // placement or touches absorbed merge sources.
  const expandVariantGroupIds = (modIds: readonly string[], priority: boolean): string[] => {
    const live = visibleInstalledMods(useAppStore.getState().mods);
    const byId = new Map(live.map((mod) => [mod.id, mod]));
    const seen = new Set<string>();
    const expanded: string[] = [];
    const push = (mod: Mod) => {
      if (seen.has(mod.id) || !!mod.priorityMod === priority) return;
      seen.add(mod.id);
      expanded.push(mod.id);
    };
    for (const id of modIds) {
      const mod = byId.get(id);
      if (!mod) continue;
      const groupKey = installedVariantGroupKey(mod);
      if (groupKey) {
        for (const sibling of live) {
          if (installedVariantGroupKey(sibling) === groupKey) push(sibling);
        }
      } else {
        push(mod);
      }
    }
    return expanded;
  };
  const addModsToGlobal = async (modIds: string[]) => {
    const ids = expandVariantGroupIds(modIds, true);
    if (ids.length > 0) await setModsPriorityFolder(ids, true);
  };
  const removeModFromGlobal = async (modId: string) => {
    try {
      const ids = expandVariantGroupIds([modId], false);
      if (ids.length > 0) await setModsPriorityFolder(ids, false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { tone: 'error', duration: 4000 });
    }
  };

  // Issue #208: the image shown on a hero's card/backdrop is the active
  // (highest-priority enabled) skin's chosen Locker image, if the user picked
  // one. Otherwise undefined and the card falls back to the hero render.
  const heroCardImage = useCallback(
    (heroId: number): string | undefined => {
      const active = activeLockerSkin(heroMods.map.get(heroId) ?? []);
      if (!active) return undefined;
      // The grid thumbnail is an independent override; fall back to the card
      // image when a skin has no thumbnail of its own (issue #208).
      const key = getLockerSkinKey(active);
      return lockerModThumbnails[key] ?? lockerModImages[key];
    },
    [heroMods, lockerModThumbnails, lockerModImages]
  );
  // Whether the active skin's image already shows the hero name, so the card's
  // own name label should be hidden (issue #208). Keyed to the active skin, and
  // to whichever surface is actually showing (thumbnail wins over card).
  const heroHideName = useCallback(
    (heroId: number): boolean => {
      const active = activeLockerSkin(heroMods.map.get(heroId) ?? []);
      if (!active) return false;
      const key = getLockerSkinKey(active);
      return Boolean(
        lockerModThumbnails[key] ? lockerThumbHideHeroName[key] : lockerHideHeroName[key]
      );
    },
    [heroMods, lockerModThumbnails, lockerThumbHideHeroName, lockerHideHeroName]
  );
  const installedSkinCount = useMemo(() => countLockerSkins(lockerMods), [lockerMods]);
  const installedSoundCount = useMemo(() => countLockerSkins(lockerSounds), [lockerSounds]);
  // Canonical hero names that currently have an applied card / ability sound /
  // effect (recolor or trippy paint), derived from the override overview. Keyed
  // by canonicalHeroName so "The Doorman" and "Doorman" resolve to one hero.
  const overrideHeroNames = useMemo(() => {
    const cards = new Set<string>();
    const sounds = new Set<string>();
    const effects = new Set<string>();
    if (lockerOverview) {
      for (const c of lockerOverview.cards) cards.add(canonicalHeroName(c.heroName));
      for (const s of lockerOverview.sounds) sounds.add(canonicalHeroName(s.heroName));
      for (const c of lockerOverview.colors) effects.add(canonicalHeroName(c.heroName));
      for (const ts of lockerOverview.trippySkins) effects.add(canonicalHeroName(ts.heroName));
    }
    return { cards, sounds, effects };
  }, [lockerOverview]);

  // True when the hero has any applied customization: an enabled skin or sound,
  // or an applied card / ability sound / effect override. Drives the auto-sort
  // tier that floats customized heroes up, matching the indicator icons below.
  const heroHasActive = useCallback(
    (heroId: number, heroName: string) => {
      const canon = canonicalHeroName(heroName);
      return (
        (heroMods.map.get(heroId) ?? []).some((m) => m.enabled) ||
        (heroSounds.map.get(heroId) ?? []).some((m) => m.enabled) ||
        overrideHeroNames.cards.has(canon) ||
        overrideHeroNames.sounds.has(canon) ||
        overrideHeroNames.effects.has(canon)
      );
    },
    [heroMods, heroSounds, overrideHeroNames]
  );

  // The active/installed customization facets for one hero, driving the gallery
  // card's indicator icons. Skins/sounds reflect the hero's mods; cards/effects
  // reflect the applied overrides. Card and effect have no "installed" state
  // (an override is either applied or absent).
  const heroFacets = useCallback(
    (heroId: number, heroName: string): HeroFacets => {
      const skins = heroMods.map.get(heroId) ?? [];
      const sounds = heroSounds.map.get(heroId) ?? [];
      const canon = canonicalHeroName(heroName);
      const facets: HeroFacets = {};
      if (skins.some((m) => m.enabled)) facets.skin = 'active';
      else if (skins.length > 0) facets.skin = 'installed';
      if (sounds.some((m) => m.enabled) || overrideHeroNames.sounds.has(canon)) facets.sound = 'active';
      else if (sounds.length > 0) facets.sound = 'installed';
      if (overrideHeroNames.cards.has(canon)) facets.card = 'active';
      if (overrideHeroNames.effects.has(canon)) facets.effect = 'active';
      return facets;
    },
    [heroMods, heroSounds, overrideHeroNames]
  );

  const galleryFacets = useMemo(
    () => new Map(baseHeroList.map((hero) => [hero.id, heroFacets(hero.id, hero.name)])),
    [baseHeroList, heroFacets]
  );

  // Sorted hero list for display
  const heroList = useMemo(() => {
    return [...baseHeroList].sort((a, b) => {
      const aFav = favoriteHeroes.includes(a.id);
      const bFav = favoriteHeroes.includes(b.id);
      // Favorites first
      if (aFav !== bFav) return aFav ? -1 : 1;
      // Then heroes with any applied customization: anything active in-game floats
      // above heroes that only have disabled skins/sounds sitting in their pile.
      const aActive = heroHasActive(a.id, a.name);
      const bActive = heroHasActive(b.id, b.name);
      if (aActive !== bActive) return aActive ? -1 : 1;
      // Then heroes with any locker content (skins or sounds), enabled or not
      const aHasContent =
        (heroMods.map.get(a.id)?.length ?? 0) > 0 ||
        (heroSounds.map.get(a.id)?.length ?? 0) > 0;
      const bHasContent =
        (heroMods.map.get(b.id)?.length ?? 0) > 0 ||
        (heroSounds.map.get(b.id)?.length ?? 0) > 0;
      if (aHasContent !== bHasContent) return aHasContent ? -1 : 1;
      // Then alphabetically
      return a.name.localeCompare(b.name);
    });
  }, [baseHeroList, favoriteHeroes, heroMods, heroSounds, heroHasActive]);

  // When "hide empty" is on, drop heroes with no assigned skins/sounds. Favorites
  // are kept so an intentional pin never disappears. Uses the same content test
  // as the sort above so what's hidden matches what sorts to the bottom.
  const displayedHeroList = useMemo(() => {
    if (!hideEmptyHeroes) return heroList;
    return heroList.filter((hero) => {
      if (favoriteHeroes.includes(hero.id)) return true;
      return (
        (heroMods.map.get(hero.id)?.length ?? 0) > 0 ||
        (heroSounds.map.get(hero.id)?.length ?? 0) > 0
      );
    });
  }, [heroList, hideEmptyHeroes, favoriteHeroes, heroMods, heroSounds]);

  const applyHeroTypeaheadState = useCallback((next: HeroTypeaheadState) => {
    heroTypeaheadRef.current = next;
    setHeroTypeahead(next);
  }, []);

  const clearHeroTypeaheadTimers = useCallback(() => {
    if (heroTypeaheadFadeTimerRef.current !== null) {
      window.clearTimeout(heroTypeaheadFadeTimerRef.current);
      heroTypeaheadFadeTimerRef.current = null;
    }
    if (heroTypeaheadExpireTimerRef.current !== null) {
      window.clearTimeout(heroTypeaheadExpireTimerRef.current);
      heroTypeaheadExpireTimerRef.current = null;
    }
  }, []);

  const scheduleHeroTypeaheadFade = useCallback(() => {
    clearHeroTypeaheadTimers();
    setHeroTypeaheadFading(false);
    heroTypeaheadFadeTimerRef.current = window.setTimeout(() => {
      setHeroTypeaheadFading(true);
    }, HERO_TYPEAHEAD_FADE_DELAY_MS);
    heroTypeaheadExpireTimerRef.current = window.setTimeout(() => {
      applyHeroTypeaheadState(expireHeroTypeaheadQuery(heroTypeaheadRef.current));
      setHeroTypeaheadFading(false);
      heroTypeaheadFadeTimerRef.current = null;
      heroTypeaheadExpireTimerRef.current = null;
    }, HERO_TYPEAHEAD_EXPIRE_MS);
  }, [applyHeroTypeaheadState, clearHeroTypeaheadTimers]);

  const clearHeroTypeahead = useCallback(() => {
    clearHeroTypeaheadTimers();
    applyHeroTypeaheadState(EMPTY_HERO_TYPEAHEAD);
    setHeroTypeaheadFading(false);
  }, [applyHeroTypeaheadState, clearHeroTypeaheadTimers]);

  // The roster is 39 heroes deep and only a couple of gallery rows are on
  // screen at once, so a match below the fold would otherwise dim everything
  // visible and show nothing. Cards are always mounted (highlighting only
  // changes classes), so the element is there to scroll to. Instant, not
  // smooth: rapid typing would otherwise queue animations that fight.
  const scrollHeroIntoView = useCallback((heroId: number) => {
    lockerScrollRef.current
      ?.querySelector(`[data-locker-hero-id="${heroId}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, []);

  useEffect(() => {
    const next = reconcileHeroTypeaheadHeroes(
      heroTypeaheadRef.current,
      displayedHeroList
    );
    if (next !== heroTypeaheadRef.current) applyHeroTypeaheadState(next);
  }, [applyHeroTypeaheadState, displayedHeroList]);

  useEffect(() => {
    if (selectedHeroId !== null || globalSelected) {
      clearHeroTypeahead();
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.isComposing
      ) {
        return;
      }

      const target = event.target instanceof HTMLElement ? event.target : null;
      // Only text-entry surfaces and list widgets with their own typeahead
      // semantics swallow the keys. Buttons and links deliberately do NOT:
      // clicking the Gallery/List toggle or a list-view hero row leaves that
      // button focused, and bailing on it would deaden the roster for the
      // exact moment a user is most likely to start typing.
      if (
        target?.closest(
          'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="menuitem"], [role="option"], [role="listbox"]'
        )
      ) {
        return;
      }
      // Space is still a focused button's activation key, so leave that one to
      // the button. Every other character belongs to the typeahead.
      if (event.key === ' ' && target?.closest('button, a, [role="button"]')) {
        return;
      }
      if (document.querySelector('[role="dialog"], [aria-modal="true"]')) return;

      const current = heroTypeaheadRef.current;
      const hasTypeahead =
        current.query.length > 0 || current.highlightedHeroIds !== null;

      // Escape is the way out of a persisted highlight: the query text fades
      // after HERO_TYPEAHEAD_EXPIRE_MS but the dimming stays, so without this
      // the only exits are Backspace or leaving the page.
      if (event.key === 'Escape' && hasTypeahead) {
        event.preventDefault();
        clearHeroTypeahead();
        return;
      }

      let next: HeroTypeaheadState | null = null;
      if (event.key === 'Backspace' && hasTypeahead) {
        next = backspaceHeroTypeahead(current, displayedHeroList);
      } else if (
        isHeroTypeaheadKey(event.key, current.query.length > 0)
      ) {
        next = appendHeroTypeaheadCharacter(current, event.key, displayedHeroList);
      }

      if (!next) return;
      event.preventDefault();
      applyHeroTypeaheadState(next);
      const firstMatch = next.highlightedHeroIds?.[0];
      if (firstMatch !== undefined) scrollHeroIntoView(firstMatch);
      if (next.query.length > 0) {
        scheduleHeroTypeaheadFade();
      } else {
        clearHeroTypeaheadTimers();
        setHeroTypeaheadFading(false);
      }
    };

    // Clicking anywhere also drops a persisted highlight. Someone who typed by
    // accident has no reason to know Backspace or Escape is the way out, but
    // clicking is what they will try.
    const onPointerDown = () => {
      const current = heroTypeaheadRef.current;
      if (current.query.length > 0 || current.highlightedHeroIds !== null) {
        clearHeroTypeahead();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [
    applyHeroTypeaheadState,
    clearHeroTypeahead,
    clearHeroTypeaheadTimers,
    displayedHeroList,
    globalSelected,
    scheduleHeroTypeaheadFade,
    scrollHeroIntoView,
    selectedHeroId,
  ]);

  useEffect(
    () => () => {
      clearHeroTypeaheadTimers();
    },
    [clearHeroTypeaheadTimers]
  );

  const highlightedHeroIds = useMemo(
    () =>
      heroTypeahead.highlightedHeroIds
        ? new Set(heroTypeahead.highlightedHeroIds)
        : null,
    [heroTypeahead.highlightedHeroIds]
  );
  const heroTypeaheadCardState = useCallback(
    (heroId?: number) => {
      if (!highlightedHeroIds) return '';
      return heroId !== undefined && highlightedHeroIds.has(heroId)
        ? 'relative z-10 opacity-100 ring-2 ring-accent/90 shadow-lg shadow-accent/20'
        : 'opacity-20';
    },
    [highlightedHeroIds]
  );

  const lockerCardsExpandedByDefault = settings?.lockerCardsExpandedByDefault ?? false;

  useEffect(() => {
    if (heroList.length === 0) return;
    if (appliedExpansionDefaultRef.current === lockerCardsExpandedByDefault) return;

    setExpandedHeroes(
      lockerCardsExpandedByDefault
        ? new Set(heroList.map((hero) => hero.id))
        : new Set()
    );
    appliedExpansionDefaultRef.current = lockerCardsExpandedByDefault;
  }, [heroList, lockerCardsExpandedByDefault]);

  const allExpanded =
    heroList.length > 0 && heroList.every((hero) => expandedHeroes.has(hero.id));
  const toggleExpandAll = useCallback(() => {
    setExpandedHeroes((prev) => {
      const everyOpen =
        heroList.length > 0 && heroList.every((hero) => prev.has(hero.id));
      return everyOpen ? new Set() : new Set(heroList.map((hero) => hero.id));
    });
  }, [heroList]);
  const selectedHero = selectedHeroId === null
    ? null
    : heroList.find((hero) => hero.id === selectedHeroId) ?? null;
  const selectedHeroMissing = selectedHeroRouteParam !== null && !selectedHero;
  const heroOverlay = useOverlayExit(selectedHero);
  const overlayHero = heroOverlay.item;
  const heroNeighbors = getLockerHeroNeighbors(heroList, displayedHeroList, selectedHeroId ?? -1);
  const navigateAdjacentHero = useCallback(
    (hero: HeroCategory) => navigate(`/locker/hero/${hero.id}`, { replace: true }),
    [navigate],
  );
  const missingOverlay = useOverlayExit(selectedHeroMissing ? true : null);
  const globalOverlay = useOverlayExit(globalSelected ? true : null);

  // Publish the open hero's name for Discord Rich Presence (read by
  // DiscordPresence). Clear it on unmount so leaving the Locker drops the hero.
  useEffect(() => {
    setLockerHeroName(selectedHero?.name ?? null);
    return () => setLockerHeroName(null);
  }, [selectedHero, setLockerHeroName]);
  // Keyed off the retained overlay hero (not the live route value) so the
  // panel keeps its content while it fades out.
  const selectedHeroMods = useMemo(
    () => (overlayHero ? heroMods.map.get(overlayHero.id) ?? [] : []),
    [heroMods, overlayHero]
  );
  const selectedHeroSoundList = useMemo(
    () => (overlayHero ? heroSounds.map.get(overlayHero.id) ?? [] : []),
    [heroSounds, overlayHero]
  );
  const selectedHeroSkinCount = useMemo(
    () => countLockerSkins(selectedHeroMods),
    [selectedHeroMods]
  );

  useEffect(() => {
    for (const hero of heroList) {
      prewarmLockerImage(getHeroRenderPath(hero.name));
      prewarmLockerImage(getHeroNamePath(hero.name));
    }
  }, [heroList]);

  useLayoutEffect(() => {
    let frame: number | null = null;
    let attempts = 0;
    const restoreScroll = () => {
      const container = lockerScrollRef.current;
      if (!container || lockerPageScrollTop <= 0) return;
      const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
      if (maxScrollTop <= 0 && attempts < 8) {
        attempts += 1;
        frame = window.requestAnimationFrame(restoreScroll);
        return;
      }
      const target = Math.min(lockerPageScrollTop, maxScrollTop);
      container.scrollTop = target;
      latestLockerScrollTopRef.current = lockerPageScrollTop;
    };
    restoreScroll();
    frame = window.requestAnimationFrame(restoreScroll);
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [modsLoading, categoriesLoading, heroList.length, viewMode]);

  useEffect(() => {
    const container = lockerScrollRef.current;
    if (!container) return;
    const onScroll = () => {
      latestLockerScrollTopRef.current = container.scrollTop;
      lockerPageScrollTop = container.scrollTop;
    };
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', onScroll);
    };
  }, [modsLoading, categoriesLoading]);

  // Both skins and sounds toggle independently. Users layering multiple VPKs
  // on the same hero (textures + weapons + voice) is a valid workflow; the
  // Locker reflects what's enabled rather than enforcing one-at-a-time. Real
  // conflicts surface on the Conflicts page.
  const toggleHeroMod = async (heroId: number, modId: string) => {
    const skins = heroMods.map.get(heroId) ?? [];
    const sounds = heroSounds.map.get(heroId) ?? [];
    if (!skins.some((m) => m.id === modId) && !sounds.some((m) => m.id === modId)) return false;
    return toggleMod(modId);
  };

  // The shuffle switch is worth showing as soon as ANY axis it can re-roll has
  // something installed: hero skins, or a General classification bucket. The
  // Global (priority root) pile deliberately does not count, since the planner
  // never re-rolls those.
  const hasShuffleableMods = visibleMods.some((mod) => {
    const kind = shuffleGroupKind(mod, { heroList, excludedSkinKeys: excludedShuffleKeys });
    return kind === 'hero' || kind === 'bucket';
  });

  // Hero ids with at least one skin in the launch-shuffle pool. Drives the
  // gallery card's shuffle badge (only shown while the master switch is armed).
  const shufflePoolHeroes = useMemo(() => {
    const set = new Set<number>();
    if (shuffleIncluded.size === 0) return set;
    for (const [heroId, heroSkinMods] of heroMods.map) {
      if (groupLockerSkins(heroSkinMods).some((g) => !excludedShuffleKeys.has(shuffleExclusionKey(g.primary))
        && shuffleIncluded.has(shuffleSkinKey(g.primary)))) {
        set.add(heroId);
      }
    }
    return set;
  }, [heroMods, shuffleIncluded, excludedShuffleKeys]);

  // Reorder the load order of a hero's enabled skins. `orderedModIds` is the
  // new desired order of THIS hero's enabled skin VPK ids (lower index = loads
  // first = wins file conflicts). We splice that order into the full global
  // enabled list in place (every other mod keeps its relative slot) and hand
  // the whole list to reorderMods, which renames pak## prefixes to match. We
  // must pass the FULL list, not just the subset: reorderMods packs the ids it
  // receives into the lowest free slots, so a subset would yank these skins to
  // the front of the global load order.
  const reorderHeroSkins = async (heroId: number, orderedModIds: string[]) => {
    const skins = heroMods.map.get(heroId) ?? [];
    const heroSkinIds = new Set(skins.map((m) => m.id));
    // Keep only ids that really belong to this hero and are enabled, in the
    // requested order; ignore anything stale.
    const desired = orderedModIds.filter(
      (id) => heroSkinIds.has(id) && mods.find((m) => m.id === id)?.enabled
    );
    if (desired.length < 2) return;

    const globalEnabled = mods
      .filter((m) => m.enabled)
      .sort((a, b) => modLoadOrder(a) - modLoadOrder(b));

    const desiredSet = new Set(desired);
    let cursor = 0;
    const nextOrder = globalEnabled.map((m) =>
      desiredSet.has(m.id) ? desired[cursor++] : m.id
    );

    const prevOrder = globalEnabled.map((m) => m.id);
    if (nextOrder.every((id, i) => id === prevOrder[i])) return;

    await reorderMods(nextOrder);
  };

  // Delete a skin (all its variant VPKs) straight from the Locker. We confirm
  // first, then delete as one batch.
  // Shared delete confirmation for the Locker (hero skins + global cosmetics).
  // Holds the mods to remove as they looked when the prompt opened, and a
  // display name for the prompt copy.
  const [deletePrompt, setDeletePrompt] = useState<{ mods: Mod[]; name: string } | null>(null);
  const requestDeleteMods = (ids: string[], name: string) =>
    setDeletePrompt({ mods: mods.filter((m) => ids.includes(m.id)), name });
  const confirmDeleteMods = async () => {
    if (!deletePrompt) return;
    const { mods: doomed } = deletePrompt;
    setDeletePrompt(null);
    await deleteMods(doomed);
  };

  // Prop containers (soul containers + spirit urns) are single-select: each kind
  // has one in-game slot, so enabling one disables any other active mod of the
  // SAME kind, and clicking the already-active card turns it back off (vanilla).
  // A soul container and an urn can both be enabled (different slots). Other
  // global types keep normal multi-toggle.
  const selectGlobalMod = async (modId: string) => {
    const target = mods.find((m) => m.id === modId);
    if (!target) return false;
    const targetType = getEffectiveGlobalType(target);
    if (target.enabled || !isPropContainerType(targetType)) {
      return toggleMod(modId);
    }
    const active = mods.filter(
      (m) =>
        m.id !== modId && m.enabled && getEffectiveGlobalType(m) === targetType
    );
    for (const mod of active) {
      const current = useAppStore.getState().mods.find(candidate => modRestoreKey(candidate) === modRestoreKey(mod));
      if (current?.enabled && !await toggleMod(current.id)) return false;
    }
    const current = useAppStore.getState().mods.find(mod => modRestoreKey(mod) === modRestoreKey(target));
    return current ? current.enabled || toggleMod(current.id) : false;
  };

  if (!activeDeadlockPath) {
    return (
      <EmptyState
        icon={Shield}
        title={t('locker.page.noGamePathSet')}
        description={t('locker.empty.noGamePath')}
      />
    );
  }

  if (modsLoading || categoriesLoading) {
    // Mirrors the loaded page: the stats line and view controls, then the grid,
    // so the hero cards land where their placeholders were.
    return (
      <div className="p-6 space-y-6">
        <div className="flex h-10 items-center justify-between gap-3" aria-hidden>
          <Skeleton className="h-3 w-48" />
          <Skeleton className="h-10 w-24" />
        </div>
        <div
          className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3"
          aria-busy="true"
          aria-live="polite"
        >
          {Array.from({ length: 18 }).map((_, i) => (
            <HeroGallerySkeleton key={i} />
          ))}
        </div>
      </div>
    );
  }

  if (modsError || categoriesError) {
    return (
      <EmptyState
        icon={Shield}
        title={t('locker.page.errorLoadingLocker')}
        description={(modsError || categoriesError) ?? undefined}
        variant="error"
      />
    );
  }

  return (
    <div ref={lockerScrollRef} className="h-full overflow-y-auto">
      {/* Shared gradient def for the active hero-card customization glyphs. */}
      <FacetSheenDefs />
      {/* Bottom-LEFT of the content pane, not bottom-right: Layout pins the
          download-queue and sync indicators to bottom-right and they grow
          upward, so a 60px query would paint straight over them mid-download.
          Offset by the sidebar the same way the hero overlay is. z-30 is the
          ladder's "page-level overlay inside the content area" (index.css). */}
      {heroTypeahead.query &&
        createPortal(
          <div
            aria-hidden
            style={{ left: 'var(--grimoire-sidebar-width, 14rem)' }}
            className={`pointer-events-none fixed bottom-10 z-30 max-w-[45vw] truncate pl-12 font-reaver text-6xl uppercase tracking-wider text-text-primary drop-shadow-[0_2px_20px_rgba(0,0,0,0.75)] transition-opacity ease-out ${
              heroTypeaheadFading
                ? 'duration-[1500ms] opacity-0'
                : 'duration-[0ms] opacity-90'
            }`}
          >
            {heroTypeahead.query}
          </div>,
          document.body,
        )}
      <div data-locker-gallery-header
        className={`app-sticky-header sticky top-0 z-40 border-b border-border px-4 py-3 sm:px-6 ${settings?.sidebarTransparent
          ? 'app-background-fixed' : 'bg-bg-primary/95 backdrop-blur supports-[backdrop-filter]:bg-bg-primary/80'} ${
          heroOverlay.item || globalOverlay.item || missingOverlay.item ? 'invisible pointer-events-none' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm text-text-secondary">
          {[
            t('locker.page.heroCount', { count: displayedHeroList.length }),
            t('locker.page.skinCount', { count: installedSkinCount }),
            installedSoundCount > 0
              ? t('locker.page.soundCount', { count: installedSoundCount })
              : null,
          ]
            .filter(Boolean)
            .join(' • ')}
        </div>
        <div data-locker-gallery-toolbar className="flex flex-wrap items-center gap-2">
          {(hasShuffleableMods || shuffleIncluded.size > 0) && <ShufflePool />}
          {hasShuffleableMods && (
            <Button
              variant={shuffleOnLaunch ? 'primary' : 'toolbar'} icon={Shuffle}
              role="switch"
              aria-checked={shuffleOnLaunch}
              onClick={() => setShuffleOnLaunch(!shuffleOnLaunch)}
              className="group/toggle h-10! rounded-lg! px-3!"
              title={t('locker.randomize.onLaunchHint')}
            >
              <span>{t('locker.randomize.onLaunch')}</span>
              {shuffleOnLaunch && (
                <span
                  className={`rounded-full px-1.5 text-xs tabular-nums ${
                    shuffleIncluded.size > 0 ? 'bg-accent/15 text-accent' : 'bg-state-warning/15 text-state-warning'
                  }`}
                >
                  {shuffleIncluded.size}
                </span>
              )}
              <ToggleIndicator checked={shuffleOnLaunch} className="ml-0.5 scale-90" />
            </Button>
          )}
          {viewMode === 'list' && heroList.length > 0 && (
            <Button variant="toolbar" icon={allExpanded ? ChevronsDownUp : ChevronsUpDown}
              onClick={toggleExpandAll} className="h-10! rounded-lg! px-3!"
              title={allExpanded ? t('locker.page.collapseAllHeroes') : t('locker.page.expandAllHeroes')}>
              {allExpanded ? t('locker.page.collapseAll') : t('locker.page.expandAll')}
            </Button>
          )}
          <Button variant={hideEmptyHeroes ? 'primary' : 'toolbar'} icon={Filter}
            onClick={() => setHideEmptyHeroes(value => !value)} aria-pressed={hideEmptyHeroes}
            className="h-10! rounded-lg! px-3!"
            title={hideEmptyHeroes ? t('locker.page.showEmptyHeroes') : t('locker.page.hideEmptyHeroes')}>
            {hideEmptyHeroes ? t('locker.page.showEmpty') : t('locker.page.hideEmpty')}
          </Button>
          <ViewModeToggle
            value={viewMode}
            options={[
              { value: 'gallery', label: t('locker.page.gallery') },
              { value: 'list', label: t('locker.page.list') },
            ]}
            onChange={(mode) => setViewMode(mode as 'gallery' | 'list')}
          />
        </div>
      </div>
      </div>
      <div className="p-6 space-y-6">
      {heroList.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-64 text-text-secondary">
          <Layers className="w-12 h-12 mb-3 opacity-50" />
          <p>{t('locker.page.noHeroCategoriesFound')}</p>
        </div>
      ) : viewMode === 'gallery' ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
          {/* Always rendered: soul containers & spirit urns are imported from
              inside this drill-in, so the card must stay reachable even with
              nothing installed yet (otherwise the importer is unreachable). */}
          <GlobalGalleryCard
            count={globalCount}
            typeCount={globalTypeCount}
            onNavigate={() => navigate('/locker/global')}
            typeaheadClassName={heroTypeaheadCardState()}
          />
          {displayedHeroList.map((hero) => (
            <HeroGalleryCard
              key={hero.id}
              hero={hero}
              facets={galleryFacets.get(hero.id)!}
              inShufflePool={shuffleOnLaunch && shufflePoolHeroes.has(hero.id)}
              cardImage={heroCardImage(hero.id)}
              hideHeroName={heroHideName(hero.id)}
              isFavorite={favoriteHeroes.includes(hero.id)}
              typeaheadClassName={heroTypeaheadCardState(hero.id)}
              onNavigate={goToHero}
              onBrowse={openHeroInBrowse}
              onToggleFavorite={toggleFavoriteHero}
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {/* Always rendered (see gallery-view note): the Global drill-in is the
              only entry point to the soul-container / spirit-urn importer. */}
          <button
            type="button"
            onClick={() => navigate('/locker/global')}
            className={`group relative flex items-center gap-3 overflow-hidden rounded-lg border border-accent/40 bg-bg-secondary p-4 text-left transition-colors hover:border-accent/70 ${heroTypeaheadCardState()}`}
          >
            {/* Environment art bleeds behind the card; the left-to-right
                gradient keeps the text side dark, mirroring the list-view
                hero cards. */}
            <img
              src={GLOBAL_BG}
              alt=""
              aria-hidden
              className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center"
            />
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0 bg-gradient-to-r from-bg-secondary via-bg-secondary/80 to-bg-secondary/30"
            />
            <div className="relative z-10 min-w-0 flex-1">
              <div className="font-semibold text-text-primary drop-shadow-[0_1px_4px_rgba(0,0,0,0.7)]">
                {t('locker.page.global')}
              </div>
              <div className="text-xs text-text-secondary drop-shadow-[0_1px_3px_rgba(0,0,0,0.7)]">
                {globalCount > 0
                  ? `${t('locker.page.modCount', { count: globalCount })} · ${t('locker.page.categoryCount', { count: globalTypeCount })}`
                  : t('locker.page.globalEmptyHint')}
              </div>
            </div>
            <ChevronDown className="relative z-10 h-4 w-4 -rotate-90 text-text-secondary" />
          </button>
          {displayedHeroList.map((hero) => (
            <HeroCard
              key={hero.id}
              hero={hero}
              mods={heroMods.map.get(hero.id) ?? []}
              sounds={heroSounds.map.get(hero.id) ?? []}
              hasAbilityRecolor={Boolean(abilityRecolorSupport[hero.name])}
              cardImage={heroCardImage(hero.id)}
              expanded={expandedHeroes.has(hero.id)}
              typeaheadClassName={heroTypeaheadCardState(hero.id)}
              onToggleExpanded={() => toggleHeroExpanded(hero.id)}
              onBrowseSkins={() => openHeroInBrowse(hero)}
              onSelect={(modId) => toggleHeroMod(hero.id, modId)}
              onToggleVariant={(modId) => toggleHeroMod(hero.id, modId)}
              onRequestDelete={requestDeleteMods}
              includedSkinKeys={shuffleIncluded}
              onToggleShuffleIncluded={toggleShuffleIncluded}
              shuffleVariantChoices={shuffleVariants}
              onSetShuffleVariant={setShuffleVariant}
              shuffleArmed={shuffleOnLaunch}
              isFavorite={favoriteHeroes.includes(hero.id)}
              onToggleFavorite={() =>
                setFavoriteHeroes((prev) =>
                  prev.includes(hero.id)
                    ? prev.filter((id) => id !== hero.id)
                    : [...prev, hero.id]
                )
              }
              hideNsfwPreviews={shouldBlurNsfw(settings)}
            />
          ))}
        </div>
      )}
    </div>

      {overlayHero && (
        <div
          ref={setHeroViewport}
          data-locker-hero-overlay
          className={`fixed bottom-0 right-0 top-0 z-30 overflow-hidden bg-bg-primary sidebar-offset-transition ${
            heroOverlay.closing ? 'animate-fade-out pointer-events-none' : 'animate-fade-in'
          }`}
          style={{ left: 'var(--grimoire-sidebar-width, 14rem)' }}
        >
          <LockerHeroView
            key={overlayHero.id}
            hero={overlayHero}
            navigation={{
              ...heroNeighbors,
              onNavigate: navigateAdjacentHero,
              enabled: !heroOverlay.closing,
            }}
            skinList={selectedHeroMods}
            soundList={selectedHeroSoundList}
            skinCount={selectedHeroSkinCount}
            isFavorite={favoriteHeroes.includes(overlayHero.id)}
            onBack={() => navigate('/locker')}
            onToggleFavorite={() =>
              setFavoriteHeroes((prev) =>
                prev.includes(overlayHero.id)
                  ? prev.filter((id) => id !== overlayHero.id)
                  : [...prev, overlayHero.id]
              )
            }
            onSelect={(modId) => toggleHeroMod(overlayHero.id, modId)}
            onToggleVariant={(modId) => toggleHeroMod(overlayHero.id, modId)}
            onReorderSkins={(orderedModIds) => reorderHeroSkins(overlayHero.id, orderedModIds)}
            onRequestDeleteSkin={requestDeleteMods}
            hideNsfwPreviews={shouldBlurNsfw(settings)}
            includedSkinKeys={shuffleIncluded}
            onToggleShuffleIncluded={toggleShuffleIncluded}
            shuffleVariantChoices={shuffleVariants}
            onSetShuffleVariant={setShuffleVariant}
            shuffleArmed={shuffleOnLaunch}
          />
          {/* Outside the keyed hero view: a hero change keeps the panel and its viewer in place. */}
          <FloatingPanelArea viewport={heroViewport}>
            <LockerViewerPanel />
          </FloatingPanelArea>
        </div>
      )}

      {missingOverlay.item && (
        <div
          className={`fixed bottom-0 right-0 top-0 z-30 overflow-hidden bg-bg-primary sidebar-offset-transition ${
            missingOverlay.closing ? 'animate-fade-out pointer-events-none' : 'animate-fade-in'
          }`}
          style={{ left: 'var(--grimoire-sidebar-width, 14rem)' }}
        >
          <div className="flex h-full flex-col items-center justify-center p-6 text-text-secondary">
            <Layers className="w-16 h-16 mb-4 opacity-50" />
            <h2 className="text-xl font-semibold text-text-primary mb-2">{t('locker.page.heroNotFound')}</h2>
            <button
              type="button"
              onClick={() => navigate('/locker')}
              className="mt-3 px-4 py-2 rounded-lg border border-accent/40 bg-accent/10 hover:bg-accent/20 hover:border-accent/60 text-text-primary transition-colors cursor-pointer"
            >
              {t('locker.page.backToLocker')}
            </button>
          </div>
        </div>
      )}
      {/* The Global view sets its cards straight on full-bleed art under a dark
          wash, so it keeps the dark tokens in the light theme (always-dark). */}
      {globalOverlay.item && (
        <div
          className={`always-dark fixed bottom-0 right-0 top-0 z-30 overflow-hidden bg-bg-primary sidebar-offset-transition ${
            globalOverlay.closing ? 'animate-fade-out pointer-events-none' : 'animate-fade-in'
          }`}
          style={{ left: 'var(--grimoire-sidebar-width, 14rem)' }}
        >
          <LockerGlobalView
            groups={globalGroups}
            priorityMods={priorityMods}
            hideNsfw={shouldBlurNsfw(settings)}
            onBack={() => navigate('/locker')}
            onToggle={selectGlobalMod}
            onReorderPriorityMods={reorderPriorityMods}
            onAddGlobal={() => setGlobalPickerOpen(true)}
            onRemoveGlobal={removeModFromGlobal}
            otherMods={otherMods}
            onRequestDelete={requestDeleteMods}
            onImportSoul={() => setSoulImportOpen(true)}
            onImportUrn={() => setUrnImportOpen(true)}
            shuffleArmed={shuffleOnLaunch}
            includedShuffleKeys={shuffleIncluded}
            excludedShuffleKeys={excludedShuffleKeys}
            onToggleShuffleIncluded={toggleShuffleIncluded}
            heroList={heroList}
          />
        </div>
      )}

      {globalPickerOpen && (
        <GlobalModPicker
          mods={visibleMods}
          hideNsfwPreviews={shouldBlurNsfw(settings)}
          onClose={() => setGlobalPickerOpen(false)}
          onConfirm={addModsToGlobal}
        />
      )}

      {soulImportOpen && (
        <Suspense fallback={null}>
          <SoulContainerImportModal
            onClose={() => setSoulImportOpen(false)}
            existingSoulImports={existingSoulImports}
            onImported={() => {
              void loadMods();
            }}
          />
        </Suspense>
      )}

      {urnImportOpen && (
        <Suspense fallback={null}>
          <SpiritUrnImportModal
            onClose={() => setUrnImportOpen(false)}
            existingUrnImports={existingUrnImports}
            onImported={() => {
              void loadMods();
            }}
          />
        </Suspense>
      )}

      <ConfirmModal
        isOpen={deletePrompt !== null}
        variant="danger"
        title={t('locker.deleteConfirm.title')}
        message={t('locker.deleteConfirm.body', { name: deletePrompt?.name ?? '' })}
        confirmLabel={t('common.actions.delete')}
        onConfirm={confirmDeleteMods}
        onCancel={() => setDeletePrompt(null)}
      />
    </div>
  );
}


interface HeroCardProps {
  hero: HeroCategory;
  mods: Mod[];
  sounds: Mod[];
  hasAbilityRecolor: boolean;
  /** Issue #208: the active skin's chosen Locker image (data URL), shown as the
   *  card backdrop in place of the hero render. Undefined = use the render. */
  cardImage?: string;
  expanded: boolean;
  onToggleExpanded: () => void;
  onBrowseSkins: () => void;
  onSelect: (modId: string) => Promise<boolean> | void;
  onToggleVariant: (modId: string) => Promise<boolean> | void;
  onRequestDelete: (modIds: string[], name: string) => void;
  includedSkinKeys: Set<string>;
  onToggleShuffleIncluded: (skinKey: string) => void;
  shuffleVariantChoices: ReadonlyMap<string, VariantChoice>;
  onSetShuffleVariant: (skinKey: string, choice: VariantChoice | null) => void;
  shuffleArmed: boolean;
  isFavorite: boolean;
  onToggleFavorite: () => void;
  hideNsfwPreviews: boolean;
  /** Typeahead highlight/dim classes, merged into the card root. Applied to the
   *  card itself rather than a wrapper so the ring tracks the hover transform. */
  typeaheadClassName?: string;
}

interface HeroGalleryCardProps {
  hero: HeroCategory;
  /** Per-axis customization state (skin/sound/card/effect) rendered as the
   *  top-left indicator icons: accent when active, muted when installed but not
   *  enabled. Absent keys render no icon. */
  facets: HeroFacets;
  /** True when the shuffle switch is armed AND this hero has a skin in the pool;
   *  surfaces a shuffle badge so the rotation is visible at a glance. */
  inShufflePool?: boolean;
  /** Issue #208: the active skin's chosen Locker image (data URL), shown as the
   *  card backdrop in place of the hero render. Undefined = use the render. */
  cardImage?: string;
  /** Issue #208: hide the hero name label because the active skin's image
   *  already shows the hero name. Only meaningful when cardImage is set. */
  hideHeroName?: boolean;
  isFavorite: boolean;
  onNavigate: (hero: HeroCategory) => void;
  onBrowse: (hero: HeroCategory) => void;
  onToggleFavorite: (hero: HeroCategory) => void;
  /** Typeahead highlight/dim classes, merged into the card root. Applied to the
   *  card itself rather than a wrapper so the ring tracks the hover transform. */
  typeaheadClassName?: string;
}

const GLOBAL_BG = getAssetPath('/locker/global-bg.webp');

interface GlobalGalleryCardProps {
  count: number;
  typeCount: number;
  onNavigate: () => void;
  /** Typeahead dim class. The Global tile never matches a hero query, so this
   *  only ever dims it alongside the nonmatching heroes. */
  typeaheadClassName?: string;
}

/**
 * Gallery tile for the global (non-hero) cosmetics, sized to match the hero
 * cards. Heroes have render art; Global leans on the environment backdrop +
 * an icon for its own identity. Clicking drills into LockerGlobalView.
 */
function GlobalGalleryCard({ count, typeCount, onNavigate, typeaheadClassName = '' }: GlobalGalleryCardProps) {
  const { t } = useTranslation();
  const isEmpty = count === 0;
  return (
    <div
      onClick={onNavigate}
      className={`group relative w-full cursor-pointer overflow-hidden rounded-2xl border border-border bg-bg-secondary text-left shadow-sm transition-transform duration-300 hover:-translate-y-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${typeaheadClassName}`}
    >
      <div className="relative aspect-[3/4]">
        <img
          src={GLOBAL_BG}
          alt=""
          aria-hidden
          className="absolute inset-0 h-full w-full object-cover object-center transition-transform duration-500 group-hover:scale-[1.06]"
        />
        {/* Subtle top highlight for depth, matching the hero cards. */}
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,_rgba(255,255,255,0.06),_transparent_55%)] opacity-60 transition-opacity duration-300 group-hover:opacity-100" />
        {/* The count badge only earns its spot once something is installed; an
            empty Global card leans on the bottom import hint instead. */}
        {!isEmpty && (
          <div className="absolute left-2 top-2 z-20 rounded-full bg-black/45 px-2 py-0.5 text-[10px] font-medium text-white/85 backdrop-blur-sm">
            {t('locker.page.modCount', { count })}
          </div>
        )}
      </div>
      <div className="absolute inset-x-0 bottom-0 flex flex-col items-end bg-gradient-to-t from-black/70 to-transparent p-2 text-right sm:p-3">
        <div className="font-reaver text-lg leading-tight tracking-wide text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.6)]">
          {t('locker.page.global')}
        </div>
        <div className="text-2xs text-white/70 drop-shadow-[0_2px_12px_rgba(0,0,0,0.6)]">
          {isEmpty
            ? t('locker.page.globalEmptyHint')
            : t('locker.page.categoryCount', { count: typeCount })}
        </div>
      </div>
    </div>
  );
}

const CURSOR_TAB = 'cursor' as const;
const PRIORITY_TAB = 'priority' as const;
const OTHER_TAB = 'other' as const;
type GeneralTabId = GlobalModType | typeof CURSOR_TAB | typeof PRIORITY_TAB | typeof OTHER_TAB;
function generalTabLabel(tab: GeneralTabId, t: (key: string) => string): string {
  if (tab === PRIORITY_TAB) return t('installed.priority.chip');
  return tab === OTHER_TAB ? t('locker.page.other') : tab === CURSOR_TAB ? t('locker.cursors.tab') : globalModTypeLabel(tab, t);
}

interface LockerGlobalViewProps {
  groups: GlobalModGroups;
  /** Priority-root (Global) mods, sorted with enabled load order first. */
  priorityMods: Mod[];
  hideNsfw: boolean;
  onBack: () => void;
  onToggle: (modId: string) => Promise<boolean> | void;
  onReorderPriorityMods: (orderedIds: string[]) => Promise<void>;
  onAddGlobal: () => void;
  onRemoveGlobal: (modId: string) => Promise<void>;
  otherMods: Mod[];
  /** Request deletion of a global mod (its VPK). The page owns the confirm. */
  onRequestDelete: (modIds: string[], name: string) => void;
  /** Open the soul-container GLB import modal (shown on the soul-container tab). */
  onImportSoul: () => void;
  /** Open the Spirit Urn GLB import modal (shown on the spirit-urn tab). */
  onImportUrn: () => void;
  /** Master "shuffle on launch" switch: keeps the per-card opt-in visible. */
  shuffleArmed: boolean;
  /** Shuffle keys (shufflePoolKey) already in the launch-shuffle pool. */
  includedShuffleKeys: Set<string>;
  excludedShuffleKeys: ReadonlySet<string>;
  /** Add/remove a mod from the launch-shuffle pool. */
  onToggleShuffleIncluded: (shuffleKey: string) => void;
  /**
   * Hero categories, so a card can tell whether the planner would actually
   * place it in a hero group. Without it a Locker-managed skin matching no hero
   * would get an opt-in the shuffle silently ignores.
   */
  heroList: { id: number; name: string }[];
}

/**
 * Drill-in panel for the Global card: a Deadlock environment backdrop under a
 * frosted-glass carousel of cosmetic types (echoing the LockerHeroView shell's
 * art + blur language). Selecting a tile reveals that type's toggleable mods.
 */
function LockerGlobalView({ groups, priorityMods, hideNsfw, onBack, onToggle, onReorderPriorityMods, onAddGlobal, onRemoveGlobal, otherMods, onRequestDelete, onImportSoul, onImportUrn, includedShuffleKeys, excludedShuffleKeys, onToggleShuffleIncluded, heroList }: LockerGlobalViewProps) {
  const { t } = useTranslation();
  const { favorites, toggleFavorite } = useModFavorites();
  const soundVolume = useAppStore((s) => s.soundVolume);
  const revealNsfwOnHover = useAppStore((s) => s.settings?.revealNsfwOnHover ?? false);
  // Every tab is selectable, empty or not. We still default the landing tab to
  // the first populated type (or a prop container when nothing is installed),
  // so the view opens on something meaningful rather than a blank pane.
  const [selectedType, setSelectedType] = useState<GeneralTabId>(
    () => GLOBAL_MOD_TYPE_ORDER.find((type) => groups[type].length > 0) ?? (priorityMods.length ? PRIORITY_TAB : otherMods.length ? OTHER_TAB : 'soul-container')
  );
  // Keep populated built-in categories above empty categories.
  const cursorPackCount = useCursorPackStore((s) => s.packs.length);
  const countForTab = (tab: GeneralTabId) => {
    if (tab === CURSOR_TAB) return cursorPackCount;
    if (tab === PRIORITY_TAB) return priorityMods.length;
    if (tab === OTHER_TAB) return otherMods.length;
    return groups[tab].length;
  };
  const builtinTabIds: readonly GeneralTabId[] = [...GLOBAL_MOD_TYPE_ORDER, CURSOR_TAB, PRIORITY_TAB];
  const fixedTabIds = [
    ...builtinTabIds.filter((tab) => countForTab(tab) > 0),
    ...builtinTabIds.filter((tab) => countForTab(tab) === 0),
    OTHER_TAB,
  ];
  const fixedTabOrder = fixedTabIds.join();
  // Sliding active-tab highlight, mirroring the main sidebar's glide: one
  // indicator element animates between the tab rows rather than each row
  // toggling its own background (which snaps). Refs feed its measured position.
  const tabRefs = useRef<Map<GeneralTabId, HTMLButtonElement | null>>(new Map());
  const [tabIndicator, setTabIndicator] = useState<{ top: number; height: number } | null>(null);
  // Any type is a valid selection now (empty tabs render their own empty
  // state), so the active tab is simply whatever the user picked.
  const activeType = selectedType;
  const isPriorityTab = activeType === PRIORITY_TAB;
  // Memoized: the shuffle derivations below key off this array, and a fresh
  // `?? []` on every render would recompute them for nothing.
  const activeMods: Mod[] = useMemo(() => {
    if (activeType === CURSOR_TAB) return [];
    if (activeType === PRIORITY_TAB) {
      return sortLockerMods(priorityMods, {
        favorites, keyOf: modPreferenceKey, isActive: mod => mod.enabled,
      });
    }
    return sortLockerMods(activeType === OTHER_TAB ? otherMods : groups[activeType] ?? [], {
      favorites, keyOf: modPreferenceKey, isActive: mod => mod.enabled,
    });
  }, [activeType, groups, priorityMods, otherMods, favorites]);
  // Track the active row's box so the highlight can glide to it. Measured in a
  // layout effect (pre-paint) to avoid a one-frame jump on first mount. Also
  // re-measured when a tab fills up or empties out and changes the row order.
  useLayoutEffect(() => {
    const el = tabRefs.current.get(activeType);
    if (el) setTabIndicator({ top: el.offsetTop, height: el.offsetHeight });
  }, [activeType, fixedTabOrder]);
  // Prop categories reuse the shared 3D canvas; only urns and soul containers import GLBs.
  // Never true for the Global tab: priority mods are ordinary multi-toggle cards.
  const isPatronPreview = activeType === 'hidden-king' || activeType === 'archmother';
  const isPropPreview =
    activeType !== PRIORITY_TAB && activeType !== CURSOR_TAB && activeType !== OTHER_TAB && !!generalPropModel(activeType);
  const canImportProp = activeType === 'soul-container' || activeType === 'spirit-urn';
  const total = new Set([
    ...GLOBAL_MOD_TYPE_ORDER.flatMap((type) => groups[type].map((mod) => mod.id)),
    ...priorityMods.map((mod) => mod.id),
    ...otherMods.map((mod) => mod.id),
  ]).size + cursorPackCount;
  // The scrollable card pane: the shared soul-container canvas clamps each
  // card's render rect to this element so models never bleed past the pane.
  const paneRef = useRef<HTMLDivElement>(null);

  // Empty tabs should read as a compact card in the pane, not as a wide banner.
  // `my-auto` centers the card in the space below the tab heading, while the
  // small upward translation compensates for that heading so the card remains
  // visually centered in the pane as a whole.
  const emptyTabClass =
    'my-auto flex min-h-60 w-full max-w-md -translate-y-5 self-center flex-col items-center justify-center gap-3 rounded-xl border border-hl/15 bg-bg-secondary/70 px-8 py-10 text-center shadow-2xl shadow-black/25 backdrop-blur-md';

  // Offer shuffle controls only for a group the planner can handle.
  const shuffleKinds = useMemo(
    () => new Map(activeMods.map((mod) => [mod.id, shuffleGroupKind(mod, { heroList, excludedSkinKeys: excludedShuffleKeys })])),
    [activeMods, heroList, excludedShuffleKeys]
  );
  const renderTab = (type: GeneralTabId) => {
    const count = countForTab(type);
    const isActive = type === activeType;
    const isEmpty = count === 0;
    // Every tab is clickable, empty or not: an empty tab opens its own
    // empty state (the importer for prop containers, an add-mods button for
    // a category, a Browse hint for the rest), which is more discoverable
    // than a dead disabled row.
    return (
      <button
        key={type}
        ref={(el) => {
          tabRefs.current.set(type, el);
        }}
        type="button"
        onClick={() => setSelectedType(type)}
        className={`relative z-10 flex cursor-pointer items-center gap-3 rounded-lg border border-transparent px-3 py-2.5 text-left transition-colors ${
          isActive ? '' : 'hover:bg-hl/10'
        }`}
      >
        <span className={`flex-1 truncate text-sm font-medium text-white ${isEmpty && !isActive ? 'opacity-50' : ''}`}>
          {generalTabLabel(type, t)}
        </span>
        <span className="text-xs text-white/50">{count}</span>
      </button>
    );
  };

  return (
    <SoulRegistryProvider>
    <div className="relative flex h-full overflow-hidden">
      {/* Background art (Deadlock environment), full-bleed behind both panels.
          A moderate overlay keeps the right-pane cards legible; the bottom
          gradient adds depth, matching the LockerHeroView shell. */}
      <div className="absolute inset-0 overflow-hidden bg-bg-primary">
        <img
          src={GLOBAL_BG}
          alt=""
          aria-hidden
          className="absolute inset-0 h-full w-full object-cover object-center animate-hero-zoom-in"
        />
        <div className="absolute inset-0 bg-bg-primary/55" />
        <div className="absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-black/50 to-transparent" />
      </div>

      {/* Progressive frosted-glass background — the same feathered, hard-edge-free
          treatment as LockerHeroView. Three stacked blur layers, each masked with
          a longer taper so the effective blur softens from heavy to clear instead
          of stopping on a border. The container is far wider than the sidebar so
          the gradient has runway to feather all the way out. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 left-0 z-[5] hidden lg:block lg:w-[560px] xl:w-[620px]"
      >
        <div
          className="absolute inset-0"
          style={{
            backdropFilter: 'blur(48px) saturate(135%)',
            WebkitBackdropFilter: 'blur(48px) saturate(135%)',
            WebkitMaskImage: 'linear-gradient(to right, black 0%, black 18%, transparent 92%)',
            maskImage: 'linear-gradient(to right, black 0%, black 18%, transparent 92%)',
          }}
        />
        <div
          className="absolute inset-0"
          style={{
            backdropFilter: 'blur(24px)',
            WebkitBackdropFilter: 'blur(24px)',
            WebkitMaskImage: 'linear-gradient(to right, black 0%, black 12%, transparent 72%)',
            maskImage: 'linear-gradient(to right, black 0%, black 12%, transparent 72%)',
          }}
        />
        <div
          className="absolute inset-0"
          style={{
            backdropFilter: 'blur(10px)',
            WebkitBackdropFilter: 'blur(10px)',
            WebkitMaskImage: 'linear-gradient(to right, black 0%, black 8%, transparent 52%)',
            maskImage: 'linear-gradient(to right, black 0%, black 8%, transparent 52%)',
          }}
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(to right, var(--color-bg-secondary) 0%, rgba(26,26,26,0.95) 28%, rgba(26,26,26,0.75) 50%, rgba(26,26,26,0.4) 70%, rgba(26,26,26,0.15) 85%, transparent 96%)',
          }}
        />
      </div>

      {/* Left sidebar: type selector. Transparent on lg so the feathered glass
          above shows through; slides in like the hero panel. */}
      <div className="relative z-10 flex w-[260px] flex-shrink-0 flex-col gap-6 overflow-y-auto scrollbar-glass bg-bg-secondary p-6 animate-slide-in-left lg:w-[300px] lg:bg-transparent xl:w-[340px]">
        <button
          type="button"
          onClick={onBack}
          className="flex w-fit items-center gap-2 text-sm text-text-secondary transition-colors hover:text-text-primary"
        >
          <ArrowLeft className="h-4 w-4" />
          {t('locker.page.back')}
        </button>

        <div className="flex items-baseline gap-2">
          <h2 className="text-lg font-semibold text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.6)]">
            {t('locker.page.global')}
          </h2>
          <span className="text-xs text-white/60">
            {t('locker.page.modCount', { count: total })}
          </span>
        </div>

        <nav className="relative flex flex-col gap-1.5">
          {/* The sliding highlight, glided between rows via a measured transform
              (matches the main sidebar's active indicator). */}
          {tabIndicator && (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-x-0 top-0 z-0 rounded-lg border border-accent/60 bg-accent/15 transition-transform duration-300 ease-out motion-reduce:transition-none"
              style={{
                height: tabIndicator.height,
                transform: `translateY(${tabIndicator.top}px)`,
              }}
            />
          )}
          {fixedTabIds.map(renderTab)}
        </nav>
      </div>

      {/* Right pane: the selected type's mods as cards. Keyed on the active type
          so its content re-runs the fade on every tab switch (the tab-content
          transition), which doubles as the drill-in entrance on first mount.

          The fade is skipped on prop-container tabs (Soul Container / Spirit
          Urn): animate-fade-in fills forwards, and a running-or-filling opacity
          animation makes this wrapper a permanent stacking context, which traps
          the cards' z-10 tags and z-20 kebab/delete chrome at the wrapper's
          z-auto level, UNDER the shared model canvas (z-[5], a sibling below).
          The models pop in on their own schedule anyway (the overlay canvas
          ignores CSS opacity), so those tabs lose nothing real. */}
      <div ref={paneRef} className="relative z-10 flex-1 overflow-y-auto scrollbar-glass">
        <div
          key={activeType}
          className={`flex min-h-full flex-col gap-4 p-6 ${isPropPreview ? '' : 'animate-fade-in'}`}
        >
          {activeType ? (
            <>
              <div className="flex items-baseline gap-2">
                <h3 className="text-base font-semibold text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.6)]">
                  {generalTabLabel(activeType, t)}
                </h3>
                <span className="text-xs text-white/60">
                  {t('locker.page.modCount', { count: countForTab(activeType) })}
                </span>
                {activeType === CURSOR_TAB && <CursorImportButton />}
                {isPriorityTab && (
                  <button
                    type="button"
                    onClick={onAddGlobal}
                    className="ml-auto inline-flex cursor-pointer items-center gap-1.5 self-center rounded-sm border border-accent/40 bg-accent/10 px-3 py-1.5 text-xs font-medium text-text-primary transition-colors hover:border-accent/60 hover:bg-accent/20"
                    title={t('locker.globalPicker.description')}
                  >
                    <ArrowUpToLine className="h-3.5 w-3.5" />
                    {t('locker.globalPicker.trigger')}
                  </button>
                )}
                {canImportProp && (
                  <button
                    type="button"
                    onClick={activeType === 'spirit-urn' ? onImportUrn : onImportSoul}
                    className="ml-auto inline-flex items-center gap-1.5 self-center rounded-lg border border-accent/40 bg-accent/10 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:border-accent/60 hover:bg-accent/20"
                    title={activeType === 'spirit-urn' ? t('locker.urnImport.trigger.title') : t('locker.soulImport.trigger.title')}
                  >
                    {activeType === 'spirit-urn' ? <Box className="h-3.5 w-3.5" /> : <Ghost className="h-3.5 w-3.5" />}
                    {activeType === 'spirit-urn' ? t('locker.urnImport.trigger.label') : t('locker.soulImport.trigger.label')}
                  </button>
                )}
              </div>
              {isPriorityTab && (
                <SkinLoadOrderStrip
                  mods={priorityMods}
                  onReorder={onReorderPriorityMods}
                  hideNsfwPreviews={hideNsfw}
                  hint={t('locker.global.loadOrderHint')}
                />
              )}
              {activeType === CURSOR_TAB ? (
                <CursorPackPane />
              ) : activeMods.length === 0 && isPriorityTab ? (
                <div className={emptyTabClass}>
                  <ArrowUpToLine className="h-8 w-8 text-text-secondary" />
                  <p className="max-w-sm text-sm text-text-secondary">{t('locker.globalPicker.empty')}</p>
                  <button
                    type="button"
                    onClick={onAddGlobal}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm border border-accent/40 bg-accent/10 px-3 py-1.5 text-xs font-medium text-text-primary transition-colors hover:border-accent/60 hover:bg-accent/20"
                  >
                    <ArrowUpToLine className="h-3.5 w-3.5" />
                    {t('locker.globalPicker.trigger')}
                  </button>
                </div>
              ) : activeMods.length === 0 && canImportProp ? (
                <div className={emptyTabClass}>
                  {activeType === 'spirit-urn' ? (
                    <Box className="h-8 w-8 text-white/40" />
                  ) : (
                    <Ghost className="h-8 w-8 text-white/40" />
                  )}
                  <p className="max-w-sm text-sm text-white/70">
                    {t('locker.global.propEmpty', {
                      type: globalModTypeLabel(activeType, t),
                    })}
                  </p>
                  <button
                    type="button"
                    onClick={activeType === 'spirit-urn' ? onImportUrn : onImportSoul}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/10 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:border-accent/60 hover:bg-accent/20"
                  >
                    {activeType === 'spirit-urn' ? <Box className="h-3.5 w-3.5" /> : <Ghost className="h-3.5 w-3.5" />}
                    {activeType === 'spirit-urn' ? t('locker.urnImport.trigger.label') : t('locker.soulImport.trigger.label')}
                  </button>
                </div>
              ) : activeMods.length === 0 ? (
                // Non-prop types can't be imported, so the empty state just
                // points the user at Browse instead of an import button.
                <div className={emptyTabClass}>
                  <Layers className="h-8 w-8 text-white/40" />
                  <p className="max-w-sm text-sm text-white/70">
                    {t('locker.global.typeEmpty', {
                      type: generalTabLabel(activeType, t),
                    })}
                  </p>
                </div>
              ) : (
              <div className={LOCKER_CARD_GRID_CLASS}>
                {activeMods.map((mod, cardIndex) => {
                  const shuffleKind = shuffleKinds.get(mod.id) ?? null;
                  // Only mods the planner can re-roll get shuffle controls.
                  // Legacy priority-root mods stay out.
                  const shuffleOptIn = shuffleKind === 'hero' || shuffleKind === 'bucket';
                  // Axis-qualified: a classified mod pools under its bucket, so
                  // one click here can never arm the hero-skin sibling of the
                  // same GameBanana submission (or inherit its variant choice).
                  const shuffleKey = shufflePoolKey(mod);
                  const inShufflePool = shuffleOptIn && includedShuffleKeys.has(shuffleKey);
                  const activateCard = async (target: HTMLElement) => {
                    const toggled = await onToggle(mod.id);
                    if (mod.enabled && toggled === false) shakeElement(target.closest('[data-locker-mod-card]'));
                  };
                  const status = { active: mod.enabled, favorite: favorites.has(modPreferenceKey(mod)), shuffled: inShufflePool };
                  const cardActions = (<>
                    {isPriorityTab && (
                      <LockerCardAction
                        icon={ArrowDownToLine}
                        label={t('installed.priority.clear')}
                        onClick={() => { void onRemoveGlobal(mod.id); }}
                      />
                    )}
                    <LockerCardAction icon={Trash2} label={t('locker.global.deleteMod', { name: mod.name })}
                      onClick={() => onRequestDelete([mod.id], mod.name)} />
                    <ModFavoriteButton statusInBadge favorite={status.favorite}
                      onToggle={() => toggleFavorite(modPreferenceKey(mod))} />
                    {shuffleOptIn && <ShuffleIncludeButton statusInBadge name={mod.name} included={inShufflePool}
                      onToggle={() => onToggleShuffleIncluded(shuffleKey)} />}
                  </>);
                  return (
                    <LockerGeneralCard active={mod.enabled}
                      data-locker-mod-card={mod.id}
                      // Prop containers key on the content-stable sha256: their
                      // id/metaKey change when toggled, which would otherwise
                      // remount the card and reload its 3D model on every select.
                      // Other types keep the plain id key (original behavior).
                      key={
                        isPropPreview ? mod.sha256 ?? mod.id : mod.id
                      }
                      data-nsfw-hover-reveal={revealNsfwOnHover || undefined}
                      // Cards stagger in as the grid mounts; the delay is capped
                      // so a large grid still finishes settling quickly. fill-mode
                      // 'both' holds the hidden start frame through the delay so a
                      // delayed card never flashes visible first.
                      //
                      // Skipped for prop containers: their model is painted by the
                      // shared overlay canvas, which ignores the card's CSS
                      // opacity, so an opacity entrance would briefly float the
                      // model over an invisible card. (The pane wrapper's fade is
                      // skipped on these tabs too, see above.) The model's own
                      // load-in covers their entrance instead.
                      style={
                        isPropPreview
                          ? undefined
                          : {
                              animationDelay: `${Math.min(cardIndex, 12) * 35}ms`,
                              animationFillMode: 'both',
                            }
                      }
                      className={isPropPreview ? '' : 'animate-scale-in'}
                    >
                      <div className={`${LOCKER_CARD_MEDIA_CLASS} ${isPatronPreview ? 'aspect-[3/4]' : 'aspect-video'}`}>
                        {isPropPreview ? (
                          <Suspense fallback={null}>
                            <SoulContainerTile
                              tileId={`${mod.sha256 ?? mod.id}-${activeType}`}
                              modKey={mod.metaKey}
                              entry={generalPropModel(activeType)}
                              thumbnailUrl={mod.thumbnailUrl}
                              name={mod.name}
                              nsfw={mod.nsfw}
                              hideNsfw={hideNsfw}
                              actions={cardActions}
                              status={status}
                              portrait={isPatronPreview}
                              onActivate={target => { void activateCard(target); }}
                            />
                          </Suspense>
                        ) : (
                          <div className="h-full w-full">
                            <ModThumbnail
                              src={mod.thumbnailUrl}
                              alt={mod.name}
                              nsfw={mod.nsfw}
                              hideNsfw={hideNsfw}
                              className="h-full w-full"
                              imageClassName="origin-center transform-gpu will-change-transform transition-transform duration-200 group-hover/card:scale-[1.03]"
                              fallback={
                                <div className="flex h-full w-full items-center justify-center text-xs text-text-secondary">
                                  {t('locker.page.noPreview')}
                                </div>
                              }
                            />
                          </div>
                        )}
                        {!isPropPreview && <LockerCardHeader {...status}>{cardActions}</LockerCardHeader>}
                      </div>

                      {/* Title only — the whole card is the enable/disable control. */}
                      <div className="mt-auto px-0.5">
                        <h3
                          className={LOCKER_CARD_TITLE_CLASS}
                          title={mod.name}
                        >
                          {mod.name}
                        </h3>
                      </div>

                      {/* Audio preview for sound-backed global mods (Killstreak
                          Music). Sits above the full-card toggle overlay (z-20 >
                          z-10) and stops propagation so play/seek never also
                          toggles the mod, mirroring the hero Sounds tab. */}
                      {mod.audioUrl && (
                        <div
                          className="relative z-20 mt-2 px-0.5"
                          onClick={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                        >
                          <AudioPreviewPlayer src={mod.audioUrl} compact volume={soundVolume} />
                        </div>
                      )}

                      {/* Full-card click target: clicking anywhere enables/disables
                          the mod. Kept as a transparent overlay (not a wrapping
                          button) so the heading/markup stays valid. */}
                      <button
                        type="button"
                        onClick={e => { void activateCard(e.currentTarget); }}
                        aria-pressed={mod.enabled}
                        aria-label={
                          mod.enabled
                            ? t('locker.page.disableNamed', { name: mod.name })
                            : t('locker.page.enableNamed', { name: mod.name })
                        }
                        title={mod.enabled ? t('locker.page.clickToDisable') : t('locker.page.clickToEnable')}
                        className="absolute inset-0 z-10 cursor-pointer rounded-[10px] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                      />
                    </LockerGeneralCard>
                  );
                })}
              </div>
              )}
            </>
          ) : (
            <p className="text-sm text-white/70">{t('locker.page.noGlobalNonHeroCosmeticsInstalledYet')}</p>
          )}
        </div>

        {/* Shared 3D canvas for the Global prop-container grid (soul containers
            and spirit urns): one WebGL context renders every card (scissored into
            its on-screen rect), so the grid can't exhaust the browser's
            live-context cap. Mounted INSIDE the pane (not at the view root) so its
            z-[5] sits below each card's tags/kebab but above the card background,
            keeping chrome on top of the model.

            Kept mounted for the whole drill-in (not gated on the prop-container
            tab): tearing the WebGL context down and back up when switching to a
            non-prop tab and back was the main source of the model flicker. On a
            non-prop tab the registry is empty, so it simply paints nothing (a
            transparent, pointer-events-none overlay), which is cheap. */}
        {/* Local boundary: a WebGL context-creation / r3f failure degrades to no
            live canvas instead of bubbling to the app-level boundary, which would
            replace the whole app shell. Tiles that already failed to export keep
            showing their 2D thumbnails; tiles that exported fine just lose the live
            3D preview (the card chrome stays). */}
        <ErrorBoundary fallback={null}>
          <Suspense fallback={null}>
            <SoulContainerCanvas paneRef={paneRef} />
          </Suspense>
        </ErrorBoundary>
      </div>


    </div>
    </SoulRegistryProvider>
  );
}

function HeroGallerySkeleton() {
  return (
    <div className="relative overflow-hidden rounded-2xl border border-border bg-bg-secondary">
      <Skeleton className="relative aspect-[3/4]" rounded="none" />
      <div className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/70 to-transparent" />
      <div className="absolute bottom-0 left-0 right-0 p-3 space-y-1.5">
        <Skeleton className="h-3 w-2/3" rounded="sm" />
        <Skeleton className="h-2 w-1/3" rounded="sm" />
      </div>
    </div>
  );
}

const HeroGalleryCard = memo(function HeroGalleryCard({
  hero,
  facets,
  inShufflePool,
  cardImage,
  hideHeroName,
  isFavorite,
  onNavigate,
  onBrowse,
  onToggleFavorite,
  typeaheadClassName = '',
}: HeroGalleryCardProps) {
  const { t } = useTranslation();
  // The customization axes this hero actually has, in display order. Drives the
  // top-left indicator icons. Empty = no pill.
  const facetKeys = HERO_FACET_ORDER.filter((key) => facets[key]);
  const facetLabel = (key: HeroFacetKey): string =>
    key === 'skin'
      ? t('locker.page.facetSkin')
      : key === 'sound'
        ? t('locker.page.facetSound')
        : key === 'card'
          ? t('locker.page.facetCard')
          : t('locker.page.facetEffects');
  const facetTitle = facetKeys
    .map((key) =>
      facets[key] === 'installed'
        ? t('locker.page.facetInstalled', { label: facetLabel(key) })
        : facetLabel(key)
    )
    .join(' • ');
  const renderLocal = getHeroRenderPath(hero.name);
  const wikiUrl = getHeroWikiUrl(hero.name);
  const namePath = getHeroNamePath(hero.name);
  const facePositionX = getHeroFacePosition(hero.name).x;
  const [fallbackStep, setFallbackStep] = useState(0);
  const [nameFailed, setNameFailed] = useState(false);
  const [, setImageCacheVersion] = useState(0);

  // A user-provided card image (issue #208) wins over the render chain. Data
  // URLs paint immediately, so they skip the loaded-image gate / skeleton.
  const renderSrc = cardImage ?? (fallbackStep === 0
    ? renderLocal
    : fallbackStep === 1
      ? wikiUrl
      : fallbackStep === 2
        ? (hero.iconUrl ?? '')
        : '');
  const isRenderReady = !!cardImage || (!!renderSrc && lockerLoadedImageUrls.has(renderSrc));

  useEffect(() => {
    const tick = () => setImageCacheVersion((version) => version + 1);
    lockerImageListeners.add(tick);
    return () => {
      lockerImageListeners.delete(tick);
    };
  }, []);

  useEffect(() => {
    prewarmLockerImage(renderSrc);
    prewarmLockerImage(namePath);
  }, [namePath, renderSrc]);

  const handleRenderError = () => {
    if (fallbackStep === 0) {
      setFallbackStep(1);
      return;
    }
    if (fallbackStep === 1 && hero.iconUrl) {
      setFallbackStep(2);
      return;
    }
    setFallbackStep(3);
  };

  return (
    <div
      onClick={() => onNavigate(hero)}
      data-locker-hero-id={hero.id}
      className={`always-dark group relative w-full overflow-hidden rounded-2xl border border-border bg-bg-secondary text-left shadow-sm transition-transform duration-300 hover:-translate-y-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 cursor-pointer ${typeaheadClassName}`}
    >
      <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-transparent opacity-80" />
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,_rgba(255,255,255,0.06),_transparent_55%)] opacity-60 transition-opacity duration-300 group-hover:opacity-100" />
      <div className="relative aspect-[3/4]">
        {!isRenderReady && fallbackStep < 3 && (
          <div className="absolute inset-0 skeleton-shimmer bg-bg-tertiary" aria-hidden />
        )}
        {renderSrc && fallbackStep < 3 && (
          <>
            <div
              className="absolute inset-0 h-full w-full bg-cover will-change-transform backface-visibility-hidden group-hover:scale-[1.06] scale-100 transition-transform duration-500"
              style={{
                backgroundImage: `url(${JSON.stringify(renderSrc)})`,
                backgroundPosition: cardImage ? 'center' : `${facePositionX}% 20%`,
                imageRendering: 'auto',
                transform: 'translateZ(0)',
              }}
              aria-label={hero.name}
              role="img"
            />
            <img
              src={renderSrc}
              alt=""
              aria-hidden
              className="pointer-events-none absolute h-px w-px opacity-0"
              decoding="async"
              onLoad={() => {
                if (!cardImage) rememberLockerImageLoaded(renderSrc);
              }}
              onError={cardImage ? undefined : handleRenderError}
            />
          </>
        )}
        {fallbackStep === 3 && (
          <div className="absolute inset-0 flex items-center justify-center text-text-secondary">
            {hero.name}
          </div>
        )}
      </div>
      {/* Favorite toggle. Favorited cards keep a pinned filled star so the
          state reads at a glance in the sorted grid. Un-favorited cards keep
          the same slot but reveal a softer outline-star on hover, restoring
          the hover-to-favorite affordance. */}
      <button
        type="button"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onBrowse(hero);
        }}
        aria-label={t('locker.page.browseHeroSkins', { hero: hero.name })}
        title={t('locker.page.browseHeroSkins', { hero: hero.name })}
        className="absolute right-9 top-2 z-20 flex items-center justify-center rounded-full border border-hl/30 bg-black/40 p-1 text-white/85 opacity-0 backdrop-blur-sm transition-opacity hover:bg-black/60 focus-visible:opacity-100 group-hover:opacity-100"
      >
        <ExternalLink className="h-3 w-3" />
      </button>
      <button
        type="button"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onToggleFavorite(hero);
        }}
        aria-label={isFavorite ? t('locker.page.unfavorite') : t('locker.page.favorite')}
        title={isFavorite ? t('locker.page.unfavorite') : t('locker.page.favorite')}
        className={`absolute right-2 top-2 z-20 flex items-center justify-center rounded-full border p-1 transition-opacity ${
          isFavorite
            ? 'border-yellow-400/60 bg-yellow-400/20 text-yellow-300 opacity-100'
            : 'border-hl/30 bg-black/40 text-white/85 backdrop-blur-sm opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-black/60'
        }`}
      >
        <Star className={`w-3 h-3 ${isFavorite ? 'fill-current' : ''}`} />
      </button>
      {/* Customization indicators (top-left): one icon per axis the hero has
          something on (skin / sound / card art / ability effect). Active glyphs
          are filled with a vertical sheen gradient and hardened with a thin dark
          rim so they read as polished chips; installed-but-off stays a faint
          outline. Filled vs outline reads at a glance without the accent color. */}
      {(facetKeys.length > 0 || inShufflePool) && (
        <div
          className="absolute left-2 top-2 z-20 flex items-center gap-1.5 rounded-full bg-black/55 px-2 py-1 ring-1 ring-inset ring-hl/10 backdrop-blur-sm"
          title={[facetTitle, inShufflePool ? t('locker.randomize.inPool') : ''].filter(Boolean).join(' • ')}
          aria-label={[facetTitle, inShufflePool ? t('locker.randomize.inPool') : ''].filter(Boolean).join(' • ')}
        >
          {facetKeys.map((key) => {
            const Icon = HERO_FACET_ICONS[key];
            const active = facets[key] === 'active';
            return (
              <Icon
                key={key}
                className={`h-3.5 w-3.5 ${
                  active
                    ? 'text-[#3b4250] drop-shadow-[0_1px_1px_rgba(0,0,0,0.85)]'
                    : 'fill-none text-white/40 drop-shadow-[0_1px_2px_rgba(0,0,0,0.7)]'
                }`}
                fill={active ? `url(#${FACET_SHEEN_ID})` : 'none'}
                strokeWidth={active ? 1.5 : 2}
                aria-hidden
              />
            );
          })}
          {inShufflePool && (
            <Shuffle
              className="h-3.5 w-3.5 text-accent drop-shadow-[0_1px_2px_rgba(0,0,0,0.7)]"
              strokeWidth={2.25}
              aria-hidden
            />
          )}
        </div>
      )}
      {/* Issue #208: hide the name label when the active skin's image already
          shows the hero name. Without an override image the label always shows. */}
      {!(hideHeroName && cardImage) && (
        <div className="absolute bottom-0 left-0 right-0 p-2 sm:p-3 flex flex-col items-end text-right">
          {nameFailed ? (
            <div className="text-sm font-semibold text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.6)]">{hero.name}</div>
          ) : (
            <div className="relative w-[70%] h-6 sm:h-7 ml-auto">
              <img
                src={namePath}
                alt={hero.name}
                className="absolute inset-0 w-full h-full object-contain object-right drop-shadow-[0_2px_12px_rgba(0,0,0,0.6)] will-change-transform backface-visibility-hidden group-hover:scale-105 scale-100 transition-transform duration-300"
                style={{ transform: 'translateZ(0)' }}
                decoding="sync"
                loading="eager"
                onLoad={() => rememberLockerImageLoaded(namePath)}
                onError={() => setNameFailed(true)}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
});

function HeroCard({
  hero,
  mods,
  sounds,
  hasAbilityRecolor,
  cardImage,
  expanded,
  onToggleExpanded,
  onBrowseSkins,
  onSelect,
  onToggleVariant,
  onRequestDelete,
  includedSkinKeys,
  onToggleShuffleIncluded,
  shuffleVariantChoices,
  onSetShuffleVariant,
  shuffleArmed,
  isFavorite,
  onToggleFavorite,
  hideNsfwPreviews,
  typeaheadClassName = '',
}: HeroCardProps) {
  const { t } = useTranslation();
  const localUrl = getHeroRenderPath(hero.name);
  const wikiUrl = getHeroWikiUrl(hero.name);
  const facePositionX = getHeroFacePosition(hero.name).x;
  // Background art fallback chain mirrors the gallery card: local render ->
  // wiki render -> GameBanana icon -> none (solid panel).
  const [bgFallbackStep, setBgFallbackStep] = useState(0);
  const [section, setSection] = useState<'skins' | 'sounds'>('skins');
  const skinCount = useMemo(() => countLockerSkins(mods), [mods]);
  const soundCount = useMemo(() => countLockerSkins(sounds), [sounds]);
  const hasSounds = sounds.length > 0;
  // Drop back to skins if the active section empties out (e.g. last sound for
  // this hero got deleted/untagged) so the panel never sticks on empty.
  const activeSection = section === 'sounds' && !hasSounds ? 'skins' : section;
  const activeList = activeSection === 'sounds' ? sounds : mods;

  // A user-provided card image (issue #208) wins outright; otherwise fall back
  // through the render chain: local render -> wiki render -> GameBanana icon.
  const bgSrc =
    cardImage ??
    (bgFallbackStep === 0
      ? localUrl
      : bgFallbackStep === 1
        ? wikiUrl
        : bgFallbackStep === 2
          ? (hero.iconUrl ?? '')
          : '');

  const handleBgError = () => {
    if (bgFallbackStep === 0) {
      setBgFallbackStep(1);
      return;
    }
    if (bgFallbackStep === 1 && hero.iconUrl) {
      setBgFallbackStep(2);
      return;
    }
    setBgFallbackStep(3);
  };

  const countLabel =
    skinCount === 0 && soundCount === 0
      ? t('locker.page.noSkinsInstalled')
      : [
          skinCount > 0 ? t('locker.page.skinCount', { count: skinCount }) : null,
          soundCount > 0 ? t('locker.page.soundCount', { count: soundCount }) : null,
        ]
          .filter(Boolean)
          .join(' · ');

  return (
    <div
      data-locker-hero-id={hero.id}
      className={`group relative overflow-hidden rounded-lg border border-border bg-bg-secondary ${typeaheadClassName}`}
    >
      {/* Hero art bleeds behind the whole card; a gradient keeps the left side
          (where the text sits) dark enough to read, fading toward the portrait
          on the right. The expanded body lays a frosted-glass panel over it. */}
      {bgSrc && (
        <img
          src={bgSrc}
          alt=""
          aria-hidden
          decoding="async"
          onLoad={() => rememberLockerImageLoaded(bgSrc)}
          onError={cardImage ? undefined : handleBgError}
          className="pointer-events-none absolute inset-0 h-full w-full object-cover"
          style={{ objectPosition: cardImage ? 'center' : `${facePositionX}% 18%` }}
        />
      )}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-gradient-to-r from-bg-secondary via-bg-secondary/80 to-bg-secondary/30"
      />

      {/* Clickable header row toggles the dropdown. The favorite star is a
          separate sibling button so we don't nest interactive controls. */}
      <div className="relative z-10 flex items-stretch">
        <button
          type="button"
          onClick={onToggleExpanded}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-3 p-3 text-left cursor-pointer"
        >
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <div className="truncate font-semibold drop-shadow-[0_1px_4px_rgba(0,0,0,0.7)]">
                {hero.name}
              </div>
              {hasAbilityRecolor && (
                <RainbowPaletteIcon
                  className="h-3.5 w-3.5 flex-shrink-0 text-accent drop-shadow-[0_1px_4px_rgba(0,0,0,0.7)]"
                  title={t('locker.page.abilityColorRecoloringAvailable')}
                />
              )}
            </div>
            <div className="text-xs text-text-secondary drop-shadow-[0_1px_3px_rgba(0,0,0,0.7)]">
              {countLabel}
            </div>
          </div>
          <ChevronDown
            className={`w-4 h-4 flex-shrink-0 text-text-secondary transition-transform duration-200 ${
              expanded ? 'rotate-180' : ''
            }`}
          />
        </button>
        <button
          type="button"
          onClick={onToggleFavorite}
          className={`px-3 flex items-center transition-colors cursor-pointer ${
            isFavorite ? 'text-yellow-400' : 'text-text-secondary hover:text-text-primary'
          }`}
          title={isFavorite ? t('locker.page.unfavorite') : t('locker.page.favorite')}
        >
          <Star className={`w-4 h-4 ${isFavorite ? 'fill-current' : ''}`} />
        </button>
      </div>

      {expanded && (
      <div className="relative z-10 p-3 space-y-3 border-t border-border/70">
        {/* Section toggle: only when this hero has at least one Sound mod, so
            skins-only heroes don't get an empty Sounds tab. Mirrors the detail
            view (LockerHeroView). */}
        {hasSounds && (
          <div
            role="tablist"
            aria-label={t('locker.page.section')}
            className="inline-flex items-center rounded-full border border-border bg-bg-tertiary p-0.5 text-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeSection === 'skins'}
              onClick={() => setSection('skins')}
              className={`flex items-center gap-1.5 rounded-full px-3 py-1 transition-colors cursor-pointer ${
                activeSection === 'skins'
                  ? 'bg-accent/15 text-text-primary border border-accent/40'
                  : 'text-text-secondary hover:text-text-primary border border-transparent'
              }`}
            >
              <Shirt className="w-3.5 h-3.5" />
              {t('locker.page.skins')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeSection === 'sounds'}
              onClick={() => setSection('sounds')}
              className={`flex items-center gap-1.5 rounded-full px-3 py-1 transition-colors cursor-pointer ${
                activeSection === 'sounds'
                  ? 'bg-accent/15 text-text-primary border border-accent/40'
                  : 'text-text-secondary hover:text-text-primary border border-transparent'
              }`}
            >
              <Music className="w-3.5 h-3.5" />
              {t('locker.page.sounds')}
            </button>
          </div>
        )}
        <HeroSkinsPanel
          mods={activeList}
          onSelect={onSelect}
          onToggleVariant={onToggleVariant}
          onRequestDelete={onRequestDelete}
          includedSkinKeys={activeSection === 'skins' ? includedSkinKeys : undefined}
          onToggleShuffleIncluded={activeSection === 'skins' ? onToggleShuffleIncluded : undefined}
          shuffleVariantChoices={activeSection === 'skins' ? shuffleVariantChoices : undefined}
          onSetShuffleVariant={activeSection === 'skins' ? onSetShuffleVariant : undefined}
          shuffleArmed={shuffleArmed}
          hideNsfwPreviews={hideNsfwPreviews}
          showDownloadable={activeSection === 'skins'}
          browseAction={
            activeSection === 'skins'
              ? { label: t('common.actions.browse'), onClick: onBrowseSkins }
              : undefined
          }
          useHeroPortraitThumbnails={activeSection === 'sounds'}
          heroName={hero.name}
          emptyMessage={
            activeSection === 'sounds'
              ? t('locker.page.noSoundModsTagged')
              : t('locker.page.downloadASkinForThisHero')
          }
        />
      </div>
      )}
    </div>
  );
}
