// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OverlapCard, { type OverlapMod } from './OverlapCard';
import type { ModConflict } from '../../lib/api';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mod = (id: string, global = false): OverlapMod => ({
  id,
  name: `Mod ${id}`,
  fileName: `${id}.vpk`,
  identity: id,
  variant: null,
  global,
});

const conflict: ModConflict = {
  modA: 'a',
  modAName: 'Mod a',
  modB: 'b',
  modBName: 'Mod b',
  modAIdentity: 'a',
  modBIdentity: 'b',
  ignoreKey: 'a::b',
  conflictType: 'file',
  details: '1 shared file',
  files: ['materials/skin.vtex_c'],
};

describe('OverlapCard Global precedence lock', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it('locks swapping when a Global mod beats a normal mod', async () => {
    const onSetWinner = vi.fn(async () => {});
    const a = mod('a', true);
    const b = mod('b', false);
    await act(async () => root.render(
      <OverlapCard
        conflict={conflict}
        a={a}
        b={b}
        winnerId={a.id}
        files={conflict.files!}
        autoOpen={false}
        busy={false}
        onSetWinner={onSetWinner}
        onIgnore={vi.fn()}
        onIgnoreMod={vi.fn()}
        onDisable={vi.fn()}
        onIgnoreFile={vi.fn()}
        onIgnoreFileEverywhere={vi.fn()}
      />
    ));
    const loserButton = host.querySelector<HTMLButtonElement>('button[title="overlap.actions.swapLocked"]');
    expect(loserButton).not.toBeNull();
    expect(loserButton!.disabled).toBe(true);
    await act(async () => loserButton!.click());
    expect(onSetWinner).not.toHaveBeenCalled();
  });

  it('allows swapping when both conflicting mods are Global', async () => {
    const onSetWinner = vi.fn(async () => {});
    const a = mod('a', true);
    const b = mod('b', true);
    await act(async () => root.render(
      <OverlapCard
        conflict={conflict}
        a={a}
        b={b}
        winnerId={a.id}
        files={conflict.files!}
        autoOpen={false}
        busy={false}
        onSetWinner={onSetWinner}
        onIgnore={vi.fn()}
        onIgnoreMod={vi.fn()}
        onDisable={vi.fn()}
        onIgnoreFile={vi.fn()}
        onIgnoreFileEverywhere={vi.fn()}
      />
    ));
    const loserButton = host.querySelector<HTMLButtonElement>('button[aria-label="overlap.stack.pick"]');
    expect(loserButton).not.toBeNull();
    expect(loserButton!.disabled).toBe(false);
    await act(async () => loserButton!.click());
    expect(onSetWinner).toHaveBeenCalledExactlyOnceWith(b, a);
  });
});
