import { useId, useRef, useState, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronsLeftRight } from 'lucide-react';
import type { CompLockVisual } from '../../types/complock';
import { Button, SegmentedControl } from '../common/ui';
import { joined } from './performanceStyles';

type Side = 'before' | 'after';
type Media = CompLockVisual | string;

export default function BeforeAfterCompare({ before, after, alt }: { before: Media; after: Media; alt: string }) {
  const { t } = useTranslation();
  const [position, setPosition] = useState(50);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const videos = useRef<Partial<Record<Side, HTMLVideoElement | null>>>({});
  const description = useId();
  const mode = position === 100 ? 'before' : position === 0 ? 'after' : 'split';
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width > 0) setPosition(Math.round(Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)) * 100));
  };
  const pause = () => {
    for (const video of Object.values(videos.current)) video?.pause();
    setPlaying(false);
  };
  const play = async () => {
    const elements = Object.values(videos.current).filter((v): v is HTMLVideoElement => !!v);
    try {
      for (const video of elements) video.currentTime = 0;
      await Promise.all(elements.map(video => video.play()));
      setPlaying(true);
    } catch { pause(); setFailed(true); }
  };
  const render = (item: Media, side: Side) => {
    const media = typeof item === 'string' ? { src: item } : item;
    const label = t(`performance.compare.${side}`);
    const cls = 'pointer-events-none absolute inset-0 size-full select-none object-contain';
    return (
      <div className="absolute inset-0 bg-bg-sunken" aria-hidden="true"
        style={side === 'before' ? { clipPath: `inset(0 ${100 - position}% 0 0)` } : undefined}>
        {media.clip?.webm || media.clip?.mp4 ? (
          <video ref={video => { videos.current[side] = video; }} muted playsInline preload="metadata"
            poster={media.clip.poster ?? media.src} className={cls} onError={() => setFailed(true)} onEnded={pause}>
            {media.clip.webm && <source src={media.clip.webm} type="video/webm" />}
            {media.clip.mp4 && <source src={media.clip.mp4} type="video/mp4" />}
          </video>
        ) : <img src={media.src} alt="" draggable={false} className={cls} onError={() => setFailed(true)} />}
        <span className={`absolute top-2 rounded-sm bg-shade/80 px-2 py-1 text-xs text-text-primary backdrop-blur-xs ${
          side === 'before' ? 'left-2' : 'right-2'
        }`}>{label}</span>
      </div>
    );
  };
  const clips = [before, after].some(item => typeof item !== 'string' && item.clip);
  return (
    <figure className="overflow-hidden rounded-sm border border-border" data-compare={mode}>
      <div className="always-dark relative aspect-video overflow-hidden bg-bg-sunken">
        {failed ? <p role="status" className="grid h-full place-items-center text-xs text-text-secondary">
          {t('performance.compare.failed')}
        </p> : (
          <div role="slider" tabIndex={0} aria-label={t('performance.compare.slider')} aria-describedby={description}
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={position}
            aria-valuetext={t('performance.compare.position', { before: position, after: 100 - position })}
            className="absolute inset-0 cursor-ew-resize touch-pan-y focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
            onKeyDown={event => {
              const step = event.shiftKey ? 10 : 5;
              const keys: Record<string, number> = {
                ArrowLeft: position - step, ArrowRight: position + step, ArrowDown: position - step,
                ArrowUp: position + step, Home: 0, End: 100,
              };
              if (!Object.hasOwn(keys, event.key)) return;
              event.preventDefault();
              setPosition(Math.max(0, Math.min(keys[event.key], 100)));
            }}
            onPointerDown={event => {
              if (event.button !== 0) return;
              event.currentTarget.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
              move(event);
            }}
            onPointerMove={event => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) move(event);
            }}>
            {render(after, 'after')}
            {render(before, 'before')}
            {mode === 'split' && (
              <span aria-hidden className="pointer-events-none absolute inset-y-0 w-0.5 bg-text-primary"
                style={{ left: position + '%' }}>
                <span className="absolute top-1/2 left-1/2 grid size-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-hl/50 bg-shade/85 shadow-sm">
                  <ChevronsLeftRight className="size-5 text-text-primary" />
                </span>
              </span>
            )}
          </div>
        )}
      </div>
      <figcaption className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-bg-secondary px-3 py-2">
        <span id={description} className="min-w-0 flex-1 basis-40 text-xs text-text-secondary">{alt}</span>
        {clips && <Button variant="ghost" disabled={failed} size="sm" onClick={() => playing ? pause() : void play()}>
          {t(playing ? 'performance.compare.pause' : 'performance.compare.play')}
        </Button>}
        <SegmentedControl<'before' | 'split' | 'after'> label={t('performance.compare.view')} value={mode}
          disabled={failed} size="sm" variant="joined" className={joined}
          onChange={value => setPosition(value === 'before' ? 100 : value === 'after' ? 0 : 50)}
          options={[
            { value: 'before', label: t('performance.compare.before') },
            { value: 'split', label: t('performance.compare.split') },
            { value: 'after', label: t('performance.compare.after') },
          ]} />
      </figcaption>
    </figure>
  );
}
