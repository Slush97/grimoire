import { EyeOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { movementFxThumbnail } from '../lib/movementFxThumbnail';
import type { MovementFxChoice } from '../lib/movementFx';
import { useTranslation } from 'react-i18next';
import type { MergedModSource } from '../types/mod';
import { getHeroRenderPath } from '../lib/lockerUtils';
import { getForgeBadgePath } from '../lib/assetPath';
import { currentPixelRatio, sizeGameBananaThumbUrl } from '../lib/gameBananaImage';
import ImageContextMenu from './ImageContextMenu';
import { RevealImage } from './common/RevealImage';

interface ModThumbnailProps {
  src?: string;
  movementFx?: MovementFxChoice;
  alt: string;
  nsfw?: boolean;
  hideNsfw?: boolean;
  className?: string;
  imageClassName?: string;
  imageFit?: 'cover' | 'contain' | 'fill';
  imagePosition?: string;
  fallback?: React.ReactNode;
  /** Canonical Deadlock hero name (e.g. "Lady Geist"). When set, the hero's
   *  render image is used instead of `src`. Sound mods use this so the locker
   *  reads as "Geist sounds" at a glance rather than showing the uploader's
   *  generic speaker icon. */
  heroPortrait?: string;
  /** When present, render an N-up collage of the source thumbnails instead
   *  of the single `src` image. Used by merged mods. The single-image path
   *  is still used when the user uploaded an override thumbnail (we treat
   *  any non-empty `src` as the explicit choice). */
  mergedSources?: MergedModSource[];
  /** Disable the image-specific right-click menu when the thumbnail belongs to
   *  a larger interactive surface with its own context menu. */
  enableImageContextMenu?: boolean;
  /** Mod came from DeadlockForge. Those mods are built in the user's browser,
   *  so there is no remote thumbnail to fetch and Grimoire will not go looking
   *  for one: the bundled badge stands in. */
  forgeInstalled?: boolean;
  /** Displayed box in CSS px. A GameBanana 530 thumbnail is swapped for its
   *  220 sibling when that covers the box at the current pixel ratio. */
  width?: number;
  height?: number;
  /** First visible row: fetch eagerly at high priority. */
  priority?: boolean;
}

function ThumbnailLabel({ labelKey }: { labelKey: 'modThumbnail.noPreview' | 'modThumbnail.nsfw' }) {
  const { t } = useTranslation();
  return <>{labelKey === 'modThumbnail.nsfw' ? t('modThumbnail.nsfw') : t('modThumbnail.noPreview')}</>;
}

export default function ModThumbnail({
  src,
  movementFx,
  alt,
  nsfw,
  hideNsfw,
  className = '',
  imageClassName = '',
  imageFit = 'cover',
  imagePosition,
  fallback,
  heroPortrait,
  mergedSources,
  enableImageContextMenu = true,
  forgeInstalled,
  width,
  height,
  priority,
}: ModThumbnailProps) {
  const [effectThumbnail, setEffectThumbnail] = useState<{ choice: MovementFxChoice; src: string }>();
  useEffect(() => {
    let cancelled = false;
    if (!src && movementFx) {
      void movementFxThumbnail(movementFx).then(value => {
        if (!cancelled) setEffectThumbnail({ choice: movementFx, src: value });
      }).catch((error: unknown) => console.warn('[movementFx] Thumbnail:', error));
    }
    return () => { cancelled = true; };
  }, [src, movementFx]);
  const shouldBlur = nsfw && hideNsfw;
  // Hero portrait wins over the uploader's thumbnail, then any real thumbnail,
  // then the DeadlockForge badge. The badge is last so a forge sound mod still
  // shows its hero render in the Locker. NSFW blur is suppressed for both
  // because neither is a user-uploaded image.
  const forgeBadge = forgeInstalled && !src ? getForgeBadgePath() : undefined;
  const sizedSrc = src && width ? sizeGameBananaThumbUrl(src, width, currentPixelRatio(), height) : src;
  const resolvedSrc = heroPortrait ? getHeroRenderPath(heroPortrait) : (sizedSrc ?? (effectThumbnail?.choice === movementFx ? effectThumbnail?.src : undefined) ?? forgeBadge);
  const resolvedBlur = heroPortrait || forgeBadge ? false : shouldBlur;

  // Collage path: only when there's no explicit src and we have sources to
  // tile. The user-uploaded thumbnail (when set) always wins so they have a
  // way to override the collage if they don't like it.
  if (!resolvedSrc && mergedSources && mergedSources.length > 0) {
    return (
      <MergedCollage
        sources={mergedSources}
        alt={alt}
        className={className}
        shouldBlur={shouldBlur}
        enableImageContextMenu={enableImageContextMenu}
      />
    );
  }

  if (!resolvedSrc) {
    return (
      fallback ?? (
        <div className={`flex items-center justify-center text-text-secondary text-xs ${className}`}>
          <ThumbnailLabel labelKey="modThumbnail.noPreview" />
        </div>
      )
    );
  }

  const thumbnail = (
    <div className={`relative overflow-hidden ${className}`} data-nsfw-blurred={resolvedBlur || undefined}>
      <div className={`w-full h-full ${imageClassName}`}>
        <RevealImage
          src={resolvedSrc}
          fallbackSrc={!heroPortrait && sizedSrc !== src ? src : undefined}
          alt={alt}
          priority={priority}
          fallback={fallback}
          className={`block h-full w-full ${imageFit === 'contain' ? 'object-contain' : imageFit === 'fill' ? 'object-fill' : 'object-cover'} transition-[filter] duration-200 ${
            resolvedBlur ? 'blur-xl scale-110' : ''
          }`}
          style={imagePosition ? { objectPosition: imagePosition } : undefined}
        />
      </div>
      {resolvedBlur && (
        <div data-nsfw-overlay className="absolute inset-0 flex flex-col items-center justify-center bg-bg-primary/40">
          <EyeOff className="w-4 h-4 text-white/70" />
          <span className="text-[9px] text-white/70 mt-0.5"><ThumbnailLabel labelKey="modThumbnail.nsfw" /></span>
        </div>
      )}
    </div>
  );

  if (resolvedBlur || !enableImageContextMenu) return thumbnail;

  return (
    <ImageContextMenu src={resolvedSrc} alt={alt} copySrc={heroPortrait ? undefined : src}>
      {thumbnail}
    </ImageContextMenu>
  );
}

interface MergedCollageProps {
  sources: MergedModSource[];
  alt: string;
  className: string;
  shouldBlur?: boolean;
  enableImageContextMenu: boolean;
}

/**
 * NxM collage of source thumbnails for merged mods. Only sources with an
 * actual thumbnail are rendered — we never show "missing asset" placeholder
 * cells. Grid shape is picked to keep cells roughly square on a wide card;
 * with more than 16 thumbnails the last cell becomes a "+N more" tile.
 */
function MergedCollage({ sources, alt, className, shouldBlur, enableImageContextMenu }: MergedCollageProps) {
  const { cells, cols } = buildCollage(sources);
  return (
    <div className={`relative overflow-hidden bg-bg-tertiary ${className}`} data-nsfw-blurred={shouldBlur || undefined}>
      <div
        className="grid w-full h-full gap-px bg-bg-tertiary"
        style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
        aria-label={alt}
      >
        {cells.map((cell, idx) => (
          <div key={idx} className="relative bg-bg-tertiary overflow-hidden">
            {cell.kind === 'image' ? (
              shouldBlur ? (
                <RevealImage
                  src={cell.url}
                  alt=""
                  className="block w-full h-full object-cover blur-xl scale-110"
                />
              ) : enableImageContextMenu ? (
                <ImageContextMenu src={cell.url} alt={alt}>
                  <RevealImage
                    src={cell.url}
                    alt=""
                    className="block w-full h-full object-cover"
                  />
                </ImageContextMenu>
              ) : (
                // No image menu of its own (the surrounding card owns the
                // right-click), but the cell still marks its own source so that
                // menu can act on the tile actually under the pointer rather
                // than on the merged mod's first source.
                <RevealImage
                  src={cell.url}
                  alt=""
                  data-collage-src={cell.url}
                  className="block w-full h-full object-cover"
                />
              )
            ) : (
              <div className="w-full h-full flex items-center justify-center text-xs font-semibold text-text-secondary">
                +{cell.count}
              </div>
            )}
          </div>
        ))}
      </div>
      {shouldBlur && (
        <div data-nsfw-overlay className="absolute inset-0 flex flex-col items-center justify-center bg-bg-primary/40 pointer-events-none">
          <EyeOff className="w-4 h-4 text-white/70" />
          <span className="text-[9px] text-white/70 mt-0.5"><ThumbnailLabel labelKey="modThumbnail.nsfw" /></span>
        </div>
      )}
    </div>
  );
}

type CollageCell =
  | { kind: 'image'; url: string }
  | { kind: 'overflow'; count: number };

/**
 * Build the collage from sources that actually have a thumbnail. Sources
 * without one are skipped (the badge on the card still reports the full
 * source count). Grid shape biases toward wide layouts since cards are
 * aspect-video; trailing partial-row cells, if any, blend into the card
 * surface because the grid parent uses the same bg as the cells.
 */
function buildCollage(sources: MergedModSource[]): { cells: CollageCell[]; cols: number } {
  // merged.sources is stored in vpkmerge argv order (descending priority,
  // last-input-wins), so render ascending pakNN to match the load-order list
  // in MergedContentsModal and the merge modal.
  const withThumbs = sources
    .filter((s) => !!s.thumbnailUrl)
    .sort((a, b) => a.priorityAtMergeTime - b.priorityAtMergeTime);
  const total = withThumbs.length;
  if (total === 0) return { cells: [], cols: 1 };

  const MAX_VISIBLE = 16;
  let visible = total;
  let overflow = 0;
  if (total > MAX_VISIBLE) {
    visible = MAX_VISIBLE - 1;
    overflow = total - visible;
  }
  const cellCount = visible + (overflow > 0 ? 1 : 0);
  const cols = pickCols(cellCount);

  const cells: CollageCell[] = [];
  for (let i = 0; i < visible; i++) {
    cells.push({ kind: 'image', url: withThumbs[i].thumbnailUrl! });
  }
  if (overflow > 0) cells.push({ kind: 'overflow', count: overflow });
  return { cells, cols };
}

/**
 * Pick a column count that keeps cells roughly square on an aspect-video
 * card surface (~16:9). Mirrors the prior 2x2 → 3x3 → 4x4 step pattern but
 * scales by total cell count rather than source count so the overflow tile
 * is included in the layout.
 */
function pickCols(n: number): number {
  if (n <= 1) return 1;
  if (n <= 2) return 2;
  if (n <= 4) return 2;
  if (n <= 6) return 3;
  if (n <= 9) return 3;
  return 4;
}
