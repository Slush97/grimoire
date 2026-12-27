// The news computer as a toy (components/common/LoaderToy.tsx): what a key types on its screen, what the
// words typed there do, and the two ways in. No DOM here, so all of it can be tested.
import { KEY_BOXES, KEY_ROW_SIZES, PHRASES, SCREEN_LINE, keyOf, wrapToScreen } from '../components/common/previewLoaderArt';
import { HERO_NAMES_SORTED } from './lockerUtils';

/** How many lines the screen holds. */
export const TOY_ROWS = 4;

const PUNCTUATION: Record<string, [plain: string, shifted?: string]> = {
  Period: ['.'], Comma: [','], Minus: ['-'], Quote: ["'"], Slash: ['/', '?'], Space: [' '],
};

/**
 * The character a key types, from where the key is on the keyboard (`event.code`), not from the layout:
 * the computer has one alphabet, whatever the keyboard in front of it is set to.
 */
export function toyChar(code: string, shift = false): string | null {
  if (/^Key[A-Z]$/.test(code)) return code[3].toLowerCase();
  if (/^(Digit|Numpad)\d$/.test(code)) return shift && code === 'Digit1' ? '!' : code.slice(-1);
  const punctuation = PUNCTUATION[code];
  return punctuation ? shift && punctuation[1] || punctuation[0] : null;
}

/** The last cap of each of the keyboard's rows, from the back one: where the keys past the letters go. */
const ROW_ENDS = KEY_ROW_SIZES.map((_, row) => KEY_ROW_SIZES.slice(0, row + 1).reduce((sum, size) => sum + size, 0) - 1);
const SPACE_BAR = KEY_BOXES.length - 1;
const EDGE_KEYS: Record<string, number> = {
  Minus: ROW_ENDS[0], Equal: ROW_ENDS[0], Backspace: ROW_ENDS[0],
  BracketLeft: ROW_ENDS[1], BracketRight: ROW_ENDS[1], Backslash: ROW_ENDS[1],
  Semicolon: ROW_ENDS[2], Quote: ROW_ENDS[2],
  Comma: ROW_ENDS[3], Period: ROW_ENDS[3], Slash: ROW_ENDS[3],
  Space: SPACE_BAR, Enter: SPACE_BAR, NumpadEnter: SPACE_BAR,
};

/** The cap that goes down for a key of the real keyboard, or null for a key the computer does not have. */
export function toyCap(code: string): number | null {
  const edge = EDGE_KEYS[code];
  if (edge !== undefined) return edge;
  const char = toyChar(code);
  return char && char !== ' ' ? keyOf(char) : null;
}

/** What each cap types when it is clicked: the first character that presses it. */
export const CAP_CHARS: readonly string[] = (() => {
  const chars = Array.from({ length: KEY_BOXES.length }, () => ' ');
  for (const char of [...'0987654321', ...'mnbvcxzlkjhgfdsapoiuytrewq']) chars[keyOf(char)] = char;
  return chars;
})();

/** The typed text as the screen's lines. Null when it would not fit on the screen. */
export function toyLines(text: string): string[] | null {
  const lines = wrapToScreen(text);
  return lines.length <= TOY_ROWS ? lines : null;
}

/** The most the screen could ever take: a cap on what is kept, short of measuring it. */
export const TOY_MAX = TOY_ROWS * SCREEN_LINE;

/** What the screen shows in answer to a line. */
export type ToyShow =
  | { kind: 'hero'; hero: string; storm: boolean }
  | { kind: 'book'; mood: 'calm' | 'stuck' | 'awesome' }
  /** The computer typing lines of its own, one after another: asked for (`help`), or because it was left alone. */
  | { kind: 'phrases'; asked: boolean }
  /** A line it does not know. */
  | { kind: 'unknown' }
  | { kind: 'egg' }
  | { kind: 'rgb' }
  | { kind: 'clear' }
  | { kind: 'leave' }
  | { kind: 'mods'; slot?: number }
  | { kind: 'seance'; question?: string }
  | { kind: 'log' | 'hint' | 'frog' | 'midboss' | 'blackout' | 'numbers' | 'hook' | 'singularity' | 'rewind'
    | 'cake' | 'esoc' | 'degauss' | 'noclip' };

export { EGG } from './loaderToyArt';

// One dial, in save order. These are the prop's English dot-matrix transmissions, like PHRASES.
// The first six ids are already on disk. Append new stations so a saved channel never changes hands.
function station<const T extends string>(id: T, title: string, aliases: string[], ...signals: [string, string, string]) {
  return { id, title, aliases, clues: signals.map((signal) => signal.split('|')) };
}
export const TOY_REGISTRY = [
  station('nerf bebop', 'bebop', [], 'too many|bombs.', 'ask for|a weaker|robot', 'n...|b....'),
  station('door stuck', 'door', [], 'no way|out.', 'type why|the door|wont go', 'd...|s....'),
  station('grimoire is awesome', 'praise', [], 'flattery|works.', 'praise|the app|by name.', 'grimoire|is|a......'),
  station('book', 'book', ['grimoire'], 'spine.|no bones', 'type the|thing|you read', 'b...'),
  station('gamer', 'gamer', ['rgb'], 'more fps|in color', 'type the|3 light|initials', 'r..|or|g....'),
  station('yoshi', 'yoshi', [], 'who laid|the egg?', 'deadlock|lead dev', 'y....'),
  station('frog', 'frog', ['cheater', 'aimbot', 'ribbit', 'sv cheats 1'], 'a pond|of bans.', 'type who|croaks', 'f...'),
  station('midboss', 'midboss', ['rejuv', 'rejuvenator', 'steal'], 'one last|punch.', 'name the|boss in|mid', 'm......'),
  station('seance', 'seance', ['ouija'], 'we are|not one.', 'ask the|board|anything', 'end with|a ?'),
  station('blackout', 'outage', ['fuse', 'power'], 'lights|out.', 'push fan|past its|limit', 'b.......'),
  station('numbers', 'numbers', ['station', 'station 06', 'shortwave', 'ritual', '0451'], 'short|waves.', 'station|06. copy|its keys', 'n......'),
  station('mods', 'mods', ['conflict', 'load order', 'vpk', 'missing', 'error', 'low res'], 'one file|too many', 'type the|things|you load', 'm...'),
  station('hook', 'hook', ['hook me'], 'on the|line.', 'bebop.|tap the|mouse.', 'h...'),
  station('singularity', 'gravity', ['black hole'], 'a heavy|heart.', 'dynamo.|tap the|fan.', 'b....|h...'),
  station('rewind', 'rewind', ['swap'], 'second|chances.', 'paradox.|tap the|glass.', 'r.....'),
  station('cake', 'cake', ['the cake is a lie', 'cake is a lie', 'portal', 'glados', 'aperture'],
    'promised|at tests|end.', 'portal.|it is a|lie.', 'c...'),
  station('esoc', 'esoc', ['slush', 'slush97', 'eliott', 'elliot', 'esocidae', 'pike', 'pond'],
    'in the|pond. a|pike.', 'who|built|grimoire', 'e...|or|s....'),
] as const;
export const TOY_FINDS = TOY_REGISTRY.map(({ id }) => id);
export type ToyFind = typeof TOY_FINDS[number];

const letters = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const HEROES = HERO_NAMES_SORTED.map((hero) => ({ hero, key: letters(hero), words: hero.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean) }));

/** The hero a line names: by the whole name with or without its spaces, or by one whole word of it. */
function heroOf(line: string): string | null {
  const key = letters(line).replace(/^moandkrill$/, 'mokrill');
  if (!key) return null;
  return (HEROES.find((hero) => hero.key === key) ?? HEROES.find((hero) => hero.words.includes(key)))?.hero ?? null;
}


const commands = new Map(TOY_REGISTRY.flatMap(({ id, aliases }) => [id, ...aliases].map((alias) => [letters(alias), id] as const)));

/** A question mark on its own turns the dial. Named commands still win over a hero of the same name. */
export function toyCommand(line: string): ToyShow | null {
  const key = letters(line);
  const question = line.trim().endsWith('?');
  if (line.trim() === '?') return { kind: 'hint' };
  if (question && (/^ask\b/i.test(line.trim()) || key === 'nerfbebop')) return { kind: 'seance', question: line };
  const id = commands.get(key);
  switch (id) {
    case 'nerf bebop': return { kind: 'hero', hero: 'Bebop', storm: true };
    case 'door stuck': return { kind: 'book', mood: 'stuck' };
    case 'grimoire is awesome': return { kind: 'book', mood: 'awesome' };
    case 'book': return { kind: 'book', mood: 'calm' };
    case 'yoshi': return { kind: 'egg' };
    case 'gamer': return { kind: 'rgb' };
    case 'mods': return { kind: id, slot: key === 'missing' || key === 'error' ? 7 : key === 'lowres' ? 6 : undefined };
    case undefined: break;
    default: return { kind: id };
  }
  switch (key) {
    case 'log': case 'finds': case 'notes': case 'list': return { kind: 'log' };
    case 'hint': case 'clue': return { kind: 'hint' };
    case 'help': return { kind: 'phrases', asked: true };
    case 'noclip': case 'degauss': return { kind: key };
    case 'clear': case 'cls': case 'reset': case 'normal': case 'vanilla': case 'stock': case 'default': case 'off': case 'fix': case 'undo': return { kind: 'clear' };
    case 'exit': case 'quit': case 'bye': return { kind: 'leave' };
  }
  const hero = heroOf(line);
  if (hero) return { kind: 'hero', hero, storm: false };
  return question ? { kind: 'seance', question: line } : null;
}

/** How long the longest phrase is: as much of what was typed as is worth keeping. */
const HEARD = Math.max(...PHRASES.map((phrase) => phrase.length));

/**
 * Listens to what is typed anywhere in the app for one of the computer's phrases. Feed it each key's
 * character (null for a key that types none, which breaks the phrase); it returns the phrase once its
 * last character arrives.
 */
export function phraseListener(): (char: string | null) => string | null {
  let heard = '';
  return (char) => {
    if (char === null) { heard = ''; return null; }
    heard = (heard + char).slice(-HEARD);
    const phrase = PHRASES.find((candidate) => heard.endsWith(candidate));
    if (!phrase) return null;
    heard = '';
    return phrase;
  };
}

/** How many knocks on the logo open the computer, and the seconds they must all come within. */
export const KNOCKS = 5;
const KNOCK_WINDOW = 2.5;

/** Counts knocks (clicks on the app's logo): how many there have been in a row, KNOCKS being the one that opens the computer. */
export function knockCounter(): (now: number) => number {
  let times: number[] = [];
  return (now) => {
    times = [...times.filter((time) => now - time <= KNOCK_WINDOW * 1000), now];
    const knocks = times.length;
    if (knocks >= KNOCKS) times = [];
    return Math.min(knocks, KNOCKS);
  };
}

// Whether the computer is open, and with what line already typed and entered. A module of its own state
// rather than a store: two places open it (the logo, the phrase) and one host shows it.
let opened: { line: string } | null = null;
const watchers = new Set<() => void>();
const changed = () => { for (const watcher of watchers) watcher(); };

export const loaderToy = {
  subscribe(watcher: () => void): () => void {
    watchers.add(watcher);
    return () => { watchers.delete(watcher); };
  },
  opened: (): { line: string } | null => opened,
  /** Opens the computer. `line` is entered on its screen as it opens. */
  open(line = ''): void {
    if (opened) return;
    opened = { line };
    changed();
  },
  close(): void {
    if (!opened) return;
    opened = null;
    changed();
  },
};

const knock = knockCounter();
/** A click on the app's logo. Returns how many there have been in a row, for the logo to answer each one a little more. */
export function knockOnLogo(): number {
  const knocks = knock(Date.now());
  if (knocks === KNOCKS) loaderToy.open();
  return knocks;
}

// What the computer types by itself, when asked (`help`) or left alone: the lines anybody may know, one
// after another. The rest are for finding.
const DEMO_HEROES = HERO_NAMES_SORTED.filter((hero) => /^[A-Za-z]{3,8}$/.test(hero) && !commands.has(letters(hero))).map((hero) => hero.toLowerCase());
/** The line it types on a given turn: its phrases, with a hero's name and its book between them. */
export function toyDemoLine(turn: number, asked = false, finds = 0): string {
  const done = finds === TOY_FINDS.length;
  const size = !asked ? 5 : done ? 3 : 7, round = Math.floor(turn / size);
  const hero = DEMO_HEROES[(round * 7) % DEMO_HEROES.length] ?? 'book';
  const demo = [PHRASES[0], hero, PHRASES[2], 'book', PHRASES[1]];
  const lines = !asked ? demo : done ? [`all ${finds}! try a hero`, hero, 'log'] :
    finds ? ['log', 'hint', ...demo] : [PHRASES[0], 'log', 'hint', hero, 'book', PHRASES[2], PHRASES[1]];
  return lines[((turn % size) + size) % size];
}

export type Origin = 'input' | 'demo' | 'boot' | 'replay';
/** Award only the command actually invoked. Numbers has a second, explicit win condition. */
export function toyFind(answer: ToyShow | null, origin: Origin = 'input', won = false): ToyFind | null {
  if (origin !== 'input') return null;
  switch (answer?.kind) {
    case 'hero': return answer.storm ? 'nerf bebop' : null;
    case 'book': return answer.mood === 'stuck' ? 'door stuck' : answer.mood === 'awesome' ? 'grimoire is awesome' : 'book';
    case 'egg': return 'yoshi';
    case 'rgb': return 'gamer';
    case 'numbers': return won ? 'numbers' : null;
    case 'frog': case 'midboss': case 'mods': case 'seance': case 'blackout': case 'hook':
    case 'singularity': case 'rewind': case 'cake': case 'esoc': return answer.kind;
    default: return null;
  }
}

/** The finds read back from where they are kept: only ones there are, each once. */
export function toyFinds(kept: string | null): ToyFind[] {
  try {
    const list: unknown = JSON.parse(kept ?? '[]');
    return Array.isArray(list) ? TOY_FINDS.filter((find) => list.includes(find)) : [];
  } catch {
    return [];
  }
}

/** What the computer's screen holds: the line being typed, or the answer to the last one. */
export interface ToyScreen {
  text: string;
  /** The answer on the screen, which the next key clears. Null while a line is being typed. */
  answer: Exclude<ToyShow, { kind: 'rgb' | 'clear' | 'leave' }> | null;
  /** How many answers there have been: where the computer starts in its own lines when it types them. */
  answers: number;
  /** How many lines it did not know, each one a jolt of its picture. */
  jolts: number;
  /** Whether its lights run through the rainbow, as a gaming computer's do. A line turns it on and off. */
  rgb: boolean;
  /** Set once a line asks to leave. */
  left: boolean;
}

export const TOY_BLANK: ToyScreen = { text: '', answer: null, answers: 0, jolts: 0, rgb: false, left: false };

/** A key on the screen: a character, a backspace, the enter that runs the line, or an answer put up unasked. */
export type ToyKey = { char: string } | { show: NonNullable<ToyScreen['answer']> } | 'backspace' | 'enter';

export function toyType(screen: ToyScreen, key: ToyKey): ToyScreen {
  if (typeof key === 'object' && 'show' in key) return { ...screen, text: '', answer: key.show, answers: screen.answers + 1 };
  // Any key takes an answer off the screen, and a character starts the next line with itself.
  const typing = screen.answer ? { ...screen, text: '', answer: null } : screen;
  if (key === 'backspace') return { ...typing, text: typing.text.slice(0, -1) };
  if (key === 'enter') {
    if (screen.answer || !typing.text.trim()) return { ...typing, text: '' };
    const command = toyCommand(typing.text);
    // A line it does not know says so, and where to ask.
    if (!command) return { ...typing, text: '', answer: { kind: 'unknown' }, answers: typing.answers + 1, jolts: typing.jolts + 1 };
    if (command.kind === 'clear') return { ...typing, text: '' };
    if (command.kind === 'rgb') return { ...typing, text: '', rgb: !typing.rgb };
    if (command.kind === 'leave') return { ...typing, text: '', left: true };
    return { ...typing, text: '', answer: command, answers: typing.answers + 1 };
  }
  const text = typing.text + key.char;
  return text.length <= TOY_MAX && toyLines(text) ? { ...typing, text } : typing;
}

export const finaleDue = (count: number, completed: number) => count === TOY_FINDS.length && count > completed;
export const channel = (index: number) => (index + TOY_FINDS.length) % TOY_FINDS.length;
export const LOG_ROWS = TOY_ROWS - 1;
const LOG_PAGES = Math.ceil(TOY_FINDS.length / LOG_ROWS);

/** Wrap by page, keeping the selected row unless the last page ends above it. */
export function stepLogPage(index: number, direction: -1 | 1) {
  const page = (Math.floor(index / LOG_ROWS) + direction + LOG_PAGES) % LOG_PAGES;
  return Math.min(page * LOG_ROWS + index % LOG_ROWS, TOY_FINDS.length - 1);
}

export function logLines(index: number, detail: boolean, found: readonly ToyFind[]) {
  if (!detail) {
    const page = Math.floor(index / LOG_ROWS);
    const rows = Array.from({ length: LOG_ROWS }, (_, row) => {
      const slot = page * LOG_ROWS + row, station = TOY_REGISTRY[slot];
      if (!station) return '';
      return found.includes(station.id) ? station.title : `${slot + 1}. ???`;
    });
    return [`log p${page + 1}/${LOG_PAGES}`, ...rows];
  }
  const id = TOY_FINDS[index];
  if (!found.includes(id)) return [`ch ${String(index + 1).padStart(2, '0')}`, 'no sig.', '', 'tune'];
  const rows = wrapToScreen(id);
  return [rows[0], rows[1] ?? '', rows[2] ?? '', 'replay'];
}

export interface Signal { index: number; tier: number; lines: string[] }
export const signalLabel = ({ index, tier }: Signal) => `c${String(index + 1).padStart(2, '0')} ${tier}/3`;
export function tune(found: readonly ToyFind[], last?: Signal, start = last?.index ?? 0): Signal {
  for (let offset = 0; offset < TOY_FINDS.length; offset++) {
    const index = channel(start + offset), slot = TOY_REGISTRY[index];
    if (found.includes(slot.id)) continue;
    const tier = last?.index === index ? Math.min(3, last.tier + 1) : 1;
    return { index, tier, lines: slot.clues[tier - 1] };
  }
  return { index: 0, tier: 0, lines: ['no news', 'is good', 'news.'] };
}

export const MODS = [['quiet pc', 'jet pc'], ['decaf', 'espresso'], ['normal', 'haunted'], ['low res', 'missing']] as const;
export function modChoice(index: number, step: number) {
  const next = (index + step + MODS.length * 2) % (MODS.length * 2);
  return { index: next, pair: Math.floor(next / 2), option: next % 2, name: MODS[Math.floor(next / 2)][next % 2] };
}

export const FROG_KEYS = ['m', 'q', 'j'];
export function frogKey(caught: number, key: string, hex: string) {
  if (key === 'enter' || key === FROG_KEYS[caught]) return { caught: caught + 1, hex: '' };
  const prefix = hex.length === 7 ? '' : hex;
  return { caught, hex: prefix + 'ribbit '[prefix.length] };
}

export const PUNCH_START = 740, PUNCH_END = 1270;
export function punch(held: number, misses: number) {
  if (misses >= 3) return 'stolen';
  return held < PUNCH_START ? 'whiff' : held > PUNCH_END ? 'late' : 'stolen';
}

export const FUSE = { lit: false, tuned: false, cranks: 0, knocks: 0 };
export function restore(power: typeof FUSE, part: 'candle' | 'radio' | 'fan' | 'glass' | 'enter') {
  const next = { ...power };
  if (part === 'candle') next.lit = true;
  if (part === 'radio' && next.lit) next.tuned = true;
  if (part === 'fan' && next.tuned) next.cranks++;
  if (part === 'glass') next.knocks++;
  return { power: next, on: part === 'enter' || next.cranks >= 3 || next.knocks >= 3 };
}

export const NOTES = 'qpzm', PHANTOM = 'h';
export function stationPattern(seed: number) {
  return Array.from({ length: 5 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return NOTES[seed >>> 30];
  }).join('');
}
export function repeatNote(pattern: string, typed: string, note: string) {
  const next = typed + note;
  if (next === pattern + PHANTOM && pattern.length === 5) return 'hello';
  if (!pattern.startsWith(next)) return 'retry';
  if (next.length < pattern.length) return 'more';
  return pattern.length < 5 ? 'next' : 'duck';
}

const ANSWERS: Record<string, string[]> = {
  hello: ['hello', 'again.'], who: ['you.'], whoareyou: ['you.'], where: ['under', 'the keys'],
  whereareyou: ['under', 'the keys'], proof: ['let go.'], coffee: ['cold.', 'like me.'], mug: ['two', 'sugars.'],
  book: ['turn the', 'page.'], fan: ['it spins', 'for me.'], radio: ['i hear', 'you.'], door: ['still', 'stuck.'],
  bebop: ['duck.'], goodbye: ['wait.'], nerfbebop: ['yes!'], patchsoon: ['soon...'],
  williwin: ['define', 'win.'], areyoureal: ['are you?'],
};
const subjectOf = (line: string) => letters(line.trim().replace(/^ask\s+/i, ''));

/** In conversation the spirit keeps its subjects (including book and Bebop) and all questions.
 * A command it has no answer for goes straight back to the computer. */
export function spiritAnswers(line: string): boolean {
  return line.trimEnd().endsWith('?') || Object.hasOwn(ANSWERS, subjectOf(line)) || !toyCommand(line);
}

export function oracle(line: string, seed: number) {
  const subject = subjectOf(line);
  for (const char of subject) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
  const yes = subject === 'nerfbebop' || (seed & 256) === 0;
  const lines = Object.hasOwn(ANSWERS, subject) ? ANSWERS[subject] : [yes ? 'yes.' : 'no.'];
  return { subject, yes, lines };
}

export type Position = readonly [number, number];
export type MemoryEvent =
  | { kind: 'key'; cap: number; before: string; after: string; book?: boolean }
  | { kind: 'puff' | 'fan' | 'glass' | 'book' };
export interface Tape {
  points: { at: number; point: Position }[];
  events: { at: number; action: MemoryEvent }[];
}
export const TAPE_MS = 5000, PLAY_MS = 2700;

/** One rolling window for the desk. The two rings have different rates, but share a clock. */
function ring<T extends { at: number }>(size: number) {
  const items: T[] = [];
  let head = 0;
  return {
    push(item: T) { items[head++ % size] = item; },
    read(now: number) {
      const start = head % size;
      return [...items.slice(start), ...items.slice(0, start)].filter(({ at }) => at >= now - TAPE_MS)
        .map((item) => ({ ...item, at: item.at + TAPE_MS - now }));
    },
  };
}

export function recorder() {
  const points = ring<Tape['points'][number]>(101), events = ring<Tape['events'][number]>(512);
  return {
    sample(at: number, point: Position) { points.push({ at, point }); },
    record(at: number, action: MemoryEvent) { events.push({ at, action }); },
    read(now: number, command = ''): Tape {
      const actions = events.read(now);
      // The keys used to ask for a rewind aren't part of the picture being rewound.
      // A glass knock or fan kick between letters still belongs on the tape.
      let suffix = command;
      for (let i = actions.length - 1; i >= 0 && suffix; i--) {
        const action = actions[i].action;
        if (action.kind !== 'key') continue;
        if (action.after !== suffix) break;
        suffix = action.before;
        actions.splice(i, 1);
      }
      return { points: points.read(now), events: actions };
    },
  };
}

export function tapePoint(points: Tape['points'], time: number): Position {
  const end = points.findIndex(({ at }) => at >= time);
  if (end < 1) return points[end < 0 ? points.length - 1 : 0]?.point ?? [0, 0];
  const a = points[end - 1], b = points[end];
  const t = (time - a.at) / Math.max(1, b.at - a.at);
  return [a.point[0] + (b.point[0] - a.point[0]) * t, a.point[1] + (b.point[1] - a.point[1]) * t];
}
