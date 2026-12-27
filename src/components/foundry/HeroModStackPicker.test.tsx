// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { skinSourcesFor } from '../../lib/heroModStack';
import { useAppStore } from '../../stores/appStore';
import type { Mod } from '../../types/mod';
import type { LockerViewerRequest } from '../../stores/lockerViewerStore';
import { HeroModStackPicker } from './HeroModStackPicker';
import MovementFxEditor from './MovementFxEditor';

vi.mock('react-i18next', () => ({ initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../locker/LockerViewerHost', () => ({
  SharedHeroViewer: ({ skinSources, fallbackSkinMetaKey, movementPreview }: LockerViewerRequest) =>
    <output data-fallback={fallbackSkinMetaKey} data-kind={movementPreview?.kind}>{JSON.stringify(skinSources)}</output>,
}));
vi.mock('./SoundBrowse', () => ({ SharedSoundSwaps: () => null }));

const available: Mod[] = ['Hat', 'Body', 'Gloves'].map((name, i) => ({
  id: name, name, metaKey: name, fileName: name, path: name, priority: i + 1,
  enabled: i < 2, bodyModelHeroes: ['Lash'], installedAt: '', size: 40,
}));
const equipped = skinSourcesFor(available.slice(0, 2));
const change = vi.fn();
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  useAppStore.setState({ mods: available });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
const trigger = () => host.querySelector<HTMLButtonElement>('button[aria-haspopup=dialog]')!;
const checks = () => [...document.querySelectorAll<HTMLInputElement>('[role=dialog] input[type=checkbox]')];
const click = async (element: HTMLElement | string) => {
  const button = typeof element === 'string'
    ? [...document.querySelectorAll<HTMLElement>('button')].find(b => b.textContent === element)! : element;
  await act(async () => { button.click(); });
};
const mount = (options = {}) => act(async () => {
  root.render(<HeroModStackPicker {...{ available, sources: equipped, change, equipped, ...options }} />);
});

describe('HeroModStackPicker', () => {
  it('stages multiple edits for one export and keeps winning layers on top', async () => {
    await mount();
    expect(trigger().textContent).toContain('foundry.stack.count');
    await click(trigger());
    expect(checks().map(input => input.checked)).toEqual([true, true, false]);
    expect(checks()[0].closest('label')?.textContent).toContain('Hat');
    await click(checks()[1]);
    await click(checks()[2]);
    expect(change).not.toHaveBeenCalled();
    await click('common.actions.apply');
    expect(change).toHaveBeenCalledExactlyOnceWith([{ metaKey: 'Gloves', priority: 3 }, { metaKey: 'Hat', priority: 1 }]);
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger());
  });

  it('discards pending changes on Escape, and distinguishes original from following equipped', async () => {
    await mount({ sources: equipped.slice(0, 1) });
    await click(trigger());
    await click(checks()[2]);
    await act(async () => { checks()[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(checks()).toHaveLength(0);
    expect(document.activeElement).toBe(trigger());
    expect(change).not.toHaveBeenCalled();
    await click(trigger());
    expect(checks().map(input => input.checked)).toEqual([false, true, false]);
    await click('common.actions.cancel');
    await click('foundry.stack.equipped');
    expect(change).toHaveBeenLastCalledWith(undefined);
    await click('foundry.stack.original');
    expect(change).toHaveBeenLastCalledWith([]);
  });

  it('shows a quiet empty state and respects the editor source limit without locking checked layers', async () => {
    await mount({ sources: [], available: [], equipped: [] });
    expect(host.textContent).toContain('foundry.stack.empty');
    expect(trigger()).toBeNull();
    await mount({ compact: true, limit: 2 });
    await click(trigger());
    expect(checks().map(i => i.disabled)).toEqual([false, false, true]);
    expect(document.querySelector('[role=status]')?.textContent).toContain('foundry.stack.limit');
    await click(checks()[0]);
    expect(checks()[2].disabled).toBe(false);
    await click('foundry.stack.original');
    expect(change).toHaveBeenCalledExactlyOnceWith([]);
  });

  it('opens Mechanics directly on the equipped stack and keeps a preview-only selection across all three effects', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillText: vi.fn() } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AA==');
    await act(async () => { root.render(<MovementFxEditor heroName="Lash" />); });
    const preview = () => host.querySelector('output[data-kind]')!;
    expect(preview().textContent).toBe(JSON.stringify(equipped));
    expect(preview().getAttribute('data-fallback')).toBe('Hat');
    expect(preview().getAttribute('data-kind')).toBe('dash');
    await click(trigger());
    await click(checks()[0]);
    await click('common.actions.apply');
    for (const kind of ['heavy-melee', 'parry', 'dash']) {
      await click('foundry.movement.' + kind);
      expect(preview().getAttribute('data-kind')).toBe(kind);
      expect(preview().textContent).toBe(JSON.stringify([{ metaKey: 'Body', priority: 2 }]));
      expect(preview().hasAttribute('data-fallback')).toBe(false);
    }
    expect(useAppStore.getState().mods.map(mod => mod.enabled)).toEqual([true, true, false]);
    await click(trigger());
    await click('foundry.stack.equipped');
    expect(preview().textContent).toBe(JSON.stringify(equipped));
  });
});
