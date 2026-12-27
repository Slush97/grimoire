// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AnimationClip, Group, QuaternionKeyframeTrack, Scene, Skeleton, SkinnedMesh } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTINS, DANCES } from '../../lib/studio/builtinCatalog';
import { createDance } from '../../lib/studio/dances';
import { MAX_MOTION_BYTES } from '../../lib/studio/files';
import { makeRig } from '../../lib/studio/testRig';
import type { Mod } from '../../types/mod';
import type { HideoutSceneInfo } from '../../types/skinEditor';
import type { StudioViewportProps } from './StudioViewport';
import AnimationStudio from './AnimationStudio';
import { renderStudio } from './stageRuntime';

const state = vi.hoisted(() => ({
  mods: [] as Mod[],
  pose: vi.fn(), exportPose: vi.fn(), preview: vi.fn(),
  view: null as StudioViewportProps | null, load: vi.fn(), pick: vi.fn(), parse: vi.fn(), release: vi.fn(),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key.replace('foundry.studio.', '') }) }));
vi.mock('../../stores/appStore', () => ({
  useAppStore: (select: (s: { mods: Mod[] }) => unknown) => select({ mods: state.mods }),
}));
vi.mock('../../lib/api', () => ({
  pickStudioMotion: state.pick, saveStudioCapture: vi.fn(), getRiggedHeroPose: state.pose,
  exportRiggedHeroPose: state.exportPose, studioAttachments: async () => [],
}));
vi.mock('../../lib/loadRiggedHeroPreview', () => ({ loadRiggedHeroPreview: state.preview }));
vi.mock('../../lib/studio/importSession', () => ({ importMotions: state.parse }));
vi.mock('../common/PreviewLoader', () => ({ PreviewLoader: () => null, FanSpinner: () => null }));
vi.mock('./studioModel', () => ({ loadStudioModel: state.load }));
// Only the WebGL boundary is replaced here. The inspector, playback clock,
// actual retargeted takes, pose tools and actor lifetime all run as in the app.
vi.mock('./StudioViewport', async () => {
  const { useEffect } = await import('react');
  return {
    StudioViewport(props: StudioViewportProps) {
      useEffect(() => { state.view = props; props.onReady(true); }, [props]);
      return null;
    },
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const heroes = new Map([['abrams', 'Abrams'], ['ivy', 'Ivy']]);
const sources = [{ metaKey: 'skin.vpk', priority: 5 }];
let root: Root, host: HTMLDivElement;
const view = () => state.view!;
const actor = () => view().actors[0];
const roomReady = () => act(() => view().onRoom({ kind: 'ready', info: {} as HideoutSceneInfo, failedLoads: 0 }));
const label = (name: string) => document.querySelector<HTMLElement>(`[aria-label="${name}"]`);
async function click(name: string) {
  const element = label(name) ?? [...document.querySelectorAll<HTMLElement>('button, label, [role=option]')]
    .find(x => x.textContent?.trim() === name);
  if (!element) throw new Error(`Missing control ${name}`);
  await act(async () => { element.click(); });
}
function change(field: HTMLElement | null, value: string) {
  if (!field) throw new Error('Missing field');
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event(field instanceof HTMLInputElement ? 'input' : 'change', { bubbles: true }));
  });
}
async function mount(link = sources) {
  await act(async () => {
    root.render(<StrictMode><AnimationStudio heroName="Abrams" heroNames={heroes} skinSources={link} /></StrictMode>);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  state.view = null;
  state.mods = [];
  state.load.mockImplementation(async (name: string) => ({
    name, rig: makeRig({ size: name === 'Ivy' ? 0.61 : 1 }), attachments: [], clothModel: {},
    props: ['weapon', 'book'].map(kind => ({ kind, id: kind, roots: [], meshes: [], tracks: new Set() })),
    animations: [new AnimationClip('reload', 1, [new QuaternionKeyframeTrack('head.quaternion', [0], [0, 0, 0, 1])])],
    materials: { release: state.release },
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Animation Studio', () => {
  it('uses continuous Hideout time in live playback and frame time for offline capture', () => {
    const scene = new Scene();
    const time = vi.fn();
    const render = vi.fn();
    const stage = {
      gl: {}, scene, cast: new Group(), actors: [], rim: { render: vi.fn() }, output: { render },
    } as unknown as Parameters<typeof renderStudio>[0];
    renderStudio(stage, 0.25);
    scene.userData.hideoutTime = time;
    renderStudio(stage, 0.25, 8.25);
    renderStudio(stage, 0.125);
    expect(time.mock.calls).toEqual([[8.25], [0.125]]);
    expect(render).toHaveBeenCalledTimes(3);
    expect(time.mock.invocationCallOrder[0]).toBeLessThan(render.mock.invocationCallOrder[1]);
  });

  it('loads a linked skin once, releases it and falls back to the base hero when toggled', async () => {
    await mount();
    expect(state.load).toHaveBeenCalledExactlyOnceWith('Abrams', sources);
    await click('foundry.stack.original');
    expect(state.release).toHaveBeenCalledOnce();
    expect(state.load).toHaveBeenLastCalledWith('Abrams', []);
    expect(actor().model.name).toBe('Abrams');
  });

  it('follows equipped layers on both actors and resets a removed partner without changing the lead', async () => {
    const mod = (hero: string, priority: number, enabled = true): Mod => {
      const metaKey = hero + priority;
      return { id: metaKey, name: metaKey, path: metaKey, fileName: metaKey, metaKey, priority,
        bodyModelHeroes: [hero], enabled, installedAt: '', size: 15 };
    };
    state.mods = [mod('Ivy', 5), mod('Ivy', 1), mod('Abrams', 9), mod('Abrams', 7, false)];
    await mount([]);
    expect(state.load).toHaveBeenCalledExactlyOnceWith('Abrams', [{ metaKey: 'Abrams9', priority: 9 }]);
    await click('foundry.stack.title');
    await act(async () => { document.querySelector<HTMLInputElement>('[role=dialog] input:not(:checked)')!.click(); });
    await click('common.actions.apply');
    expect(state.load).toHaveBeenLastCalledWith('Abrams', [{ metaKey: 'Abrams9', priority: 9 }, { metaKey: 'Abrams7', priority: 7 }]);
    const lead = actor().model;
    await click('duet');
    await click('addPartner');
    await click('Ivy');
    const partnerLook = [{ metaKey: 'Ivy5', priority: 5 }, { metaKey: 'Ivy1', priority: 1 }];
    expect(state.load).toHaveBeenLastCalledWith('Ivy', partnerLook);
    await click('foundry.stack.original');
    expect(state.load).toHaveBeenLastCalledWith('Ivy', []);
    await click('removePartner');
    await click('addPartner');
    await click('Ivy');
    expect(state.load).toHaveBeenLastCalledWith('Ivy', partnerLook);
    expect(actor().model).toBe(lead);
    expect(state.load).toHaveBeenCalledTimes(5);
  });

  it('only offers the four spots in the Hideout and keeps the selected spot on stage changes', async () => {
    await mount();
    expect(label('spot')).toBeNull();
    change(label('stage'), 'hideout');
    expect(view().spot).toBe('ice-rink');
    expect([...(label('spot') as HTMLSelectElement).options].map(option => option.value))
      .toEqual(['ice-rink', 'fireplace', 'news-desk', 'main-floor']);
    change(label('spot'), 'news-desk');
    expect(view().spot).toBe('news-desk');
    change(label('stage'), 'booth');
    expect(label('spot')).toBeNull();
    change(label('stage'), 'hideout');
    expect((label('spot') as HTMLSelectElement).value).toBe('news-desk');
    expect(state.load).toHaveBeenCalledOnce();
  });

  it('enables the dip only in a loaded Hideout and keeps the same cast, clock and interactive HUD', async () => {
    await mount();
    const lead = actor(), { clock } = view();
    change(label('stage'), 'hideout');
    change(label('spot'), 'fireplace');
    expect(view().veil).toBeUndefined();
    roomReady();
    const veil = view().veil!.current!;
    expect(veil.style.opacity).toBe('0');
    expect(veil.classList.contains('pointer-events-none')).toBe(true);
    expect(veil.compareDocumentPosition(label('spot')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    change(label('spot'), 'news-desk');
    change(label('spot'), 'main-floor');
    expect(view().spot).toBe('main-floor');
    expect(view().veil?.current).toBe(veil);
    expect(actor()).toBe(lead);
    expect(view().clock).toBe(clock);
    expect(clock.playing).toBe(true);
    veil.style.opacity = '0.8';
    change(label('stage'), 'city');
    expect(veil.isConnected).toBe(false);
    expect(view().veil).toBeUndefined();
    change(label('stage'), 'hideout');
    expect(view().spot).toBe('main-floor');
    expect(view().veil).toBeUndefined();
    roomReady();
    expect(view().veil?.current?.style.opacity).toBe('0');
    expect(state.load).toHaveBeenCalledOnce();
  });

  it('cuts directly under reduced motion and removes a live veil for preference changes or capture', async () => {
    const preference = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal('matchMedia', vi.fn(() => preference));
    await mount();
    change(label('stage'), 'hideout');
    roomReady();
    change(label('spot'), 'fireplace');
    expect(view().spot).toBe('fireplace');
    expect(view().veil).toBeUndefined();
    function reduce(matches: boolean) {
      preference.matches = matches;
      act(() => { preference.dispatchEvent(Object.assign(new Event('change'), { matches })); });
    }
    reduce(false);
    const veil = view().veil!.current!;
    veil.style.opacity = '0.5';
    reduce(true);
    expect(veil.isConnected).toBe(false);
    reduce(false);
    await click('capture');
    expect(view().veil).toBeUndefined();
    await click('cancel');
    expect(view().veil?.current?.style.opacity).toBe('0');
  });

  it('recovers from an invalid skin without trying to mount the damaged skeleton', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    state.load.mockRejectedValueOnce(new Error('Missing leg'));
    await mount();
    expect(host.querySelector('[role=alert]')?.textContent).toContain('modelFailed');
    expect(state.view).toBeNull();
    await click('baseModel');
    expect(state.load).toHaveBeenLastCalledWith('Abrams', []);
    expect(host.querySelector('[data-studio-stage]')).toBeTruthy();
  });

  it('uses the winning layer for export fallback and warns when the stack resolves to another model', async () => {
    const actual = await vi.importActual<typeof import('./studioModel')>('./studioModel');
    const stack = [{ metaKey: 'body.vpk', priority: 8 }, { metaKey: 'hat.vpk', priority: 2 }];
    const scene = makeRig().nodes[0];
    const mesh = new SkinnedMesh();
    mesh.bind(new Skeleton());
    scene.add(mesh);
    state.pose.mockResolvedValueOnce({ hasModel: false, key: 'stack' });
    state.exportPose.mockResolvedValueOnce({ hasModel: true, key: 'hat' });
    state.preview.mockResolvedValueOnce({ gltf: { scene, animations: [] } });
    state.load.mockImplementationOnce(actual.loadStudioModel);
    await mount(stack);
    expect(state.exportPose).toHaveBeenCalledExactlyOnceWith('Abrams', stack, 'hat.vpk');
    expect(state.preview).toHaveBeenCalledWith({ hasModel: true, key: 'hat' }, true, true);
    expect(actor().model.skinFallback).toBe(true);
    expect(host.querySelector('[role=alert]')?.textContent).toContain('foundry.stack.fallback');
  });

  it('retries a malformed cached stack once with the original hero', async () => {
    const actual = await vi.importActual<typeof import('./studioModel')>('./studioModel');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stack = [{ metaKey: 'body.vpk', priority: 8 }, { metaKey: 'hat.vpk', priority: 2 }];
    state.pose.mockResolvedValueOnce({ hasModel: true, key: 'stack' }).mockResolvedValueOnce({ hasModel: true, key: 'vanilla' });
    state.preview.mockRejectedValueOnce(new Error('Damaged GLB')).mockRejectedValueOnce(new Error('Missing base hero'));
    await expect(actual.loadStudioModel('Abrams', stack)).rejects.toThrow('Missing base hero');
    expect(state.pose.mock.calls).toEqual([['Abrams', stack], ['Abrams', []]]);
  });

  it('connects dance, timeline, camera, stage, cloth and foot controls to the same actor', async () => {
    await mount();
    expect(label('groove')?.getAttribute('aria-pressed')).toBe('true');
    await click('shuffle');
    const { clock } = view();
    expect(clock.duration).toBe(3.2);
    change(label('scrub'), '0.5');
    expect(clock.playing).toBe(false);
    await click('next');
    expect(clock.seconds).toBeCloseTo(16 / 30);
    await click('previous');
    await click('play');
    change(label('speed'), '1.5');
    await click('loop');
    expect(clock).toMatchObject({ playing: true, loop: false, rate: 1.5, seconds: 0.5 });
    await click('side');
    expect(view().view.angle).toBeCloseTo(Math.PI / 2);
    await click('front');
    expect(view().view.angle).toBe(0);
    change(label('stage'), 'city');
    expect(view().stage).toBe('city');
    await click('footIK');
    await click('cloth');
    expect(actor().cloth).toBe(false);
    expect(actor().player.settings.footIK).toBe(false);
  });

  it('filters all sixteen silhouettes without restarting playback and remembers the category across panels', async () => {
    await mount();
    const rows = () => [...host.querySelectorAll<HTMLButtonElement>('[role=tabpanel] button')];
    const names = () => rows().map(row => row.getAttribute('aria-label'));
    expect(names()).toEqual(BUILTINS.map(id => id === 'pose' ? 'idle' : id));
    expect(new Set(rows().map(row => row.querySelector('svg')?.innerHTML)).size).toBe(16);
    const take = actor().player.take;
    change(label('scrub'), '0.75');
    await click('categories.dances');
    expect(names()).toEqual(['groove', 'floss', 'shuffle', 'hype', 'chicken', 'macarena', 'disco', 'robot']);
    await click('categories.funny');
    expect(names()).toEqual(['taunt', 'trex', 'zombie', 'flex']);
    expect(actor().player.take).toBe(take);
    expect(view().clock).toMatchObject({ seconds: 0.75, playing: false });
    await click('trex');
    expect(view().clock).toMatchObject({ duration: 3.2, seconds: 0, playing: true });
    await click('duet');
    await click('motion');
    expect(label('trex')?.getAttribute('aria-pressed')).toBe('true');
    expect(label('groove')).toBeNull();
    await click('categories.emotes');
    expect(names()).toEqual(['idle', 'airguitar', 'cheer', 'cinema']);
    await click('cheer');
    const panel = host.querySelector('[role=tabpanel]')!;
    const active = document.getElementById(panel.getAttribute('aria-labelledby')!)!;
    act(() => { active.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })); });
    expect(names()).toHaveLength(16);
    expect(label('cheer')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('offers the same catalog to the partner with independent timing and beat offsets', async () => {
    await mount();
    await click('macarena');
    const lead = actor().player;
    await click('duet');
    await click('addPartner');
    await click('Ivy');
    const menu = host.querySelector<HTMLSelectElement>('aside select')!;
    expect([...menu.options].map(option => option.value)).toEqual(BUILTINS);
    for (const id of ['taunt', 'robot', 'airguitar', 'cinema', 'pose'] as const) {
      change(menu, id);
      const partner = view().actors[1].player;
      expect(partner.take.duration).toBe(DANCES[id].duration);
      expect(partner.settings.phase).toBeCloseTo(30 / DANCES[id].bpm);
      expect(actor().player).toBe(lead);
      expect(view().clock.duration).toBe(4);
    }
  });

  it('keeps the lower-body take when changing a native upper clip or fractional blend', async () => {
    await mount();
    const take = actor().player.take;
    await click('native');
    await click('reload');
    change(label('blend'), '0.43');
    change(host.querySelector('aside select'), 'right');
    expect(actor().player.settings).toMatchObject({ mask: 'right', blend: 0.43, clip: { name: 'reload' } });
    expect(actor().player.take).toBe(take);
    expect(actor().props.size).toBe(0);
    await click('props');
    expect(actor().props).toEqual(new Set(['weapon', 'book']));
    await click('items.weapon');
    expect(actor().props).toEqual(new Set(['book']));
    await click('auto');
    expect(actor().props.size).toBe(0);
    expect(actor().player.take).toBe(take);
  });

  it('pins an effector, changes FK mode, clears edits and retains camera gaze', async () => {
    await mount();
    await click('idle');
    expect(view().tools?.mode).toBe('translate');
    await click('pin');
    expect(actor().player.settings.edit.pins.hand_L?.isVector3).toBe(true);
    await click('cameraGaze');
    await click('fk');
    expect(view().tools?.mode).toBe('rotate');
    await click('clear');
    expect(actor().player.settings.edit).toEqual({ pins: {}, fk: {}, cameraGaze: true });
    await click('handles');
    expect(view().tools).toBeUndefined();
  });

  it('keeps different actor scales, independent timing and fresh ownership on re-add', async () => {
    await mount();
    await click('duet');
    await click('addPartner');
    await click('Ivy');
    const original = view().actors[1].model;
    const ratio = original.rig.legLength / actor().model.rig.legLength;
    expect(ratio).toBeCloseTo(0.61);
    change(host.querySelector('aside select'), 'groove');
    change(label('spacing'), '3.5');
    change(label('offset'), '1.5');
    expect(view().actors.map(a => a.x)).toEqual([-1.75, 1.75]);
    expect(view().actors[1].player.settings.phase).toBeCloseTo(0.75);
    await click('removePartner');
    expect(state.release).toHaveBeenCalledOnce();
    expect(view().actors).toHaveLength(1);
    expect(actor().x).toBe(0);
    await click('addPartner');
    await click('Ivy');
    expect(view().actors[1].model).not.toBe(original);
  });

  it('switches imported clips, recalibrates and restores the library after a cancelled pick', async () => {
    const rig = makeRig();
    state.pick.mockResolvedValueOnce({ name: 'steps.glb', bytes: new Uint8Array(16) }).mockResolvedValueOnce(null);
    state.parse.mockResolvedValueOnce([{ ...createDance('hype', rig), name: 'A' }, { ...createDance('floss', rig), name: 'B' }]);
    await mount();
    await click('import');
    expect(view().clock.duration).toBe(3.2);
    change(label('clip'), '1');
    expect(view().clock.duration).toBe(2.4);
    const take = actor().player.take;
    await click('calibration');
    expect(host.querySelectorAll('tbody tr')).toHaveLength(23);
    change(label('armAngle'), '25');
    expect(actor().player.take).not.toBe(take);
    await click('calibration');
    await click('import');
    expect((label('clip') as HTMLSelectElement).value).toBe('1');
    expect(state.parse).toHaveBeenCalledOnce();
  });

  it.each([['bad.txt', 1, 'unsupported'], ['too-big.fbx', MAX_MOTION_BYTES + 1, 'tooLarge']])(
    'rejects %s on drop before reading the file', async (name, size, error) => {
      await mount();
      const file = { name, size, arrayBuffer: vi.fn() };
      const stage = host.querySelector('[data-studio-stage]')!;
      await act(async () => {
        stage.dispatchEvent(Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: { files: [file] } }));
      });
      expect(host.querySelector('[role=alert]')?.textContent).toBe(error);
      expect(file.arrayBuffer).not.toHaveBeenCalled();
      expect(state.parse).not.toHaveBeenCalled();
    },
  );

  it('pauses the live clock while choosing a capture and restores playback on cancel', async () => {
    await mount();
    const { clock } = view();
    await click('capture');
    expect(clock.playing).toBe(false);
    await click('PNG');
    await click('transparent');
    await click('cancel');
    expect(clock.playing).toBe(true);
    await click('pause');
    await click('capture');
    await click('cancel');
    expect(clock.playing).toBe(false);
  });
});
