import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { RotateCcw, Volume2, VolumeX, X } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { loaderToy, phraseListener, toyChar, TOY_FINDS } from '../../lib/loaderToy';
import { Modal } from './Modal';
import { Book, FanSpinner, LoaderScene } from './PreviewLoader';
import { KEY_BOXES, LAYERS, PLANCHETTE } from './previewLoaderArt';
import { MUTED, initialDesk, markedRow, openDesk } from './loaderToyDesk';
import { Overlays, Tube } from './LoaderToyOverlays';
import { IconButton } from './ui';

// The news computer as a toy: the loader's scene (PreviewLoader.tsx) in a window of its own, where the
// real keyboard works its keys and types on its screen, the real mouse moves its planchette (the
// computer's own mouse), some lines do things, and its parts answer a click. Nothing is loading here, so unlike the loader this runs on script. It is hidden: knocking on
// the app's logo opens it, and so does typing one of the computer's phrases anywhere (LoaderToyHost).
// Nothing says so. What draws people in is the computer itself: a small one sits in Settings and opens
// this one (NewsComputerDoor), it shows off its parts as it opens, types the lines anybody may know
// when asked or left alone, and keeps count on its screen of how many of its secret lines have been found.
// Styles are under `.loader-toy` in index.css; what the keys and lines mean is in lib/loaderToy.ts.

function LoaderToy({ line }: { line: string }) {
  const { t } = useTranslation();
  const titleId = useId();
  const root = useRef<HTMLDivElement>(null);
  const desk = useRef<ReturnType<typeof openDesk> | null>(null);
  const onKeyDown = useCallback((event: KeyboardEvent) => desk.current?.onDown(event), []);
  const modCount = useAppStore((s) => s.mods.length);
  const volume = useAppStore((s) => s.soundVolume);
  const [initial] = useState(() => ({ view: initialDesk(), volume, modCount, muted: localStorage.getItem(MUTED) === '1' }));
  const [view, paint] = useState(initial.view);
  const [muted, setMuted] = useState(initial.muted);
  const [hovered, hover] = useState<number | null>(null);
  useEffect(() => {
    const opened = openDesk(root.current!, initial.view, line, initial.modCount, initial.volume, initial.muted, paint);
    desk.current = opened;
    return () => { opened.close(); desk.current = null; };
  }, [line, initial]);
  useEffect(() => { desk.current?.count(modCount); }, [modCount]);
  const mute = () => {
    desk.current?.mute(!muted);
    localStorage.setItem(MUTED, muted ? '0' : '1');
    setMuted(!muted);
  };
  const keyStyle = (cap: number): CSSProperties => {
    const [x, y] = KEY_BOXES[cap];
    const distance = Math.hypot(x - .53, y - .43);
    const style = {
      '--key-x': x, '--distance': distance, '--rank': cap, '--gather': Math.abs(x - .48) * 4,
    } as CSSProperties;
    if (view.flare === cap) style.filter = 'brightness(3) drop-shadow(0 0 4px var(--loader-light))';
    if (view.held.has(cap)) style.transform = 'translateY(var(--loader-press))';
    else if (hovered === cap) style.transform = 'translateY(calc(var(--loader-press) * .4))';
    else style.animation = view.typing?.key(cap);
    return style;
  };
  const { program, phase, power, mods, found } = view;
  const status = [
    view.discovery, view.hero ?? program, view.signal ? `ch ${view.signal.index + 1} sig ${view.signal.tier}/3` : '',
    ...view.lines.map((line, i) => markedRow(view, i) ? '> ' + line : line),
    phase === 'out' && power.lit && t('layout.newsCandle'), phase === 'out' && power.tuned && t('layout.newsFan'),
    phase === 'out' && power.knocks ? `${power.knocks}/3` : '',
    `${found.length}/${TOY_FINDS.length}`,
  ];
  return (
    <Modal onClose={loaderToy.close} onKeyDown={onKeyDown}
      size="none" labelledBy={titleId} panelClassName="always-dark relative h-full max-h-[52rem] max-w-[52rem]">
      <h2 id={titleId} className="sr-only">{t('layout.newsComputer')}</h2>
      <div role="status" aria-live="polite" aria-atomic className="sr-only">{status.filter(Boolean).join(' ')}</div>
      <div ref={root} className="preview-loader loader-toy" data-mouse="held" data-mood={view.mood}
        data-rgb={view.rgb && phase !== 'out' || undefined} data-program={program} data-phase={phase}
        data-cranks={power.cranks} data-knocks={power.knocks} data-lit={power.lit || undefined}
        data-tuned={power.tuned || undefined} data-pc={mods[0] || undefined} data-coffee={mods[1] || undefined} data-resolution={mods[3] || undefined}
        data-frozen={view.frozen || undefined} data-hero={program === 'hero' ? view.hero : undefined}>
        {view.typing && <style>{view.typing.css}</style>}
        <LoaderScene keyStyle={keyStyle} screen={<Tube view={view} />}
          under={view.rgb && phase !== 'out' && (
            <>
              <img className="preview-loader__layer loader-toy__rgb-room" src={LAYERS.back} alt="" draggable={false} />
              <img className="preview-loader__layer preview-loader__glow loader-toy__rgb-glow" src={LAYERS.glow} alt="" draggable={false} />
              <div className="loader-toy__rgb-mouse"><i style={{ left: PLANCHETTE.left * 100 + '%', top: PLANCHETTE.top * 100 + '%' }} /></div>
            </>
          )}>
          <Overlays view={view} hover={hover} />
        </LoaderScene>
      </div>
      {view.modded && <IconButton icon={RotateCcw} size="sm" label={t('common.actions.reset')}
        className={`absolute ${volume > 0 ? 'right-20' : 'right-11'} top-2`} onClick={() => desk.current?.clearMods()} />}
      {volume > 0 && <IconButton icon={muted ? VolumeX : Volume2} size="sm" label={muted ? t('layout.newsComputerUnmute') : t('layout.newsComputerMute')}
        aria-pressed={muted} className="absolute right-11 top-2" onClick={mute} />}
      <IconButton icon={X} size="sm" label={t('common.actions.close')} className="absolute right-2 top-2" onClick={loaderToy.close} />
    </Modal>
  );
}

/**
 * A small one of the computer, for a quiet corner of the app: it runs as the loader does, and a click on
 * it opens the real one. Fills its positioned parent. In one too small for the scene (under 150 by 130)
 * it is the fan alone.
 */
export function NewsComputerDoor() {
  const { t } = useTranslation();
  return (
    <button type="button" aria-label={t('layout.newsComputer')} onClick={() => loaderToy.open()} className="loader-door">
      <span aria-hidden className="preview-loader">
        <LoaderScene screen={<Book />} />
        {/* What is left of it in a box too small for the scene, as with the loader: its fan. */}
        <FanSpinner className="preview-loader__mini" />
      </span>
    </button>
  );
}

/** Shows the computer once it is opened, and listens for its phrases typed anywhere outside a field. */
export function LoaderToyHost() {
  const opened = useSyncExternalStore(loaderToy.subscribe, loaderToy.opened);
  useEffect(() => {
    const hear = phraseListener();
    const onKeyDown = (event: KeyboardEvent) => {
      if (loaderToy.opened()) return;
      const target = event.target;
      const writing = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      const phrase = hear(writing || event.ctrlKey || event.metaKey || event.altKey ? null : toyChar(event.code, event.shiftKey));
      if (phrase) loaderToy.open(phrase);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  return opened ? <LoaderToy line={opened.line} /> : null;
}
