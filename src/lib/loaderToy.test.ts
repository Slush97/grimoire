import { describe, expect, it } from 'vitest';
import { GLYPH_CELL, KEY_BOXES, PHRASES, glyphPath, wrapToScreen } from '../components/common/previewLoaderArt';
import {
  FROG_KEYS, FUSE, MODS, NOTES, PHANTOM, TOY_REGISTRY, channel, finaleDue, frogKey, logLines, modChoice,
  oracle, punch, recorder, repeatNote, restore, signalLabel, stationPattern, stepLogPage, tapePoint, tune,
} from './loaderToy';
import { CAP_CHARS, EGG, KNOCKS, TOY_BLANK, TOY_FINDS, TOY_ROWS, knockCounter, phraseListener, toyCap, toyChar, toyCommand, toyDemoLine, toyFind, toyFinds, toyLines, toyType, type ToyScreen } from './loaderToy';

const typed = (text: string, screen: ToyScreen = TOY_BLANK) => [...text].reduce((now, char) => toyType(now, { char }), screen);

describe('toyChar', () => {
  it('reads a key by its place on the keyboard, whatever the layout types there', () => {
    expect(toyChar('KeyQ')).toBe('q');
    expect(toyChar('KeyQ', true)).toBe('q');
    expect(toyChar('Digit7')).toBe('7');
    expect(toyChar('Numpad7')).toBe('7');
    expect(toyChar('Space')).toBe(' ');
    expect(toyChar('Digit1', true)).toBe('!');
    expect(toyChar('Slash')).toBe('/');
    expect(toyChar('Slash', true)).toBe('?');
  });

  it('types nothing for a key the screen has no mark for', () => {
    for (const code of ['ShiftLeft', 'Enter', 'Backspace', 'ArrowUp', 'Escape', 'F5', 'BracketLeft']) expect(toyChar(code)).toBeNull();
  });

  it('only types what the screen can draw', () => {
    const codes = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((letter) => `Key${letter}`).concat([...'0123456789'].map((digit) => `Digit${digit}`), ['Period', 'Comma', 'Minus', 'Quote', 'Slash']);
    for (const code of codes) for (const shift of [false, true]) expect(glyphPath(toyChar(code, shift)!).length).toBeGreaterThan(0);
  });
});

describe('toyCap', () => {
  it('finds a cap for every key that types, and for enter and backspace', () => {
    for (const code of ['KeyA', 'KeyP', 'Digit0', 'Period', 'Enter', 'Backspace', 'Space']) {
      expect(toyCap(code)).toBeGreaterThanOrEqual(0);
      expect(toyCap(code)).toBeLessThan(KEY_BOXES.length);
    }
    expect(toyCap('Space')).toBe(KEY_BOXES.length - 1);
    expect(toyCap('Enter')).toBe(KEY_BOXES.length - 1);
  });

  it('leaves the keys the computer does not have', () => {
    for (const code of ['Escape', 'Tab', 'ShiftLeft', 'ArrowLeft', 'F1']) expect(toyCap(code)).toBeNull();
  });

  it('gives every cap a character that presses that same cap', () => {
    expect(CAP_CHARS).toHaveLength(KEY_BOXES.length);
    expect(CAP_CHARS[KEY_BOXES.length - 1]).toBe(' ');
    CAP_CHARS.slice(0, -1).forEach((char, cap) => {
      expect(char).toMatch(/^[a-z0-9]$/);
      expect(toyCap(/\d/.test(char) ? `Digit${char}` : `Key${char.toUpperCase()}`)).toBe(cap);
    });
  });
});

describe('wrapToScreen', () => {
  it('breaks at spaces, and inside a word only when the word is longer than a line', () => {
    expect(wrapToScreen('door stuck')).toEqual(['door', 'stuck']);
    expect(wrapToScreen('a b c')).toEqual(['a b c']);
    expect(wrapToScreen('abcdefghijk')).toEqual(['abcdefgh', 'ijk']);
    expect(wrapToScreen('')).toEqual(['']);
  });

  it('keeps a space typed at the end, so the cursor moves with it', () => {
    expect(wrapToScreen('nerf ')).toEqual(['nerf ']);
    expect(wrapToScreen('grimoire ')).toEqual(['grimoire', '']);
  });

  it('never makes a line longer than the screen', () => {
    for (const text of ['grimoire is awesome', 'aaaaaaaaaaaaaaaaaaaa bb', '  a   b  ']) for (const line of wrapToScreen(text)) expect(line.length * GLYPH_CELL).toBeLessThanOrEqual(8 * GLYPH_CELL);
  });
});

describe('toyCommand', () => {
  it('knows the phrases the computer types', () => {
    expect(toyCommand('nerf bebop')).toEqual({ kind: 'hero', hero: 'Bebop', storm: true });
    expect(toyCommand('door stuck')).toEqual({ kind: 'book', mood: 'stuck' });
    expect(toyCommand('grimoire is awesome')).toEqual({ kind: 'book', mood: 'awesome' });
    for (const phrase of PHRASES) expect(toyCommand(phrase)).not.toBeNull();
  });

  it('reads a line loosely: its case, its marks and its extra spaces do not matter', () => {
    expect(toyCommand('  Door   stuck! ')).toEqual({ kind: 'book', mood: 'stuck' });
  });

  it('shows a hero by name, by the name run together, or by one word of it', () => {
    expect(toyCommand('abrams')).toEqual({ kind: 'hero', hero: 'Abrams', storm: false });
    expect(toyCommand('lady geist')).toEqual({ kind: 'hero', hero: 'Lady Geist', storm: false });
    expect(toyCommand('ladygeist')).toEqual({ kind: 'hero', hero: 'Lady Geist', storm: false });
    expect(toyCommand('geist')).toEqual({ kind: 'hero', hero: 'Lady Geist', storm: false });
  });

  it('does not know the rest', () => {
    expect(toyCommand('sudo')).toBeNull();
    expect(toyCommand('')).toBeNull();
    expect(toyCommand('...')).toBeNull();
  });
});

describe('toyType', () => {
  it('types a line, takes back its last character, and stops at the screen\'s end', () => {
    expect(typed('lash').text).toBe('lash');
    expect(toyType(typed('lash'), 'backspace').text).toBe('las');
    const full = typed('abcdefgh'.repeat(TOY_ROWS + 1));
    expect(full.text).toHaveLength(8 * TOY_ROWS);
    expect(toyLines(full.text)).toHaveLength(TOY_ROWS);
  });

  it('answers a line it knows, and the next key clears the answer and starts a new line', () => {
    const answered = toyType(typed('door stuck'), 'enter');
    expect(answered).toMatchObject({ text: '', answer: { kind: 'book', mood: 'stuck' }, answers: 1 });
    expect(toyType(answered, { char: 'x' })).toMatchObject({ text: 'x', answer: null });
    expect(toyType(answered, 'enter')).toMatchObject({ text: '', answer: null, answers: 1, jolts: 0 });
  });

  it('jolts at a line it does not know and says so, and does nothing at an empty one', () => {
    const unknown = toyType(typed('sudo'), 'enter');
    expect(unknown).toMatchObject({ text: '', answer: { kind: 'unknown' }, jolts: 1 });
    // The next key clears what it said, as it does any answer.
    expect(toyType(unknown, { char: 'h' })).toMatchObject({ text: 'h', answer: null });
    expect(toyType(typed('  '), 'enter')).toMatchObject({ text: '', answer: null, jolts: 0 });
  });

  it('clears, and leaves', () => {
    expect(toyType(typed('clear'), 'enter')).toMatchObject({ text: '', answer: null, left: false });
    expect(toyType(typed('exit'), 'enter').left).toBe(true);
  });

  it('turns its rainbow lights on at "gamer", and off at the next', () => {
    const lit = toyType(typed('gamer'), 'enter');
    expect(lit).toMatchObject({ text: '', answer: null, rgb: true, jolts: 0 });
    expect(toyType(typed('rgb', lit), 'enter').rgb).toBe(false);
    // An answer on the screen does not put them out.
    expect(toyType(typed('lash', lit), 'enter')).toMatchObject({ rgb: true, answer: { kind: 'hero', hero: 'Lash' } });
  });

  it('puts up an answer nobody asked for', () => {
    expect(toyType(typed('half a li'), { show: { kind: 'phrases', asked: false } })).toMatchObject({ text: '', answer: { kind: 'phrases', asked: false }, answers: 1 });
  });
});

describe('the egg', () => {
  it('comes up at its line', () => {
    expect(toyCommand('yoshi')).toEqual({ kind: 'egg' });
    expect(toyType(typed('yoshi'), 'enter')).toMatchObject({ answer: { kind: 'egg' }, jolts: 0 });
  });

  it('is drawn in two halves with a crack between them, all inside its grid', () => {
    const cells = (path: string) => [...path.matchAll(/M([\d.-]+) ([\d.-]+)/g)].map((match) => [Math.floor(Number(match[1])), Math.floor(Number(match[2]))]);
    for (const part of [EGG.top, EGG.bottom, EGG.crack]) {
      expect(cells(part).length).toBeGreaterThan(5);
      for (const [x, y] of cells(part)) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThan(EGG.columns);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThan(EGG.rows);
      }
    }
    // No dot is drawn twice, and the top half is all above the bottom one in each column.
    const all = [...cells(EGG.top), ...cells(EGG.bottom), ...cells(EGG.crack)].map(([x, y]) => `${x},${y}`);
    expect(new Set(all).size).toBe(all.length);
    for (const [x, y] of cells(EGG.top)) for (const [otherX, otherY] of cells(EGG.bottom)) if (x === otherX) expect(y).toBeLessThan(otherY);
    // The sparks fly out to its sides.
    expect(cells(EGG.sparks).every(([x]) => x < 0 || x >= EGG.columns)).toBe(true);
  });
});

describe('phraseListener', () => {
  const hear = (keys: (string | null)[]) => {
    const listen = phraseListener();
    return keys.map(listen).filter(Boolean);
  };

  it('hears a phrase at its last character, after anything else', () => {
    expect(hear([...'xx nerf bebop'])).toEqual(['nerf bebop']);
    expect(hear([...'door stuckdoor stuck'])).toEqual(['door stuck', 'door stuck']);
  });

  it('loses the phrase at a key that types nothing', () => {
    expect(hear([...'nerf ', null, ...'bebop'])).toEqual([]);
  });
});

describe('knockCounter', () => {
  it('counts the knocks in a row up to the one that opens, and starts over after it', () => {
    const knock = knockCounter();
    expect([0, 300, 600, 900, 1200, 1500].map(knock)).toEqual([1, 2, 3, 4, KNOCKS, 1]);
  });

  it('forgets knocks that came too long ago', () => {
    const knock = knockCounter();
    expect([0, 300, 600, 900, 5000, 5300].map(knock)).toEqual([1, 2, 3, 4, 1, 2]);
  });
});

describe('what the computer types by itself', () => {
  it('goes through its phrases, a hero and its book, every line one it knows', () => {
    const lines = Array.from({ length: 10 }, (_, turn) => toyDemoLine(turn));
    for (const phrase of PHRASES) expect(lines).toContain(phrase);
    expect(lines).toContain('book');
    for (const line of lines) expect(toyCommand(line)).not.toBeNull();
    // Never the same line twice running.
    lines.slice(1).forEach((line, index) => expect(line).not.toBe(lines[index]));
    // The hero changes from one round to the next.
    expect(toyDemoLine(1)).not.toBe(toyDemoLine(6));
    expect(toyCommand(toyDemoLine(1))).toMatchObject({ kind: 'hero' });
  });

  it('keeps its secrets to itself', () => {
    const lines = new Set(Array.from({ length: 60 }, (_, turn) => toyDemoLine(turn)));
    for (const secret of ['yoshi', 'gamer', 'rgb', 'help']) expect(lines.has(secret)).toBe(false);
  });

  it('is asked for with help, and that is not the same as being left alone', () => {
    expect(toyCommand('help')).toEqual({ kind: 'phrases', asked: true });
  });

  it('starts help at the right lesson for this save and leaves idle typing alone', () => {
    const first = (count: number) => Array.from({ length: 3 }, (_, i) => toyDemoLine(i, true, count));
    expect(first(0)).toEqual(['nerf bebop', 'log', 'hint']);
    for (const n of [1, 7, 15, 16]) expect(first(n)).toEqual(['log', 'hint', 'nerf bebop']);
    const [message, hero, log] = first(TOY_FINDS.length);
    expect(wrapToScreen(message)).toEqual(['all 17!', 'try a', 'hero']);
    expect(toyCommand(hero)?.kind).toBe('hero');
    expect(log).toBe('log');
    expect(toyDemoLine(0, false, TOY_FINDS.length)).toBe('nerf bebop');
  });
});

describe('finds', () => {
  const answerTo = (line: string) => toyType(typed(line), 'enter').answer;

  it('counts each secret line, once it has answered', () => {
    expect(toyFind(answerTo('nerf bebop'))).toBe('nerf bebop');
    expect(toyFind(answerTo('door stuck'))).toBe('door stuck');
    expect(toyFind(answerTo('grimoire is awesome'))).toBe('grimoire is awesome');
    expect(toyFind(answerTo('book'))).toBe('book');
    expect(toyFind(answerTo('yoshi'))).toBe('yoshi');
    // Every secret is a line the computer knows, and gamer is one of them (it lights up, with no answer).
    for (const find of TOY_FINDS) expect(toyCommand(find)).not.toBeNull();
    expect(TOY_FINDS).toContain('gamer');
  });

  it('counts nothing for a hero, for help, for a line it does not know or for an empty screen', () => {
    expect(toyFind(answerTo('lash'))).toBeNull();
    expect(toyFind(answerTo('help'))).toBeNull();
    expect(toyFind(answerTo('sudo'))).toBeNull();
    expect(toyFind(null)).toBeNull();
    expect(toyFind({ kind: 'phrases', asked: false })).toBeNull();
  });

  it('reads back only finds there are, each once, whatever was kept', () => {
    // What an earlier build counted (a hero, help, clicks) is dropped.
    expect(toyFinds(JSON.stringify(['yoshi', 'book', 'yoshi', 'fan', 'hero', 'help', 'nonsense', 3]))).toEqual(['book', 'yoshi']);
    for (const kept of [null, '', 'not json', '{"a":1}', '7']) expect(toyFinds(kept)).toEqual([]);
    expect(toyFinds(JSON.stringify(TOY_FINDS))).toEqual([...TOY_FINDS]);
    expect(new Set(TOY_FINDS).size).toBe(TOY_FINDS.length);
  });
});

describe('the station dial', () => {
  function fits(rows: readonly string[]) {
    expect(rows.length).toBeLessThanOrEqual(4);
    for (const row of rows) {
      expect(row.length, row).toBeLessThanOrEqual(8);
      for (const mark of row) if (mark !== ' ') expect(glyphPath(mark), row).not.toBe('');
    }
  }
  it('appends the cake and pike after the previous fifteen slots, including saves in discovery order', () => {
    const legacy = ['nerf bebop', 'door stuck', 'grimoire is awesome', 'book', 'gamer', 'yoshi'];
    const old = [...legacy, 'frog', 'midboss', 'seance', 'blackout', 'numbers', 'mods', 'hook', 'singularity', 'rewind'];
    expect(TOY_FINDS.slice(0, 6)).toEqual(legacy);
    expect(TOY_FINDS).toEqual([...old, 'cake', 'esoc']);
    expect(toyFinds(JSON.stringify([...legacy].reverse()))).toEqual(legacy);
    expect(toyFinds(JSON.stringify([...old].reverse()))).toEqual(old);
  });
  it('routes mod shortcuts directly to their slots and accepts plain reset words', () => {
    expect(toyCommand('low res')).toEqual({ kind: 'mods', slot: 6 });
    expect(toyCommand('missing')).toEqual({ kind: 'mods', slot: 7 });
    expect(toyCommand('error')).toEqual({ kind: 'mods', slot: 7 });
    for (const word of ['clear', 'cls', 'reset', 'normal', 'vanilla', 'stock', 'default', 'off', 'fix', 'undo']) {
      expect(toyCommand(word)).toEqual({ kind: 'clear' });
    }
  });
  it('draws every name, alias, masked channel, detail and all 51 signals on the real CRT', () => {
    const keys = new Set<string>();
    TOY_REGISTRY.forEach(({ id, aliases, clues, title }, i) => {
      expect(title.length).toBeLessThanOrEqual(7);
      fits(['>' + title]);
      for (const name of [id, ...aliases]) {
        fits(wrapToScreen(name));
        const key = name.replace(/\W/g, '');
        expect(keys.has(key)).toBe(false);
        keys.add(key);
        expect(toyFind(toyCommand(name), 'input', true)).toBe(id);
        expect(toyFind(toyCommand(key), 'input', true)).toBe(id);
      }
      expect(clues).toHaveLength(3);
      for (const clue of clues) {
        expect(clue.length, id).toBeLessThanOrEqual(3); // Leave row four to the signal strength.
        expect(clue.join(' '), id).not.toContain('--');
        fits(clue);
      }
      for (const found of [[], TOY_FINDS]) for (const detail of [false, true]) fits(logLines(i, detail, found));
      expect(logLines(i, false, [])[0]).toBe(`log p${Math.floor(i / 3) + 1}/6`);
      for (const tier of [1, 2, 3]) {
        const label = signalLabel({ index: i, tier, lines: clues[tier - 1] });
        expect(label.length).toBeLessThanOrEqual(7);
        fits([label]);
      }
      expect(logLines(i, false, [])[i % 3 + 1]).toBe(`${i + 1}. ???`);
      expect(logLines(i, true, TOY_FINDS).slice(0, 3).join(' ').trim()).toBe(wrapToScreen(id).join(' '));
    });
  });
  it('leaves a separate dot for every missing letter of a playable command', () => {
    for (const { id, clues } of TOY_REGISTRY) {
      const mask = clues[2];
      if (id === 'seance') expect(mask).toEqual(['end with', 'a ?']);
      else if (id === 'gamer') expect(mask).toEqual(['r..', 'or', 'g....']);
      else if (id === 'esoc') expect(mask).toEqual(['e...', 'or', 's....']);
      else if (id === 'grimoire is awesome') expect(mask).toEqual(['grimoire', 'is', 'a......']);
      else {
        const words = (id === 'singularity' ? 'black hole' : id).split(' ');
        expect(mask).toEqual(words.map((word) => word[0] + '.'.repeat(word.length - 1)));
      }
    }
    expect(TOY_REGISTRY[5].clues[1]).toEqual(['deadlock', 'lead dev']);
    expect(TOY_REGISTRY[13].clues[1]).toEqual(['dynamo.', 'tap the', 'fan.']);
    expect(TOY_REGISTRY[10].clues[1]).toEqual(['station', '06. copy', 'its keys']);
    for (const line of ['station 06', 'shortwave', 'station', '0451', 'ritual']) {
      expect(toyCommand(line)).toEqual({ kind: 'numbers' });
      expect(toyFind(toyCommand(line))).toBeNull();
    }
  });
  it('skips solved channels and stays on the same clue at full gain', () => {
    let signal = tune([], undefined, 14);
    for (const tier of [2, 3, 3, 3]) {
      signal = tune([], signal);
      expect(signal).toMatchObject({ index: 14, tier });
    }
    expect(tune(['rewind'], signal)).toMatchObject({ index: 15, tier: 1 });
    expect(tune(['rewind', 'cake', 'esoc', 'nerf bebop'], signal)).toMatchObject({ index: 1, tier: 1 });
    expect(tune([], signal, 6)).toMatchObject({ index: 6, tier: 1 });
    expect(tune(TOY_FINDS).lines).toEqual(['no news', 'is good', 'news.']);
    expect(channel(-1)).toBe(16);
    expect(channel(17)).toBe(0);
  });
  it('pads the last log page and clamps only the missing third row when paging either way', () => {
    expect(logLines(15, false, [])).toEqual(['log p6/6', '16. ???', '17. ???', '']);
    expect(logLines(16, false, TOY_FINDS)).toEqual(['log p6/6', 'cake', 'esoc', '']);
    for (const [index, left, right] of [[0, 15, 3], [1, 16, 4], [2, 16, 5], [14, 11, 16], [15, 12, 0], [16, 13, 1]]) {
      expect(stepLogPage(index, -1)).toBe(left);
      expect(stepLogPage(index, 1)).toBe(right);
    }
  });
  it('awards only intentional invocations, with a win required for the numbers station', () => {
    for (const id of TOY_FINDS) for (const origin of ['boot', 'demo', 'replay'] as const)
      expect(toyFind(toyCommand(id), origin, true)).toBeNull();
    expect(toyFind(toyCommand('numbers'))).toBeNull();
    expect(finaleDue(15, 6)).toBe(false);
    expect(finaleDue(16, 15)).toBe(false);
    expect(finaleDue(17, 15)).toBe(true);
    expect(finaleDue(17, 17)).toBe(false);
    expect(finaleDue(17, 18)).toBe(false);
  });
  it('keeps station controls out of idle lines and secrets out of both programs', () => {
    for (const asked of [false, true]) {
      const lines = Array.from({ length: 350 }, (_, i) => toyDemoLine(i, asked));
      expect(lines.includes('log')).toBe(asked);
      expect(lines.includes('hint')).toBe(asked);
      for (const name of TOY_FINDS.slice(4)) expect(lines).not.toContain(name);
    }
    for (const line of ['nerfbebop', 'door-stuck', ...TOY_FINDS.slice(3)]) expect([...line].map(phraseListener()).filter(Boolean)).toEqual([]);
  });
  it('resolves names, commands and questions in that order of specificity', () => {
    for (const line of ['door-stuck', 'doorstuck']) expect(toyCommand(line)).toEqual(toyCommand('door stuck'));
    expect(toyCommand('sv-cheats-1')).toEqual({ kind: 'frog' });
    expect(toyCommand('mid-boss')).toEqual({ kind: 'midboss' });
    expect(toyCommand('mo and krill')).toMatchObject({ hero: 'Mo & Krill' });
    expect(toyCommand('paradox')).toEqual({ kind: 'hero', hero: 'Paradox', storm: false });
    expect(toyCommand('swap')).toEqual({ kind: 'rewind' });
    expect(tune([], { index: 14, tier: 1, lines: [] }).lines).toEqual(['paradox.', 'tap the', 'glass.']);
    expect(toyCommand(' ? ')).toEqual({ kind: 'hint' });
    expect(toyCommand('book?')).toMatchObject({ kind: 'book' });
    expect(toyCommand('bebop?')).toMatchObject({ kind: 'hero' });
    for (const line of ['ask bebop?', 'nerf bebop?', 'really?']) expect(toyCommand(line)).toEqual({ kind: 'seance', question: line });
    for (const line of ['notes', 'finds', 'list']) expect(toyCommand(line)).toEqual({ kind: 'log' });
  });
});

describe('the desk games', () => {
  it('hexes mistakes and accepts the matching caps or Enter', () => {
    let hex = '';
    for (let i = 0; i < 6; i++) hex = frogKey(-1, 's', hex).hex;
    expect(hex).toBe('ribbit');
    FROG_KEYS.forEach((char, i) => {
      expect(CAP_CHARS[toyCap('Key' + char.toUpperCase())!]).toBe(char);
      expect(frogKey(i, 'x', '')).toEqual({ caught: i, hex: 'r' });
      expect(frogKey(i, char, '').caught).toBe(i + 1);
      expect(frogKey(i, 'enter', '').caught).toBe(i + 1);
    });
  });
  it('scores both edges of the sweet spot and gives the fourth punch away', () => {
    expect([739, 740, 1270, 1271].map((ms) => punch(ms, 2))).toEqual(['whiff', 'stolen', 'stolen', 'late']);
    expect([0, 2300].map((ms) => punch(ms, 3))).toEqual(['stolen', 'stolen']);
  });
  it('takes the fuse steps in order or three knocks, never modifying the next fuse', () => {
    expect(restore(FUSE, 'fan').power).toEqual(FUSE);
    expect(restore(FUSE, 'radio').power).toEqual(FUSE);
    for (const route of [['candle', 'radio', 'fan', 'fan', 'fan'], ['glass', 'glass', 'glass'], ['enter']] as const) {
      let power = FUSE;
      route.forEach((part, index) => {
        const next = restore(power, part);
        expect(next.on).toBe(index === route.length - 1);
        power = next.power;
      });
    }
    expect(FUSE.cranks).toBe(0);
  });
  it('uses five distinct visible caps, allows retry and both endings', () => {
    for (const c of NOTES + PHANTOM) expect(CAP_CHARS[toyCap('Key' + c.toUpperCase())!]).toBe(c);
    const pattern = stationPattern(495);
    expect(pattern).toMatch(/^[qpzm]{5}$/);
    expect(repeatNote(pattern, '', 'a')).toBe('retry');
    expect(repeatNote(pattern, '', pattern[0])).toBe('more');
    for (const round of [3, 4, 5]) expect(repeatNote(pattern.slice(0, round), pattern.slice(0, round - 1), pattern[round - 1])).toBe(round === 5 ? 'duck' : 'next');
    expect(repeatNote(pattern, pattern, PHANTOM)).toBe('hello');
  });
  it('has an answer for each subject and remembers a stranger within a session', () => {
    for (const name of ['hello', 'who', 'where', 'proof', 'coffee', 'mug', 'book', 'fan', 'radio', 'door', 'bebop', 'goodbye']) {
      expect(['yes.', 'no.']).not.toContain(oracle(name, 1).lines[0]);
    }
    expect(oracle('ask nerf bebop?', 22).yes).toBe(true);
    expect(oracle('what now?', 123)).toEqual(oracle('Ask what now?', 123));
    expect(oracle('where are you?', 123).lines).toEqual(['under', 'the keys']);
  });
  it('previews both sides of each conflict and wraps', () => {
    expect(modChoice(0, -1).name).toBe('missing');
    expect(modChoice(7, 1).name).toBe('quiet pc');
    expect(MODS.flat().map((_, i) => modChoice(i, 0).name)).toEqual(MODS.flat());
  });
  it('rolls over at five seconds and interpolates between exact samples in both directions', () => {
    const tape = recorder();
    for (let t = 0; t <= 8000; t += 50) tape.sample(t, [t, -t]);
    tape.record(2000, { kind: 'fan' });
    tape.record(5000, { kind: 'glass' });
    const { points, events } = tape.read(8000);
    expect(points).toHaveLength(101);
    expect(events).toEqual([{ at: 2000, action: { kind: 'glass' } }]);
    for (const t of [5000, 25, 0, 90]) expect(tapePoint(points, t)).toEqual([3000 + t, -3000 - t]);
  });
});
