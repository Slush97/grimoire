import { useId, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CAP_CHARS, EGG, FROG_KEYS, PUNCH_END, PUNCH_START, TOY_FINDS, signalLabel } from '../../lib/loaderToy';
import {
  BLACK_HOLE, CAKE, CANDLE, ENGRAVINGS, FROG, FROST, HOOK, JAM, KNOBS, LATCH, MUG_RIM, OUIJA_NO, OUIJA_YES,
  PENTAGRAM_ARROW, PIKE, RADIO, REJUV, SNOWFLAKE, SPEAKER_GRILLE, type Box, type Point,
} from '../../lib/loaderToyArt';
import { getHeroChipIconPath } from '../../lib/lockerUtils';
import { Book, Face, Glyphs, LoaderSteam, Typed } from './PreviewLoader';
import { FAN, KEY_BOXES, KEY_ORDER, LAYERS, SCREEN, keyOf } from './previewLoaderArt';
import { markedRow, type DeskView } from './loaderToyDesk';

function Rows({ view }: { view: DeskView }) {
  return (
    <div className="preview-loader__type">
      {view.lines.map((line, row) => (
        <div key={row}>
          <Glyphs text={markedRow(view, row) ? '>' : ''} cells={2} />
          <span>
            {line && <span><em><Glyphs text={line} /></em></span>}
            {view.cursor !== undefined && row === view.lines.length - 1 &&
              <i key={view.cursor} className="loader-toy__cursor"><b /></i>}
          </span>
        </div>
      ))}
    </div>
  );
}

function Egg({ hatching }: { hatching: boolean }) {
  return (
    <div className="loader-toy__egg" data-hatch={hatching || undefined}>
      {(['bottom', 'crack', 'top', 'sparks'] as const).map((part) =>
        <svg key={part} className={`loader-toy__egg-${part}`} viewBox={`0 0 ${EGG.columns} ${EGG.rows}`}><path d={EGG[part]} /></svg>)}
    </div>
  );
}

function Cake({ view }: { view: DeskView }) {
  const gone = view.phase === 'lie';
  return (
    <>
      <svg className="loader-toy__sign" viewBox="0 0 100 100">
        {!gone && <g className="loader-toy__cake">
          <g fill="none" stroke="currentColor">
            <path d={CAKE.frame} strokeWidth="2.7" strokeDasharray="44 4" strokeDashoffset="-2" />
            <path d={CAKE.crust} strokeWidth="3.5" strokeLinejoin="round" />
            <path d={CAKE.stem} strokeWidth="2.8" strokeLinecap="round" />
          </g>
          {[0, 13.5, 27].map((y) => <path key={y} d={CAKE.layer} transform={`translate(0 ${y})`} />)}
          <path d={CAKE.icing} />
        </g>}
        <g className="loader-toy__cherry">
          <circle cx="36" cy="30" r="9" />
          <path d={CAKE.shine} fill="var(--loader-phosphor)" />
        </g>
      </svg>
      {gone && <div className="loader-toy__lie">{view.lines.map((line) => <Glyphs key={line} text={line} />)}</div>}
      <div key={view.phase} className="loader-toy__portal" />
    </>
  );
}

function Bubbles() {
  return [0, 1, 2].map((i) => (
    <g key={i} className="loader-toy__bubble" style={{ '--i': i } as CSSProperties}>
      <path d={PIKE.bubble} />
      <path d={PIKE.pearl} fill="var(--loader-phosphor)" />
      <path d="M-1 -1H1V0H-1Z" fill="white" />
    </g>
  ));
}

function Pike({ burst }: { burst?: number }) {
  return (
    <svg className="loader-toy__drawing loader-toy__pond" viewBox="0 0 76 62" shapeRendering="crispEdges">
      <Bubbles />
      <g className="loader-toy__swim">
        <g transform="translate(6 18)">
          <g key={burst} className="loader-toy__pike" data-dart={burst || undefined}>
            <path d={PIKE.body} />
            <path d={PIKE.scales} fill="var(--toy-pond)" />
            <path d={PIKE.spots} fill="var(--loader-phosphor)" />
            <path d={PIKE.cheek} fill="var(--toy-blush)" />
            <g transform="translate(55 3)">
              <g className="loader-toy__tail">
                <path d={PIKE.tail} />
                <path d={PIKE.stripes} fill="var(--toy-pond)" />
              </g>
            </g>
          </g>
        </g>
      </g>
      {burst && <g key={burst} className="loader-toy__burst"><Bubbles /></g>}
    </svg>
  );
}

function Frog({ jump = false }: { jump?: boolean }) {
  return jump ? <path d={FROG.jump} /> : (
    <>
      <path className="loader-toy__frog" d={FROG.sit} />
      <path className="loader-toy__blink" d={FROG.blink} />
    </>
  );
}

function Midboss({ view }: { view: DeskView }) {
  const start = 9 + 34 * (view.open ? 0 : PUNCH_START / PUNCH_END);
  return (
    <svg className="loader-toy__drawing" viewBox="0 -2 52 46" data-open={view.open || undefined}
      style={{ '--charge-time': PUNCH_END + 'ms' } as CSSProperties}>
      <g transform="translate(21 1)">
        <path className="loader-toy__crystal" d={REJUV.crystal} />
      </g>
      <g transform="translate(26 23)"><path className="loader-toy__shards" d={REJUV.shards} /></g>
      <g transform="translate(7 26)"><path className="loader-toy__player" d={REJUV.fist} /></g>
      <g transform="translate(46 26) scale(-1 1)"><path className="loader-toy__rival" d={REJUV.fist} /></g>
      <g stroke="currentColor" fill="none">
        <path d="M9 39H43" strokeDasharray="1 1" opacity=".4" />
        <path className="loader-toy__target" d={`M${start} 36.5V41H43V36.5`} />
        <path className="loader-toy__charge" d="M9 38.5H43" strokeWidth="2" />
      </g>
    </svg>
  );
}

function Picture({ view }: { view: DeskView }) {
  const { program, phase, hero } = view;
  if (view.typing) return <Typed key={view.lines.join(' ')} typing={view.typing} />;
  if (program === 'egg') return <Egg hatching={view.hatching} />;
  if (program === 'cake') return <Cake view={view} />;
  if (program === 'esoc') return <Pike burst={view.burst} />;
  if (phase === 'doors') return (
    <>
      <div className="loader-toy__behind"><Book /></div>
      {['left', 'right'].map((side) => <div key={side} className={`loader-toy__door loader-toy__door--${side}`}><Face src={getHeroChipIconPath('Doorman')} /></div>)}
    </>
  );
  if (hero) return (
    <>
      <Face src={getHeroChipIconPath(hero)} />
      {phase === 'swing' && <svg className="loader-toy__swing" viewBox="0 0 12 26">
        <path stroke="currentColor" strokeDasharray="2 1" d="M5 0V17" /><path transform="translate(0 16)" d={HOOK.barb} />
      </svg>}
    </>
  );
  if (view.mood === 'stuck') return (
    <>
      <Book />
      <svg className="loader-toy__jam" viewBox="0 0 52 42">
        <path transform="translate(2 23)" d={JAM} /><path transform="translate(50 23) scale(-1 1)" d={JAM} />
      </svg>
    </>
  );
  if (program === 'book' || program === 'noclip' || phase === 'riffle' ||
    (['reverse', 'forward'].includes(phase) && view.cursor === undefined)) return <Book />;
  if (phase === 'out') return view.power.tuned ? (
    <div className="loader-toy__crank">
      <svg viewBox="0 0 29 13"><path d={PENTAGRAM_ARROW} /></svg>
      <Glyphs text={view.lines[0]} />
    </div>
  ) : view.power.knocks > 1 ? <Book /> : null;
  if (phase === 'gravity') return (
    <svg className="loader-toy__drawing" viewBox="-24 -20 48 40">
      <g className="loader-toy__hole">
        <circle r="9.5" fill="black" />
        <path d={BLACK_HOLE.ring} />
        <path className="loader-toy__spiral" d={BLACK_HOLE.spiral} />
        <path className="loader-toy__spiral" style={{ animationDelay: '-.54s' }} d={BLACK_HOLE.spiral} />
        <ellipse rx="16" ry="3" transform="rotate(-24)" stroke="currentColor" strokeWidth=".64" fill="none" />
      </g>
    </svg>
  );
  return (
    <>
      <Rows view={view} />
      {phase === 'hex' && <svg key={view.hex} className="loader-toy__hex" style={{ '--hop': -12 * view.hex.length + '%' } as CSSProperties} viewBox="0 0 13 11"><Frog /></svg>}
      {program === 'midboss' && phase !== 'result' && <Midboss view={view} />}
      {phase === 'duck' && <svg className="loader-toy__duck" viewBox="0 0 11 10"><path d={HOOK.barb} /></svg>}
      {phase === 'trapped' && <svg className="loader-toy__mouse" viewBox="0 0 6 9"><path d={HOOK.mouse} /></svg>}
    </>
  );
}

function hasTally(view: DeskView) {
  return !['log', 'midboss'].includes(view.program) && !['out', 'choose'].includes(view.phase);
}

export function Tube({ view }: { view: DeskView }) {
  const tally = view.signal ? signalLabel(view.signal) : `${view.found.length}/${TOY_FINDS.length}`;
  return (
    <div aria-hidden className="loader-toy__tube" data-release={view.phase === 'charging' && view.lines[0] === 'now!' || undefined}>
      <Picture view={view} />
      {!view.hero && !view.typing && !['book', 'noclip'].includes(view.program) && <div key={view.program === 'hint' ? `tune-${view.amber}` : 'static'} className="preview-loader__static"><i /></div>}
      {hasTally(view) &&
        <div key={view.found.length} className="loader-toy__tally" data-new={!view.signal && view.discovery || undefined}
          data-complete={!view.signal && view.found.length === TOY_FINDS.length || undefined}
          data-resting={view.program === 'prompt' || undefined} data-signal={view.signal?.tier}>
          <Glyphs text={tally} /><Glyphs text="log" />
        </div>}
    </div>
  );
}

// A flight is a parabola in the plane of the bake. Its ends are the physical cap centres, not
// percentages of the glass. Keeping the moving group inside the mask lets it dive into the mug.
const centre: Point = [529, 443], cocoa: Point = [171, 707];
function perch(cap: number): Point {
  const [x, y, w, h] = KEY_BOXES[cap];
  return [(x + w / 2) * 1000, (y + h * .42) * 987];
}

function catchBox(letter: string): Box {
  const cap = keyOf(letter);
  const [x, y] = perch(cap);
  const [, top, , height] = KEY_BOXES[cap];
  // The sprite is 42 by 32 above its feet. Include the whole cap below them, even when pressed.
  return [x - 29, y - 42, 58, (top + height) * 987 + 10 - (y - 42)];
}

function Flight({ view }: { view: DeskView }) {
  const id = useId();
  const flight = useRef<SVGGElement>(null);
  const { phase, caught } = view;
  const frog = view.program === 'frog';
  const from = frog ? caught ? perch(keyOf(FROG_KEYS[caught - 1])) : centre :
    phase === 'bounce' ? perch(KEY_BOXES.length - 1) : centre;
  const to = frog ? caught === 3 ? cocoa : perch(keyOf(FROG_KEYS[caught])) :
    phase === 'bounce' ? cocoa : perch(KEY_BOXES.length - 1);
  const lift = to === cocoa ? 270 : from === centre ? 150 : 215;
  const duration = frog ? 560 : phase === 'pop' ? 600 : 590;
  const still = phase === 'perch' || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [x, y] = from, [endX, endY] = to;
  useLayoutEffect(() => {
    if (still || !flight.current?.animate) return;
    // SVG motion paths can run on the parent document's clock. Give each jump its own local
    // clock, with evenly spaced time samples so it accelerates naturally on the way down.
    const high = Math.min(y, endY) - lift;
    const frames = Array.from({ length: 33 }, (_, i) => {
      const t = i / 32, u = 1 - t;
      return { transform: `translate(${x * u + endX * t}px,${y * u * u + 2 * high * t * u + endY * t * t}px)` };
    });
    const animation = flight.current.animate(frames, { duration, fill: 'both' });
    return () => animation.cancel();
  }, [duration, endX, endY, lift, still, x, y]);
  return (
    <svg className="loader-toy__overlay" viewBox="0 0 1000 987" aria-hidden>
      <clipPath id={id}>
        <path d="M0 0H1000V987H265V670Q155 650 50 689V987H0Z" />
        <path d={MUG_RIM} />
      </clipPath>
      <g clipPath={to === cocoa ? `url(#${id})` : undefined}>
        <g ref={flight} transform={`translate(${to})`}>
          {frog ? <g className="loader-toy__escape" transform="translate(-21 -34) scale(3.2)"><Frog jump={!still} /></g> :
            <g className="loader-toy__mallow"><rect x="-13" y="-21" width="26" height="22" rx="6" /><ellipse cy="-17" rx="12" ry="5" /></g>}
        </g>
      </g>
    </svg>
  );
}

function Lights({ view }: { view: DeskView }) {
  const { phase, power } = view;
  const [x, y] = view.yes ? OUIJA_YES : OUIJA_NO;
  const lit = phase === 'listen' || (phase === 'out' && power.lit);
  return (
    <svg className="loader-toy__overlay" aria-hidden viewBox="0 0 1000 987">
      <path className="loader-toy__chamber" d="M298 308L370 273L378 459L375 545L321 615Z" />
      <circle className="loader-toy__pilot" cx="365" cy="183" r="7" />
      <path className="loader-toy__flame" d="M319 36C304 30 321 19 318 5Q337 30 319 36" />
      {(view.amber > 0 || lit) && <g key={view.amber} className="loader-toy__dial" data-lit={lit || undefined} data-pulses={view.pulses}>
        <path d="M320 171H376" strokeWidth="3" /><circle cx="365" cy="183" r="6" />
      </g>}
      {view.latch > 0 && <path key={'seam' + view.latch} className="loader-toy__seam" d="M166 632L155 497L244 502L158 500Z" />}
      {view.hero === 'Kelvin' && <path className="loader-toy__rime" d={MUG_RIM} />}
      {view.hero === 'Dynamo' && <g className="loader-toy__window">
        <circle className="loader-toy__pull" cx="325" cy="320" r="58" />
      </g>}
      {phase === 'out' && <>
        <circle className="loader-toy__standby" cx="529" cy="471" r="3.2" />
        {power.knocks > 0 && <path key={power.knocks} className="loader-toy__spark"
          d="M455 404H565L476 412H603M497 429H571L460 438H586M484 452H603" />}
      </>}
      {(view.flame > 0 || phase === 'out') && <g key={'wick' + view.flame} className="loader-toy__wick" data-lit={phase === 'out' || undefined}>
        <path d="M319 36C304 30 321 19 318 5Q337 30 319 36" />
        <path className="loader-toy__smoke" d="M319 21Q307 16 318 11T320 -2" />
        {phase === 'out' && power.lit && <path className="loader-toy__arc" d="M319 30Q369 66 345 87L354 82Q337 122 365 183" />}
      </g>}
      {phase === 'verdict' && <g transform={`translate(${x} ${y}) rotate(6) scale(.7 .48)`} className="loader-toy__verdict">
        <svg x="-20" y="-7" width="40" height="14"><Glyphs text={view.yes ? 'yes' : 'no'} /></svg>
      </g>}
      {view.frozen && <g className="loader-toy__ice">
        <path d={FROST} strokeWidth="2" />
        {[131, 155, 182, 201].map((left, i) => <path key={left} transform={`translate(${left} ${685 - i * 3}) scale(1.8)`} d={SNOWFLAKE} />)}
      </g>}
      {phase === 'splash' && <g transform="translate(152 664) scale(3.5)"><path className="loader-toy__eyes" d={FROG.eyes} /></g>}
      {['cast', 'tug', 'yank'].includes(phase) && <path className="loader-toy__cable" />}
    </svg>
  );
}

function box([left, top, width, height]: Box): CSSProperties {
  return { left: left / 10 + '%', top: top / 9.87 + '%', width: width / 10 + '%', height: height / 9.87 + '%' };
}

function Hit({ part, label, style, children }: { part: string; label: string; style: CSSProperties; children?: ReactNode }) {
  return <button type="button" aria-label={label} className={`loader-toy__hit loader-toy__hit--${part}`} data-part={part} style={style}>{children}</button>;
}

export function Overlays({ view, hover }: { view: DeskView; hover: (cap: number | null) => void }) {
  const { t } = useTranslation();
  const log = view.program === 'log', choose = view.phase === 'choose', out = view.phase === 'out';
  const frog = view.phase === 'perch' ? FROG_KEYS[view.caught] : undefined;
  const knobs = [log || choose ? t('layout.newsBack') : t('layout.newsLog'), t('layout.newsPrev'), t('layout.newsNext'),
    log || choose ? t('layout.newsSelect') : t('layout.newsDegauss')];
  return (
    <>
      {view.puffs.map((puff) => <LoaderSteam key={puff} className="loader-toy__puff" />)}
      {view.mods[0] === 'jet pc' && !out && <img className="preview-loader__layer loader-toy__cup" src={LAYERS.back} alt="" draggable={false} />}
      {out && <img className="preview-loader__layer loader-toy__taper" src={LAYERS.back} alt="" draggable={false} />}
      {!out && <img className="preview-loader__layer loader-toy__bob" src={LAYERS.back} alt="" draggable={false} />}
      {view.latch > 0 && <img key={view.latch} className="preview-loader__layer loader-toy__brass" src={LAYERS.back} alt="" draggable={false} />}
      <Lights view={view} />
      {['leap', 'perch', 'pop', 'bounce'].includes(view.phase) && <Flight key={view.phase + view.caught} view={view} />}
      {view.phase === 'out' && <div className="loader-toy__grille" style={box(SPEAKER_GRILLE)} />}
      <Hit part="glass" label={t('layout.newsGlass')} style={box([(SCREEN.left - SCREEN.width / 2) * 1000, 361, SCREEN.width * 1000, 129])} />
      {hasTally(view) && <Hit part="tally" label={t('layout.newsLog')} style={box([484, 463, 90, 29])} />}
      {(log || choose) && [1, 2, 3].map((row) => view.lines[row] &&
        <Hit key={row} part={'row' + row} label={view.lines[row]} style={box([457, 380 + row * 23, 145, 23])} />)}
      <Hit part="fan" label={t('layout.newsFan')} style={box([FAN.left * 1000 - 71, FAN.top * 987 - 71, 142, 142])} />
      <Hit part="latch" label={t('layout.newsLatch')} style={box(LATCH)} />
      <Hit part="mug" label={t('layout.newsMug')} style={box([78, 640, 168, 170])} />
      <Hit part="mat" label={t('layout.newsMat')} style={box([694, 694, 269, 174])} />
      <Hit part="radio" label={t('layout.newsRadio')} style={box(RADIO)} />
      <Hit part="candle" label={t('layout.newsCandle')} style={box(CANDLE)} />
      {!out && KNOBS.map(([x, y], i) =>
        <Hit key={i} part={'knob' + (i + 1)} label={knobs[i]} style={box([x - 26, y - 26, 52, 52])}>
          <svg aria-hidden className="loader-toy__etch" viewBox="-26 -26 52 52">
            {i === 3 && (log || choose) ? <circle r="4" /> : <path d={ENGRAVINGS[i]} />}
          </svg>
        </Hit>)}
      {KEY_ORDER.map((cap) => {
        const [x, y, w, h] = KEY_BOXES[cap];
        return <div key={cap} className="loader-toy__hit" data-part={'cap' + cap} aria-hidden
          style={box([x * 1000, y * 987, w * 1000, h * 987])} data-key={CAP_CHARS[cap]}
          onPointerEnter={() => hover(cap)} onPointerLeave={() => hover(null)}>
          {CAP_CHARS[cap] !== ' ' && <Glyphs text={CAP_CHARS[cap]} />}
        </div>;
      })}
      {frog && <Hit part="frog" label={t('layout.newsCatch', { key: frog.toUpperCase() })} style={box(catchBox(frog))} />}
    </>
  );
}
