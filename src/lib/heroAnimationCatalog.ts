export type HeroAnimationMotion = 'animated' | 'held' | 'root-driven' | 'event-bearing';

export interface HeroAnimationInfo {
  name: string;
  frameCount: number;
  fps: number;
  durationSeconds: number;
  looping: boolean;
  default: boolean;
  additive?: boolean;
  hidden?: boolean;
  delta?: boolean;
  requiresBase?: boolean;
  transition?: boolean;
  rootMotion?: boolean;
  /** Absent when the compiled track table is unavailable or inconclusive. */
  motion?: HeroAnimationMotion;
  hasEvents?: boolean;
  standalone?: boolean;
  showcase?: HeroShowcaseAnimation;
}

export interface HeroShowcaseAnimation {
  graph: string;
  state: 'shop' | 'heroSelect';
  playback: 'loop' | 'hold';
  speed?: number;
}

/** GLTFLoader preserves animation extras as userData. */
export function heroShowcaseAnimation(clip: { userData?: Record<string, unknown> }): HeroShowcaseAnimation | undefined {
  const value = clip.userData?.grimoireShowcase;
  if (!value || typeof value !== 'object' || !('graph' in value) || typeof value.graph !== 'string'
    || !('state' in value) || (value.state !== 'shop' && value.state !== 'heroSelect')
    || !('playback' in value) || (value.playback !== 'loop' && value.playback !== 'hold')
    || ('speed' in value && (typeof value.speed !== 'number' || !Number.isFinite(value.speed) || value.speed <= 0))) return undefined;
  return { graph: value.graph, state: value.state, playback: value.playback,
    ...('speed' in value && typeof value.speed === 'number' ? { speed: value.speed } : {}) };
}

interface PreviewClip {
  name: string;
  motion?: HeroAnimationMotion;
  userData?: Record<string, unknown>;
  tracks?: readonly { times: ArrayLike<number>; values: ArrayLike<number> }[];
}

/** GLBs from older exporters lack the NM track flags. Compare actual samples
 * only when deciding whether to replace the proposed default. */
function previewMotion(clip: PreviewClip): HeroAnimationMotion | undefined {
  if (clip.motion) return clip.motion;
  if (!clip.tracks?.length) return undefined;
  for (const { times, values } of clip.tracks) {
    const width = values.length / times.length;
    if (!Number.isInteger(width) || width <= 0) return undefined;
    for (let i = width; i < values.length; i++) {
      if (Math.abs(values[i] - values[i % width]) > 1e-6) return 'animated';
    }
  }
  return 'held';
}

function isIdle(name: string, heroName?: string): boolean {
  const action = heroAnimationRecipe(name, heroName)?.action;
  return action === 'idle' || action === 'relaxedIdle';
}

function isMovingIdle(clip: PreviewClip, heroName?: string): boolean {
  // Some reviewed hero recipes group a historically still standing idle with
  // a hero pose. A replacement can supply actual motion under that same name.
  return (isIdle(clip.name, heroName) || STANDING_IDLE.some(name => name === clip.name)) && previewMotion(clip) === 'animated';
}

/** The export marks a standing idle as the default when the graph pose is staged. */
export function preferredHeroAnimation<T extends PreviewClip>(clips: readonly T[], heroName?: string): T | undefined {
  const preferred = clips.find(clip => clip.userData?.grimoireDefault === true)
    ?? clips.find(clip => heroShowcaseAnimation(clip))
    ?? clips.find(clip => clip.name === preferredHeroAnimationName(clips.map(c => c.name), heroName));
  if (!preferred || previewMotion(preferred) !== 'held') return preferred;
  return clips.find(clip => clip !== preferred && isMovingIdle(clip, heroName)) ?? preferred;
}

export function heroAnimationPlayback(clip: { name: string; userData?: Record<string, unknown> }, heroName?: string): 'loop' | 'hold' {
  return heroShowcaseAnimation(clip)?.playback ?? heroAnimationRecipe(clip.name, heroName)?.playback ?? 'loop';
}

export type HeroAnimationAction = 'idle' | 'relaxedIdle' | 'heroPose' | 'running' | 'reload' | 'dash' | 'heavyMelee';
export interface HeroAnimationRecipe {
  names: readonly string[];
  action: HeroAnimationAction;
  playback: 'loop' | 'hold';
}

const recipe = (action: HeroAnimationAction, names: readonly string[], playback: 'loop' | 'hold' = 'loop'): HeroAnimationRecipe => ({ action, names, playback });

/** Legacy idle fallbacks and reviewed secondary actions.
 * A usable compiled UI graph default takes priority over these recipes.
 * See docs/hero-animation-selection.md for source and render limitations. */
export const HERO_ANIMATION_RECIPES: Readonly<Record<string, readonly HeroAnimationRecipe[]>> = {
  // Exported from the installed Lash model and rendered as complete full-body actions.
  Lash: [recipe('idle', ['primary_stand_idle']), recipe('dash', ['primary_airdash']), recipe('heavyMelee', ['melee_hit'])],
  Dynamo: [recipe('idle', ['primary_stand_idle']), recipe('heroPose', ['hero_pose'], 'hold'), recipe('reload', ['primary_stand_reload'], 'hold')],
  Wraith: [recipe('idle', ['ui_shop_idle', 'primary_stand_idle']), recipe('heroPose', ['ui_hero_select'], 'hold'), recipe('running', ['item_run_n']), recipe('reload', ['primary_stand_reload'], 'hold')],
  Mirage: [recipe('relaxedIdle', ['primary_ooc_stand_idle']), recipe('heroPose', ['ui_main_menu'], 'hold')],
  Yamato: [recipe('heroPose', ['ui_hero_select', 'primary_stand_idle'], 'hold'), recipe('reload', ['primary_stand_reload'], 'hold')],
  Viscous: [recipe('idle', ['ui_hero_select', 'primary_stand_idle'])],
  Celeste: [recipe('idle', ['ui_shop', 'out_of_combat_stand_idle']), recipe('running', ['weapon_run_n'])],
  Rem: [recipe('heroPose', ['ui_shop'], 'hold')],
  Victor: [recipe('idle', ['weapon_stand_idle'])],
  Graves: [recipe('idle', ['weapon_stand_idle'])],
  'Infernus': [recipe('idle', ['shop_menu_base'], 'hold')],
  'Seven': [recipe('idle', ['primary_stand_idle'])],
  'Vindicta': [recipe('idle', ['primary_stand_idle'])],
  'Lady Geist': [recipe('idle', ['primary_stand_idle'])],
  'Abrams': [recipe('idle', ['shop_menu_base'])],
  'McGinnis': [recipe('idle', ['primary_shop_menu_idle']), recipe('reload', ['primary_stand_reload'], 'hold')],
  'Paradox': [recipe('idle', ['shop_menu_base']), recipe('reload', ['primary_stand_reload'], 'hold')],
  'Kelvin': [recipe('idle', ['primary_stand_idle']), recipe('running', ['item_run_n'])],
  'Haze': [recipe('idle', ['shop_menu_base']), recipe('reload', ['primary_stand_reload'], 'hold')],
  'Holliday': [recipe('idle', ['primary_stand_idle']), recipe('running', ['item_run_n'])],
  'Bebop': [recipe('idle', ['primary_stand_idle'])],
  'Calico': [recipe('idle', ['primary_stand_idle'], 'hold'), recipe('running', ['out_of_combat_run_n']), recipe('reload', ['primary_stand_reload'], 'hold')],
  'Grey Talon': [recipe('idle', ['shop_menu_base']), recipe('reload', ['primary_stand_reload'], 'hold')],
  'Mo & Krill': [recipe('idle', ['primary_stand_idle'])],
  'Shiv': [recipe('idle', ['primary_stand_idle'])],
  'Ivy': [recipe('idle', ['primary_stand_idle'])],
  'Warden': [recipe('idle', ['primary_stand_idle']), recipe('running', ['item_run_n'])],
  'Pocket': [recipe('idle', ['primary_stand_idle'])],
  'Vyper': [recipe('idle', ['primary_stand_idle']), recipe('running', ['primary_run_n'])],
  'Sinclair': [recipe('idle', ['primary_stand_idle'])],
  'Mina': [recipe('idle', ['weapon_stand_idle'])],
  'Drifter': [recipe('idle', ['ui_shop'])],
  'Venator': [recipe('idle', ['ui_shop'])],
  'Paige': [recipe('relaxedIdle', ['out_of_combat_stand_idle'])],
  'Doorman': [recipe('idle', ['primary_stand_idle'])],
  'Billy': [recipe('idle', ['primary_idle'], 'hold')],
  'Apollo': [recipe('idle', ['ui_shop'])],
  'Deadman Danny': [recipe('idle', ['ui_shop'])],
  'Silver': [recipe('idle', ['weapon_stand_idle']), recipe('running', ['out_of_combat_run_n'])],
  'Rat King': [recipe('idle', ['ui_shop_idle'])],
  'Solomon': [recipe('idle', ['ui_shop'])],
  'Violet': [recipe('idle', ['ui_shop'])],
  'Nurse Harrow': [recipe('idle', ['weapon_stand_idle1'])],
  'Baba': [recipe('relaxedIdle', ['outofcombat_stand_idle'])],
};

const STANDING_IDLE = ['primary_stand_idle', 'primary_idle', 'weapon_stand_idle', 'stand_idle', 'idle_stand', 'idle'] as const;
const RELAXED_IDLE = ['primary_ooc_stand_idle', 'out_of_combat_stand_idle', 'ooc_stand_idle'] as const;

/** Positive compiled metadata wins over a previously reviewed sequence name. */
export function isStandaloneHeroAnimation(clip: HeroAnimationInfo): boolean {
  if (!clip.name.trim() || !Number.isFinite(clip.durationSeconds) || clip.durationSeconds <= 0.001
    || !Number.isFinite(clip.fps) || clip.fps <= 0 || !Number.isInteger(clip.frameCount) || clip.frameCount <= 1) return false;
  if (clip.standalone === false || clip.additive || clip.hidden || clip.delta || clip.requiresBase || clip.transition || clip.rootMotion) return false;
  const tokens = clip.name.toLowerCase().split(/[^a-z0-9]+/);
  return !tokens.some((token) => /^(?:aim|add|additive|delta|layer|blend|upperbody|lowerbody|transition|intro|exit|enter|end|start|channel|respawn|rebirth|death|flinch|retarget|bindpose|null)$/.test(token));
}

export function heroAnimationRecipe(name: string, heroName?: string): HeroAnimationRecipe | undefined {
  return (heroName ? HERO_ANIMATION_RECIPES[heroName] : undefined)?.find((r) => r.names.includes(name))
    ?? (STANDING_IDLE.includes(name as typeof STANDING_IDLE[number]) ? recipe('idle', [name]) : undefined)
    ?? (RELAXED_IDLE.includes(name as typeof RELAXED_IDLE[number]) ? recipe('relaxedIdle', [name]) : undefined)
    ?? (/^(?:ui_shop|ui_shop_idle|shop_ui_idle)$/.test(name) ? recipe('idle', [name]) : undefined)
    ?? (/^(?:ui_hero_pose|hero_pose|ui_hero_select|ui_main_menu)$/.test(name) ? recipe('heroPose', [name]) : undefined);
}

/** Compiled UI states establish defaults. Unknown remaining actions require
 * explicit standalone metadata, not raw category matches. */
export function selectHeroAnimations(clips: readonly HeroAnimationInfo[], heroName?: string): HeroAnimationInfo[] {
  const safe = clips.filter(isStandaloneHeroAnimation);
  const byName = new Map(safe.map((c) => [c.name, c]));
  const recipes = HERO_ANIMATION_RECIPES[heroName ?? ''] ?? [recipe('idle', STANDING_IDLE), recipe('relaxedIdle', RELAXED_IDLE), recipe('heroPose', ['hero_pose', 'ui_hero_pose'])];
  const selected: HeroAnimationInfo[] = [];
  let frames = 0;
  const showcase = safe.filter(c => c.showcase && c.frameCount <= 2400)
    .sort((a, b) => Number(a.showcase?.state !== 'shop') - Number(b.showcase?.state !== 'shop'))[0];
  if (showcase) { selected.push(showcase); frames += showcase.frameCount; }
  // With a graph default, export one standing idle beside it. The export keeps
  // it only if the graph pose turns out to be staged for the game's UI scene.
  let fallback = false;
  for (const r of recipes) {
    const idle = r.action === 'idle' || r.action === 'relaxedIdle';
    if (showcase && idle && fallback) continue;
    const clip = r.names.map((name) => byName.get(name)).find((c) => c && !selected.some((old) => old.name === c.name));
    if (!clip || frames + clip.frameCount > 10000) continue;
    selected.push(clip); frames += clip.frameCount;
    if (showcase && idle) fallback = true;
  }
  // A hero's own recipes may name no standing idle (Rem's names only its shop pose).
  if (showcase && !fallback) {
    const clip = [...STANDING_IDLE, ...RELAXED_IDLE].map((name) => byName.get(name)).find((c) => c && !selected.some((old) => old.name === c.name));
    if (clip && frames + clip.frameCount <= 10000) { selected.push(clip); frames += clip.frameCount; }
  }
  // A reviewed default may disappear from a skin or game update. Try only a
  // complete neutral fallback, never the longest remaining gameplay layer.
  if (!selected.length) {
    const fallback = [...STANDING_IDLE, ...RELAXED_IDLE].map((n) => byName.get(n)).find(Boolean);
    if (fallback && fallback.frameCount <= 10000) { selected.push(fallback); frames += fallback.frameCount; }
  }
  for (const clip of safe.filter((c) => c.standalone === true).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    if (selected.length >= 8 || selected.some((c) => c.name === clip.name) || frames + clip.frameCount > 10000) continue;
    selected.push(clip); frames += clip.frameCount;
  }
  // Keep an authored hold available for inspection, but start on a moving idle
  // when one fits the same export budget. Never substitute a gameplay action.
  if (selected[0]?.motion === 'held') {
    const idle = selected.find(c => isMovingIdle(c, heroName))
      ?? safe.find(c => isMovingIdle(c, heroName) && selected.length < 8 && frames + c.frameCount <= 10000);
    if (idle) return [idle, ...selected.filter(c => c !== idle)];
  }
  return selected;
}

/** The standing idle exported beside a graph default, if any. */
export function showcaseFallback<T extends HeroAnimationInfo>(clips: readonly T[], heroName?: string): T | undefined {
  // The exporter prunes a fallback when the graph pose passes the floor check.
  // A moving idle paired with a known hold must survive that check.
  if (clips.some(c => c.showcase && c.motion === 'held') && clips[0]?.motion === 'animated') return undefined;
  return clips.find(clip => !clip.showcase && isIdle(clip.name, heroName));
}

export function preferredHeroAnimationName(names: readonly string[], heroName?: string): string | undefined {
  for (const r of HERO_ANIMATION_RECIPES[heroName ?? ''] ?? []) {
    const name = r.names.find((n) => names.includes(n));
    if (name) return name;
  }
  return [...STANDING_IDLE, ...RELAXED_IDLE, 'hero_pose', 'ui_hero_pose'].find((n) => names.includes(n)) ?? names[0];
}
