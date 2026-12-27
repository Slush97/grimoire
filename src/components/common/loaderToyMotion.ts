import { PLAY_MS, TAPE_MS, tapePoint, type Tape } from '../../lib/loaderToy';
import { OUIJA_NO, OUIJA_YES, WINDOW, type Point } from '../../lib/loaderToyArt';
import type { ToySound } from '../../lib/loaderToySound';
import { PLANCHETTE } from './previewLoaderArt';
import type { DeskView } from './loaderToyDesk';

const clamp = (t: number) => Math.max(0, Math.min(1, t));
const mix = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const home: Point = [0, 0];
const glass: Point = [568 - WINDOW[0], 463 - WINDOW[1]];

/** One owner of both motors. All offsets are in bake pixels, including those recorded on tape.
 * A program borrows a target, never the actual position. Letting go always glides back from here. */
export function choreograph(root: HTMLElement, quiet: boolean, sound: () => ToySound | undefined) {
  const pc = root.querySelector<HTMLElement>('.preview-loader__pc')!;
  let fan = root.querySelector('.preview-loader__fan')?.getAnimations?.()[0];
  let at: Point = home, pointer: Point = home, lastMove = -Infinity, last = performance.now();
  let lastX = '', lastY = '';
  let heat = 1, pace = 1, previous = NaN, pullFrom: Point | undefined;
  let hotClicks = 0, strain = 0;
  let tape: Tape | undefined, twitchAt = -Infinity, lastKick = -Infinity;

  function warn() {
    const level = heat > 5.5 ? 1 + hotClicks : 0;
    if (level === strain) return;
    strain = level;
    if (level) root.dataset.strain = String(level);
    else delete root.dataset.strain;
  }
  function kick() {
    heat = Math.min(9, heat + 2.2);
    warn();
  }

  function fanTarget(view: DeskView, t: number, now: number) {
    const boost = 4 * Math.exp(-(now - lastKick) / 340);
    switch (view.phase) {
      case 'out': return view.power.cranks * 2;
      case 'charging': return 1 + 8 * clamp(t / 1150);
      case 'gravity': return t < 450 ? 0 : -Math.min(7, (t - 450) / 175);
      case 'still': case 'shutdown': return 0;
      case 'reverse': return -3 - boost;
      case 'forward': return 3 + boost;
      case 'tug': return 7;
    }
    if (view.program === 'seance') return .38;
    if (view.mods[0] === 'quiet pc') return 0;
    if (view.mods[0] === 'jet pc') return 9;
    return heat;
  }

  function target(view: DeskView, t: number, now: number): Point {
    const hand = now - lastMove < 1500 ? pointer : quiet ? home :
      [32 * Math.sin(now / 1840), 15 * Math.sin(now / 1100)] as const;
    const pos: Point = view.mods[2] === 'haunted' ? [-hand[0], -hand[1]] : hand;
    const twitch = (now - twitchAt) / 510;
    if (!quiet && twitch < 1) return [pos[0] + 18 * Math.sin(6.28 * twitch), pos[1] - 9 * Math.sin(6.28 * twitch)];
    switch (view.phase) {
      case 'speak': case 'verdict': {
        if (view.phase === 'speak' && t < 960 && !quiet) {
          const angle = Math.min(1, t / 680) * Math.PI * 2;
          return [24 * Math.cos(angle), 14 * Math.sin(angle)];
        }
        const mark = view.yes ? OUIJA_YES : OUIJA_NO;
        return [mark[0] - WINDOW[0], mark[1] - WINDOW[1]];
      }
      case 'gravity': return mix(pos, glass, quiet ? .29 : .29 * clamp(t / 1350) + .04 * Math.sin(t / 65));
      case 'still': return mix(pos, glass, .29);
      case 'tug': return mix(pos, glass, quiet ? .24 : .24 * clamp(t / 700) + .055 * Math.sin(t / 66));
      case 'yank': case 'trapped': return glass;
      case 'skid': return quiet ? pos : mix(pos, glass, -.17 * Math.sin(Math.PI * clamp(t / 430)));
      case 'reverse': case 'forward':
        if (!quiet && tape?.points.length) return tapePoint(tape.points, TAPE_MS * (view.phase === 'reverse' ? 1 - t / PLAY_MS : t / PLAY_MS));
    }
    return pos;
  }

  function step(view: DeskView, now: number) {
    const dt = Math.min(100, Math.max(0, now - last)), t = now - view.since;
    last = now;
    const rest = view.mood === 'awesome' ? 5 : 1;
    heat = rest + (heat - rest) * Math.exp(-dt / 1600);
    if (heat <= 7.35 && pace < 8) hotClicks = 0;
    warn();
    const goal = fanTarget(view, t, now);
    pace += (goal - pace) * (1 - Math.exp(-dt / (view.phase === 'out' ? 255 : 135)));
    if (Math.abs(pace - goal) < .015) pace = goal;
    if (Number.isNaN(previous) || Math.abs(previous - pace) >= .01 || (pace === 0 && previous !== 0)) {
      previous = pace;
      // A CSS animation running backwards must have time to give back before it hits zero.
      if (!quiet) {
        fan ??= root.querySelector('.preview-loader__fan')?.getAnimations?.()[0];
        if (fan) {
          if (pace < 0 && Number(fan.currentTime) < 1000) fan.currentTime = Number(fan.currentTime) + 64000;
          fan.playbackRate = pace;
        }
      }
      sound()?.fan(pace);
      root.style.setProperty('--toy-heat', String(clamp((Math.abs(pace) - 1) / 8)));
    }

    const to = target(view, t, now);
    const direct = quiet || view.phase === 'reverse' || view.phase === 'forward';
    if (direct || (Math.abs(at[0] - to[0]) < .01 && Math.abs(at[1] - to[1]) < .01)) {
      at = to;
    } else {
      at = mix(at, to, 1 - Math.exp(-dt / (view.phase === 'yank' ? 66 : 84)));
    }
    const mx = at[0] / 10 + '%', my = at[1] / 9.87 + '%';
    if (mx !== lastX) {
      lastX = mx;
      pc.style.setProperty('--toy-mouse-x', mx);
    }
    if (my !== lastY) {
      lastY = my;
      pc.style.setProperty('--toy-mouse-y', my);
    }
    if (view.program === 'hook') {
      const cable = pc.querySelector<SVGPathElement>('.loader-toy__cable');
      const end = mix(glass, [at[0], at[1] - 3], view.phase === 'cast' ? clamp(t / 245) : 1);
      const x = WINDOW[0] + end[0], y = WINDOW[1] + end[1];
      cable?.setAttribute('d', `M568 463 Q${(568 + x) / 2 - 14} ${(463 + y) / 2 + (quiet ? 0 : Math.sin(t / 55) * 9)} ${x} ${y}`);
    }
    return at;
  }

  function move(event: PointerEvent, view: DeskView) {
    const rect = pc.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    const u = clamp((event.clientX - rect.left) / rect.width), v = clamp((event.clientY - rect.top) / rect.height);
    const x = (2 * u - 1) * .07, z = (2 * v - 1) * .055;
    pointer = [(x * PLANCHETTE.perMeterX[0] + z * PLANCHETTE.perMeterZ[0]) * 1000,
      (x * PLANCHETTE.perMeterX[1] + z * PLANCHETTE.perMeterZ[1]) * 987];
    lastMove = performance.now();
    pc.style.setProperty('--toy-u', u * 78 + 7 + '%');
    pc.style.setProperty('--toy-v', v * 65 + 4 + '%');
    if (['cast', 'tug', 'yank', 'trapped'].includes(view.phase)) {
      pullFrom ??= [u, v];
      const distance = (u - pullFrom[0]) * .62 + (v - pullFrom[1]) * .78;
      if (distance < 0) pullFrom = [u, v];
      return distance > .39;
    }
    return false;
  }
  return {
    step, move,
    reset() { pullFrom = undefined; tape = undefined; twitchAt = -Infinity; },
    replayKick() { lastKick = performance.now(); },
    recent() { return performance.now() - lastMove < TAPE_MS; },
    play(next: Tape) { tape = next; },
    twitch() { twitchAt = performance.now(); },
    kick,
    crank() {
      hotClicks = heat > 7.35 || pace >= 8 ? hotClicks + 1 : 0;
      if (hotClicks >= 4) return true;
      kick();
      return false;
    },
    cool() { heat = 1; hotClicks = 0; warn(); },
    speed: () => pace,
  };
}
