import type { GameBananaCategoryNode } from '../../types/gamebanana';
import type { Mod } from '../../types/mod';
import { visibleInstalledMods } from '../../lib/visibleMods';
import {
  buildHeroList,
  countLockerSkins,
  getEffectiveGlobalType,
  GLOBAL_MOD_TYPE_ORDER,
  groupGlobalMods,
  groupModsByCategory,
  isLockerManagedMod,
  isLockerManagedSound,
  modLoadOrder,
  type GlobalModGroups,
  type HeroCategory,
} from '../../lib/lockerUtils';
import { getManualOnlyShuffleKeys } from '../../lib/lockerRandomizer';

export interface LockerLibraryIndex {
  baseHeroList: HeroCategory[];
  heroNamesForColorSupport: string[];
  visibleMods: Mod[];
  excludedShuffleKeys: Set<string>;
  lockerMods: Mod[];
  lockerSounds: Mod[];
  globalGroups: GlobalModGroups;
  heroMods: ReturnType<typeof groupModsByCategory>;
  heroSounds: ReturnType<typeof groupModsByCategory>;
  priorityMods: Mod[];
  otherMods: Mod[];
  existingSoulImports: Mod[];
  existingUrnImports: Mod[];
  installedSkinCount: number;
  installedSoundCount: number;
  uniqueGlobalModCount: number;
  nonCursorGlobalTypeCount: number;
}

let cachedMods: readonly Mod[] | null = null;
let cachedCategories: readonly GameBananaCategoryNode[] | null = null;
let cachedResult: LockerLibraryIndex | null = null;

/**
 * Module-level cached derivation of Locker hero/global buckets so navigating
 * between Installed and Locker reuses the exact grouping over 1,000+ mods
 * without repeating hero-name inference and global-mod partitioning.
 */
export function getLockerLibraryIndex(
  mods: readonly Mod[],
  categories: readonly GameBananaCategoryNode[],
): LockerLibraryIndex {
  if (cachedResult && cachedMods === mods && cachedCategories === categories) {
    return cachedResult;
  }

  const baseHeroList = buildHeroList(categories as GameBananaCategoryNode[]);
  const heroNamesForColorSupport = Array.from(
    new Set(baseHeroList.map((hero) => hero.name))
  ).sort((a, b) => a.localeCompare(b));

  const visibleMods = visibleInstalledMods(mods as Mod[]);
  const excludedShuffleKeys = getManualOnlyShuffleKeys(visibleMods);
  const lockerMods: Mod[] = [];
  const lockerSounds: Mod[] = [];
  const priorityMods: Mod[] = [];
  const existingSoulImports: Mod[] = [];
  const existingUrnImports: Mod[] = [];

  for (const mod of visibleMods) {
    const globalType = getEffectiveGlobalType(mod);
    if (!globalType) {
      if (isLockerManagedMod(mod)) lockerMods.push(mod);
      if (isLockerManagedSound(mod)) lockerSounds.push(mod);
    }
    if (mod.priorityMod) priorityMods.push(mod);
    if (mod.enabled) {
      if (mod.globalType === 'soul-container') existingSoulImports.push(mod);
      else if (mod.globalType === 'spirit-urn') existingUrnImports.push(mod);
    }
  }

  priorityMods.sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    if (a.enabled) return modLoadOrder(a) - modLoadOrder(b);
    return a.name.localeCompare(b.name);
  });

  const globalGroups = groupGlobalMods(visibleMods);
  const heroMods = groupModsByCategory(lockerMods, baseHeroList);
  const heroSounds = groupModsByCategory(lockerSounds, baseHeroList);

  const assigned = new Set<string>();
  for (const list of heroMods.map.values()) {
    for (const mod of list) assigned.add(mod.id);
  }
  for (const list of heroSounds.map.values()) {
    for (const mod of list) assigned.add(mod.id);
  }
  const uniqueGlobalIds = new Set<string>();
  let nonCursorGlobalTypeCount = 0;
  for (const type of GLOBAL_MOD_TYPE_ORDER) {
    const bucket = globalGroups[type];
    if (bucket.length > 0) nonCursorGlobalTypeCount++;
    for (const mod of bucket) {
      assigned.add(mod.id);
      uniqueGlobalIds.add(mod.id);
    }
  }

  const otherMods: Mod[] = [];
  for (const mod of visibleMods) {
    if (!assigned.has(mod.id)) {
      otherMods.push(mod);
      uniqueGlobalIds.add(mod.id);
    }
  }
  for (const mod of priorityMods) {
    uniqueGlobalIds.add(mod.id);
  }
  if (priorityMods.length > 0) nonCursorGlobalTypeCount++;
  if (otherMods.length > 0) nonCursorGlobalTypeCount++;

  const result: LockerLibraryIndex = {
    baseHeroList,
    heroNamesForColorSupport,
    visibleMods,
    excludedShuffleKeys,
    lockerMods,
    lockerSounds,
    globalGroups,
    heroMods,
    heroSounds,
    priorityMods,
    otherMods,
    existingSoulImports,
    existingUrnImports,
    installedSkinCount: countLockerSkins(lockerMods),
    installedSoundCount: countLockerSkins(lockerSounds),
    uniqueGlobalModCount: uniqueGlobalIds.size,
    nonCursorGlobalTypeCount,
  };

  cachedMods = mods;
  cachedCategories = categories;
  cachedResult = result;
  return result;
}
