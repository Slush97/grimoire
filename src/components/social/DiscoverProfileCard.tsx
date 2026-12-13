import type React from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Heart, Sparkles, User as UserIcon } from 'lucide-react';
import { Card } from '../common/ui';
import ProfileThumbnailMosaic from './ProfileThumbnailMosaic';
import { getProfileTagLabelKey } from './profileTagLabels';
import { formatRelativeDate } from '../../lib/dates';
import { getHeroChipIconPath } from '../../lib/lockerUtils';
import type {
  SocialListProfilesResponse,
  SocialProfileTag,
} from '../../lib/api';

export type DiscoverCardProfile = SocialListProfilesResponse['profiles'][number];

interface DiscoverProfileCardProps {
  profile: DiscoverCardProfile;
  isActive: boolean;
  liked: boolean;
  isLiking: boolean;
  signedIn: boolean;
  installedMatchCount: number;
  activeTags: readonly SocialProfileTag[];
  activeHero: string;
  onOpen: () => void;
  onLikeClick: (e: React.MouseEvent, profile: DiscoverCardProfile) => void;
  onTagClick: (tag: SocialProfileTag) => void;
  onHeroClick: (hero: string) => void;
}

function isoFromUnix(unixSec: number): string {
  return new Date(unixSec * 1000).toISOString();
}

export default function DiscoverProfileCard({
  profile: p,
  isActive,
  liked,
  isLiking,
  signedIn,
  installedMatchCount,
  activeTags,
  activeHero,
  onOpen,
  onLikeClick,
  onTagClick,
  onHeroClick,
}: DiscoverProfileCardProps) {
  const { t } = useTranslation();
  const thumbs = p.thumbnail_urls ?? [];
  const tags = p.tags ?? [];
  const visibleTags = tags.slice(0, 3);
  const extraTagCount = tags.length - visibleTags.length;
  const heroList = p.heroes && p.heroes.length > 0
    ? p.heroes
    : p.primary_hero
      ? [p.primary_hero]
      : [];
  // Only show hero chips on cards when filtering by a specific hero (so you
  // see why a multi-hero pack matched) or when the pack is focused on 1-2
  // heroes. Full-roster packs list all heroes in the detail modal instead.
  const displayedHeroes = activeHero && heroList.includes(activeHero)
    ? [activeHero]
    : heroList.length > 0 && heroList.length <= 2
      ? heroList
      : [];
  const hasChipRow = visibleTags.length > 0 || displayedHeroes.length > 0;

  return (
    <div
      id={`discover-card-${p.id}`}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
      className="h-full flex text-left rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer group"
    >
      <Card
        contentClassName="p-0 flex-1 flex flex-col"
        className={`w-full h-full overflow-hidden flex flex-col transition-colors ${
          isActive ? 'border-accent/50' : 'hover:border-hl/20'
        }`}
      >
        {/* Full-bleed 16:9 thumbnail strip */}
        <div className="relative aspect-video bg-bg-tertiary overflow-hidden shrink-0 border-b border-hl/5">
          <ProfileThumbnailMosaic urls={thumbs} />

          {(p.is_featured || p.has_nsfw) && (
            <div className="absolute top-2 left-2 flex items-center gap-1.5">
              {p.is_featured && (
                <span className="inline-flex items-center gap-1 text-2xs font-medium px-1.5 py-0.5 rounded-sm bg-bg-primary/80 backdrop-blur-sm text-accent border border-accent/40">
                  <Sparkles className="w-3 h-3" />
                  {t('discover.card.featured')}
                </span>
              )}
              {p.has_nsfw && (
                <span className="inline-flex items-center text-2xs font-medium px-1.5 py-0.5 rounded-sm bg-bg-primary/80 backdrop-blur-sm text-state-warning border border-state-warning/40">
                  {t('discover.card.nsfw')}
                </span>
              )}
            </div>
          )}

          {installedMatchCount > 0 && (
            <div
              className="absolute bottom-2 right-2 inline-flex items-center gap-1 text-2xs font-medium px-1.5 py-0.5 rounded-sm bg-bg-primary/80 backdrop-blur-sm text-state-success border border-state-success/35 tabular-nums"
              title={t('discover.card.installedMatchTitle', {
                installed: installedMatchCount,
                total: p.mod_submission_ids?.length ?? p.mod_count,
              })}
            >
              <Check className="w-3 h-3" />
              {t('discover.card.installedMatch', {
                installed: installedMatchCount,
                total: p.mod_submission_ids?.length ?? p.mod_count,
              })}
            </div>
          )}
        </div>

        {/* Body stretches to equalize card height; chips + footer align across each row */}
        <div className="p-4 flex flex-col flex-1 gap-2.5 min-w-0">
          <div className="flex flex-col flex-1 gap-1 min-w-0">
            <div
              className="text-base font-semibold text-text-primary leading-snug line-clamp-2 group-hover:text-accent transition-colors"
              title={p.title}
            >
              {p.title}
            </div>
            {p.description && (
              <div className="text-sm text-text-secondary leading-snug line-clamp-2">
                {p.description}
              </div>
            )}
          </div>

          {hasChipRow && (
            <div className="flex items-center gap-1.5 flex-wrap">
              {displayedHeroes.map((hero) => (
                <button
                  key={hero}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onHeroClick(hero);
                  }}
                  title={t('discover.card.filterByHeroTitle', { hero })}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm text-2xs border transition-colors cursor-pointer ${
                    activeHero === hero
                      ? 'bg-accent/15 border-accent text-text-primary'
                      : 'bg-bg-tertiary border-hl/10 text-text-secondary hover:text-text-primary hover:border-hl/20'
                  }`}
                >
                  <img
                    src={getHeroChipIconPath(hero)}
                    alt=""
                    aria-hidden="true"
                    loading="lazy"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                    }}
                    className="w-3.5 h-3.5 object-contain flex-shrink-0"
                  />
                  <span className="truncate max-w-[7rem]">{hero}</span>
                </button>
              ))}

              {visibleTags.map((tag) => {
                const selected = activeTags.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onTagClick(tag);
                    }}
                    className={`px-1.5 py-0.5 rounded-sm text-2xs border transition-colors cursor-pointer ${
                      selected
                        ? 'bg-accent/15 border-accent text-text-primary'
                        : 'bg-hl/5 border-hl/10 text-text-secondary hover:text-text-primary hover:border-hl/20'
                    }`}
                  >
                    {t(getProfileTagLabelKey(tag))}
                  </button>
                );
              })}

              {extraTagCount > 0 && (
                <span className="text-2xs text-text-tertiary tabular-nums">
                  +{extraTagCount}
                </span>
              )}
            </div>
          )}

          <div className="pt-2.5 border-t border-hl/5 flex items-center gap-2.5">
            {p.owner.avatar_url ? (
              <img
                src={p.owner.avatar_url}
                alt=""
                referrerPolicy="no-referrer"
                className="w-7 h-7 rounded-full flex-shrink-0"
              />
            ) : (
              <div className="w-7 h-7 rounded-full bg-bg-tertiary flex items-center justify-center flex-shrink-0">
                <UserIcon className="w-3.5 h-3.5 text-text-secondary" />
              </div>
            )}
            <div className="flex-1 min-w-0 leading-tight">
              <div
                className="text-xs font-medium text-text-primary truncate"
                title={p.owner.display_name}
              >
                {p.owner.display_name}
              </div>
              <div className="text-2xs text-text-tertiary mt-0.5 tabular-nums truncate">
                {formatRelativeDate(isoFromUnix(p.created_at))} · {t('profiles.mods.count', { count: p.mod_count })}
              </div>
            </div>
            <button
              type="button"
              onClick={(e) => onLikeClick(e, p)}
              disabled={isLiking}
              className={`flex-shrink-0 inline-flex items-center gap-1 text-xs px-2 py-1 -mr-1 rounded-sm transition-colors ${
                signedIn
                  ? liked
                    ? 'text-state-danger hover:bg-state-danger/10 cursor-pointer'
                    : 'text-text-secondary hover:text-state-danger hover:bg-hl/5 cursor-pointer'
                  : 'text-text-tertiary cursor-help hover:bg-hl/5'
              } disabled:opacity-50`}
              title={
                signedIn
                  ? liked
                    ? t('discover.card.unlike')
                    : t('discover.card.like')
                  : t('discover.card.signInToLike')
              }
              aria-label={
                signedIn
                  ? liked
                    ? t('discover.card.unlikeProfile')
                    : t('discover.card.likeProfile')
                  : t('discover.card.signInToLike')
              }
              aria-pressed={liked}
            >
              <Heart className={`w-4 h-4 ${isLiking ? 'animate-pulse' : ''} ${liked ? 'fill-current' : ''}`} />
              <span className="tabular-nums">{p.like_count}</span>
            </button>
          </div>
        </div>
      </Card>
    </div>
  );
}
