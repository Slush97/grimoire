import { describe, expect, it } from 'vitest';
import { heroAnimationPlayback, heroAnimationRecipe, heroShowcaseAnimation, isStandaloneHeroAnimation, preferredHeroAnimation, preferredHeroAnimationName, selectHeroAnimations, showcaseFallback, type HeroAnimationInfo } from './heroAnimationCatalog';

const clip = (name: string, extra: Partial<HeroAnimationInfo> = {}): HeroAnimationInfo => ({ name, frameCount: 61, fps: 30, durationSeconds: 2, looping: true, default: false, ...extra });

describe('whole hero showcase actions', () => {
  it('retains a held showcase but prefers a proven animated idle, including after export', () => {
    const showcase = { graph: 'ui.vnmgraph_c', state: 'heroSelect', playback: 'hold' } as const;
    const held = clip('ui_hero_select', { motion: 'held', showcase });
    const idle = clip('weapon_stand_idle', { motion: 'animated' });
    const selected = selectHeroAnimations([held, idle], 'Yamato');
    expect(selected).toEqual([idle, held]);
    expect(showcaseFallback(selected, 'Yamato')).toBeUndefined();
    expect(preferredHeroAnimation(selected, 'Yamato')).toBe(idle);
    const loaded = [
      { name: held.name, userData: { grimoireShowcase: showcase }, tracks: [{ times: [0, 0.3], values: [1, 2, 3, 1, 2, 3] }] },
      { name: idle.name, tracks: [{ times: [0, 0.3], values: [1, 2, 3, 1, 3, 3] }] },
    ];
    expect(preferredHeroAnimation(loaded, 'Yamato')).toBe(loaded[1]);
    expect(preferredHeroAnimation(loaded.slice(0, 1), 'Yamato')).toBe(loaded[0]);
    const replacement = clip('primary_stand_idle', { motion: 'animated' });
    expect(selectHeroAnimations([held, replacement], 'Yamato')).toEqual([replacement, held]);
  });
  it('keeps event-bearing stills and does not promote a reload or unsafe idle over a hold', () => {
    const held = clip('ui_hero_select', { motion: 'held' });
    const reload = clip('primary_stand_reload', { motion: 'event-bearing', hasEvents: true });
    const idle = clip('weapon_stand_idle', { motion: 'animated', additive: true });
    expect(selectHeroAnimations([held, reload, idle], 'Yamato')).toEqual([held, reload]);
    expect(selectHeroAnimations([held, { ...reload, motion: 'animated' }], 'Yamato')[0]).toBe(held);
    expect(selectHeroAnimations([{ ...held, motion: 'event-bearing', hasEvents: true }, { ...idle, additive: false }], 'Yamato')[0]?.name).toBe(held.name);
  });
  it('preserves graph defaults and playback through animation extras while keeping secondary actions', () => {
    const showcase = { graph: 'ui.vnmgraph_c', state: 'shop', playback: 'loop' } as const;
    const clips = [clip('primary_stand_idle'), clip('primary_airdash'), clip('melee_hit'), clip('new_shop', { showcase })];
    expect(selectHeroAnimations(clips, 'Lash').map(c => c.name)).toEqual(['new_shop', 'primary_stand_idle', 'primary_airdash', 'melee_hit']);
    expect(showcaseFallback(selectHeroAnimations(clips, 'Lash'), 'Lash')?.name).toBe('primary_stand_idle');
    const loaded = [{ name: 'primary_idle' }, { name: 'new_shop', userData: { grimoireShowcase: showcase } }];
    expect(preferredHeroAnimation(loaded, 'Billy')?.name).toBe('new_shop');
    expect(heroAnimationPlayback(loaded[1], 'Billy')).toBe('loop');
    expect(heroAnimationPlayback({ name: 'new_shop', userData: { grimoireShowcase: { ...showcase, playback: 'hold' } } })).toBe('hold');
    expect(heroShowcaseAnimation({ userData: { grimoireShowcase: { ...showcase, speed: 0.69 } } })?.speed).toBe(0.69);
    expect(heroShowcaseAnimation({ userData: { grimoireShowcase: { ...showcase, speed: -1 } } })).toBeUndefined();
  });
  it('exports one standing idle beside a graph default and prefers it once the export marks it', () => {
    const showcase = { graph: 'ui.vnmgraph_c', state: 'shop', playback: 'loop' } as const;
    const clips = [clip('ui_shop', { showcase }), clip('weapon_stand_idle'), clip('out_of_combat_stand_idle')];
    expect(selectHeroAnimations(clips, 'Graves').map(c => c.name)).toEqual(['ui_shop', 'weapon_stand_idle']);
    expect(showcaseFallback([clip('ui_shop', { showcase })], 'Graves')).toBeUndefined();
    const loaded = [{ name: 'ui_shop', userData: { grimoireShowcase: showcase } }, { name: 'weapon_stand_idle', userData: { grimoireDefault: true } }];
    expect(preferredHeroAnimation(loaded, 'Graves')?.name).toBe('weapon_stand_idle');
    expect(preferredHeroAnimation(loaded.slice(0, 1), 'Graves')?.name).toBe('ui_shop');
  });
  it('finds a standing idle for a hero whose own recipes name none', () => {
    const showcase = { graph: 'ui.vnmgraph_c', state: 'shop', playback: 'loop' } as const;
    const selected = selectHeroAnimations([clip('ui_shop', { showcase }), clip('weapon_stand_idle')], 'Rem');
    expect(selected.map(c => c.name)).toEqual(['ui_shop', 'weapon_stand_idle']);
    expect(showcaseFallback(selected, 'Rem')?.name).toBe('weapon_stand_idle');
  });
  it('accepts the neutral primary_idle alias when a skin renames its idle', () => {
    expect(selectHeroAnimations([clip('primary_idle'), clip('primary_run_n')], 'Seven').map((c) => c.name)).toEqual(['primary_idle']);
    expect(selectHeroAnimations([clip('primary_idle', { additive: true })], 'Seven')).toEqual([]);
  });
  it('offers the rendered Lash dash and heavy-melee actions without exporting additive fragments', () => {
    const clips = ['primary_stand_idle', 'primary_airdash', 'melee_hit', 'flinch_melee_left_add'].map((name) => clip(name));
    expect(selectHeroAnimations(clips, 'Lash').map((c) => c.name)).toEqual(['primary_stand_idle', 'primary_airdash', 'melee_hit']);
  });
  it('retains reviewed secondary actions without replacing showcase defaults', () => {
    for (const [hero, idle, secondary] of [
      ['Dynamo', 'primary_stand_idle', 'primary_stand_reload'],
      ['Wraith', 'ui_shop_idle', 'item_run_n'],
      ['Celeste', 'ui_shop', 'weapon_run_n'],
      ['Yamato', 'ui_hero_select', 'primary_stand_reload'],
    ]) {
      const clips = [clip(secondary), clip(idle), clip('primary_crouch_reload')];
      expect(selectHeroAnimations(clips, hero).map((c) => c.name)).toEqual([idle, secondary]);
      expect(preferredHeroAnimationName(clips.map((c) => c.name), hero)).toBe(idle);
      for (const flags of [{ additive: true }, { rootMotion: true }, { requiresBase: true }, { standalone: false }]) {
        expect(selectHeroAnimations([clip(idle), clip(secondary, flags)], hero).map((c) => c.name)).toEqual([idle]);
      }
    }
    expect(heroAnimationRecipe('primary_stand_reload', 'Wraith')?.playback).toBe('hold');
    expect(heroAnimationRecipe('weapon_run_n', 'Celeste')?.playback).toBe('loop');
  });
  it('keeps Graves weapon in its authored standing pose instead of the parked shop pose', () => {
    const clips = [clip('respawn_countdown_idle'), clip('ui_shop'), clip('weapon_stand_idle', { looping: false })];
    expect(selectHeroAnimations(clips, 'Graves').map((c) => c.name)).toEqual(['weapon_stand_idle']);
    expect(preferredHeroAnimationName(clips.map((c) => c.name), 'Graves')).toBe('weapon_stand_idle');
  });
  it('lets positive compiled metadata reject a previously reviewed name', () => {
    const clips = [clip('ui_shop_idle', { additive: true }), clip('primary_stand_idle'), clip('ui_hero_select')];
    expect(selectHeroAnimations(clips, 'Wraith').map((c) => c.name)).toEqual(['primary_stand_idle', 'ui_hero_select']);
    for (const flag of ['hidden', 'delta', 'requiresBase', 'transition', 'rootMotion'] as const) {
      expect(isStandaloneHeroAnimation(clip('primary_stand_idle', { [flag]: true }))).toBe(false);
    }
    expect(isStandaloneHeroAnimation(clip('primary_stand_idle', { standalone: false }))).toBe(false);
  });
  it('holds discontinuous and static poses and avoids equivalent idle variants', () => {
    expect(heroAnimationRecipe('ui_shop', 'Rem')?.playback).toBe('hold');
    expect(heroAnimationRecipe('ui_hero_select', 'Yamato')?.playback).toBe('hold');
    expect(heroAnimationRecipe('hero_pose', 'Dynamo')?.playback).toBe('hold');
    expect(selectHeroAnimations([clip('ui_hero_select'), clip('primary_stand_idle')], 'Viscous').map((c) => c.name)).toEqual(['ui_hero_select']);
    expect(selectHeroAnimations([clip('ui_hero_select'), clip('primary_stand_idle')], 'Yamato').map((c) => c.name)).toEqual(['ui_hero_select']);
  });
  it('rejects additive, body split and transition fragments before defaults', () => {
    const names = ['aim_idle', 'shoot_idle', 'flinch_melee_left_add', 'mirage_reload_add_null', 'upperbody_idle', 'idle_transition', 'jump_apex_loop', 'respawn_countdown_idle'];
    expect(selectHeroAnimations(names.map((n) => clip(n)), 'Rem')).toEqual([]);
    expect(isStandaloneHeroAnimation(clip('ability_djinnsmark', { additive: true, standalone: true }))).toBe(false);
  });
  it('keeps explicitly complete unknown actions while refusing raw category guesses', () => {
    expect(selectHeroAnimations([clip('primary_stand_idle'), clip('custom_motion', { standalone: true }), clip('primary_crouch_reload')]).map((c) => c.name)).toEqual(['primary_stand_idle', 'custom_motion']);
  });
  it('uses a neutral deterministic fallback and bounds the decode budget', () => {
    const clips = [clip('weapon_stand_idle'), clip('primary_stand_idle'), clip('out_of_combat_stand_idle')];
    expect(selectHeroAnimations(clips, 'Rem').map((c) => c.name)).toEqual(['primary_stand_idle']);
    expect(selectHeroAnimations([...clips].reverse(), 'Rem').map((c) => c.name)).toEqual(['primary_stand_idle']);
    expect(selectHeroAnimations([clip('primary_stand_idle', { frameCount: 10001 })])).toEqual([]);
    expect(selectHeroAnimations([clip('hero_pose', { frameCount: 1, durationSeconds: 0 })])).toEqual([]);
  });
});
