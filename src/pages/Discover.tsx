import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Globe2,
  AlertTriangle,
  TrendingUp,
  Clock,
  Flame,
  CloudOff,
  Loader2,
  X,
  ExternalLink,
  Upload,
  User as UserIcon,
  Search,
  Eye,
  EyeOff,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { HERO_NAMES } from '@grimoire/social-types/heroes';
import { SteamIcon } from '../components/social/SteamIcon';
import { DiscordIcon } from '../components/social/DiscordIcon';
import {
  socialListProfiles,
  socialLike,
  socialUnlike,
  PROFILE_TAGS,
  MAX_PROFILE_TAGS,
  type SocialAuthProvider,
  type SocialListProfilesResponse,
  type SocialProfileSort,
  type SocialProfileTag,
} from '../lib/api';
import { useAppStore } from '../stores/appStore';
import { useSocialStore } from '../stores/socialStore';
import { Card, Button, IconButton } from '../components/common/ui';
import { Input } from '../components/common/forms';
import { HeroSelect, type HeroSelectOption } from '../components/common/HeroSelect';
import { EmptyState, PageHeader, PageLayout } from '../components/common/PageComponents';
import ImportProfileDialog from '../components/profiles/ImportProfileDialog';
import MyPublishedSection from '../components/social/MyPublishedSection';
import PublishPickerDialog from '../components/social/PublishPickerDialog';
import PublishDialog from '../components/social/PublishDialog';
import DiscoverProfileCard, {
  type DiscoverCardProfile,
} from '../components/social/DiscoverProfileCard';
import { getProfileTagLabelKey } from '../components/social/profileTagLabels';
import { getActiveDeadlockPath, shouldBlurNsfw } from '../lib/appSettings';
import { mergeProfileLikes } from '../components/social/profileLikes';
import {
  DISCOVER_LIST_CACHE_TTL_MS,
  buildDiscoverListCacheKey,
  getDiscoverCacheGeneration,
  invalidateDiscoverCache,
  readDiscoverListCache,
  writeDiscoverListCache,
} from '../lib/discoverCache';
import {
  advanceDiscoverLastSeen,
  newestProfileCreatedAt,
} from '../lib/discoverNotifications';
import { applyProfileUpdate } from '../components/social/profileUpdates';
import { Skeleton, SkeletonCircle, SkeletonText } from '../components/common/Skeleton';

// 'mine' is a client-side view, not a backend sort. We branch on it before
// hitting /v1/profiles and render the user's own published profiles instead.
type TabKey = Extract<SocialProfileSort, 'top' | 'trending' | 'new'> | 'mine';

const BROWSE_TABS: {
  key: Extract<TabKey, 'top' | 'trending' | 'new'>;
  labelKey: string;
  icon: typeof Flame;
}[] = [
  { key: 'top', labelKey: 'discover.tabs.top', icon: Flame },
  { key: 'trending', labelKey: 'discover.tabs.trending', icon: TrendingUp },
  { key: 'new', labelKey: 'discover.tabs.new', icon: Clock },
];

const SEARCH_DEBOUNCE_MS = 320;
const LOADER_DELAY_MS = 300;

export default function Discover() {
  const { t } = useTranslation();
  const settings = useAppStore((s) => s.settings);
  const installedMods = useAppStore((s) => s.mods);
  const globalHideNsfw = shouldBlurNsfw(settings);

  const signedIn = useSocialStore((s) => s.status.signedIn);
  const user = useSocialStore((s) => s.status.user);
  const availableProviders = useSocialStore((s) => s.availableProviders);
  const activeProvider = useSocialStore((s) => s.activeProvider);
  const signInBusy = useSocialStore((s) => s.loading);
  const signInError = useSocialStore((s) => s.error);
  const hydrateSocial = useSocialStore((s) => s.hydrate);
  const loadProviders = useSocialStore((s) => s.loadProviders);
  const login = useSocialStore((s) => s.login);
  const cancelLogin = useSocialStore((s) => s.cancelLogin);
  const clearSignInError = useSocialStore((s) => s.clearError);

  useEffect(() => {
    void hydrateSocial();
    void loadProviders();
  }, [hydrateSocial, loadProviders]);

  const handleSignIn = useCallback(
    async (provider: SocialAuthProvider = 'steam') => {
      try {
        await login(provider);
      } catch {
        // store already captured the error; banner shows it
      }
    },
    [login]
  );

  const discordAvailable = availableProviders.includes('discord');

  const [tab, setTab] = useState<TabKey>('top');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [selectedHero, setSelectedHero] = useState('');
  const [selectedTags, setSelectedTags] = useState<SocialProfileTag[]>([]);
  const [nsfwOverride, setNsfwOverride] = useState<boolean | null>(null);
  const hideNsfw = nsfwOverride ?? globalHideNsfw;

  const [data, setData] = useState<SocialListProfilesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [showSlowLoader, setShowSlowLoader] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [likingId, setLikingId] = useState<string | null>(null);
  const [viewerLiked, setViewerLiked] = useState<Record<string, boolean>>({});
  const [signInPulse, setSignInPulse] = useState(false);

  const [importTarget, setImportTarget] = useState<DiscoverCardProfile | null>(null);
  const [showPicker, setShowPicker] = useState(false);
  const [publishTarget, setPublishTarget] = useState<{ id: string; name: string } | null>(null);
  const [publishedTick, setPublishedTick] = useState(0);

  // Monotonic counter so stale in-flight list requests never overwrite fresher
  // filter/search results.
  const requestSeqRef = useRef(0);
  const slowLoaderTimerRef = useRef<number | null>(null);

  const clearSlowLoaderTimer = useCallback(() => {
    if (slowLoaderTimerRef.current !== null) {
      window.clearTimeout(slowLoaderTimerRef.current);
      slowLoaderTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearSlowLoaderTimer, [clearSlowLoaderTimer]);

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === debouncedQuery) return;
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput, debouncedQuery]);

  // Reset per-session NSFW override if the user changes the global setting.
  useEffect(() => {
    setNsfwOverride(null);
  }, [settings?.nsfwContentMode, globalHideNsfw]);

  // Local GameBanana submission ID set for O(1) "X/Y installed" card badges.
  const installedSubmissionIds = useMemo(() => {
    const ids = new Set<number>();
    for (const mod of installedMods) {
      if (typeof mod.gameBananaId === 'number' && mod.gameBananaId > 0) {
        ids.add(mod.gameBananaId);
      }
    }
    return ids;
  }, [installedMods]);

  const heroOptions = useMemo<HeroSelectOption[]>(() => {
    const sorted = [...HERO_NAMES].sort((a, b) => a.localeCompare(b));
    return [
      { value: '', label: t('discover.filters.allHeroes'), muted: true },
      ...sorted.map((hero) => ({
        value: hero,
        label: hero,
        heroName: hero,
      })),
    ];
  }, [t]);

  const heroSearchConfig = useMemo(
    () => ({
      ariaLabel: t('discover.filters.searchHeroes'),
      placeholder: t('discover.filters.searchHeroesPlaceholder'),
      getEmptyMessage: (query: string) => t('discover.filters.noHeroMatch', { query }),
      clearLabel: t('discover.filters.clearSearch'),
    }),
    [t]
  );

  const hasActiveFilters =
    debouncedQuery.length > 0 || selectedHero.length > 0 || selectedTags.length > 0;

  const clearFilters = useCallback(() => {
    setSearchInput('');
    setDebouncedQuery('');
    setSelectedHero('');
    setSelectedTags([]);
  }, []);

  const toggleTag = useCallback((tag: SocialProfileTag) => {
    setSelectedTags((prev) => {
      if (prev.includes(tag)) return prev.filter((item) => item !== tag);
      if (prev.length >= MAX_PROFILE_TAGS) return prev;
      return [...prev, tag];
    });
  }, []);

  const toggleHeroFromCard = useCallback((hero: string) => {
    setSelectedHero((prev) => (prev === hero ? '' : hero));
  }, []);

  const mergeViewerLiked = useCallback((profiles: SocialListProfilesResponse['profiles']) => {
    setViewerLiked((prev) => mergeProfileLikes(prev, profiles));
  }, []);

  const viewerId = signedIn && user ? user.id : '';

  // Clear viewer-specific like overrides whenever the signed-in account changes.
  useEffect(() => {
    setViewerLiked({});
  }, [viewerId]);

  const loadProfiles = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    if (tab === 'mine') {
      clearSlowLoaderTimer();
      setLoading(false);
      setShowSlowLoader(false);
      setLoadingMore(false);
      return;
    }
    const cacheGen = getDiscoverCacheGeneration();
    const cacheKey = buildDiscoverListCacheKey({
      tab,
      hero: selectedHero,
      tags: selectedTags,
      q: debouncedQuery,
      hideNsfw,
      viewerId,
    });
    const cached = readDiscoverListCache(cacheKey);
    const hasFreshCache = cached !== undefined && Date.now() - cached.fetchedAt < DISCOVER_LIST_CACHE_TTL_MS;

    clearSlowLoaderTimer();
    setLoadingMore(false);
    setError(null);

    if (cached) {
      setData(cached.data);
      mergeViewerLiked(cached.data.profiles);
      setLoading(false);
      setShowSlowLoader(false);
      if (hasFreshCache) return;
    } else {
      setLoading(true);
      if (hideNsfw) {
        setData((prev) =>
          prev
            ? { ...prev, profiles: prev.profiles.filter((p) => !p.has_nsfw) }
            : prev
        );
      }
      slowLoaderTimerRef.current = window.setTimeout(() => {
        if (seq === requestSeqRef.current) {
          setShowSlowLoader(true);
        }
      }, LOADER_DELAY_MS);
    }

    try {
      const res = await socialListProfiles({
        sort: tab,
        hero: selectedHero || undefined,
        tags: selectedTags.length > 0 ? selectedTags : undefined,
        q: debouncedQuery || undefined,
        hideNsfw,
        page: 1,
      });
      if (seq !== requestSeqRef.current) return;
      writeDiscoverListCache(cacheKey, res, cacheGen);
      if (cacheGen !== getDiscoverCacheGeneration()) return;
      advanceDiscoverLastSeen(newestProfileCreatedAt(res.profiles));
      setData(res);
      mergeViewerLiked(res.profiles);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      if (!cached) {
        if (hideNsfw) setData(null);
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (seq === requestSeqRef.current) {
        clearSlowLoaderTimer();
        setLoading(false);
        setShowSlowLoader(false);
      }
    }
  }, [
    tab,
    selectedHero,
    selectedTags,
    debouncedQuery,
    hideNsfw,
    viewerId,
    mergeViewerLiked,
    clearSlowLoaderTimer,
  ]);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  const handleRefresh = useCallback(() => {
    if (tab === 'mine') {
      setPublishedTick((n) => n + 1);
      return;
    }
    invalidateDiscoverCache();
    void loadProfiles();
  }, [tab, loadProfiles]);

  const hasMore = !!(data && data.profiles.length < data.total);

  const loadMore = useCallback(async () => {
    if (!data || loading || loadingMore || tab === 'mine' || !hasMore) return;
    const seq = requestSeqRef.current;
    setLoadingMore(true);
    setError(null);
    try {
      const nextPage = data.page + 1;
      const res = await socialListProfiles({
        sort: tab,
        hero: selectedHero || undefined,
        tags: selectedTags.length > 0 ? selectedTags : undefined,
        q: debouncedQuery || undefined,
        hideNsfw,
        page: nextPage,
      });
      if (seq !== requestSeqRef.current) return;
      setData((prev) => {
        if (!prev || prev !== data) return prev;
        const seen = new Set(prev.profiles.map((p) => p.id));
        const merged = prev.profiles.concat(res.profiles.filter((p) => !seen.has(p.id)));
        return { ...res, profiles: merged };
      });
      mergeViewerLiked(res.profiles);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === requestSeqRef.current) {
        setLoadingMore(false);
      }
    }
  }, [
    data,
    hasMore,
    hideNsfw,
    loading,
    loadingMore,
    mergeViewerLiked,
    tab,
    selectedHero,
    selectedTags,
    debouncedQuery,
  ]);

  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const onLoadMoreIntersect = useEffectEvent(() => { void loadMore(); });
  useEffect(() => {
    if (tab === 'mine' || !hasMore || loading || loadingMore || error) return;
    const node = loadMoreRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) onLoadMoreIntersect();
      },
      { rootMargin: '600px 0px' }
    );
    // Rearm after a new page lands so short pages still fill the viewport, and
    // after any load settles, including a stale page dropped by a tab switch.
    // A failed page leaves `error` set, so it never retries in a hot loop;
    // the next tab switch clears it.
    observer.observe(node);
    return () => observer.disconnect();
  }, [tab, hasMore, loading, loadingMore, error, data?.page, data?.profiles.length]);

  useEffect(() => {
    if (tab === 'mine' && !signedIn) setTab('top');
  }, [tab, signedIn]);

  const applyLikeUpdate = useCallback((id: string, likeCount: number, liked?: boolean) => {
    invalidateDiscoverCache();
    setData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        profiles: prev.profiles.map((p) =>
          p.id === id ? { ...p, like_count: likeCount } : p
        ),
      };
    });
    if (typeof liked === 'boolean') {
      setViewerLiked((prev) => ({ ...prev, [id]: liked }));
    }
  }, []);

  const handleCardLikeClick = useCallback(
    async (e: React.MouseEvent, profile: DiscoverCardProfile) => {
      e.stopPropagation();
      if (!signedIn) {
        setSignInPulse(true);
        window.setTimeout(() => setSignInPulse(false), 1200);
        return;
      }
      if (likingId) return;
      setLikingId(profile.id);
      const currentlyLiked = viewerLiked[profile.id] === true;
      try {
        const res = currentlyLiked
          ? await socialUnlike(profile.id)
          : await socialLike(profile.id);
        applyLikeUpdate(profile.id, res.like_count, res.viewer_has_liked);
      } catch (err) {
        try {
          const res = currentlyLiked
            ? await socialLike(profile.id)
            : await socialUnlike(profile.id);
          applyLikeUpdate(profile.id, res.like_count, res.viewer_has_liked);
        } catch {
          console.warn('[discover] like toggle failed:', err);
        }
      } finally {
        setLikingId(null);
      }
    },
    [signedIn, likingId, viewerLiked, applyLikeUpdate]
  );

  const headerAction = signedIn && user ? (
    <>
      <Button
        size="sm"
        icon={Upload}
        onClick={() => setShowPicker(true)}
        title={t('discover.publish.pickAndPublishTitle')}
      >
        {t('discover.publish.publishProfile')}
      </Button>
      <div
        className="flex items-center gap-2 px-2.5 py-1.5 rounded-sm bg-bg-secondary border border-hl/10"
        title={t('discover.header.signedInAs', { name: user.display_name })}
      >
        {user.avatar_url ? (
          <img
            src={user.avatar_url}
            alt=""
            referrerPolicy="no-referrer"
            className="w-5 h-5 rounded-full"
          />
        ) : (
          <UserIcon className="w-4 h-4 text-text-secondary" />
        )}
        <span className="text-xs text-text-primary truncate max-w-[10rem]">
          {user.display_name}
        </span>
      </div>
    </>
  ) : (
    <div
      className={`flex items-center gap-2 rounded-sm transition-shadow ${
        signInPulse ? 'ring-2 ring-accent ring-offset-2 ring-offset-bg-primary animate-pulse' : ''
      }`}
    >
      <Button
        size="sm"
        icon={SteamIcon}
        onClick={() => void handleSignIn('steam')}
        isLoading={signInBusy && activeProvider === 'steam'}
        disabled={signInBusy}
        title={t('discover.signIn.opensSteamHint')}
      >
        {t('discover.signIn.withSteam')}
      </Button>
      {discordAvailable && (
        <Button
          size="sm"
          variant="secondary"
          icon={DiscordIcon}
          onClick={() => void handleSignIn('discord')}
          isLoading={signInBusy && activeProvider === 'discord'}
          disabled={signInBusy}
          title={t('discover.signIn.opensDiscordHint')}
        >
          {t('discover.signIn.withDiscord')}
        </Button>
      )}
      {signInBusy && (
        <Button size="sm" variant="secondary" icon={X} onClick={cancelLogin}>
          {t('common.actions.cancel')}
        </Button>
      )}
    </div>
  );

  const headerDescription = (
    <>
      {t('discover.header.description')}
      {!signedIn && (
        <span className="text-text-tertiary">
          {' '}{t('discover.header.signInHint')}
        </span>
      )}
    </>
  );

  const atTagLimit = selectedTags.length >= MAX_PROFILE_TAGS;

  return (
    <>
      <PageLayout maxWidth="7xl">
        <div className="space-y-3">
          <PageHeader
            title={t('nav.discover')}
            description={headerDescription}
            action={headerAction}
          />

          <div className="relative flex items-center justify-between gap-3 border-b border-border">
            <div className="flex items-center gap-1">
              {BROWSE_TABS.map(({ key, labelKey, icon: Icon }) => {
                const active = tab === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTab(key)}
                    className={`px-3 py-2 -mb-px border-b-2 inline-flex items-center gap-2 text-sm transition-colors cursor-pointer ${
                      active
                        ? 'border-accent text-text-primary'
                        : 'border-transparent text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    {t(labelKey)}
                  </button>
                );
              })}
              {signedIn && (
                <button
                  type="button"
                  onClick={() => setTab('mine')}
                  className={`px-3 py-2 -mb-px border-b-2 inline-flex items-center gap-2 text-sm transition-colors cursor-pointer ${
                    tab === 'mine'
                      ? 'border-accent text-text-primary'
                      : 'border-transparent text-text-secondary hover:text-text-primary'
                  }`}
                >
                  <UserIcon className="w-4 h-4" />
                  {t('discover.tabs.yourProfile')}
                </button>
              )}
            </div>
            <div className="flex items-center gap-2 pr-0.5">
              {tab !== 'mine' && data && (
                <span className="text-xs text-text-tertiary tabular-nums">
                  {t('discover.header.profileCount', { count: data.total })}
                </span>
              )}
              <IconButton
                icon={RefreshCw}
                label={t('common.actions.refresh')}
                size="sm"
                tone="ghost"
                onClick={handleRefresh}
                disabled={tab !== 'mine' && loading}
              />
            </div>
            {tab !== 'mine' && showSlowLoader && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5 overflow-hidden"
              >
                <div className="h-full w-1/3 bg-accent/80 animate-pulse" />
              </div>
            )}
          </div>

          {tab !== 'mine' && (
            <div className="space-y-2.5">
              {/* Toolbar row: search, hero picker, NSFW toggle */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[220px]">
                  <Search
                    className="w-4 h-4 text-text-tertiary absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <Input
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        setDebouncedQuery(searchInput.trim());
                      } else if (e.key === 'Escape' && searchInput) {
                        setSearchInput('');
                        setDebouncedQuery('');
                      }
                    }}
                    placeholder={t('discover.filters.searchPlaceholder')}
                    aria-label={t('discover.filters.searchAriaLabel')}
                    maxLength={100}
                    className="h-8 pl-8 pr-8 text-xs"
                  />
                  {searchInput && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchInput('');
                        setDebouncedQuery('');
                      }}
                      aria-label={t('discover.filters.clearSearch')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-primary cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <HeroSelect
                  value={selectedHero}
                  options={heroOptions}
                  onChange={setSelectedHero}
                  ariaLabel={t('discover.filters.heroFilterAriaLabel')}
                  placeholder={t('discover.filters.allHeroes')}
                  size="sm"
                  className="w-44"
                  search={heroSearchConfig}
                />

                <Button
                  size="sm"
                  variant={hideNsfw ? 'secondary' : 'ghost'}
                  icon={hideNsfw ? EyeOff : Eye}
                  onClick={() => setNsfwOverride(!hideNsfw)}
                  aria-pressed={!hideNsfw}
                  title={
                    hideNsfw
                      ? t('discover.filters.nsfwHiddenHint')
                      : t('discover.filters.nsfwShownHint')
                  }
                >
                  {hideNsfw
                    ? t('discover.filters.nsfwHidden')
                    : t('discover.filters.nsfwShown')}
                </Button>
              </div>

              {/* Predefined tag filter chips */}
              <div className="flex items-center gap-1.5 flex-wrap">
                {PROFILE_TAGS.map((tag) => {
                  const active = selectedTags.includes(tag);
                  const disabled = !active && atTagLimit;
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleTag(tag)}
                      disabled={disabled}
                      aria-pressed={active}
                      className={`px-2 py-1 rounded-sm text-xs border transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40 disabled:cursor-not-allowed ${
                        active
                          ? 'bg-accent/15 border-accent text-text-primary'
                          : 'bg-bg-secondary border-hl/10 text-text-secondary hover:text-text-primary hover:border-hl/20'
                      }`}
                    >
                      {t(getProfileTagLabelKey(tag))}
                    </button>
                  );
                })}

                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="ml-1 inline-flex items-center gap-1 px-2 py-1 rounded-sm text-xs text-text-secondary hover:text-text-primary hover:bg-hl/5 transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    {t('discover.filters.clearAll')}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {!signedIn && signInBusy && (
          <div className="text-xs text-text-secondary flex items-start gap-1.5">
            <ExternalLink className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
            <span>
              {activeProvider === 'discord'
                ? t('discover.signIn.finishInBrowserDiscord')
                : t('discover.signIn.finishInBrowser')}
            </span>
          </div>
        )}
        {!signedIn && signInError && (
          <div className="bg-state-danger/10 border border-state-danger/30 rounded-sm p-2.5 text-xs text-state-danger flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
              <span className="break-words">{signInError}</span>
            </div>
            <button
              onClick={clearSignInError}
              className="text-state-danger hover:underline shrink-0 cursor-pointer"
            >
              {t('common.actions.dismiss')}
            </button>
          </div>
        )}

        {tab === 'mine' && signedIn && (
          <MyPublishedSection
            refreshKey={publishedTick}
            onPublishNew={() => setShowPicker(true)}
            onOpenProfile={(id) => {
              const seed = data?.profiles.find((p) => p.id === id) ?? null;
              if (seed) setImportTarget(seed);
            }}
            onUnpublished={(id) => {
              invalidateDiscoverCache();
              setData((prev) =>
                prev ? { ...prev, profiles: prev.profiles.filter((p) => p.id !== id) } : prev
              );
            }}
            onUpdated={(updated) => {
              invalidateDiscoverCache();
              setData((prev) =>
                prev
                  ? {
                      ...prev,
                      profiles: applyProfileUpdate(prev.profiles, updated, hideNsfw),
                    }
                  : prev
              );
            }}
          />
        )}

        {tab !== 'mine' && loading && !data && (
          <div
            className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4 items-stretch"
            aria-busy="true"
            aria-live="polite"
          >
            {Array.from({ length: 8 }).map((_, i) => (
              <Card key={i} contentClassName="p-0" className="overflow-hidden flex flex-col">
                <Skeleton className="aspect-video" rounded="none" />
                <div className="p-4 flex flex-col gap-3">
                  <div className="flex flex-col gap-2">
                    <Skeleton className="h-4" style={{ width: `${62 + ((i * 17) % 28)}%` }} />
                    <SkeletonText lines={2} lineClassName="h-3" />
                  </div>
                  <div className="pt-2.5 border-t border-hl/5 flex items-center gap-2.5">
                    <SkeletonCircle size={28} />
                    <div className="flex-1 space-y-1.5">
                      <Skeleton className="h-3 w-24" />
                      <Skeleton className="h-2.5 w-32" />
                    </div>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )}

        {tab !== 'mine' && error && (
          <EmptyState
            icon={CloudOff}
            variant="error"
            title={t('discover.error.title')}
            description={
              <div className="space-y-2">
                <p>{error}</p>
                <p className="text-xs text-text-secondary">
                  {t('discover.error.retryHint')}
                </p>
              </div>
            }
            action={
              <Button size="sm" variant="secondary" icon={RefreshCw} onClick={handleRefresh}>
                {t('common.actions.refresh')}
              </Button>
            }
          />
        )}

        {tab !== 'mine' && !loading && !error && data && data.profiles.length === 0 && (
          hasActiveFilters ? (
            <EmptyState
              icon={Search}
              title={t('discover.empty.noFilterMatchTitle')}
              description={t('discover.empty.noFilterMatchDescription')}
              action={
                <Button size="sm" variant="secondary" icon={RotateCcw} onClick={clearFilters}>
                  {t('discover.filters.clearAll')}
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={Globe2}
              title={t('discover.empty.title')}
              description={t('discover.empty.description')}
            />
          )
        )}

        {tab !== 'mine' && data && data.profiles.length > 0 && (
          <div
            className={`grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4 items-stretch transition-opacity duration-200 ${
              showSlowLoader ? 'opacity-70' : 'opacity-100'
            }`}
          >
            {data.profiles.map((p) => {
              let installedMatchCount = 0;
              if (p.mod_submission_ids && installedSubmissionIds.size > 0) {
                for (const subId of p.mod_submission_ids) {
                  if (installedSubmissionIds.has(subId)) installedMatchCount++;
                }
              }
              return (
                <DiscoverProfileCard
                  key={p.id}
                  profile={p}
                  isActive={importTarget?.id === p.id}
                  liked={viewerLiked[p.id] === true}
                  isLiking={likingId === p.id}
                  signedIn={signedIn}
                  installedMatchCount={installedMatchCount}
                  activeTags={selectedTags}
                  activeHero={selectedHero}
                  onOpen={() => setImportTarget(p)}
                  onLikeClick={handleCardLikeClick}
                  onTagClick={toggleTag}
                  onHeroClick={toggleHeroFromCard}
                />
              );
            })}
          </div>
        )}

        {tab !== 'mine' && hasMore && (
          <div
            ref={loadMoreRef}
            className="text-xs text-text-secondary text-center pt-2 inline-flex items-center gap-2 justify-center w-full"
          >
            {loadingMore ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                {t('discover.pagination.loadingMore')}
              </>
            ) : (
              <span className="opacity-60">
                {t('discover.pagination.showing', {
                  shown: data!.profiles.length,
                  total: data!.total,
                })}
              </span>
            )}
          </div>
        )}
      </PageLayout>

      {showPicker && (
        <PublishPickerDialog
          onClose={() => setShowPicker(false)}
          onPick={(picked) => {
            setShowPicker(false);
            setPublishTarget(picked);
          }}
        />
      )}
      {publishTarget && (
        <PublishDialog
          profileId={publishTarget.id}
          profileName={publishTarget.name}
          onClose={() => setPublishTarget(null)}
          onPublished={() => {
            invalidateDiscoverCache();
            setPublishedTick((n) => n + 1);
            setTab('mine');
          }}
        />
      )}
      {importTarget && (
        <ImportProfileDialog
          activeDeadlockPath={getActiveDeadlockPath(settings)}
          hideNsfwPreviews={hideNsfw}
          socialProfileId={importTarget.id}
          socialProfileSeed={importTarget}
          onClose={() => setImportTarget(null)}
          onImported={() => {
            // Stay open: the dialog shows a success state after the user
            // finishes. They can close it manually.
          }}
          onLikeChange={(id, likeCount, viewerHasLiked) =>
            applyLikeUpdate(id, likeCount, viewerHasLiked)
          }
          onSignInRequested={() => {
            void handleSignIn();
          }}
          onLikeWithoutSignIn={() => {
            setSignInPulse(true);
            window.setTimeout(() => setSignInPulse(false), 1200);
          }}
        />
      )}
    </>
  );
}
