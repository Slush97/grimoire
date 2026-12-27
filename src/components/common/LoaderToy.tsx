import { useCallback, useEffect, useId, useReducer, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { RotateCcw, Volume2, VolumeX, X } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { FROG_KEYS, TOY_FINDS, loaderToy, phraseListener, signalLabel, toyChar, type ToyFind } from '../../lib/loaderToy';
import { Modal } from './Modal';
import { Book, FanSpinner, LoaderScene } from './PreviewLoader';
import { KEY_BOXES, LAYERS, PLANCHETTE } from './previewLoaderArt';
import { MUTED, initialDesk, markedRow, openDesk, type DeskView } from './loaderToyDesk';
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

type DeskNotice =
  | { kind: 'text'; text: string }
  | { kind: 'hero'; hero: string }
  | { kind: 'book'; mood?: 'stuck' | 'awesome' }
  | { kind: 'egg' | 'cake' | 'esoc' | 'stationListen' | 'stationRepeat' | 'phantom'
    | 'outage' | 'outageCandle' | 'outageRadio' | 'midbossReady' | 'midbossOpen' | 'midbossHold' | 'midbossNow' }
  | { kind: 'catch'; key: string }
  | { kind: 'outageFan' | 'outageKnocks'; count: number }
  | { kind: 'signal'; channel: number; tier: number; clue: string }
  | { kind: 'logPage'; page: number; total: number; item: string }
  | { kind: 'logChannel'; channel: number }
  | { kind: 'logReplay'; name: string }
  | { kind: 'modOption'; name: string; remove: boolean };

interface SettledNotice {
  key: string;
  notice: DeskNotice;
}

interface AnnouncedState {
  notice: DeskNotice | null;
  discovery?: { name: ToyFind; count: number };
}

interface ToyState {
  view: DeskView;
  announced: AnnouncedState;
  lastKey: string;
  lastDiscovery?: ToyFind;
  discoveryBeat: number;
  discoverySince: number;
}

const joinedLines = (lines: string[]) => lines.filter(Boolean).join(' ');

function settledNotice(view: DeskView): SettledNotice | null {
  const { program, phase, beat, lines, power } = view;
  switch (program) {
    case 'prompt':
    case 'phrases':
    case 'noclip':
    case 'degauss':
      return null;
    case 'hero':
      return view.hero ? { key: `${beat}:hero:${view.hero}`, notice: { kind: 'hero', hero: view.hero } } : null;
    case 'book':
      return { key: `${beat}:book:${view.mood ?? ''}`, notice: { kind: 'book', mood: view.mood === 'stuck' || view.mood === 'awesome' ? view.mood : undefined } };
    case 'egg':
      return { key: `${beat}:egg`, notice: { kind: 'egg' } };
    case 'cake':
      return phase === 'lie'
        ? { key: `${beat}:cake:lie`, notice: { kind: 'text', text: joinedLines(lines) } }
        : { key: `${beat}:cake`, notice: { kind: 'cake' } };
    case 'esoc':
      return { key: `${beat}:esoc`, notice: { kind: 'esoc' } };
    case 'log': {
      const pageMatch = lines[0]?.match(/^log p(\d+)\/(\d+)$/);
      if (pageMatch && view.selector !== undefined) {
        const item = lines[view.selector] ?? '';
        return {
          key: `${beat}:log:${pageMatch[1]}:${view.selector}:${item}`,
          notice: { kind: 'logPage', page: Number(pageMatch[1]), total: Number(pageMatch[2]), item },
        };
      }
      const channelMatch = lines[0]?.match(/^ch (\d+)$/);
      if (channelMatch) {
        return { key: `${beat}:log:ch:${channelMatch[1]}`, notice: { kind: 'logChannel', channel: Number(channelMatch[1]) } };
      }
      const name = joinedLines(lines.slice(0, 3));
      return name ? { key: `${beat}:log:replay:${name}`, notice: { kind: 'logReplay', name } } : null;
    }
    case 'hint':
      if (view.signal) {
        const clue = joinedLines(lines);
        return {
          key: `${beat}:hint:${view.signal.index}:${view.signal.tier}`,
          notice: { kind: 'signal', channel: view.signal.index + 1, tier: view.signal.tier, clue },
        };
      }
      return lines.length ? { key: `${beat}:hint:none`, notice: { kind: 'text', text: joinedLines(lines) } } : null;
    case 'frog':
      if (phase === 'hex' && !view.hex && lines[0]) return { key: `${beat}:frog:hex`, notice: { kind: 'text', text: lines[0] } };
      if (phase === 'perch' && FROG_KEYS[view.caught]) {
        return { key: `${beat}:frog:perch:${view.caught}`, notice: { kind: 'catch', key: FROG_KEYS[view.caught].toUpperCase() } };
      }
      if (phase === 'splash') return { key: `${beat}:frog:splash`, notice: { kind: 'text', text: joinedLines(lines) } };
      return null;
    case 'midboss':
      if (phase === 'ready') return { key: `${beat}:midboss:ready:${view.open}`, notice: { kind: view.open ? 'midbossOpen' : 'midbossReady' } };
      if (phase === 'charging') {
        const ready = lines[0] === 'now!';
        return { key: `${beat}:midboss:charging:${ready}`, notice: { kind: ready ? 'midbossNow' : 'midbossHold' } };
      }
      if (phase === 'result') return { key: `${beat}:midboss:result`, notice: { kind: 'text', text: joinedLines(lines) } };
      return null;
    case 'seance':
      if (phase === 'knock') return { key: `${beat}:seance:knock`, notice: { kind: 'text', text: joinedLines(lines) } };
      if (phase === 'verdict' && view.speech) return { key: `${beat}:seance:verdict`, notice: { kind: 'text', text: view.speech } };
      return null;
    case 'blackout':
      if (phase === 'out') {
        const key = `${beat}:out:${power.lit}:${power.tuned}:${power.cranks}:${power.knocks}`;
        if (power.tuned) {
          return { key, notice: power.cranks > 0 ? { kind: 'outageFan', count: power.cranks } : { kind: 'outageRadio' } };
        }
        if (power.lit) return { key, notice: { kind: 'outageCandle' } };
        if (power.knocks > 0) return { key, notice: { kind: 'outageKnocks', count: power.knocks } };
        return { key, notice: { kind: 'outage' } };
      }
      if (phase === 'restart') return { key: `${beat}:restart`, notice: { kind: 'text', text: joinedLines(lines) } };
      return null;
    case 'numbers':
      if (phase === 'listen') return { key: `${beat}:numbers:listen`, notice: { kind: 'stationListen' } };
      if (phase === 'phantom') return { key: `${beat}:numbers:phantom`, notice: { kind: 'phantom' } };
      if (phase === 'repeat') return { key: `${beat}:numbers:repeat`, notice: { kind: 'stationRepeat' } };
      if (phase === 'retry' || phase === 'hello' || phase === 'duck') {
        return { key: `${beat}:numbers:${phase}`, notice: { kind: 'text', text: joinedLines(lines) } };
      }
      return null;
    case 'mods':
      if (phase === 'bound' || phase === 'applied') return { key: `${beat}:mods:${phase}`, notice: { kind: 'text', text: joinedLines(lines) } };
      if (phase === 'choose' && view.selector !== undefined) {
        const name = lines[view.selector] ?? '';
        const remove = Boolean(lines[3]?.includes('remove'));
        return { key: `${beat}:mods:choose:${view.selector}:${name}:${remove}`, notice: { kind: 'modOption', name, remove } };
      }
      return null;
    case 'hook':
      return phase === 'trapped' || phase === 'free' ? { key: `${beat}:hook:${phase}`, notice: { kind: 'text', text: joinedLines(lines) } } : null;
    case 'singularity':
      return phase === 'sorry' ? { key: `${beat}:singularity:sorry`, notice: { kind: 'text', text: joinedLines(lines) } } : null;
    case 'rewind':
      return phase === 'again' ? { key: `${beat}:rewind:again`, notice: { kind: 'text', text: joinedLines(lines) } } : null;
    case 'finale':
      return phase === 'found' && view.speech ? { key: `${beat}:finale:found`, notice: { kind: 'text', text: view.speech } } : null;
    case 'unknown':
      return { key: `${beat}:unknown`, notice: { kind: 'text', text: joinedLines(lines) } };
    default:
      return null;
  }
}

function reduceDesk(prev: ToyState, view: DeskView): ToyState {
  const next = settledNotice(view);
  const newDiscovery = view.discovery && view.discovery !== prev.lastDiscovery
    ? { name: view.discovery, count: view.found.length }
    : undefined;
  const newNotice = next && next.key !== prev.lastKey ? next : null;
  if (!newDiscovery && !newNotice) return { ...prev, view };
  const keepDiscovery = !newDiscovery
    && view.discovery !== undefined
    && prev.announced.discovery?.name === view.discovery
    && ((prev.announced.notice === null && view.since === prev.discoverySince)
      || (prev.view.program === view.program && view.beat === prev.discoveryBeat))
    ? prev.announced.discovery
    : undefined;
  const discovery = newDiscovery ?? keepDiscovery;
  return {
    view,
    announced: {
      notice: newNotice?.notice ?? null,
      discovery,
    },
    lastKey: newNotice?.key ?? prev.lastKey,
    lastDiscovery: newDiscovery ? newDiscovery.name : prev.lastDiscovery,
    discoveryBeat: discovery ? view.beat : prev.discoveryBeat,
    discoverySince: newDiscovery ? view.since : prev.discoverySince,
  };
}

function formatNotice(notice: DeskNotice, t: (key: string, params?: Record<string, unknown>) => string): string {
  switch (notice.kind) {
    case 'text': return notice.text;
    case 'hero': return notice.hero;
    case 'book': return notice.mood === 'stuck' ? 'Door stuck.' : notice.mood === 'awesome' ? 'Grimoire is awesome.' : t('layout.newsStatusBook');
    case 'egg': return t('layout.newsStatusEgg');
    case 'cake': return t('layout.newsStatusCake');
    case 'esoc': return t('layout.newsStatusPike');
    case 'stationListen': return t('layout.newsStatusStationListen');
    case 'stationRepeat': return t('layout.newsStatusStationRepeat');
    case 'phantom': return t('layout.newsStatusPhantom');
    case 'outage': return t('layout.newsStatusOutage');
    case 'outageCandle': return t('layout.newsStatusOutageCandle');
    case 'outageRadio': return t('layout.newsStatusOutageRadio');
    case 'outageFan': return t('layout.newsStatusOutageFan', { count: notice.count, total: 3 });
    case 'outageKnocks': return t('layout.newsStatusOutageKnocks', { count: notice.count, total: 3 });
    case 'midbossReady': return t('layout.newsStatusMidbossReady');
    case 'midbossOpen': return t('layout.newsStatusMidbossOpen');
    case 'midbossHold': return t('layout.newsStatusMidbossHold');
    case 'midbossNow': return t('layout.newsStatusMidbossNow');
    case 'catch': return t('layout.newsCatch', { key: notice.key });
    case 'signal': return t('layout.newsStatusSignal', { channel: notice.channel, tier: notice.tier, total: 3, clue: notice.clue });
    case 'logPage': return t('layout.newsStatusLogPage', { page: notice.page, total: notice.total, item: notice.item });
    case 'logChannel': return t('layout.newsStatusLogChannel', { channel: notice.channel });
    case 'logReplay': return t('layout.newsStatusLogReplay', { name: notice.name });
    case 'modOption': return t(notice.remove ? 'layout.newsStatusModRemove' : 'layout.newsStatusModApply', { name: notice.name });
  }
}

function LoaderToy({ line }: { line: string }) {
  const { t } = useTranslation();
  const titleId = useId();
  const screenId = useId();
  const root = useRef<HTMLDivElement>(null);
  const desk = useRef<ReturnType<typeof openDesk> | null>(null);
  const onKeyDown = useCallback((event: KeyboardEvent) => desk.current?.onDown(event), []);
  const modCount = useAppStore((s) => s.mods.length);
  const volume = useAppStore((s) => s.soundVolume);
  const [initial] = useState(() => ({ view: initialDesk(), volume, modCount, muted: localStorage.getItem(MUTED) === '1' }));
  const [{ view, announced }, paint] = useReducer(reduceDesk, initial.view, (start): ToyState => ({
    view: start,
    announced: { notice: null },
    lastKey: '',
    discoveryBeat: -1,
    discoverySince: -Infinity,
  }));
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
  const crtScreen = [
    view.hero,
    ...view.lines.map((row, i) => markedRow(view, i) ? '> ' + row : row),
    view.signal ? signalLabel(view.signal) : `${found.length}/${TOY_FINDS.length}`,
  ].filter(Boolean).join(' ');
  const announcement = [
    announced.discovery && t('layout.newsStatusFound', {
      name: announced.discovery.name,
      count: announced.discovery.count,
      total: TOY_FINDS.length,
    }),
    announced.notice && formatNotice(announced.notice, t),
  ].filter(Boolean).join(' ');
  return (
    <Modal onClose={loaderToy.close} onKeyDown={onKeyDown}
      size="none" labelledBy={titleId} panelClassName="always-dark relative h-full max-h-[52rem] max-w-[52rem]">
      <h2 id={titleId} className="sr-only">{t('layout.newsComputer')}</h2>
      <div id={screenId} data-crt-screen className="sr-only">{crtScreen}</div>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</div>
      <div ref={root} tabIndex={0} role="region" aria-label={t('layout.newsComputer')} aria-describedby={screenId}
        className="preview-loader loader-toy" data-mouse="held" data-mood={view.mood}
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
