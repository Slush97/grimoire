import type { CSSProperties } from 'react';
import type { GameBananaCategoryNode } from '../types/gamebanana';
import type { AppearanceBg, AppearanceSurface, AppSettings, GlobalModType, Mod } from '../types/mod';
import { getAssetPath } from './assetPath';
import { categorySubtreeIds } from './heroFilter';
import { generalPropModel, baseTagGlobalType, resolveInstalledGeneralType } from './categoryPaths';
import {
  HERO_NAMES as SHARED_HERO_NAMES,
  HERO_ALIASES as SHARED_HERO_ALIASES,
  inferHeroFromTitle as sharedInferHeroFromTitle,
} from '@grimoire/social-types/heroes';

export type HeroCategory = {
  id: number;
  name: string;
  iconUrl?: string;
  descendantCategoryIds?: readonly number[];
};

export const FAVORITE_HEROES_KEY = 'lockerFavorites';

/**
 * Synchronous loader for the persisted favorites list. Used as the lazy
 * initializer for `useState` in both Locker and LockerHero so the value is
 * present on the very first render. Doing the load inside a useEffect would
 * race against the matching save effect under React StrictMode: the save's
 * closure captures the empty initial state, writes "[]" back to localStorage,
 * and StrictMode's replayed load then reads the clobbered empty value and
 * wins, silently dropping the user's saved favorites.
 */
export function readStoredFavorites(): number[] {
  try {
    const stored = localStorage.getItem(FAVORITE_HEROES_KEY);
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is number => typeof id === 'number');
  } catch {
    return [];
  }
}

/**
 * Per-hero portrait positioning for hero-render backdrops, based on where the
 * face sits in the image.
 *
 * x is the object-position crop percent shared by the gallery-style surfaces
 * (Locker, Browse, Installed), each of which pairs it with its own hardcoded
 * y. y and shiftX are SIDEBAR-ONLY, calibrated against the sidebar active card
 * via tools/hero-position-calibrator.html: the sidebar card is so wide that
 * object-cover leaves no horizontal slack (x does nothing there), so shiftX
 * slides the whole image by a percentage of the card width (negative = left,
 * positive = right) and may deliberately push the art past the edge, leaving
 * blank card background. Default is { x: 55, y: 18 } with no shift.
 */
export type HeroFacePosition = { x: number; y: number; shiftX?: number };

export const HERO_FACE_POSITION: Record<string, HeroFacePosition> = {
  Abrams: { x: 0, y: 12, shiftX: 24 },
  Apollo: { x: 55, y: 12, shiftX: 16 },
  Bebop: { x: 81, y: 1.5, shiftX: 5 },
  Billy: { x: 73, y: 18, shiftX: 6.5 },
  Calico: { x: 80, y: 19, shiftX: 11.5 },
  Celeste: { x: 55, y: 9.5, shiftX: 16.5 },
  Doorman: { x: 40, y: 19, shiftX: 35.5 },
  Drifter: { x: 93, y: 18, shiftX: 20.5 },
  Dynamo: { x: 68, y: 13.5, shiftX: 19.5 },
  Graves: { x: 55, y: 21.5, shiftX: 26 },
  'Grey Talon': { x: 77, y: 12, shiftX: 20 },
  Haze: { x: 50, y: 9, shiftX: 22 },
  Holliday: { x: 26, y: 17, shiftX: 29 },
  Infernus: { x: 100, y: 8.5, shiftX: 5.5 },
  Ivy: { x: 72, y: 24, shiftX: 9.5 },
  Kelvin: { x: 47, y: 16, shiftX: 16.5 },
  'Lady Geist': { x: 87, y: 14.5, shiftX: 15.5 },
  Lash: { x: 54, y: 10.5, shiftX: 21.5 },
  McGinnis: { x: 22, y: 17, shiftX: 35 },
  Mina: { x: 54, y: 16.5, shiftX: 14 },
  Mirage: { x: 65, y: 16.5, shiftX: 23.5 },
  'Mo & Krill': { x: 100, y: 25.5, shiftX: 3.5 },
  Paige: { x: 42, y: 18, shiftX: 31.5 },
  Paradox: { x: 59, y: 18, shiftX: 3.5 },
  Pocket: { x: 61, y: 12.5, shiftX: 10.5 },
  Rem: { x: 55, y: 25, shiftX: 29 },
  Seven: { x: 57, y: 12.5, shiftX: 18.5 },
  Shiv: { x: 68, y: 7.5, shiftX: 0.5 },
  Silver: { x: 55, y: 21, shiftX: 21.5 },
  Sinclair: { x: 61, y: 12, shiftX: 17.5 },
  Venator: { x: 55, y: 10, shiftX: 1 },
  Victor: { x: 45, y: 9.5, shiftX: 28 },
  Vindicta: { x: 83, y: 3.5, shiftX: 8.5 },
  Viscous: { x: 72, y: 9, shiftX: 14.5 },
  Vyper: { x: 48, y: 22.5, shiftX: 22 },
  Warden: { x: 55, y: 15.5, shiftX: 24 },
  Wraith: { x: 56, y: 20, shiftX: 32.5 },
  Yamato: { x: 56, y: 11.5, shiftX: 29.5 },
};

const DEFAULT_FACE_POSITION: Required<HeroFacePosition> = { x: 55, y: 18, shiftX: 0 };

export function getHeroFacePosition(name: string | null | undefined): Required<HeroFacePosition> {
  const position = name ? HERO_FACE_POSITION[name] : undefined;
  return position ? { shiftX: 0, ...position } : DEFAULT_FACE_POSITION;
}

/**
 * Inline style for the SIDEBAR active-card hero backdrop: the object-position
 * crop plus the shiftX horizontal slide (a margin so it stays a percentage of
 * the card width). It can push the image past the card edge on purpose,
 * leaving blank card background. Other surfaces intentionally do not use this:
 * they pair the x crop percent with their own hardcoded y.
 */
export function getSidebarHeroImageStyle(name: string | null | undefined): CSSProperties {
  const { x, y, shiftX } = getHeroFacePosition(name);
  const style: CSSProperties = { objectPosition: `${x}% ${y}%` };
  if (shiftX) style.marginLeft = `${shiftX}%`;
  return style;
}

/**
 * Known hero names — drives fuzzy matching for sound/voice mods whose titles
 * tend to mention a hero (e.g. "Drifter ult replacement", "Pocket - VO").
 *
 * Sourced from @grimoire/social-types/heroes so the Worker and client share
 * one roster; adding a new Deadlock hero only requires updating that file.
 * Re-exported here so existing callers (`import { HERO_NAMES } from
 * './lockerUtils'`) keep working.
 */
export const HERO_NAMES = SHARED_HERO_NAMES;
export const HERO_ALIASES = SHARED_HERO_ALIASES;

/**
 * Display-name aliases that collapse roster duplicates to one canonical label.
 * The shared roster carries both "Doorman" (GameBanana's category name, the one
 * wired into every client-side map: face position, stats id, sound codename)
 * and "The Doorman" (the deadlock-api roster name, appended later with the
 * "Old Gods, New Blood" batch). They are the same hero, so the tag menu shows a
 * single "Doorman". Kept client-side only: the shared roster and server-side
 * inference are untouched.
 *
 * "RatKing" is GameBanana's Skins category name for Rat King. buildHeroList
 * canonicalizes through here so the Locker card, assets and codename lookups
 * all see the roster name.
 */
const HERO_DISPLAY_ALIASES: Readonly<Record<string, string>> = {
  'the doorman': 'Doorman',
  ratking: 'Rat King',
};

/** Canonical display name for a hero, collapsing roster duplicates (see above). */
export function canonicalHeroName(name: string | undefined | null): string {
  if (!name) return '';
  const label = name.replace(/\s+/g, ' ').trim();
  return HERO_DISPLAY_ALIASES[label.toLowerCase()] ?? label;
}

/**
 * The hero roster for tag-menu display: canonicalized (duplicates collapsed),
 * de-duplicated, and alphabetized. The Locker tag menu sorts its own roster
 * (built from GameBanana categories), so the Installed menu uses this to match.
 */
export const HERO_NAMES_SORTED: readonly string[] = Array.from(
  new Set(SHARED_HERO_NAMES.map(canonicalHeroName))
).sort((a, b) => a.localeCompare(b));

export const DEFAULT_SIDEBAR_HERO = HERO_NAMES_SORTED[0] ?? 'Abrams';

/**
 * Resolve the background descriptor for a launcher / sidebar surface, applying
 * defaults so callers never deal with `undefined` (issue: unify launcher
 * backgrounds). One place owns the per-surface fallback rules:
 *
 * - When `appearanceBackgrounds[surface]` is set, use it verbatim.
 * - `activeTab` otherwise migrates the legacy `sidebarHeroHighlight` field:
 *   null/'' -> none, a hero name -> that hero, undefined -> the default hero.
 *   (So existing installs keep the highlight they already chose.)
 * - The launch buttons and volume popup otherwise default to their built-in art.
 */
export function resolveAppearanceBg(
  settings: AppSettings | null | undefined,
  surface: AppearanceSurface,
): AppearanceBg {
  const explicit = settings?.appearanceBackgrounds?.[surface];
  if (explicit) return explicit;

  if (surface === 'activeTab') {
    const legacy = settings?.sidebarHeroHighlight;
    if (legacy === null || legacy === '') return { kind: 'none' };
    if (legacy) return { kind: 'hero', hero: legacy };
    return { kind: 'hero', hero: DEFAULT_SIDEBAR_HERO };
  }

  return { kind: 'default' };
}

/**
 * Infer the Deadlock hero associated with a mod title. Re-exported from the
 * shared package; see @grimoire/social-types/heroes for the matcher details.
 */
export const inferHeroFromTitle = sharedInferHeroFromTitle;

export type LockerSkin = {
  key: string;
  primary: Mod;
  variants: Mod[];
  enabledVariants: Mod[];
};

export function heroAssetBaseName(name: string): string {
  return name.trim().replace(/\s+/g, '_');
}

export function heroIconAssetName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function getHeroRenderPath(name: string): string {
  return getAssetPath(`/locker/heroes/${heroAssetBaseName(name)}_Render.png`);
}

export function getHeroNamePath(name: string): string {
  return getAssetPath(`/locker/names/${heroAssetBaseName(name)}_name.png`);
}

const heroChipIconPathCache = new Map<string, string>();

export function getHeroChipIconPath(name: string): string {
  const cached = heroChipIconPathCache.get(name);
  if (cached !== undefined) return cached;
  const resolved = getAssetPath(`/heroes/chip-icons/${heroIconAssetName(canonicalHeroName(name))}.png`);
  heroChipIconPathCache.set(name, resolved);
  return resolved;
}

export function getHeroWikiUrl(name: string): string {
  return `https://deadlock.wiki/File:${heroAssetBaseName(name)}_Render.png`;
}

export function findCategoryByName(
  nodes: GameBananaCategoryNode[],
  name: string
): GameBananaCategoryNode | null {
  for (const node of nodes) {
    if (node.name.toLowerCase() === name.toLowerCase()) {
      return node;
    }
    if (node.children) {
      const match = findCategoryByName(node.children, name);
      if (match) return match;
    }
  }
  return null;
}

export function buildHeroList(categories: GameBananaCategoryNode[]): HeroCategory[] {
  const skins = findCategoryByName(categories, 'Skins');
  if (!skins?.children) return [];
  const descendantIds = (nodes: GameBananaCategoryNode[]): number[] =>
    nodes.flatMap((node) => [node.id, ...descendantIds(node.children ?? [])]);
  return skins.children.map((child) => ({
    id: child.id,
    name: canonicalHeroName(child.name),
    iconUrl: child.iconUrl,
    descendantCategoryIds: descendantIds(child.children ?? []),
  }));
}

/**
 * Every Skins category id (a hero and all of its subcategories) mapped to the
 * hero's canonical name. A skin filed under Viscous > Faithful/Vanilla+ records
 * the subcategory as its categoryId and categoryName, so neither names the hero.
 */
export function buildHeroByCategoryId(categories: GameBananaCategoryNode[]): Map<number, string> {
  const heroes = new Map<number, string>();
  for (const hero of findCategoryByName(categories, 'Skins')?.children ?? []) {
    const name = canonicalHeroName(hero.name);
    for (const id of categorySubtreeIds(hero)) heroes.set(id, name);
  }
  return heroes;
}

/** Hero of a Mod-section skin by its category id. Sound and Wip category ids
 *  come from other trees and may collide with a Skins id. */
export function skinCategoryHero(
  mod: Pick<Mod, 'sourceSection' | 'categoryId'>,
  heroByCategoryId: ReadonlyMap<number, string> | undefined
): string | undefined {
  if (mod.sourceSection !== 'Mod' || mod.categoryId === undefined) return undefined;
  return heroByCategoryId?.get(mod.categoryId);
}

/**
 * True when a buildHeroList result lacks a roster hero: the category tree was
 * cached before GameBanana added that hero's Skins category. An empty list
 * (tree unavailable) is not a miss.
 */
export function heroListMissesRoster(heroes: readonly HeroCategory[]): boolean {
  if (heroes.length === 0) return false;
  const listed = new Set(heroes.map((hero) => hero.name));
  return HERO_NAMES_SORTED.some((name) => !listed.has(name));
}

export function isLockerManagedMod(mod: Mod): boolean {
  // The Locker cosmetics VPK (applied hero cards) and the Locker sound VPK
  // (applied per-ability sounds) are managed artifacts, never hero skin cards
  // in their own right.
  if (mod.lockerCosmetics) return false;
  if (mod.lockerSounds) return false;

  // Sounds stay in the Sounds list even when they have resolved hero identities.
  const selectedSkins = mod.tagOverrides?.base?.some(label => label.toLowerCase() === 'skins');
  if (mod.sourceSection === 'Sound' && !selectedSkins) return false;
  if (mod.tagOverrides?.base !== undefined) {
    if (mod.tagOverrides.base.some(label => label.toLowerCase() === 'sounds')) return false;
    if (!mod.tagOverrides.base.some(label => label.toLowerCase() === 'skins') && modHeroNames(mod).length === 0) return false;
  }

  // Hero-tagged WiPs and custom local files share the skin list.
  if (mod.sourceSection !== 'Mod' && modHeroNames(mod).length === 0 && !selectedSkins) return false;

  const lower = mod.fileName.toLowerCase();
  // Leftover preset VPKs from the removed Midnight Mina variants feature
  // (pre-rework sts_midnight_mina). Not hero skin cards.
  if (lower.startsWith('clothing_preset_')) return false;
  if (lower.includes('sts_midnight_mina_') && !lower.includes('textures')) return false;

  return true;
}

/**
 * GameBanana Sound subcategories that aren't per-hero. Killsounds and music
 * stingers play across the whole match, announcer/UI sounds are global UX.
 * These belong on Installed but would just sit in the Locker's "Unassigned"
 * bucket forever (no hero to tag), so we drop them at the eligibility check
 * instead. Lowercased for case-insensitive compare.
 */
const GLOBAL_SOUND_CATEGORIES: ReadonlySet<string> = new Set([
  'killsounds',
  'in-game music',
  'music',
  'announcer',
  'ui',
  'ui sounds',
  'misc',
]);

/**
 * Sound-section equivalent of isLockerManagedMod. Drops Sound mods whose
 * GameBanana category is one of the global (non-hero) buckets — see
 * GLOBAL_SOUND_CATEGORIES. Hero-specific subcategories (Abilities, VOs,
 * etc.) flow through.
 */
export function isLockerManagedSound(mod: Mod): boolean {
  if (mod.tagOverrides?.base !== undefined) {
    if (mod.tagOverrides.base.some(label => label.toLowerCase() === 'skins')
      && !mod.tagOverrides.base.some(label => label.toLowerCase() === 'sounds')) return false;
    return mod.tagOverrides.base.some(label => label.toLowerCase() === 'sounds')
      || mod.sourceSection === 'Sound' && modHeroNames(mod).length > 0;
  }
  if (mod.sourceSection !== 'Sound') return false;
  // Resolved heroes retain their Sounds placement even under a broad category.
  if (modHeroNames(mod).length > 0) return true;
  const category = mod.categoryName?.trim().toLowerCase();
  if (category && GLOBAL_SOUND_CATEGORIES.has(category)) return false;
  return true;
}

/** Main resolves category-derived and explicit classifications consistently. */
export function getEffectiveGlobalType(mod: Pick<Mod, 'globalType' | 'propTypes' | 'globalTypeSource' | 'gameBananaId' | 'sourceSection' | 'categoryName' | 'lockerHeroes' | 'lockerHero' | 'lockerHeroSource' | 'tagOverrides'>): GlobalModType | undefined {
  if (mod.propTypes?.length) return mod.propTypes[0];
  const heroes = modHeroNames(mod);
  const type = mod.tagOverrides?.base !== undefined
    ? mod.tagOverrides.base.map(baseTagGlobalType).find(type => type !== undefined && !generalPropModel(type))
    : mod.propTypes?.[0] ?? mod.globalType ?? resolveInstalledGeneralType(mod, undefined, heroes);
  if (type && (generalPropModel(type) || type === 'patron' || type === 'boxes')) return undefined;
  if (type === 'sounds' || type === 'killstreak-music') return heroes.length ? undefined : 'sounds';
  return type;
}

export function getEffectiveGlobalTypes(mod: Parameters<typeof getEffectiveGlobalType>[0]): GlobalModType[] {
  const tags = mod.tagOverrides?.base?.map(baseTagGlobalType).filter((type): type is GlobalModType =>
    !!type && type !== 'patron' && type !== 'boxes' && !generalPropModel(type) && (type !== 'sounds' || !modHeroNames(mod).length));
  const type = getEffectiveGlobalType({ ...mod, propTypes: undefined });
  return [...new Set([...(mod.propTypes ?? []), ...(tags ?? (type ? [type] : []))])];
}

/** The effective set is supplied by main; legacy local hero tags remain usable. */
export function modHeroNames(mod: Pick<Mod, 'lockerHeroes' | 'lockerHero' | 'tagOverrides'>): string[] {
  return [...new Set((mod.tagOverrides?.heroes ?? mod.lockerHeroes ?? (mod.lockerHero ? [mod.lockerHero] : []))
    .map(name => canonicalHeroName(name.trim())).filter(Boolean))];
}

/**
 * Grouping key for a Locker skin card. GameBanana mods group by submission id;
 * locally imported multi-VPK archives group by their minted local group id (see
 * variantGroupKey in lib/variantGroups.ts, the shared grouping authority). A
 * standalone local mod falls back to its own id, which is volatile across
 * rescans but never groups it with anything else. The three prefixes are
 * deliberately distinct so the namespaces cannot collide.
 */
export function getLockerSkinKey(mod: Mod): string {
  if (mod.localGroupId) {
    return `localgroup:${mod.localGroupId}`;
  }
  if (typeof mod.gameBananaId === 'number' && mod.gameBananaId > 0) {
    return `gamebanana:${mod.gameBananaId}`;
  }
  return `mod:${mod.id}`;
}

/**
 * Global load-order rank of a mod: lower = higher priority (loads as pak01,
 * wins file conflicts). With overflow folders the pakNN (mod.priority) repeats
 * per folder, so we fold in the folder index from metaKey (addons{N}/...) to
 * get a single monotonic order. Base citadel/addons (and disabled) is folder 0,
 * addons1 is 1, etc. Mirrors the formula used by the Installed page so reorder
 * math stays consistent across both surfaces.
 */
export function modLoadOrder(mod: Mod): number {
  // The priority root (citadel/grimoire) is the FIRST Game line in the
  // canonical SearchPaths block, so it outranks every addons folder. Ranking it
  // -1 is what makes a Global mod sort ahead of pak01 in the base folder. Keep
  // in step with addonFolderIndex in electron/main/services/mods.ts, which
  // applies the same rule on the main-process side.
  if (mod.metaKey.startsWith('grimoire/')) return -100 + mod.priority;
  const match = mod.metaKey.match(/^addons(\d+)\//);
  const folderIndex = match ? parseInt(match[1], 10) : 0;
  return folderIndex * 100 + mod.priority;
}

/**
 * The "active" skin for a hero: the highest-priority enabled mod (lowest load
 * order, i.e. the one that wins file conflicts). Used to decide which skin's
 * chosen Locker image represents the hero on its card / detail backdrop
 * (issue #208). Returns undefined when nothing is enabled.
 */
export function activeLockerSkin(mods: Mod[]): Mod | undefined {
  return mods
    .filter((m) => m.enabled)
    .sort((a, b) => modLoadOrder(a) - modLoadOrder(b))[0];
}

export function groupLockerSkins(mods: Mod[]): LockerSkin[] {
  const bySkin = new Map<string, Mod[]>();
  for (const mod of mods) {
    const key = getLockerSkinKey(mod);
    const variants = bySkin.get(key) ?? [];
    variants.push(mod);
    bySkin.set(key, variants);
  }

  return Array.from(bySkin.entries())
    .map(([key, variants]) => {
      const sortedVariants = [...variants].sort((a, b) => a.priority - b.priority);
      const enabledVariants = sortedVariants.filter((variant) => variant.enabled);
      return {
        key,
        primary: enabledVariants[0] ?? sortedVariants[0],
        variants: sortedVariants,
        enabledVariants,
      };
    })
    .sort((a, b) => a.primary.priority - b.primary.priority);
}

export function countLockerSkins(mods: Mod[]): number {
  return new Set(mods.map(getLockerSkinKey)).size;
}

export { GLOBAL_MOD_TYPE_LABELS } from './categoryPaths';

export function globalModTypeLabel(type: GlobalModType, t: (key: string) => string): string {
  switch (type) {
    case 'patron': return t('locker.page.patrons');
    case 'hidden-king': return t('locker.page.hiddenKing');
    case 'archmother': return t('locker.page.archmother');
    case 'sinner': return t('locker.page.sinners');
    case 'boxes': return t('locker.page.boxes');
    case 'sounds': return t('locker.page.sounds');
    case 'soul-container':
      return t('locker.page.soulContainers');
    case 'spirit-urn':
      return t('locker.page.spiritUrns');
    case 'hideout':
      return t('locker.page.hideout');
    case 'icons':
      return t('locker.page.iconPacks');
    case 'hud':
      return t('locker.page.hud');
    case 'effects':
      return t('locker.page.effects');
    case 'animations':
      return t('locker.page.animations');
    case 'maps':
      return t('locker.page.maps');
    case 'announcer':
      return t('locker.page.announcer');
    case 'killstreak-music':
      return t('locker.page.sounds');
  }
}

/** Carousel/section order for the global types. */
export const GLOBAL_MOD_TYPE_ORDER: readonly GlobalModType[] = [
  'soul-container', 'spirit-urn', 'hidden-king', 'archmother', 'sinner', 'hideout', 'hud', 'animations', 'maps', 'sounds',
];

/**
 * Global types that are a single imported static prop shown with a live 3D
 * preview and treated as single-select (one in-game slot, so enabling one
 * disables the others of the same type). Soul containers and spirit urns both
 * override one prop model and share the GLB-import + 3D-tile treatment. Centralized
 * so the Locker UI branches (single-select toggle, 3D tile, content-stable key,
 * frosted glass, active badge) stay in sync across both types.
 */
export const PROP_CONTAINER_GLOBAL_TYPES: readonly GlobalModType[] = ['soul-container', 'spirit-urn'];

/** Whether a global type is an imported-prop container (soul container or urn). */
export function isPropContainerType(type: GlobalModType | undefined | null): boolean {
  return type === 'soul-container' || type === 'spirit-urn';
}

export type GlobalModGroups = Record<GlobalModType, Mod[]>;

/**
 * Bucket mods by their classified global type. Mods with no globalType (hero
 * cosmetics and anything that matched no signal) are simply omitted.
 *
 * Soul containers are single-select and shown with a live 3D preview, so their
 * bucket is sorted by name (stable, enabled-independent): toggling never
 * reshuffles the grid, and the active one is marked in place rather than jumped
 * to the top. Every other type keeps the enabled-first ordering (active mods
 * grouped at the top), since they allow multiple enabled at once.
 */
export function groupGlobalMods(mods: Mod[]): GlobalModGroups {
  const groups: GlobalModGroups = {
    'hidden-king': [],
    archmother: [],
    patron: [],
    sinner: [],
    boxes: [],
    sounds: [],
    'soul-container': [],
    'spirit-urn': [],
    hideout: [],
    icons: [],
    hud: [],
    effects: [],
    animations: [],
    maps: [],
    announcer: [],
    'killstreak-music': [],
  };
  for (const mod of mods) {
    for (const type of getEffectiveGlobalTypes(mod)) groups[type]?.push(mod);
  }
  for (const type of GLOBAL_MOD_TYPE_ORDER) {
    if (isPropContainerType(type)) {
      groups[type].sort((a, b) => a.name.localeCompare(b.name) || a.priority - b.priority);
    } else {
      groups[type].sort((a, b) => {
        if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
        return a.priority - b.priority;
      });
    }
  }
  return groups;
}

/** Total number of mods classified into any global type. */
export function countGlobalMods(mods: Mod[]): number {
  return mods.reduce((n, mod) => (getEffectiveGlobalType(mod) ? n + 1 : n), 0);
}

export function groupModsByCategory(mods: Mod[], heroList?: readonly HeroCategory[]) {
  const map = new Map<number, Mod[]>();
  const unassigned: Mod[] = [];

  // Build a lookup for hero names to IDs
  const heroNameToId = new Map<string, number>();
  const categoryToHeroId = new Map<number, number>();
  if (heroList) {
    for (const hero of heroList) {
      heroNameToId.set(hero.name.toLowerCase(), hero.id);
      categoryToHeroId.set(hero.id, hero.id);
      for (const id of hero.descendantCategoryIds ?? []) {
        categoryToHeroId.set(id, hero.id);
      }
    }
  }

  for (const mod of mods) {
    const heroIds = new Set<number>();
    for (const hero of modHeroNames(mod)) {
      const id = heroNameToId.get(hero.toLowerCase());
      if (id !== undefined) heroIds.add(id);
    }
    // Legacy callers can still supply a Mod-category identity before main has
    // resolved it. Sound/WiP IDs belong to separate trees and never map here.
    if (mod.tagOverrides?.heroes === undefined && mod.lockerHeroes === undefined && heroIds.size === 0
      && (mod.sourceSection ?? 'Mod') === 'Mod' && mod.categoryId !== undefined) {
      const id = heroList?.length ? categoryToHeroId.get(mod.categoryId) : mod.categoryId;
      if (id !== undefined) heroIds.add(id);
    }
    if (heroIds.size === 0) {
      unassigned.push(mod);
      continue;
    }
    for (const id of heroIds) {
      if (!map.has(id)) map.set(id, []);
      map.get(id)!.push(mod);
    }
  }

  return { map, unassigned };
}

/** Display order only: active mods keep their order, then favorites, then the rest. */
export function sortLockerMods<T>(items: readonly T[], options: {
  favorites: ReadonlySet<string>;
  keyOf: (item: T) => string;
  isActive: (item: T) => boolean;
}): T[] {
  const { favorites, keyOf, isActive } = options;
  return [...items].sort((left, right) => {
    const leftActive = isActive(left), rightActive = isActive(right);
    if (leftActive || rightActive) return Number(rightActive) - Number(leftActive);
    return Number(favorites.has(keyOf(right))) - Number(favorites.has(keyOf(left)));
  });
}

/** Keep hero controls beside the art until their usable minimum obscures half of it. */
export function lockerHeroOptionsWidth(areaWidth: number, imageWidth: number, minimumWidth: number): number {
  const visibleImage = Math.min(areaWidth, imageWidth);
  if (areaWidth <= 0 || visibleImage <= 0) return Math.max(0, areaWidth);
  const imageLeft = areaWidth - visibleImage;
  const preferred = imageLeft + visibleImage * 0.2;
  let width = Math.max(minimumWidth, Math.min(preferred, areaWidth * 0.38));
  if (width > preferred) width = Math.max(minimumWidth, areaWidth * 0.3);
  // Keep near-cap layouts consistent across small differences in artwork aspect ratio.
  if (width >= areaWidth * 0.35 && width <= areaWidth * 0.38) width = areaWidth * 0.38;
  return width - imageLeft >= visibleImage * 0.5 ? areaWidth : Math.min(areaWidth, width);
}
