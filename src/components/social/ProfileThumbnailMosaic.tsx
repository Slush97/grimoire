import { useState } from 'react';
import { Boxes } from 'lucide-react';

interface ProfileThumbnailMosaicProps {
  urls: readonly string[];
  className?: string;
}

function TileImage({
  src,
  onBroken,
  className = '',
}: {
  src: string;
  onBroken: (url: string) => void;
  className?: string;
}) {
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => onBroken(src)}
      className={`w-full h-full object-cover object-top bg-bg-tertiary ${className}`}
    />
  );
}

/** Adaptive full-bleed thumbnail strip shared by Discover cards and
 *  SocialProfileHeader:
 *  - 0 thumbs: quiet workshop placeholder
 *  - 1 thumb: single full-bleed cover
 *  - 2 thumbs: side-by-side 2-column split (no empty bottom tiles)
 *  - 3 thumbs: 1 tall lead tile on the left + 2 stacked tiles on the right
 *  - 4+ thumbs: 2x2 mosaic
 *  Broken remote URLs are dropped from state so the mosaic reflows cleanly
 *  instead of leaving dead dark squares. */
export default function ProfileThumbnailMosaic({
  urls,
  className = '',
}: ProfileThumbnailMosaicProps) {
  const urlsKey = urls.join('\n');
  const [brokenState, setBrokenState] = useState<{
    key: string;
    urls: ReadonlySet<string>;
  }>(() => ({ key: urlsKey, urls: new Set() }));

  const broken = brokenState.key === urlsKey ? brokenState.urls : null;

  const handleBroken = (url: string) => {
    setBrokenState((prev) => {
      const current = prev.key === urlsKey ? prev.urls : new Set<string>();
      if (current.has(url)) return prev;
      const next = new Set(current);
      next.add(url);
      return { key: urlsKey, urls: next };
    });
  };

  const clean = (broken ? urls.filter((url) => !broken.has(url)) : urls).slice(0, 4);

  if (clean.length === 0) {
    return (
      <div
        className={`absolute inset-0 flex items-center justify-center bg-bg-tertiary text-text-tertiary ${className}`}
        aria-hidden="true"
      >
        <Boxes className="w-9 h-9 opacity-25" />
      </div>
    );
  }

  if (clean.length === 1) {
    return (
      <div className={`absolute inset-0 bg-bg-tertiary ${className}`}>
        <TileImage src={clean[0]!} onBroken={handleBroken} />
      </div>
    );
  }

  if (clean.length === 2) {
    return (
      <div className={`absolute inset-0 grid grid-cols-2 gap-px bg-bg-primary/80 ${className}`}>
        <TileImage src={clean[0]!} onBroken={handleBroken} />
        <TileImage src={clean[1]!} onBroken={handleBroken} />
      </div>
    );
  }

  if (clean.length === 3) {
    return (
      <div className={`absolute inset-0 grid grid-cols-2 grid-rows-2 gap-px bg-bg-primary/80 ${className}`}>
        <div className="row-span-2 min-h-0 overflow-hidden bg-bg-tertiary">
          <TileImage src={clean[0]!} onBroken={handleBroken} />
        </div>
        <div className="min-h-0 overflow-hidden bg-bg-tertiary">
          <TileImage src={clean[1]!} onBroken={handleBroken} />
        </div>
        <div className="min-h-0 overflow-hidden bg-bg-tertiary">
          <TileImage src={clean[2]!} onBroken={handleBroken} />
        </div>
      </div>
    );
  }

  return (
    <div className={`absolute inset-0 grid grid-cols-2 grid-rows-2 gap-px bg-bg-primary/80 ${className}`}>
      {clean.map((url, idx) => (
        <div key={idx} className="min-h-0 overflow-hidden bg-bg-tertiary">
          <TileImage src={url} onBroken={handleBroken} />
        </div>
      ))}
    </div>
  );
}
