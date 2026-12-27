import {
  CAP_CHARS, FUSE, FROG_KEYS, LOG_ROWS, MODS, NOTES, PHANTOM, PLAY_MS, PUNCH_END, PUNCH_START, TAPE_MS, TOY_BLANK,
  TOY_FINDS, channel, finaleDue, frogKey, loaderToy, logLines, modChoice, oracle, punch,
  recorder, repeatNote, restore, spiritAnswers, stationPattern, stepLogPage, toyCap, toyChar, toyCommand, toyDemoLine,
  toyFind, toyFinds, toyLines, toyType, tune, type Origin, type Signal, type Tape, type ToyFind, type ToyShow,
} from '../../lib/loaderToy';
import type { ToySound } from '../../lib/loaderToySound';
import { KEY_BOXES, KEY_ORDER, keyOf, typingFor, type Typing } from './previewLoaderArt';
import { choreograph } from './loaderToyMotion';

const FOUND = 'grimoire.newsComputer.found', COMPLETED = 'grimoire.newsComputer.completedCount';
const SEEN = 'grimoire.newsComputer.seen';
export const MUTED = 'grimoire.newsComputer.muted';
const BAR = KEY_BOXES.length - 1;
const WAVE = KEY_BOXES.map(([x, y], cap) => ({ cap, along: x + y * .4 })).sort((a, b) => a.along - b.along);
const now = () => performance.now();

export interface DeskView {
  program: ToyShow['kind'] | 'prompt' | 'finale';
  phase: '' | 'hex' | 'leap' | 'perch' | 'splash'
    | 'ready' | 'charging' | 'whiff' | 'late' | 'stolen' | 'result'
    | 'knock' | 'speak' | 'verdict' | 'listening' | 'answered' | 'out' | 'restart'
    | 'listen' | 'phantom' | 'repeat' | 'retry' | 'bonus' | 'hello' | 'duck'
    | 'riffle' | 'bound' | 'choose' | 'applied'
    | 'swing' | 'cast' | 'tug' | 'yank' | 'trapped' | 'skid' | 'free'
    | 'gravity' | 'still' | 'pop' | 'bounce' | 'sorry' | 'lie'
    | 'reverse' | 'forward' | 'collapse' | 'again' | 'shutdown' | 'found' | 'doors';
  since: number;
  beat: number;
  lines: string[];
  speech?: string;
  selector?: number;
  cursor?: string;
  hero?: string;
  mood?: 'stuck' | 'awesome' | 'storm';
  typing?: Typing;
  signal?: Signal;
  caught: number;
  hex: string;
  power: typeof FUSE;
  yes?: boolean;
  open: boolean;
  hatching: boolean;
  burst?: number;
  rgb: boolean;
  mods: string[];
  modded: boolean;
  held: Set<number>;
  flare?: number;
  found: ToyFind[];
  discovery?: ToyFind;
  puffs: number[];
  amber: number;
  pulses: number;
  latch: number;
  flame: number;
  frozen: boolean;
}

const blank = {
  program: 'prompt', phase: '', lines: [''], speech: undefined, cursor: '', hero: undefined, mood: undefined,
  selector: 0, typing: undefined, signal: undefined, caught: -1, hex: '',
  power: FUSE, yes: undefined, open: false, hatching: false, burst: undefined, flare: undefined,
} as const;

/** The typing prompt survives an empty line. Blank spacers in an answer have no mark. */
export function markedRow(view: DeskView, row: number) {
  return row === view.selector && (view.cursor !== undefined || Boolean(view.lines[row]));
}

export function initialDesk(): DeskView {
  return { ...blank, lines: [''], since: 0, beat: 0, found: toyFinds(localStorage.getItem(FOUND)), rgb: false,
    held: new Set(), mods: [], modded: false, puffs: [], amber: 0, pulses: 1, latch: 0, flame: 0, frozen: false };
}

const JOLT = [
  { transform: 'none', filter: 'none' },
  { transform: 'scale(1.12, .84) skewX(9deg)', filter: 'hue-rotate(60deg) brightness(1.5)', offset: .08 },
  { transform: 'scale(.9, 1.1) skewX(-7deg)', filter: 'hue-rotate(-40deg) brightness(1.2)', offset: .2 },
  { transform: 'scale(1.07, .94) skewX(5deg)', filter: 'hue-rotate(20deg)', offset: .36 },
  { transform: 'scale(.96, 1.04) skewX(-3deg)', filter: 'none', offset: .54 },
  { transform: 'scale(1.02, .99) skewX(1.5deg)', filter: 'none', offset: .74 },
  { transform: 'none', filter: 'none' },
];

/** A desk lives exactly as long as its modal. Only input and scheduled beats publish new pictures.
 * The continuous motion between beats belongs to the motors, outside React. */
export function openDesk(root: HTMLElement, initial: DeskView, line: string, modCount: number,
  volume: number, muted: boolean, paint: (view: DeskView) => void) {
  let view = initial, audio: ToySound | undefined, closed = false;
  const quiet = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const seed = Math.floor(Math.random() * 2 ** 32);
  const motor = choreograph(root, quiet, () => audio);
  const memory = recorder();
  const timers = new Set<number>(), scene = new Set<number>(), welcome = new Set<number>();
  let completed = Number(localStorage.getItem(COMPLETED)) || 0;
  let misses = 0, unknown = 0, index = 0, detail = false;
  let logOrigin: number | undefined;
  let signal: Signal | undefined, source: Origin = 'input', turn = 0, auto = false;
  let pair = 0, applied: string[] = [], serial = 0, beat = 0, off = false, lastInput = now(), lastNote = now();
  let round = 3, pattern = '', entered = '', tape: Tape, noteId = 0, singleQuestion = false;
  const down = new Map<string, { cap: number; time: number }>();
  const caps = root.querySelectorAll<HTMLElement>('.preview-loader__keys > i');
  const tube = root.querySelector<HTMLElement>('.loader-toy__tube')!;
  const animate = (node: Element | null, frames: Keyframe[], duration: number) => {
    if (!quiet) node?.animate?.(frames, { duration, easing: 'ease-out' });
  };
  function later(delay: number, run: () => void, group = scene) {
    const id = window.setTimeout(() => { group.delete(id); if (!closed) run(); }, delay);
    group.add(id);
    return id;
  }
  function cancel(group: Set<number>) {
    group.forEach((id) => clearTimeout(id));
    group.clear();
  }
  function update(change: Partial<DeskView>) {
    if (change.mods && change.mods[0] !== view.mods[0]) audio?.quiet(change.mods[0] === 'quiet pc');
    view = { ...view, ...change, modded: applied.some(Boolean) };
    paint(view);
  }
  function phase(name: DeskView['phase'], change: Partial<DeskView> = {}) {
    update({ ...change, phase: name, since: now(), beat: ++beat });
  }
  function power(dark: boolean) {
    if (off === dark) return;
    off = dark;
    if (dark) audio?.powerDown();
    else audio?.powerUp();
  }
  function begin(program: DeskView['program'], lines: string[] = []) {
    cancel(scene);
    motor.reset();
    power(false);
    phase('', { ...blank, lines, program, cursor: undefined, mods: applied });
  }
  function prompt(text = '') {
    begin('prompt', toyLines(text) ?? ['']);
    update({ cursor: text });
    lastInput = now();
  }
  function discover(id: ToyFind | null) {
    if (!id || view.found.includes(id)) return;
    const found = [...view.found, id];
    localStorage.setItem(FOUND, JSON.stringify(found));
    update({ found, discovery: id });
    later(3000, () => { if (view.discovery === id) update({ discovery: undefined }); }, timers);
  }
  function press(by: string, cap: number, silent = false) {
    down.set(by, { cap, time: now() });
    if (!silent) audio?.key();
    update({ held: new Set([...view.held, cap]) });
  }
  function release(by: string) {
    const held = down.get(by);
    if (!held) return;
    const lift = () => {
      if (down.get(by) !== held) return;
      down.delete(by);
      update({ held: new Set([...down.values()].map(({ cap }) => cap)) });
    };
    const left = 95 - (now() - held.time);
    if (left > 0) later(left, lift, timers);
    else lift();
  }
  function dip(cap: number, silent = false, duration = 120) {
    const by = 'dip' + cap;
    press(by, cap, silent);
    later(duration, () => release(by), timers);
  }
  function ripple(reverse = false, group = scene) {
    (reverse ? [...WAVE].reverse() : WAVE).forEach(({ cap }, rank) => later(rank * 22, () => {
      if (!reverse) dip(cap, rank % 6 !== 0);
      else {
        animate(caps[KEY_ORDER.indexOf(cap)], [{ translate: '0 0' }, { translate: '0 -14%' }, { translate: '0 0' }], 245);
        if (rank % 6 === 0) audio?.pitchedKey(-4);
      }
    }, group));
  }
  function puff() {
    if (view.mods[1] === 'decaf' || quiet || view.frozen) return;
    const id = ++serial;
    update({ puffs: [...view.puffs.slice(-5), id] });
    later(1550, () => update({ puffs: view.puffs.filter((p) => p !== id) }), timers);
  }
  function plume() { for (let i = 0; i < 4; i++) later(i * 95, puff, timers); }
  function jolt() {
    animate(tube, JOLT, 900);
    animate(tube.querySelector('.preview-loader__static > i'), [{ opacity: 1 }, { opacity: 1, offset: .5 }, { opacity: .5 }], 900);
    audio?.jolt();
  }
  function bloom() {
    animate(tube, [{ opacity: .12, filter: 'brightness(6)' }, { opacity: 1, filter: 'brightness(1)' }], 640);
    animate(root.querySelector('.preview-loader__screenlight'), [{ opacity: 1, filter: 'brightness(4)' }, { filter: 'none' }], 740);
  }
  function glint(pulses = 1) { update({ amber: ++serial, pulses }); }
  function candle() {
    update({ flame: ++serial });
    animate(tube, [{ opacity: 1 }, { opacity: .35 }, { opacity: 1 }], 740);
  }
  function degauss() {
    audio?.degauss();
    animate(tube, [0, 1, -.68, .48, -.32, .16, -.08, 0].map((a, i) => ({
      transform: `skewX(${a * 18}deg) scale(${1 + a * .16},${1 - a * .22})`,
      filter: `hue-rotate(${i * 102.86}deg) saturate(${1 + Math.abs(a) * 9}) drop-shadow(${a * 5}px 0 magenta) drop-shadow(${-a * 5}px 0 cyan)`,
    })), 930);
  }

  function log(slot = index, showDetail = false) {
    index = channel(slot);
    detail = showDetail;
    logOrigin = undefined;
    begin('log', logLines(index, detail, view.found));
    update({ selector: detail ? 3 : index % LOG_ROWS + 1 });
  }
  function radio(slot?: number) {
    if (view.program === 'log') logOrigin = index;
    signal = tune(view.found, signal, slot);
    index = signal.index;
    begin('hint', signal.lines);
    update({ signal: signal.tier ? signal : undefined });
    glint(signal.tier === 1 || signal.tier === 2 ? 3 : 1);
    audio?.radioTune();
    animate(tube, [{ filter: 'contrast(5) blur(3px)' }, { filter: 'none' }], 380);
  }
  function select() {
    if (!detail) return log(index, true);
    logOrigin = index;
    const id = TOY_FINDS[index];
    if (view.found.includes(id)) run(id, 'replay');
    else radio(index);
  }
  function demo(asked: boolean) {
    const line = toyDemoLine(turn++, asked, view.found.length);
    const typing = typingFor(line);
    begin('phrases', typing.lines);
    update({ typing });
    if (line === 'hint') glint(3);
    later(typing.duration * 1000, () => demo(asked));
  }

  function hop(key: string) {
    if (view.phase === 'splash' || (view.phase === 'leap' && (view.caught === 3 || !quiet))) return;
    const next = frogKey(view.caught, key, view.hex);
    if (next.caught === view.caught && (view.caught >= 0 || next.hex !== 'ribbit')) {
      update({ hex: next.hex, lines: [next.hex, ...view.lines.slice(1)] });
      return;
    }
    cancel(scene);
    const caught = view.caught + 1, cap = FROG_KEYS[caught];
    phase('leap', { caught, hex: '', lines: ['', cap ? 'key  ' + cap : '', caught + '/3'] });
    later(quiet ? 0 : 560, () => {
      if (cap) {
        phase('perch');
        dip(keyOf(cap));
      } else {
        phase('splash', { lines: ['banned.', 'again.'] });
        audio?.tap();
        plume();
      }
    });
  }

  function charge() {
    if (view.phase !== 'ready') return;
    phase('charging', { lines: [view.open ? 'now!' : 'hold'] });
    if (!view.open) later(PUNCH_START, () => update({ lines: ['now!'] }));
    if (!view.open) later(PUNCH_END + 1, strike);
  }
  function strike() {
    if (view.phase !== 'charging') return;
    cancel(scene);
    const result = punch(now() - view.since, misses);
    misses = result === 'stolen' ? 0 : misses + 1;
    phase(result, { lines: [] });
    if (result === 'stolen') {
      later(145, () => {
        bloom();
        audio?.crack();
        animate(root.querySelector('.preview-loader__keys'), [{ translate: '0 0' }, { translate: '0 -1%' }, { translate: '0 0' }], 260);
      });
    } else audio?.tap();
    later(550, () => phase('result', { lines: [result === 'stolen' ? 'yours!' : result === 'late' ? 'too late' : 'whiff!'] }));
    later(1730, ready);
  }
  function ready() {
    phase('ready', { open: misses >= 3, lines: [misses >= 3 ? 'open!' : 'hold', 'space'], selector: undefined });
  }

  function spirit(question: string, stay: boolean) {
    cancel(scene);
    const { subject, yes, lines } = oracle(question, seed);
    phase('speak', { lines: ['...'], cursor: undefined, yes });
    const start = quiet ? 30 : 1210;
    later(start, () => {
      phase('verdict', { lines: [] });
      if (subject === 'nerfbebop') jolt();
      if (subject.startsWith('where')) ripple(true);
    });
    const reply = lines.join('\n');
    const chars = [...reply];
    const spoken = lines.join(' ');
    chars.forEach((char, i) => later(start + 85 * (i + 1), () => {
      dip(keyOf(char));
      update({
        lines: reply.slice(0, i + 1).split('\n'),
        ...(i === chars.length - 1 ? { speech: spoken } : {}),
      });
    }));
    const end = start + chars.length * 85;
    if (subject === 'proof') {
      for (let i = 0; i < 3; i++) {
        later(end + 360 + 600 * i, () => {
          audio?.knob();
          animate(root.querySelector('.preview-loader__planchette'), [{ translate: '0 0' }, { translate: '0 .65%' }, { translate: '0 0' }], 180);
        });
        later(end + 615 + 600 * i, () => { audio?.tap(); jolt(); });
      }
    }
    if (subject === 'goodbye') later(end + 1150, () => {
      prompt();
      later(3200, () => { dip(keyOf('h')); prompt('h'); });
    });
    else if (stay) later(end + (subject === 'proof' ? 2900 : 1550), () => phase('listening', { lines: [''], cursor: '', speech: undefined }));
    else later(end + 1600, () => phase('answered'));
  }

  function outage(part: Parameters<typeof restore>[1]) {
    const { power: next, on } = restore(view.power, part);
    if (part === 'glass') {
      audio?.tap();
      if (!on && !next.tuned) animate(tube, [
        { opacity: 1, transform: 'scaleY(.04)' },
        { opacity: .92, transform: next.knocks === 1 ? 'scaleY(.55)' : 'scaleY(.9)', offset: .18 },
        { opacity: 0, transform: 'scaleY(.08)' },
      ], 390);
    }
    if (part === 'candle') candle();
    if (part === 'radio' && next.lit) { glint(); audio?.radioTune(); }
    if (part === 'fan' && next.tuned) audio?.pitchedKey(next.cranks * 3 - 10);
    if (!on) return update({ power: next, lines: next.tuned ? [next.cranks + '/3'] : [], selector: undefined });
    power(false);
    phase('restart', { lines: part === 'glass' ? ['that', 'works.'] : ['welcome', 'back.'] });
    ripple();
    bloom();
    motor.kick();
  }

  function note(char: string) {
    const cap = keyOf(char);
    const id = ++noteId;
    dip(cap, true, 230);
    audio?.pitchedKey(char === PHANTOM ? -7 : [0, 4, 7, 12][NOTES.indexOf(char)]);
    update({ flare: cap });
    later(420, () => { if (id === noteId) update({ flare: undefined }); });
  }
  function listen() {
    entered = '';
    phase('listen', { lines: ['station', '06', 'listen.'] });
    glint();
    [...pattern.slice(0, round)].forEach((char, i) => {
      const at = 880 + i * 580, progress = `${i + 1}/${round}`;
      later(at, () => {
        note(char);
        update({ lines: ['listen.', '', char, progress] });
      });
      // Erase the letter for the final 110 ms of its slot, even when the next note repeats it.
      later(at + 470, () => update({ lines: ['listen.', '', '', progress] }));
    });
    const end = 880 + round * 580;
    if (round === 5) {
      later(end, () => { note(PHANTOM); update({ lines: ['', '', PHANTOM] }); });
      later(end + 400, () => {
        phase('phantom', { lines: ['that', "wasn't", 'me.'] });
        motor.twitch();
      });
      later(end + 1320, () => { note(PHANTOM); update({ lines: [...view.lines, PHANTOM] }); });
    }
    later(end + (round === 5 ? 2070 : 0), () => phase('repeat', { lines: ['repeat.', '', '', '0/' + round] }));
  }
  function winNumbers(ghost: boolean) {
    cancel(scene);
    discover(toyFind({ kind: 'numbers' }, source, true));
    phase(ghost ? 'hello' : 'duck', { lines: ghost ? ['hello.'] : ['message', 'for you', 'duck.'], flare: undefined });
    if (ghost) ripple();
  }
  function repeat(char: string) {
    if (view.phase !== 'repeat' && view.phase !== 'bonus') return;
    const result = repeatNote(pattern.slice(0, round), entered, char);
    if (view.phase === 'bonus') {
      if (result === 'hello') audio?.pitchedKey(-7);
      return winNumbers(result === 'hello');
    }
    entered += char;
    if (NOTES.includes(char)) note(char);
    update({ lines: ['repeat.', '', entered, entered.length + '/' + round] });
    if (result === 'more') return;
    if (result === 'duck') {
      phase('bonus');
      later(1250, () => winNumbers(false));
    } else {
      if (result === 'next') round++;
      phase('retry', { lines: result === 'next' ? ['good.'] : ['again.'] });
      later(900, listen);
    }
  }
  function choose(step: number) {
    cancel(scene);
    const choice = modChoice(pair, step);
    pair = choice.index;
    const active = applied[choice.pair] === choice.name;
    const mods = [...applied];
    mods[choice.pair] = choice.name === 'normal' ? '' : choice.name;
    phase('choose', {
      mods,
      lines: [`mod ${choice.pair + 1}/4`, ...MODS[choice.pair], active ? '> remove' : '> apply'],
      selector: choice.option + 1,
    });
  }
  function apply() {
    const choice = modChoice(pair, 0);
    if (applied[choice.pair] === choice.name || choice.name === 'normal') {
      applied = applied.map((mod, i) => i === choice.pair ? '' : mod);
      phase('applied', { mods: applied, lines: ['unloaded', 'clean.'], selector: 0 });
    } else {
      applied = view.mods;
      phase('applied', { lines: ['147', 'errors.', 'works!'], selector: 0 });
    }
    audio?.knob();
  }
  function snap(pulled: boolean) {
    cancel(scene);
    audio?.hookSnap();
    phase('skid', { hero: 'Bebop', lines: [] });
    if (pulled) jolt();
    later(820, () => phase('free', { hero: undefined, lines: ['got away'] }));
  }
  function gravity() {
    phase('gravity');
    later(1850, () => power(true));
    later(2090, () => phase('still'));
    later(2590, () => { phase('pop'); power(false); });
    later(3190, () => { dip(BAR); phase('bounce'); });
    later(3780, () => { plume(); phase('sorry', { lines: ['sorry.'] }); });
  }

  function toggleCake() {
    cancel(scene);
    audio?.tap();
    const vanish = view.phase !== 'lie';
    phase(vanish ? 'lie' : '', { lines: vanish ? ['the cake', 'is a lie'] : [], selector: undefined });
    if (quiet) return;
    audio?.jolt();
    animate(tube.querySelector('.preview-loader__static > i'), [
      { opacity: 1, filter: 'contrast(5)' }, { opacity: 1, filter: 'contrast(2)' }, { filter: 'none' },
    ], 280);
    // The cherry hits the glass three quarters of the way through toyCherry.
    if (vanish) later(480, () => {
      audio?.knob();
      animate(tube, [{ translate: '0 3%' }, { translate: '0 -1%' }, { translate: '0 0' }], 135);
    });
  }

  function dart() {
    cancel(scene);
    update({ burst: ++serial });
    audio?.bubble(0);
    later(90, () => audio?.bubble(1));
    later(180, () => audio?.bubble(2));
    later(1200, () => update({ burst: undefined }));
  }

  function bootTape(): Tape {
    const events: Tape['events'] = WAVE.map(({ cap }, i) => ({ at: 420 + i * 82, action: { kind: 'key', cap, before: '', after: '' } }));
    events.push({ at: 1520, action: { kind: 'fan' } }, { at: 2210, action: { kind: 'fan' } },
      { at: 3110, action: { kind: 'puff' } }, { at: 4260, action: { kind: 'book' } });
    return { events, points: [{ at: 3400, point: [0, 0] }, { at: 3840, point: [23, -11] },
      { at: 4100, point: [-15, 8] }, { at: 4620, point: [0, 0] }] };
  }
  function playback(reverse: boolean) {
    cancel(scene);
    const events = reverse ? [...tape.events].reverse() : tape.events;
    const first = events.find(({ action }) => action.kind === 'key')?.action;
    const text = first?.kind === 'key' ? reverse ? first.after : first.before : '';
    const showBook = reverse && first?.kind === 'key' && first.book;
    phase(reverse ? 'reverse' : 'forward', { lines: toyLines(text) ?? [''], cursor: showBook ? undefined : text });
    motor.play(tape);
    for (const { at, action } of events) later((reverse ? TAPE_MS - at : at) * PLAY_MS / TAPE_MS, () => {
      switch (action.kind) {
        case 'key': {
          dip(action.cap);
          const value = reverse ? action.before : action.after;
          update({ lines: toyLines(value) ?? [''], cursor: !reverse && action.book ? undefined : value });
          break;
        }
        case 'puff': puff(); break;
        case 'glass': audio?.tap(); jolt(); break;
        case 'fan': motor.replayKick(); break;
        case 'book': update({ cursor: undefined }); break;
      }
    });
    later(PLAY_MS, () => phase('collapse', { cursor: undefined }));
    later(PLAY_MS + 425, () => { phase('again', { lines: ['again?'] }); bloom(); });
  }

  // The last find survives scene changes. Let menus, input and timed sequences finish
  // before taking the screen, even when the player goes straight to another answer.
  function settled() {
    if (view.cursor || view.hatching || view.program === 'log' || view.signal) return false;
    switch (view.phase) {
      case '': case 'ready': case 'hex': case 'splash': case 'knock': case 'listening':
      case 'answered': case 'restart': case 'hello': case 'duck': case 'applied':
      case 'trapped': case 'free': case 'sorry': case 'again': case 'lie': return true;
      default: return false;
    }
  }
  function finale() {
    logOrigin = undefined;
    begin('finale');
    phase('shutdown');
    ripple(true);
    puff();
    later(670, () => power(true));
    later(1470, () => { power(false); phase('found'); });
    const message = 'found\nyou too.';
    const chars = [...message];
    chars.forEach((char, i) => later(1780 + i * 208, () => {
      dip(keyOf(char));
      update({
        lines: message.slice(0, i + 1).split('\n'),
        ...(i === chars.length - 1 ? { speech: 'found you too.' } : {}),
      });
    }));
    later(5430, () => {
      audio?.pitchedKey(-12);
      completed = TOY_FINDS.length;
      localStorage.setItem(COMPLETED, String(completed));
      prompt();
    });
  }

  function run(text: string, origin: Origin = 'input', prop = false) {
    source = origin;
    singleQuestion = text.trim().endsWith('?') && text.trim() !== '?';
    const command = toyCommand(text);
    if (origin !== 'replay' && command?.kind !== 'hint') logOrigin = undefined;
    unknown = command ? 0 : unknown + 1;
    discover(toyFind(command, origin));
    begin(command?.kind ?? 'unknown');
    switch (command?.kind) {
      case 'hero': update({ hero: command.hero, mood: command.storm ? 'storm' : undefined }); break;
      case 'book':
        update({ mood: command.mood === 'calm' ? undefined : command.mood });
        break;
      case 'egg': case 'cake': case 'esoc': break;
      case 'rgb': update({ rgb: origin === 'replay' || !view.rgb }); prompt(); break;
      case 'clear': applied = []; update({ rgb: false, frozen: false }); prompt(); break;
      case 'leave': loaderToy.close(); break;
      case 'phrases': turn = 0; demo(true); break;
      case 'log': log(); break;
      case 'hint': radio(); break;
      case 'frog': phase('hex', { lines: ['frogged.'] }); later(920, () => { if (!view.hex) update({ lines: [''] }); }); break;
      case 'midboss': misses = 0; ready(); break;
      case 'seance':
        glint();
        if (command.question) spirit(command.question, false);
        else phase('knock', { lines: ['anyone', 'there?'] });
        break;
      case 'blackout': motor.cool(); audio?.crack(); power(true); phase('out'); break;
      case 'numbers': round = 3; pattern = stationPattern(seed + serial++); listen(); break;
      case 'mods': {
        const active = applied.reduce((found, mod, i) => {
          const option = mod ? (MODS[i] as readonly string[]).indexOf(mod) : -1;
          return option >= 0 ? i * 2 + option : found;
        }, -1);
        if (command.slot !== undefined) { pair = command.slot; return choose(0); }
        if (origin === 'input' && active >= 0) { pair = active; return choose(0); }
        pair = 0;
        phase('riffle');
        later(950, () => phase('bound', { lines: modCount ? [...(toyLines(modCount + ' mods') ?? []), 'bound.', 'one more'] : ['blank', 'pages.'] }));
        later(2650, () => choose(0));
        break;
      }
      case 'hook':
        phase('swing', { hero: 'Bebop' });
        later(720, () => { phase('cast'); audio?.hookSnap(); });
        later(965, () => phase('tug'));
        later(2380, () => phase('yank'));
        later(2750, () => { audio?.tap(); phase('trapped', { hero: undefined, lines: ['got you.'] }); });
        break;
      case 'singularity': gravity(); break;
      case 'rewind': {
        tape = memory.read(now(), prop ? '' : text);
        if (origin === 'replay' || (!tape.events.length && !motor.recent())) tape = bootTape();
        playback(true);
        break;
      }
      case 'degauss': prompt(); degauss(); break;
      case 'noclip': break;
      default:
        update({ lines: unknown >= 3 ? ['?', 'try help', 'or radio'] : ['?', 'try help'] });
        if (unknown === 3) glint(3);
        jolt();
    }
  }

  function submit(before: string, listening: boolean) {
    if (listening && spiritAnswers(before)) return spirit(before.trim() || 'hello', true);
    if (!before.trim()) { logOrigin = undefined; return prompt(); }
    run(before);
    if (view.program !== 'rewind') memory.record(now(), { kind: 'key', cap: BAR, before, after: '', book: view.program === 'book' });
  }

  function key(value: string, cap: number | null) {
    const back = value === 'backspace', enter = value === 'enter', arrow = value.startsWith('Arrow');
    const direction = value === 'ArrowUp' || value === 'ArrowLeft' ? -1 : 1;
    if (enter && view.signal && view.signal.tier < 3) return radio();
    if (view.program === 'log') {
      if (value === 'ArrowLeft' || value === 'ArrowRight') return log(stepLogPage(index, direction), detail);
      if (arrow) return log(index + direction, detail);
      if (enter) return select();
      if (back) return detail ? log() : prompt();
    }
    if (back && logOrigin !== undefined && !view.cursor) return log(logOrigin, true);
    if (view.phase === 'out') {
      if (enter) outage('enter');
      else if (value === ' ') outage(!view.power.lit ? 'candle' : !view.power.tuned ? 'radio' : 'fan');
      else if (value === 'g') outage('glass');
      return;
    }
    if (view.program === 'mods' && view.phase !== 'applied') {
      if (arrow) { audio?.knob(); return choose(['ArrowLeft', 'ArrowRight'].includes(value) ? direction * 2 : pair % 2 ? -1 : 1); }
      if (enter) return view.phase === 'choose' ? apply() : choose(0);
    }
    if (arrow) return;
    if (back && !view.cursor) return prompt();
    if (view.program === 'frog' && view.phase !== 'splash') return hop(value);
    if (view.program === 'midboss' && value === ' ') return charge();
    if (view.program === 'numbers' && !['hello', 'duck'].includes(view.phase)) return repeat(value);
    if (view.phase === 'knock' && (enter || value === ' ')) return spirit('hello', true);
    const listening = view.program === 'seance' && ['listening', 'knock', 'verdict', 'speak'].includes(view.phase) && !singleQuestion;
    if ((enter || value === ' ') && ['trapped', 'cast', 'tug', 'yank'].includes(view.phase)) return snap(false);
    if (value === ' ' && view.phase === 'again') return playback(false);
    if (value === ' ' && ['egg', 'cake', 'esoc'].includes(view.program)) return part('glass');
    if (value === ' ' && view.hero) {
      const prop = ({ Bebop: 'mat', Dynamo: 'fan', Kelvin: 'mug', Doorman: 'glass', Paradox: 'glass' } as Record<string, string>)[view.hero];
      if (prop) return part(prop);
    }

    const before = view.program === 'rewind' ? '' : view.cursor ?? '';
    if (enter) return submit(before, listening);
    const after = toyType({ ...TOY_BLANK, text: before }, back ? 'backspace' : { char: value }).text;
    // Typing "hint" or "?" between tiers keeps the same route back to the dial.
    if (!after || (view.program !== 'hint' && view.program !== 'prompt')) logOrigin = undefined;
    if (listening) {
      cancel(scene);
      phase('listening', { cursor: after, lines: toyLines(after) ?? [''] });
    } else prompt(after);
    if (cap !== null) memory.record(now(), { kind: 'key', cap, before, after });
  }

  function part(name: string) {
    if (name === 'frog' && view.phase === 'perch') {
      const letter = FROG_KEYS[view.caught];
      dip(keyOf(letter));
      return hop(letter);
    }
    if (name === 'latch') {
      audio?.latch();
      const latch = ++serial;
      update({ latch });
      later(850, () => { if (view.latch === latch) update({ latch: 0 }); }, timers);
      return;
    }
    if (view.phase === 'out' && name.startsWith('knob')) return;
    if (name.startsWith('knob')) {
      audio?.knob();
      const knob = Number(name.slice(-1));
      if (view.program === 'mods' && view.phase !== 'applied') {
        if (knob === 1) return prompt();
        if (knob === 4) return view.phase === 'choose' ? apply() : choose(0);
        return choose(knob === 2 ? -1 : 1);
      }
      if (view.program === 'log') {
        if (knob === 1) return detail ? log() : prompt();
        if (knob === 4) return select();
        return log(index + (knob === 2 ? -1 : 1), detail);
      }
      if (knob === 4) return degauss();
      return log(index + (knob === 1 ? 0 : knob === 2 ? -1 : 1));
    }
    if (name === 'tally') return log();
    if (view.phase === 'out') {
      if (name === 'fan' || name === 'glass' || name === 'radio' || name === 'candle') outage(name);
      return;
    }
    if (name === 'radio') return radio(view.program === 'log' ? index : undefined);
    if (name === 'candle') return candle();
    if (name.startsWith('row')) {
      const row = Number(name.slice(3));
      if (view.program === 'log') {
        if (detail) return select();
        const slot = index - index % LOG_ROWS + row - 1;
        if (row >= 1 && row <= LOG_ROWS && slot < TOY_FINDS.length) log(slot, true);
        return;
      }
      if (view.phase === 'choose') {
        return row === 3 || row === view.selector ? apply() : choose(row - 1 - pair % 2);
      }
    }
    const hero = view.program === 'hero' ? view.hero : undefined;
    if (name === 'mat') {
      if (hero === 'Bebop') return run('hook');
      if (view.phase === 'knock' || view.phase === 'listening') return submit(view.cursor ?? '', true);
      audio?.knob();
      motor.twitch();
    }
    if (name === 'fan') {
      if (hero === 'Dynamo') return run('singularity');
      if (motor.crank()) return run('blackout');
      memory.record(now(), { kind: 'fan' });
    }
    if (name === 'mug') {
      memory.record(now(), { kind: 'puff' });
      if (hero !== 'Kelvin') return puff();
      if (!view.frozen) {
        update({ frozen: true });
        later(2330, () => { update({ frozen: false }); puff(); }, timers);
      }
    }
    if (name !== 'glass' || view.program === 'log') return;
    memory.record(now(), { kind: 'glass' });
    if (hero === 'Paradox') return run('rewind', 'input', true);
    if (hero === 'Doorman') {
      if (view.phase === 'doors') return;
      phase('doors');
      audio?.knob();
      later(2410, () => phase(''));
      return;
    }
    if (view.program === 'cake') return toggleCake();
    if (view.program === 'esoc') return dart();
    if (view.program === 'egg') {
      if (!view.hatching) {
        audio?.crack();
        update({ hatching: true });
        later(4200, () => update({ hatching: false }));
      }
      return;
    }
    if (view.program === 'frog' && view.caught < 0) return hop('enter');
    if (view.phase === 'again') return playback(false);
    if (view.program === 'hook' && !['free', 'skid'].includes(view.phase)) return snap(false);
    if (view.program === 'midboss') return view.phase === 'charging' ? strike() : charge();
    audio?.tap();
    jolt();
  }

  const TEXT_INPUT = 'input,textarea,select,[contenteditable=true]';
  const CONTROL = 'button,a[href],[role=button]';
  function focusDesk() {
    root.focus({ preventScroll: true });
  }
  // A user's very first input takes ownership even in the middle of the automatic 'help'.
  function intent() {
    lastInput = now();
    cancel(welcome);
    if (auto) { auto = false; prompt(); }
  }
  // Modal forwards keys here only while this desk is the topmost dialog.
  function escapeDesk(event: KeyboardEvent) {
    if (!event.repeat && view.program === 'prompt' && !view.cursor) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    focusDesk();
    intent();
    if (view.program === 'log' && detail) return log();
    if (view.program === 'hint' && logOrigin !== undefined) return log(logOrigin);
    logOrigin = undefined;
    prompt();
  }
  function onDown(event: KeyboardEvent) {
    if (event.key === 'Escape' || event.code === 'Escape') return escapeDesk(event);
    if (event.metaKey || ((event.ctrlKey || event.altKey) && event.key !== '?')) return;
    const active = document.activeElement;
    if (active?.matches(TEXT_INPUT)) return;
    const onControl = Boolean(active?.matches(CONTROL));
    const code = event.code;
    if (onControl && ['Space', 'Enter', 'NumpadEnter'].includes(code)) return;
    const cap = toyCap(code);
    const value = code === 'Backspace' ? 'backspace' : code.endsWith('Enter') ? 'enter' :
      code.startsWith('Arrow') ? code : event.key === '?' ? '?' : toyChar(code, event.shiftKey);
    if (!value) return;
    if (onControl) focusDesk();
    intent();
    event.preventDefault();
    if (event.repeat && (view.program !== 'prompt' || value === 'enter')) return;
    if (!event.repeat && cap !== null) press(code, cap, view.phase === 'repeat' || view.phase === 'bonus');
    key(value, cap);
  }
  function onUp(event: KeyboardEvent) {
    if (!down.has(event.code)) return;
    event.preventDefault();
    release(event.code);
    if (event.code === 'Space') strike();
  }
  function pointer(event: PointerEvent | MouseEvent) {
    if (!(event.target instanceof Element)) return;
    const name = event.target.closest<HTMLElement>('[data-part]')?.dataset.part;
    if (!name) return;
    event.preventDefault();
    // Clicking the desk after using a toolbar button gives Space and Enter back to the prompt.
    if (event.type === 'pointerdown') focusDesk();
    if (name.startsWith('cap')) {
      const cap = Number(name.slice(3));
      press('pointer', cap, view.phase === 'repeat');
      key(CAP_CHARS[cap], cap);
    } else {
      if (name === 'glass' && view.program === 'midboss') {
        if (event.type === 'pointerdown') press('pointer', BAR);
        else dip(BAR);
      }
      part(name);
    }
    if (event.type === 'click') up();
  }
  function click(event: MouseEvent) { if (event.detail === 0) { intent(); pointer(event); } }
  function downOnDesk() { intent(); root.dataset.click = 'down'; }
  function up() {
    delete root.dataset.click;
    if (down.has('pointer')) { release('pointer'); strike(); }
  }
  function blur() {
    up();
    strike();
    down.clear();
    update({ held: new Set() });
  }
  function wheel(event: WheelEvent) {
    if (view.program !== 'log' || !event.deltaY) return;
    event.preventDefault();
    intent();
    audio?.knob();
    log(index + Math.sign(event.deltaY), detail);
  }

  let frame = 0, sampled = -Infinity;
  function move(event: PointerEvent) {
    if (motor.move(event, view)) snap(true);
  }
  function tick(time: number) {
    const point = motor.step(view, time);
    if (time - sampled >= 49 && !['reverse', 'forward', 'collapse'].includes(view.phase)) {
      memory.sample(time, point);
      sampled = time;
    }
    if (finaleDue(view.found.length, completed) && settled()) {
      // RGB is itself an empty prompt. Give its lights the same beat as a drawn answer.
      const delay = view.program === 'prompt' && view.discovery !== 'gamer' ? 450 : 2600;
      if (time - Math.max(view.since, lastInput) >= delay) finale();
    } else if (time - lastInput > 14000 && view.program === 'prompt' && !view.cursor) demo(false);
    if (time - lastNote > 3900 && view.mods[2] === 'haunted' && !off && !['numbers', 'rewind'].includes(view.program)) {
      dip(Math.floor(Math.random() * BAR));
      lastNote = time;
    }
    frame = requestAnimationFrame(tick);
  }
  const controller = new AbortController();
  const options = { signal: controller.signal };
  window.addEventListener('keyup', onUp, options);
  window.addEventListener('blur', blur, options);
  window.addEventListener('pointermove', move, options);
  window.addEventListener('pointerdown', downOnDesk, { ...options, capture: true });
  window.addEventListener('pointerup', up, options);
  window.addEventListener('pointercancel', up, options);
  root.addEventListener('pointerdown', pointer, options);
  root.addEventListener('click', click, options);
  root.addEventListener('wheel', wheel, { ...options, passive: false });
  frame = requestAnimationFrame(tick);
  void import('../../lib/loaderToySound').then(({ openToySound }) => {
    if (closed) return;
    audio = openToySound(volume, muted);
    audio.fan(motor.speed());
    if (view.mods[0] === 'quiet pc') audio.quiet(true);
    if (off) audio.powerDown();
  });
  if (line) run(line);
  else if (finaleDue(view.found.length, completed)) prompt();
  else if (!quiet) {
    later(350, () => ripple(false, welcome), welcome);
    later(700, motor.kick, welcome);
    later(900, motor.kick, welcome);
    later(1150, puff, welcome);
    later(1400, motor.twitch, welcome);
    if (!localStorage.getItem(SEEN)) {
      [...'help'].forEach((char, i) => later(2100 + i * 190, () => {
        auto = true;
        dip(keyOf(char));
        prompt('help'.slice(0, i + 1));
      }, welcome));
      later(3050, () => {
        auto = false;
        dip(BAR);
        localStorage.setItem(SEEN, '1');
        run('help', 'boot');
      }, welcome);
    }
  }
  return {
    onDown,
    mute(value: boolean) { muted = value; audio?.mute(value); },
    count(value: number) { modCount = value; },
    clearMods() {
      intent();
      applied = [];
      audio?.knob();
      if (view.program === 'mods') phase('applied', { mods: applied, lines: ['unloaded', 'clean.'], selector: 0 });
      else update({ mods: applied });
    },
    close() {
      closed = true;
      controller.abort();
      audio?.close();
      cancelAnimationFrame(frame);
      [welcome, scene, timers].forEach(cancel);
    },
  };
}
