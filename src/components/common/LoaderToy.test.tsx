// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FROG_KEYS, PUNCH_END, PUNCH_START, TOY_FINDS, loaderToy, stationPattern } from '../../lib/loaderToy';
import * as sounds from '../../lib/loaderToySound';
import { glyphPath, typingFor } from './previewLoaderArt';
import { LoaderToyHost } from './LoaderToy';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${Object.entries(params).map(([k, v]) => `${k}=${v}`).join(',')}` : key,
  }),
}));
vi.mock('../../stores/appStore', () => ({
  useAppStore: (select: (state: { mods: unknown[]; soundVolume: number }) => unknown) =>
    select({ mods: Array(37), soundVolume: .5 }),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement, root: Root;
const found = 'grimoire.newsComputer.found';
const completed = 'grimoire.newsComputer.completedCount';
const pc = () => document.querySelector<HTMLElement>('.loader-toy')!;
const status = () => document.querySelector('[data-crt-screen]')!.textContent!;
const live = () => document.querySelector('[role=status]')!.textContent!;
const phase = () => pc().dataset.phase;
const part = (name: string) => document.querySelector<HTMLElement>(`[data-part="${name}"]`)!;
const click = (name: string) => act(() => part(name).click());
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
function send(code: string, type = 'keydown', shiftKey = false) {
  const event = new KeyboardEvent(type, { key: code, code, shiftKey, bubbles: true, cancelable: true });
  window.dispatchEvent(event);
  return event;
}
function key(code: string) {
  act(() => { send(code); send(code, 'keyup'); });
}
function type(text: string, enter = true) {
  act(() => {
    for (const c of text) {
      const code = c === ' ' ? 'Space' : c === '?' ? 'Slash' : /\d/.test(c) ? 'Digit' + c : 'Key' + c.toUpperCase();
      send(code, 'keydown', c === '?');
      send(code, 'keyup');
    }
    if (enter) { send('Enter'); send('Enter', 'keyup'); }
  });
}
async function open(line = '', reduced = false) {
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
  await act(async () => { loaderToy.open(line); root.render(<LoaderToyHost />); });
}
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  loaderToy.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('cancels even a half-typed welcome on a real key or a click and never awards demos', async () => {
  await open();
  advance(2380);
  expect(status()).toContain('he');
  type('z', false);
  advance(1200);
  expect(status()).toContain('> z ');
  key('Backspace');
  advance(15100);
  expect(pc().dataset.program).toBe('phrases');
  expect(localStorage.getItem(found)).toBeNull();
  type('help');
  advance(32000);
  expect(localStorage.getItem(found)).toBeNull();
});

it('puts the tally above the glass and keeps all four knobs and log rows reachable', async () => {
  await open('yoshi');
  expect(part('glass').compareDocumentPosition(part('tally')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  click('tally');
  click('glass');
  expect(status()).toContain('log p1/6');
  expect(pc().querySelectorAll('.loader-toy__etch')).toHaveLength(4);
  expect(document.querySelector('[data-hatch]')).toBeNull();
  click('knob2');
  expect(status()).toContain('> 17. ???');
  click('knob3');
  click('row2');
  expect(status()).toContain('ch 02 no sig. > tune');
  click('knob4');
  expect(status()).toContain('c02 1/3');
  expect(live()).toContain('layout.newsStatusSignal:channel=2,tier=1,total=3');
  click('radio');
  expect(status()).toContain('c02 2/3');
  expect(live()).toContain('layout.newsStatusSignal:channel=2,tier=2,total=3');
  type('?');
  expect(status()).toContain('c02 3/3');
  expect(live()).toContain('layout.newsStatusSignal:channel=2,tier=3,total=3');
  click('knob1');
  act(() => { pc().dispatchEvent(new WheelEvent('wheel', { deltaY: 4 })); });
  expect(status()).toContain('> 3. ???');
  key('ArrowRight');
  expect(status()).toContain('> yoshi');
  key('Enter');
  click('knob4');
  expect(pc().dataset.program).toBe('egg');
  key('Backspace');
  expect(status()).toContain('yoshi > replay');
  click('knob1');
  type('f', false);
  expect(status()).toContain('> f ');
});

it('wraps all six log pages and never opens the blank row, even on a stale click', async () => {
  localStorage.setItem(found, '["cake","esoc"]');
  await open('log');
  const stale = part('row3').cloneNode(true) as HTMLElement;
  for (let page = 1; page <= 6; page++) {
    expect(status()).toContain(`log p${page}/6`);
    if (page < 6) key('ArrowRight');
  }
  expect(status()).toContain('log p6/6 > cake esoc');
  expect(pc().querySelectorAll('button[data-part^="row"]')).toHaveLength(2);
  expect(part('row3')).toBeNull();
  pc().append(stale);
  act(() => stale.click());
  stale.remove();
  expect(status()).toContain('log p6/6 > cake esoc');
  key('ArrowRight');
  expect(status()).toContain('log p1/6 > 1. ???');
  key('ArrowDown'); key('ArrowDown'); key('ArrowLeft');
  expect(status()).toContain('log p6/6 cake > esoc');
  click('row1'); key('Enter');
  expect(pc().dataset.program).toBe('cake');
  key('Backspace'); key('Escape');
  click('row2'); key('Enter');
  expect(pc().dataset.program).toBe('esoc');
  key('Backspace'); key('ArrowRight');
  expect(status()).toContain('ch 02 no sig.');
  expect(localStorage.getItem(found)).toBe('["cake","esoc"]');
});

it.each([false, true])('toggles the chamber sign and its confession by glass or Space (reduced = %s)', async (quiet) => {
  await open('', quiet);
  for (const name of ['cake', 'the cake is a lie', 'cake is a lie', 'portal', 'glados', 'aperture']) {
    type(name);
    expect(pc().dataset.program).toBe('cake');
    expect(pc().querySelector('.loader-toy__cake')).toBeTruthy();
  }
  for (const toggle of [() => click('glass'), () => key('Space')]) {
    toggle();
    expect(status()).toContain('the cake is a lie');
    expect(pc().querySelector('.loader-toy__cake')).toBeNull();
    expect([...pc().querySelectorAll('.loader-toy__lie path')].map((p) => p.getAttribute('d')))
      .toEqual(['the cake', 'is a lie'].map(glyphPath));
    toggle();
    expect(pc().querySelector('.loader-toy__cake')).toBeTruthy();
    expect(pc().querySelector('.loader-toy__lie')).toBeNull();
  }
  expect(localStorage.getItem(found)).toBe('["cake"]');
});

it('clacks when the cherry lands, cancelling the drop on a second knock or a new command', async () => {
  const sound = sounds.openToySound(0);
  const clack = vi.spyOn(sound, 'knob');
  vi.spyOn(sounds, 'openToySound').mockReturnValue(sound);
  await open('cake');
  click('glass'); advance(200); key('Space'); advance(500);
  expect(clack).not.toHaveBeenCalled();
  key('Space'); advance(480);
  expect(clack).toHaveBeenCalledTimes(1);
  click('glass'); click('glass'); type('book'); advance(500);
  expect(clack).toHaveBeenCalledTimes(1);
});

it.each([false, true])('lets the pike blow a fresh burst on glass or Space (reduced = %s)', async (quiet) => {
  const sound = sounds.openToySound(0);
  const bubble = vi.spyOn(sound, 'bubble');
  vi.spyOn(sounds, 'openToySound').mockReturnValue(sound);
  await open('', quiet);
  for (const name of ['esoc', 'slush', 'slush97', 'eliott', 'elliot', 'esocidae', 'pike', 'pond']) {
    type(name);
    expect(pc().dataset.program).toBe('esoc');
    expect(pc().querySelector('.loader-toy__pike')).toBeTruthy();
  }
  const bubbles = () => pc().querySelectorAll('.loader-toy__bubble');
  expect(bubbles()).toHaveLength(3);
  click('glass');
  const first = pc().querySelector('.loader-toy__burst');
  expect(bubbles()).toHaveLength(6);
  advance(200);
  expect(bubble.mock.calls).toEqual([[0], [1], [2]]);
  key('Space');
  expect(pc().querySelector('.loader-toy__burst')).not.toBe(first);
  expect(bubbles()).toHaveLength(6);
  advance(1200);
  expect(bubbles()).toHaveLength(3);
  click('glass'); key('Escape'); advance(1200);
  expect(bubble.mock.calls).toEqual([[0], [1], [2], [0], [1], [2], [0]]);
  expect(localStorage.getItem(found)).toBe('["esoc"]');
});

it('announces discoveries outside the artwork and leaves activated controls alone', async () => {
  await open();
  click('radio');
  advance(3400);
  expect(status()).toContain('c01 1/3');
  expect(live()).toContain('layout.newsStatusSignal:channel=1,tier=1,total=3');
  const liveNode = document.querySelector('[aria-live=polite]')!;
  expect(liveNode.closest('[aria-hidden=true]')).toBeNull();
  for (const control of document.querySelectorAll<HTMLElement>('button:not([data-part])')) {
    control.focus();
    expect(send('Space').defaultPrevented).toBe(false);
    expect(send('Enter').defaultPrevented).toBe(false);
    control.blur();
  }
  type('rgb');
  expect(live()).toContain('layout.newsStatusFound:name=gamer,count=1,total=17');
  type('log');
  key('ArrowRight');
  key('ArrowDown');
  key('Enter');
  key('Enter');
  expect(pc().dataset.rgb).toBe('true');
  key('Backspace');
  expect(status()).toContain('gamer > replay');
  expect(localStorage.getItem(found)).toBe('["gamer"]');
});

it('steps through the dial without losing its channel and unwinds one level per Escape', async () => {
  await open('log');
  click('row3');
  expect(status()).toContain('ch 03');
  key('Escape');
  expect(status()).toContain('log p1/6');
  expect(status()).toContain('> 3. ???');
  key('Enter'); key('Enter');
  const dial = () => pc().querySelector('.loader-toy__dial');
  const signal = (tier: number) => {
    expect(status()).toContain('c03 ' + tier + '/3');
    expect(live()).toContain(`layout.newsStatusSignal:channel=3,tier=${tier},total=3`);
    const tally = pc().querySelector('.loader-toy__tally')!;
    expect(tally.getAttribute('data-signal')).toBe(String(tier));
    expect(tally.querySelector('path')!.getAttribute('d')).toBe(glyphPath(`c03 ${tier}/3`));
    expect(dial()?.getAttribute('data-pulses')).toBe(tier < 3 ? '3' : '1');
  };
  signal(1);
  const first = dial();
  key('Enter');
  signal(2);
  expect(dial()).not.toBe(first);
  key('Enter'); signal(3);
  key('Escape');
  expect(status()).toContain('log p1/6');
  expect(status()).toContain('> 3. ???');
  click('radio'); type('?'); key('Escape');
  expect(pc().dataset.program).toBe('log');
  expect(status()).toContain('> 3. ???');
  key('Escape');
  expect(pc().dataset.program).toBe('prompt');
  type('hint'); key('Escape');
  expect(pc().dataset.program).toBe('prompt');
  type('abc', false); key('Escape');
  expect(pc().dataset.program).toBe('prompt');
  expect(status()).toBe('>  0/17');
  key('Escape');
  expect(loaderToy.opened()).toBeNull();
});

it('remembers the selected log slot when the radio skips a solved channel', async () => {
  localStorage.setItem(found, '["nerf bebop"]');
  await open('log');
  click('radio');
  expect(status()).toContain('c02 1/3');
  type('hint');
  expect(status()).toContain('c02 2/3');
  key('Escape');
  expect(status()).toContain('log p1/6 > bebop');
});

it('cancels active programs, restores power and discards the preview before closing the desk', async () => {
  await open('', true);
  for (const command of ['book', 'bebop', 'yoshi', 'missing', 'midboss', 'seance', 'frog', 'station 06',
    'hook', 'rewind', 'singularity', 'blackout', 'help', 'noclip', 'unknown']) {
    type(command);
    if (command === 'midboss') act(() => { send('Space'); });
    if (command === 'blackout') { click('candle'); click('radio'); click('fan'); }
    expect(pc().dataset.program, command).not.toBe('prompt');
    key('Escape');
    act(() => { send('Space', 'keyup'); });
    advance(4200);
    expect(pc().dataset.program, command).toBe('prompt');
    expect(phase()).toBe('');
    expect(pc().dataset.lit).toBeUndefined();
    expect(pc().dataset.resolution).toBeUndefined();
  }
  type('midboss');
  act(() => document.querySelector<HTMLButtonElement>('button[aria-label="common.actions.close"]')!.click());
  expect(loaderToy.opened()).toBeNull();
});

it('takes an international question mark before mapping the physical key, including inside a question', async () => {
  await open('', true);
  const question = (code: string) => act(() => {
    const event = new KeyboardEvent('keydown', { key: '?', code, cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    send(code, 'keyup');
  });
  question('Digit7'); key('Enter');
  expect(status()).toContain('c01 1/3');
  question(''); key('Enter');
  expect(status()).toContain('c01 2/3');
  type('hint');
  expect(status()).toContain('c01 3/3');
  type('will i win', false);
  question('Minus'); key('Enter'); advance(1100);
  expect(status()).toContain('define win.');
});

it('starts requested help from the current save every time and lights the radio for hint', async () => {
  await open('help');
  expect(status()).toContain('nerf bebop');
  type('book'); type('help');
  expect(pc().dataset.program).toBe('phrases');
  expect(status()).toContain('> log');
  advance(typingFor('log').duration * 1000 + 10);
  expect(pc().dataset.program).toBe('phrases');
  expect(status()).toContain('> hint');
  expect(pc().querySelector('.loader-toy__dial')?.getAttribute('data-pulses')).toBe('3');
  type('help');
  expect(pc().dataset.program).toBe('phrases');
  expect(status()).toContain('> log');
  expect(localStorage.getItem(found)).toBe('["book"]');
});

it('adds the radio breadcrumb after three misses and resets the streak', async () => {
  await open();
  type('xxx'); type('xxx');
  expect(status()).not.toContain('or radio');
  type('xxx');
  expect(status()).toContain('or radio');
  expect(pc().querySelector('.loader-toy__dial')?.getAttribute('data-pulses')).toBe('3');
  type('book'); type('xxx');
  expect(status()).not.toContain('or radio');
});

it('catches the frog from the caps, then plays a complete round on the held space bar', async () => {
  await open('frog');
  type('abcdef', false);
  for (const c of 'mqj') {
    advance(600);
    expect(phase()).toBe('perch');
    act(() => document.querySelector<HTMLElement>(`[data-key="${c}"]`)!.click());
  }
  advance(650);
  expect(status()).toContain('banned. again.');
  type('midboss');
  act(() => { send('Space'); });
  advance(920);
  expect(phase()).toBe('charging');
  act(() => { send('Space', 'keyup'); });
  expect(phase()).toBe('stolen');
  advance(600);
  expect(status()).toContain('yours!');
  advance(1200);
  expect(phase()).toBe('ready');
});

it('puts a generous catch button over the airborne pixels and occupied cap only when perched', async () => {
  await open('frog');
  key('Enter');
  for (const letter of FROG_KEYS) {
    expect(part('frog')).toBeNull();
    advance(570);
    const button = part('frog');
    const cap = pc().querySelector<HTMLElement>(`[data-key="${letter}"]`)!;
    expect(status()).toContain('key  ' + letter);
    expect(button.compareDocumentPosition(cap) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    const x = parseFloat(cap.style.left) + parseFloat(cap.style.width) / 2;
    const y = parseFloat(cap.style.top) + parseFloat(cap.style.height) * .42;
    expect(parseFloat(button.style.left)).toBeLessThan(x - 2.1);
    expect(parseFloat(button.style.left) + parseFloat(button.style.width)).toBeGreaterThan(x + 2.1);
    expect(parseFloat(button.style.top)).toBeLessThan(y - 34 / 9.87);
    expect(parseFloat(button.style.top) + parseFloat(button.style.height)).toBeGreaterThan(parseFloat(cap.style.top) + parseFloat(cap.style.height));
    click('frog');
  }
  advance(570);
  expect(phase()).toBe('splash');
  expect(part('frog')).toBeNull();
  type('frog'); key('Enter');
  for (const letter of FROG_KEYS) { advance(570); type(letter, false); }
  advance(570);
  expect(phase()).toBe('splash');
});

it.each([false, true])('shows the actual release window with motion reduced = %s', async (quiet) => {
  await open('midboss', quiet);
  const target = pc().querySelector('.loader-toy__target')!;
  expect(parseFloat(target.getAttribute('d')!.slice(1))).toBeCloseTo(9 + 34 * PUNCH_START / PUNCH_END);
  const hold = () => act(() => { send('Space'); });
  const release = () => act(() => { send('Space', 'keyup'); });
  hold(); advance(PUNCH_START - 1);
  expect(status()).toContain('hold');
  advance(1);
  expect(status()).toContain('now!');
  expect(pc().querySelector('[data-release]')).toBeTruthy();
  release();
  expect(phase()).toBe('stolen');
  advance(560);
  expect(status()).toContain('yours!');
  advance(1200); hold(); release(); advance(560);
  expect(status()).toContain('whiff!');
  advance(1200); hold(); advance(PUNCH_END + 1); release(); advance(560);
  expect(status()).toContain('too late');
});

it('recovers by either route and remains keyboard playable without sound or motion', async () => {
  localStorage.setItem('grimoire.newsComputer.muted', '1');
  await open('blackout', true);
  for (let i = 0; i < 5; i++) key('Space');
  expect(status()).toContain('welcome back.');
  type('blackout');
  click('glass'); click('glass'); click('glass');
  expect(status()).toContain('that works.');
  type('blackout'); key('Enter');
  expect(phase()).toBe('restart');
  type('frog');
  for (let i = 0; i < 4; i++) { key('Enter'); advance(1); }
  expect(phase()).toBe('splash');
  expect(JSON.parse(localStorage.getItem(found)!)).toEqual(['blackout', 'frog']);
});

it('keeps previews local, restores unapplied choices and drops the applied ones on clear', async () => {
  await open('mods');
  advance(1200);
  expect(status()).toContain('37 mods bound. one more');
  advance(1600);
  click('knob3');
  expect(pc().dataset.pc).toBe('jet pc');
  key('Enter');
  expect(status()).toContain('147 errors. works!');
  type('error');
  expect(pc().dataset.resolution).toBe('missing');
  key('Backspace');
  expect(pc().dataset.resolution).toBeUndefined();
  expect(pc().dataset.pc).toBe('jet pc');
  type('clear');
  expect(pc().dataset.pc).toBeUndefined();
});

it('lets a mouse preview and apply by clicking the same row again or the apply row', async () => {
  await open('mods');
  advance(2800);
  expect(status()).toContain('> quiet pc jet pc > apply');
  click('row2');
  expect(status()).toContain('quiet pc > jet pc > apply');
  expect(pc().dataset.pc).toBe('jet pc');
  click('row2'); expect(phase()).toBe('applied');
  key('Escape'); expect(pc().dataset.pc).toBe('jet pc');
  type('mods');
  expect(status()).toContain('quiet pc > jet pc > remove');
  click('row1');
  expect(status()).toContain('> quiet pc jet pc > apply');
  click('row3');
  expect(phase()).toBe('applied');
  key('Escape'); expect(pc().dataset.pc).toBe('quiet pc');
});

it('gives obvious ways to remove low res or missing mods via menu toggle, reset button or plain words', async () => {
  await open('low res');
  expect(status()).toContain('> low res missing > apply');
  expect(document.querySelector('button[aria-label="common.actions.reset"]')).toBeNull();
  key('Enter');
  expect(phase()).toBe('applied');
  expect(pc().dataset.resolution).toBe('low res');
  const reset = document.querySelector<HTMLButtonElement>('button[aria-label="common.actions.reset"]');
  expect(reset).toBeTruthy();

  // Reopening mods jumps directly to the active mod with > remove.
  type('mods');
  expect(status()).toContain('> low res missing > remove');
  click('row3');
  expect(status()).toContain('unloaded clean.');
  expect(pc().dataset.resolution).toBeUndefined();
  expect(document.querySelector('button[aria-label="common.actions.reset"]')).toBeNull();

  // The reset button restores normal immediately from any screen.
  type('missing'); key('Enter');
  expect(pc().dataset.resolution).toBe('missing');
  type('book');
  expect(pc().dataset.resolution).toBe('missing');
  act(() => { document.querySelector<HTMLButtonElement>('button[aria-label="common.actions.reset"]')!.click(); });
  expect(pc().dataset.resolution).toBeUndefined();
  expect(document.querySelector('button[aria-label="common.actions.reset"]')).toBeNull();

  // Natural reset commands clear applied mods back to prompt.
  for (const word of ['normal', 'reset', 'off', 'default']) {
    type('low res'); key('Enter');
    expect(pc().dataset.resolution).toBe('low res');
    type(word);
    expect(pc().dataset.resolution).toBeUndefined();
    expect(pc().dataset.program).toBe('prompt');
  }
});

it('preserves all six legacy unlocks, seen and mute settings across the upgrade', async () => {
  const legacy = ['nerf bebop', 'door stuck', 'grimoire is awesome', 'book', 'gamer', 'yoshi'];
  localStorage.setItem(found, JSON.stringify(legacy));
  localStorage.setItem('grimoire.newsComputer.seen', '1');
  localStorage.setItem('grimoire.newsComputer.muted', '1');
  await open('', true);
  expect(status()).toContain('6/17');
  expect(document.querySelector('button[aria-label="layout.newsComputerUnmute"]')).toBeTruthy();
  type('cake');
  expect(status()).toContain('7/17');
  expect(JSON.parse(localStorage.getItem(found)!)).toEqual([...legacy, 'cake']);
  expect(localStorage.getItem('grimoire.newsComputer.seen')).toBe('1');
  expect(localStorage.getItem('grimoire.newsComputer.muted')).toBe('1');
});

it('lets real commands leave the conversation while subjects and questions belong to the spirit', async () => {
  await open('seance', true);
  key('Enter');
  advance(3000);
  expect(phase()).toBe('listening');
  for (const [subject, reply] of [['where', 'under the keys'], ['book', 'turn the page.'], ['bebop', 'duck.']]) {
    type(subject);
    advance(1400);
    expect(status()).toContain(reply);
    advance(1700);
    expect(phase()).toBe('listening');
  }
  for (const question of ['blackout?', 'something strange']) {
    type(question);
    advance(600);
    expect(phase()).toBe('verdict');
    advance(1600);
    expect(phase()).toBe('listening');
  }
  type('goodbye');
  advance(550);
  expect(status()).toContain('wait.');
  advance(1250);
  expect(pc().dataset.program).toBe('prompt');
  expect(JSON.parse(localStorage.getItem(found)!)).toEqual(['seance']);
  for (const [command, program] of [['blackout', 'blackout'], ['log', 'log'], ['clear', 'prompt'], ['kelvin', 'hero']]) {
    type('seance');
    type(command, false);
    expect(phase()).toBe('listening');
    key('Enter');
    expect(pc().dataset.program).toBe(program);
    if (command === 'blackout') key('Enter');
    advance(3500);
    expect(pc().dataset.program).toBe(program);
  }
});

it('draws the prompt on an empty input but leaves blank answer rows clear', async () => {
  await open('', true);
  const mark = () => pc().querySelector('.preview-loader__type > div:first-child > svg path')?.getAttribute('d');
  expect(mark()).toBeTruthy();
  type('frog');
  key('Enter');
  expect(mark()).toBe('');
  expect(status()).not.toContain('>');
  advance(10);
  expect(phase()).toBe('perch');
  expect(mark()).toBe('');
  key('Backspace');
  expect(mark()).toBeTruthy();
});

it('lets the spirit answer, cancels the lone key, and recognizes hero gestures', async () => {
  await open('seance');
  click('mat');
  advance(2400);
  expect(status()).toContain('hello again.');
  type('goodbye');
  advance(3000);
  type('b', false);
  advance(4000);
  expect(status()).toContain('> b ');
  type('ebop');
  click('mat');
  advance(2780);
  expect(phase()).toBe('trapped');
  click('glass');
  expect(phase()).toBe('skid');
  type('dynamo'); click('fan');
  advance(2150);
  expect(phase()).toBe('still');
  advance(1800);
  expect(status()).toContain('sorry.');
  type('paradox');
  expect(status()).toContain('Paradox');
  expect(pc().querySelector('.preview-loader__face')).toBeTruthy();
  expect(JSON.parse(localStorage.getItem(found)!)).not.toContain('rewind');
  click('glass');
  expect(phase()).toBe('reverse');
  advance(3200);
  expect(status()).toContain('again?');
  click('glass');
  expect(phase()).toBe('forward');
});

it.each([false, true])('plays the three rounds and optional phantom (included = %s)', async (ghost) => {
  await open('numbers', true);
  for (let n = 3; n <= 5; n++) {
    let answer = '';
    advance(900);
    for (let i = 0; i < n; i++) {
      answer += status().match(/listen\. ([qpzm]) /)![1];
      advance(580);
    }
    if (n === 5) {
      expect(status()).not.toContain('>');
      advance(550);
      expect(status()).toContain("that wasn't me.");
      advance(1600);
    }
    expect(phase()).toBe('repeat');
    expect(localStorage.getItem(found)).toBeNull();
    type(answer + (ghost && n === 5 ? 'h' : ''), false);
    if (n !== 5) advance(900);
  }
  advance(1300);
  expect(status()).toContain(ghost ? 'hello.' : 'message for you duck.');
  expect(localStorage.getItem(found)).toBe('["numbers"]');
  expect(Boolean(pc().querySelector('.loader-toy__duck'))).toBe(!ghost);
});

it('separates two identical transmissions on the CRT and their physical cap', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(1339 / 2 ** 32);
  await open('shortwave');
  const lit = () => pc().querySelectorAll('.preview-loader__keys > i[style*="brightness"]');
  advance(880);
  expect(status()).toContain('listen. m 1/3');
  advance(580);
  expect(status()).toContain('listen. z 2/3');
  const z = lit()[0];
  expect(z).toBeTruthy();
  advance(419);
  expect(lit()[0]).toBe(z);
  advance(51);
  expect(lit()).toHaveLength(0);
  expect(status()).toContain('listen. 2/3');
  advance(109);
  expect(status()).not.toContain('listen. z');
  advance(1);
  expect(status()).toContain('listen. z 3/3');
  expect(lit()[0]).toBe(z);
});

it.each([false, true])('waits for the last transmission, then runs the finale without input (phantom = %s)', async (ghost) => {
  vi.spyOn(Math, 'random').mockReturnValue(1339 / 2 ** 32);
  localStorage.setItem(found, JSON.stringify(TOY_FINDS.filter((id) => id !== 'numbers')));
  await open('numbers', true);
  for (const round of [3, 4, 5]) {
    advance(880 + round * 580 + (round === 5 ? 2070 : 0));
    expect(phase()).toBe('repeat');
    type(stationPattern(1339).slice(0, round) + (round === 5 && ghost ? 'h' : ''), false);
    if (round < 5) advance(900);
  }
  if (!ghost) advance(1250);
  advance(2500);
  expect(phase()).toBe(ghost ? 'hello' : 'duck');
  advance(200);
  expect(phase()).toBe('shutdown');
  advance(4700);
  expect(status()).toContain('found you too.');
  advance(1150);
  expect(localStorage.getItem(completed)).toBe(String(TOY_FINDS.length));
  expect(pc().querySelector('.loader-toy__tally[data-complete]')).toBeTruthy();
  type('help');
  expect(status()).toContain('all 17! try a hero');
});

it.each(['cake', 'esoc'])('runs the finale again for a 15-find save after finding %s last', async (last) => {
  localStorage.setItem(found, JSON.stringify(TOY_FINDS.slice(0, 15)));
  localStorage.setItem(completed, '15');
  await open();
  type(last === 'cake' ? 'esoc' : 'cake');
  advance(3000);
  expect(status()).toContain('16/17');
  type(last);
  click('glass');
  expect(status()).toContain('17/17');
  advance(2700);
  expect(phase()).toBe('shutdown');
  advance(4700);
  expect(status()).toContain('found you too.');
  advance(1200);
  expect(localStorage.getItem(completed)).toBe('17');
  type('help');
  expect(status()).toContain('all 17! try a hero');
});

it('keeps completion armed across menus and a half-typed command, including a trip to the radio', async () => {
  localStorage.setItem(found, JSON.stringify(TOY_FINDS.filter((id) => id !== 'rewind')));
  await open('rewind');
  advance(4900);
  expect(phase()).toBe('again');
  click('radio'); click('tally'); advance(7000);
  expect(pc().dataset.program).toBe('log');
  type('boo', false); advance(7000);
  expect(status()).toContain('> boo ');
  type('k'); advance(2710);
  expect(phase()).toBe('shutdown');
  advance(4700);
  expect(status()).toContain('found you too.');
  advance(6500);
  expect(pc().dataset.program).toBe('prompt');
  expect(localStorage.getItem(completed)).toBe(String(TOY_FINDS.length));
});

it('plays completion even if the radio is the first thing touched after the last find', async () => {
  localStorage.setItem(found, JSON.stringify(TOY_FINDS.filter((id) => id !== 'book')));
  await open('book');
  click('radio');
  expect(status()).toContain('no news is good news.');
  advance(7500);
  expect(status()).toContain('found you too.');
});

it('plays the finale on return to an empty prompt and remembers its highest completed count', async () => {
  localStorage.setItem(found, JSON.stringify(TOY_FINDS.filter((id) => id !== 'rewind')));
  localStorage.setItem(completed, '6');
  await open('rewind', true);
  advance(4000);
  expect(localStorage.getItem(completed)).toBe('6');
  key('Backspace');
  advance(5100);
  expect(status()).toContain('found you too.');
  advance(1200);
  expect(localStorage.getItem(completed)).toBe(String(TOY_FINDS.length));
  click('radio');
  expect(status()).toContain('no news is good news.');
  key('Enter'); advance(1000);
  expect(pc().dataset.program).toBe('prompt');
});

it('requires four deliberate kicks at speed, even after the automatic boot and praise', async () => {
  await open();
  advance(1500);
  type('grimoire is awesome');
  advance(6100);
  expect(pc().dataset.program).toBe('book');
  for (let i = 0; i < 5; i++) click('fan');
  expect(pc().dataset.strain).toBe('4');
  expect(phase()).not.toBe('out');
  click('fan');
  expect(phase()).toBe('out');
  expect(pc().dataset.strain).toBeUndefined();
  expect(pc().querySelector('.loader-toy__standby')).toBeTruthy();
  click('candle'); click('radio');
  for (const cranks of [0, 1, 2]) {
    if (cranks) click('fan');
    expect(pc().querySelector('.loader-toy__crank svg + svg path')?.getAttribute('d')).toBe(glyphPath(cranks + '/3'));
  }
  expect(pc().dataset.cranks).toBe('2');
  click('fan');
  expect(phase()).toBe('restart');
});

it('flashes again for each knock and cranks the fan from cold to amber to red', async () => {
  await open('blackout');
  click('glass');
  const spark = pc().querySelector('.loader-toy__spark');
  expect(spark).toBeTruthy();
  click('glass');
  expect(pc().querySelector('.loader-toy__spark')).not.toBe(spark);
  click('glass'); advance(2500);
  for (let i = 0; i < 2; i++) click('fan');
  for (const n of [1, 2, 3, 4]) {
    click('fan');
    expect(pc().dataset.strain).toBe(String(n));
  }
  advance(3500);
  expect(pc().dataset.strain).toBeUndefined();
  expect(phase()).not.toBe('out');
});

it('rattles the brass latch without a discovery and lights only the pictured hero’s prop', async () => {
  await open('', true);
  click('latch');
  const seam = pc().querySelector('.loader-toy__seam');
  expect(seam).toBeTruthy();
  expect(pc().querySelector('.loader-toy__brass')).toBeTruthy();
  click('latch');
  expect(pc().querySelector('.loader-toy__seam')).not.toBe(seam);
  expect(localStorage.getItem(found)).toBeNull();
  expect(pc().querySelector('[data-key="q"] path')?.getAttribute('d')).toBe(glyphPath('q'));
  for (const hero of ['Bebop', 'Dynamo', 'Paradox', 'Kelvin', 'Doorman']) {
    type(hero);
    expect(pc().dataset.hero).toBe(hero);
    expect(Boolean(pc().querySelector('.loader-toy__pull'))).toBe(hero === 'Dynamo');
    expect(Boolean(pc().querySelector('.loader-toy__rime'))).toBe(hero === 'Kelvin');
  }
  type('door stuck');
  expect(pc().dataset.hero).toBeUndefined();
  expect(pc().querySelector('.loader-toy__jam')).toBeTruthy();
  expect(localStorage.getItem(found)).toBe('["door stuck"]');
});

it('unwinds the last book, cancels replay, and keeps a typed line intact', async () => {
  await open();
  for (const c of 'book') { type(c, false); advance(140); }
  key('Enter');
  advance(900);
  type('rewind');
  expect(document.querySelector('.preview-loader__book')).toBeTruthy();
  advance(510);
  expect(status()).toContain('book');
  type('new', false);
  advance(3500);
  expect(status()).toContain('> new ');
  expect(JSON.parse(localStorage.getItem(found)!)).toEqual(['book', 'rewind']);
});

it('freezes the cocoa, opens the hotel doors and loops the book without a discovery', async () => {
  await open('kelvin');
  click('mug');
  expect(pc().dataset.frozen).toBe('true');
  advance(2400);
  expect(pc().dataset.frozen).toBeUndefined();
  type('doorman');
  click('glass');
  expect(document.querySelectorAll('.loader-toy__door')).toHaveLength(2);
  advance(2500);
  expect(document.querySelector('.loader-toy__door')).toBeNull();
  type('noclip');
  expect(document.querySelector('.preview-loader__book')).toBeTruthy();
  click('knob4');
  click('candle');
  expect(localStorage.getItem(found)).toBeNull();
});

it('returns focus to the terminal when typing from a focused button without activating it', async () => {
  await open('', true);
  expect(pc().getAttribute('tabindex')).toBe('0');

  // Typing a multi-word command from the Close button moves focus to the terminal
  // so Space and Enter go to the CRT instead of closing the modal.
  const closeButton = document.querySelector<HTMLButtonElement>('button[aria-label="common.actions.close"]')!;
  const closeClick = vi.fn();
  closeButton.addEventListener('click', closeClick);
  closeButton.focus();
  expect(document.activeElement).toBe(closeButton);

  let spacePrevented = false;
  let enterPrevented = false;
  act(() => {
    for (const c of 'door stuck') {
      const code = c === ' ' ? 'Space' : 'Key' + c.toUpperCase();
      const event = send(code);
      if (code === 'Space') spacePrevented = event.defaultPrevented;
      send(code, 'keyup');
    }
    const enterEvent = send('Enter');
    enterPrevented = enterEvent.defaultPrevented;
    send('Enter', 'keyup');
  });

  expect(document.activeElement).toBe(pc());
  expect(spacePrevented).toBe(true);
  expect(enterPrevented).toBe(true);
  expect(closeClick).not.toHaveBeenCalled();
  expect(loaderToy.opened()).not.toBeNull();
  expect(pc().dataset.program).toBe('book');
  expect(pc().dataset.mood).toBe('stuck');

  // Same behavior when starting from a desk part button like the fan.
  const fanButton = part('fan');
  const fanClick = vi.fn();
  fanButton.addEventListener('click', fanClick);
  fanButton.focus();
  expect(document.activeElement).toBe(fanButton);

  type('nerf bebop');
  expect(document.activeElement).toBe(pc());
  expect(fanClick).not.toHaveBeenCalled();
  expect(pc().dataset.program).toBe('hero');
  expect(pc().dataset.hero).toBe('Bebop');
});

it('supports keyboard activation of the glass during midboss without whiffing at 0 ms', async () => {
  await open('midboss', true);
  const glassButton = part('glass');
  glassButton.focus();

  // First keyboard activation (click with detail === 0) starts charging and stays charging.
  click('glass');
  expect(phase()).toBe('charging');
  expect(status()).toContain('hold');

  // Advance into the release window, then activate glass a second time to land the punch.
  advance(PUNCH_START);
  expect(status()).toContain('now!');
  click('glass');
  expect(phase()).toBe('stolen');
  advance(560);
  expect(status()).toContain('yours!');
});

it('updates the aria-live region only on settled transitions and never spams typing or animation ticks', async () => {
  await open('', true);
  const liveNode = document.querySelector('[role=status][aria-live=polite]')!;
  const observer = new MutationObserver(() => {});
  observer.observe(liveNode, { childList: true, characterData: true, subtree: true });

  // Individual typing keystrokes do not update the live region.
  type('door stuck', false);
  expect(observer.takeRecords()).toHaveLength(0);

  // Submitting announces once with localized text, without raw internal tokens.
  key('Enter');
  expect(observer.takeRecords()).toHaveLength(1);
  expect(live()).toContain('layout.newsStatusFound:name=door stuck,count=1,total=17');
  expect(live()).not.toMatch(/\b(prompt|phrases|midboss|singularity)\b/);

  // Discovery badge expiry after 3 seconds does not re-announce.
  advance(3500);
  expect(observer.takeRecords()).toHaveLength(0);

  // Auto-demo phrases do not spam the live region.
  type('help');
  advance(15000);
  expect(observer.takeRecords()).toHaveLength(0);

  // Spirit 85 ms per-character typing ticks do not spam; only the finished answer announces once.
  type('seance');
  observer.takeRecords();
  type('will i win?');
  for (let i = 0; i < 8; i++) advance(85);
  expect(observer.takeRecords()).toHaveLength(0);
  advance(500);
  expect(observer.takeRecords()).toHaveLength(1);
  expect(live()).toBe('define win.');

  // Numbers station 580 ms / 110 ms note flashes and repeat keystrokes do not spam.
  type('numbers');
  expect(observer.takeRecords()).toHaveLength(1);
  expect(live()).toBe('layout.newsStatusStationListen');
  // Advance through all three note flashes and 110 ms blanks, stopping 1 ms before repeat.
  advance(880);
  const firstNote = status().match(/listen\. ([qpzm]) /)![1];
  advance(580);
  const secondNote = status().match(/listen\. ([qpzm]) /)![1];
  advance(580 + 470 + 109);
  expect(observer.takeRecords()).toHaveLength(0);
  advance(1);
  expect(observer.takeRecords()).toHaveLength(1);
  expect(live()).toBe('layout.newsStatusStationRepeat');
  type(firstNote + secondNote, false);
  expect(observer.takeRecords()).toHaveLength(0);

  // Finale 208 ms per-character typing ticks do not spam; only the completed message announces once.
  localStorage.setItem(found, JSON.stringify(TOY_FINDS.filter((id) => id !== 'cake')));
  act(() => { loaderToy.close(); });
  await open('', true);
  const finaleLive = document.querySelector('[role=status][aria-live=polite]')!;
  const finaleObserver = new MutationObserver(() => {});
  finaleObserver.observe(finaleLive, { childList: true, characterData: true, subtree: true });
  type('cake');
  finaleObserver.takeRecords();
  advance(2700);
  expect(phase()).toBe('shutdown');
  expect(finaleObserver.takeRecords()).toHaveLength(0);
  advance(1780 + 208 * 10);
  expect(finaleObserver.takeRecords()).toHaveLength(0);
  advance(208 * 5);
  expect(finaleObserver.takeRecords()).toHaveLength(1);
  expect(live()).toBe('found you too.');

  observer.disconnect();
  finaleObserver.disconnect();
});
