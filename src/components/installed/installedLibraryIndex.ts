import {
  buildCompactPriorityOrder,
  buildModEntries,
  entryDisabledPreferenceKey,
  entryIsLocal,
  entryName,
  entrySearchText,
  entrySortPriority,
  isEntryEnabled,
  type EntrySwapTarget,
  type InstalledTag,
  type ModEntry,
} from '../../lib/modEntries';
import {
  defaultInstalledTagOrder,
  getInstalledCardTaxonomy,
  getInstalledGroupTaxonomy,
  installedTaxonomyTags,
  sortInstalledTags,
  type InstalledCardTaxonomy,
  type InstalledTaxonomyContext,
} from '../../lib/installedCardTaxonomy';
import { gameBananaCategoryLabel } from '../../lib/gameBananaCategories';
import { sortInstalledEntries, type InstalledSortMode } from '../../lib/installedSort';
import { createDisabledEntryComparator } from '../../lib/disabledModPrefs';
import type { TFunction } from 'i18next';
import { installedDoorStuckTarget, installedHeroPreviewTarget } from '../../lib/installedSkinTarget';
import { installedMotionTarget } from '../../lib/installedMotionPreview';
import { installedPropTarget } from '../../lib/installedPropPreview';
import { canonicalHeroName, modLoadOrder } from '../../lib/lockerUtils';
import { isImprintPending } from '../../lib/imprintPending';
import { visibleInstalledMods } from '../../lib/visibleMods';
import { customTagsForMods, type InstalledCustomTag } from '../../stores/installedTagsStore';
import type { Mod } from '../../types/mod';

export type PrecomputedCardTaxonomy = ReturnType<typeof getInstalledGroupTaxonomy>;
export type PrecomputedDoorStuckTarget = ReturnType<typeof installedDoorStuckTarget>;

const EMPTY_PREVIEW_KEYS: readonly string[] = [];

export interface EntryFacetMeta {
  heroNames: string[];
  tags: InstalledTag[];
  searchTextLower: string;
  cardTaxonomy: PrecomputedCardTaxonomy;
  doorStuckTarget: PrecomputedDoorStuckTarget;
  previewKeys: readonly string[];
}

export interface RawTagOption {
  key: string;
  label: string;
  count: number;
  custom?: boolean;
}

export interface InstalledLibraryIndex {
  visibleMods: Mod[];
  unknownMods: Mod[];
  pendingImprintCount: number;
  allEntries: ModEntry[];
  enabledEntries: ModEntry[];
  disabledEntries: ModEntry[];
  entryFacetMeta: ReadonlyMap<string, EntryFacetMeta>;
  swapTargets: ReadonlyMap<string, EntrySwapTarget[]>;
  compactOrder: Mod[];
  localCount: number;
  gbCount: number;
  heroOptions: { name: string; count: number }[];
  rawTagOptions: RawTagOption[];
  enabledByLoadOrder: Mod[];
  priorityByLoadOrder: Mod[];
  numberedByLoadOrder: Mod[];
  priorityPositionById: ReadonlyMap<string, number>;
  loadPositionById: ReadonlyMap<string, number>;
}

interface CacheKey {
  mods: readonly Mod[];
  heroByCategoryId: InstalledTaxonomyContext['heroByCategoryId'];
  heroNames: InstalledTaxonomyContext['heroNames'];
  pathsByModel: InstalledTaxonomyContext['pathsByModel'];
  customTags: readonly InstalledCustomTag[];
  tagOrder: readonly string[];
}

let cachedKey: CacheKey | null = null;
let cachedValue: InstalledLibraryIndex | null = null;

export function isPriorityMod(m: Mod): boolean {
  return !!m.priorityMod || m.metaKey.startsWith('grimoire/');
}

/** Shared source-filter predicate matching localCount/gbCount via entryIsLocal. */
export function matchesInstalledSourceFilter(
  entry: ModEntry,
  sourceSel: readonly ('gamebanana' | 'local')[],
): boolean {
  const allowLocal = sourceSel.includes('local');
  const allowGb = sourceSel.includes('gamebanana');
  if (allowLocal && allowGb) return true;
  if (!allowLocal && !allowGb) return false;
  return entryIsLocal(entry) ? allowLocal : allowGb;
}

/**
 * Single-pass derived index for the Installed page, cached across route switches
 * when neither the mod list, category taxonomy, nor custom tags have changed.
 * Calls `getInstalledCardTaxonomy` at most once per mod instead of across
 * separate facet, hero/tag option, and swap-target passes.
 */
export function getInstalledLibraryIndex(
  mods: readonly Mod[],
  taxonomyContext: InstalledTaxonomyContext,
  customTags: readonly InstalledCustomTag[],
  tagOrder: readonly string[] = [],
): InstalledLibraryIndex {
  if (
    cachedKey &&
    cachedValue &&
    cachedKey.mods === mods &&
    cachedKey.heroByCategoryId === taxonomyContext.heroByCategoryId &&
    cachedKey.heroNames === taxonomyContext.heroNames &&
    cachedKey.pathsByModel === taxonomyContext.pathsByModel &&
    cachedKey.customTags === customTags &&
    cachedKey.tagOrder === tagOrder
  ) {
    return cachedValue;
  }

  const visibleMods = visibleInstalledMods(mods as Mod[]);
  const unknownMods: Mod[] = [];
  for (const mod of mods) {
    if (mod.isUnknown) unknownMods.push(mod);
  }
  unknownMods.sort((a, b) => a.priority - b.priority);

  let pendingImprintCount = 0;
  const enabledByLoadOrder: Mod[] = [];
  for (const mod of visibleMods) {
    if (isImprintPending(mod)) pendingImprintCount += 1;
    if (mod.enabled) enabledByLoadOrder.push(mod);
  }
  enabledByLoadOrder.sort((a, b) => modLoadOrder(a) - modLoadOrder(b));

  const priorityByLoadOrder: Mod[] = [];
  const numberedByLoadOrder: Mod[] = [];
  for (const mod of enabledByLoadOrder) {
    if (isPriorityMod(mod)) priorityByLoadOrder.push(mod);
    else numberedByLoadOrder.push(mod);
  }
  const priorityPositionById = new Map<string, number>();
  for (let i = 0; i < priorityByLoadOrder.length; i++) {
    priorityPositionById.set(priorityByLoadOrder[i].id, i + 1);
  }
  const loadPositionById = new Map<string, number>();
  for (let i = 0; i < numberedByLoadOrder.length; i++) {
    loadPositionById.set(numberedByLoadOrder[i].id, i + 1);
  }

  const allEntries = buildModEntries(visibleMods);
  const enabledEntries: ModEntry[] = [];
  const disabledEntries: ModEntry[] = [];
  let localCount = 0;
  for (const entry of allEntries) {
    if (isEntryEnabled(entry)) enabledEntries.push(entry);
    else disabledEntries.push(entry);
    if (entryIsLocal(entry)) localCount += 1;
  }
  enabledEntries.sort((a, b) => entrySortPriority(a) - entrySortPriority(b));
  disabledEntries.sort((a, b) => entrySortPriority(a) - entrySortPriority(b));
  const compactOrder = buildCompactPriorityOrder(allEntries);

  // Compute taxonomy once per visible mod, then reuse it for facets, option
  // counts, card rendering, preview targets, and swap targets.
  const modTaxonomyByMod = new Map<Mod, InstalledCardTaxonomy>();
  for (const mod of visibleMods) {
    modTaxonomyByMod.set(mod, getInstalledCardTaxonomy(mod, taxonomyContext));
  }

  const entryFacetMeta = new Map<string, EntryFacetMeta>();
  const heroOptionMap = new Map<string, number>();
  const tagOptionMap = new Map<string, { label: string; count: number; custom?: boolean }>();
  for (const tag of customTags) {
    tagOptionMap.set(`custom:${tag.id}`, { label: tag.name, count: 0, custom: true });
  }

  const enabledSwapByHero = new Map<string, EntrySwapTarget[]>();
  const hasCustomTags = customTags.length > 0;
  const hasTagOrder = tagOrder.length > 0;

  for (const entry of allEntries) {
    const members = entry.kind === 'single' ? [entry.mod] : entry.variants;
    const representative = entry.kind === 'single' ? entry.mod : entry.primary;
    const previewMod = entry.kind === 'single' ? entry.mod : entry.enabledVariants[0] ?? entry.primary;

    // Deduplicated hero names and tags across entry members
    let heroNames: string[];
    const tagByKey = new Map<string, InstalledTag>();
    if (members.length === 1) {
      const tax = modTaxonomyByMod.get(members[0]) ?? getInstalledCardTaxonomy(members[0], taxonomyContext);
      heroNames = tax.heroNames;
      for (const label of installedTaxonomyTags(tax, members[0].sourceSection)) {
        const key = `tag:${label.toLowerCase()}`;
        if (!tagByKey.has(key)) tagByKey.set(key, { key, label });
      }
    } else {
      const heroSet = new Set<string>();
      for (const m of members) {
        const tax = modTaxonomyByMod.get(m) ?? getInstalledCardTaxonomy(m, taxonomyContext);
        for (const h of tax.heroNames) heroSet.add(h);
        for (const label of installedTaxonomyTags(tax, m.sourceSection)) {
          const key = `tag:${label.toLowerCase()}`;
          if (!tagByKey.has(key)) tagByKey.set(key, { key, label });
        }
      }
      heroNames = [...heroSet];
    }

    const assignedCustomTags = hasCustomTags ? customTagsForMods(customTags, members) : [];
    const tags: InstalledTag[] = [...tagByKey.values()];
    for (const ct of assignedCustomTags) {
      tags.push({ key: `custom:${ct.id}`, label: ct.name });
    }

    const baseCardTaxonomy = getInstalledGroupTaxonomy(representative, members, taxonomyContext, modTaxonomyByMod);
    let cardTaxonomy: PrecomputedCardTaxonomy;
    if (assignedCustomTags.length === 0 && !hasTagOrder) {
      cardTaxonomy = baseCardTaxonomy;
    } else {
      const sortedCardTags = sortInstalledTags([
        ...assignedCustomTags.slice().sort((a, b) => a.name.localeCompare(b.name)).map(tag => ({ key: `custom:${tag.id}`, label: tag.name })),
        ...baseCardTaxonomy.tags.map(label => ({ key: `tag:${label.toLowerCase()}`, label })),
      ], tagOrder);
      cardTaxonomy = { ...baseCardTaxonomy, tags: [...new Set(sortedCardTags.map(tag => tag.label))] };
    }

    const previewModHeroes = modTaxonomyByMod.get(previewMod)?.heroNames;
    const doorStuckTarget = installedDoorStuckTarget(previewMod, taxonomyContext, previewModHeroes);
    let previewKeysList: string[] | null = null;
    for (const variant of members) {
      const variantHeroes = modTaxonomyByMod.get(variant)?.heroNames;
      if (installedMotionTarget(variant) || installedHeroPreviewTarget(variant, taxonomyContext, variantHeroes) || installedPropTarget(variant)) {
        if (!previewKeysList) previewKeysList = [];
        previewKeysList.push(variant.metaKey);
      }
    }

    entryFacetMeta.set(entry.key, {
      heroNames,
      tags,
      searchTextLower: entrySearchText(entry).toLowerCase(),
      cardTaxonomy,
      doorStuckTarget,
      previewKeys: previewKeysList ?? EMPTY_PREVIEW_KEYS,
    });

    for (const heroName of heroNames) {
      heroOptionMap.set(heroName, (heroOptionMap.get(heroName) ?? 0) + 1);
    }
    for (const tag of tags) {
      const prev = tagOptionMap.get(tag.key);
      if (prev) prev.count += 1;
      else tagOptionMap.set(tag.key, { label: tag.label, count: 1 });
    }

    // Index enabled entries by their enabled members' canonical hero names for swap matching.
    const enabledMembers = entry.kind === 'single'
      ? (entry.mod.enabled ? [entry.mod] : [])
      : entry.enabledVariants;
    if (enabledMembers.length > 0) {
      const canonicalHeroes = new Map<string, string>();
      for (const m of enabledMembers) {
        const tax = modTaxonomyByMod.get(m) ?? getInstalledCardTaxonomy(m, taxonomyContext);
        for (const h of tax.heroNames) {
          const canon = canonicalHeroName(h);
          canonicalHeroes.set(canon.toLowerCase(), canon);
        }
      }
      if (canonicalHeroes.size > 0) {
        const target: EntrySwapTarget = {
          key: entry.key,
          name: entryName(entry),
          heroNames: [...canonicalHeroes.values()],
        };
        for (const lowerHero of canonicalHeroes.keys()) {
          let list = enabledSwapByHero.get(lowerHero);
          if (!list) {
            list = [];
            enabledSwapByHero.set(lowerHero, list);
          }
          list.push(target);
        }
      }
    }
  }

  const swapTargets = new Map<string, EntrySwapTarget[]>();
  if (enabledSwapByHero.size > 0) {
    for (const entry of disabledEntries) {
      const meta = entryFacetMeta.get(entry.key);
      if (!meta || meta.heroNames.length === 0) continue;
      const matches = new Map<string, EntrySwapTarget>();
      for (const hero of meta.heroNames) {
        const candidates = enabledSwapByHero.get(canonicalHeroName(hero).toLowerCase());
        if (!candidates) continue;
        for (const candidate of candidates) {
          matches.set(candidate.key, candidate);
        }
      }
      if (matches.size > 0) {
        swapTargets.set(entry.key, [...matches.values()]);
      }
    }
  }

  const heroOptions = Array.from(heroOptionMap, ([name, count]) => ({ name, count }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const rawTagOptions: RawTagOption[] = Array.from(tagOptionMap.entries())
    .map(([key, { label, count, custom }]) => ({ key, label, count, custom }));

  const result: InstalledLibraryIndex = {
    visibleMods,
    unknownMods,
    pendingImprintCount,
    allEntries,
    enabledEntries,
    disabledEntries,
    entryFacetMeta,
    swapTargets,
    compactOrder,
    localCount,
    gbCount: allEntries.length - localCount,
    heroOptions,
    rawTagOptions,
    enabledByLoadOrder,
    priorityByLoadOrder,
    numberedByLoadOrder,
    priorityPositionById,
    loadPositionById,
  };

  cachedKey = {
    mods,
    heroByCategoryId: taxonomyContext.heroByCategoryId,
    heroNames: taxonomyContext.heroNames,
    pathsByModel: taxonomyContext.pathsByModel,
    customTags,
    tagOrder,
  };
  cachedValue = result;
  return result;
}

let cachedTagOrder: {
  rawTagOptions: readonly RawTagOption[];
  t: TFunction;
  pathsByModel: InstalledTaxonomyContext['pathsByModel'];
  savedTagOrder: readonly string[];
  tagOptions: RawTagOption[];
  tagOrder: string[];
} | null = null;

export function getCachedInstalledTagOrder(
  rawTagOptions: readonly RawTagOption[],
  t: TFunction,
  pathsByModel: InstalledTaxonomyContext['pathsByModel'],
  savedTagOrder: readonly string[],
): { tagOptions: RawTagOption[]; tagOrder: string[] } {
  if (
    cachedTagOrder &&
    cachedTagOrder.rawTagOptions === rawTagOptions &&
    cachedTagOrder.t === t &&
    cachedTagOrder.pathsByModel === pathsByModel &&
    cachedTagOrder.savedTagOrder === savedTagOrder
  ) {
    return { tagOptions: cachedTagOrder.tagOptions, tagOrder: cachedTagOrder.tagOrder };
  }
  const tagOptions = rawTagOptions
    .map(({ key, label, count, custom }) => ({
      key,
      label: custom ? label : gameBananaCategoryLabel(label, t),
      count,
      custom,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const defaultTagOrder = defaultInstalledTagOrder(tagOptions, pathsByModel);
  const tagOrder = [...savedTagOrder, ...defaultTagOrder.filter(key => !savedTagOrder.includes(key))];
  cachedTagOrder = { rawTagOptions, t, pathsByModel, savedTagOrder, tagOptions, tagOrder };
  return { tagOptions, tagOrder };
}

let cachedUnfilteredVisible: {
  enabledEntries: readonly ModEntry[];
  disabledEntries: readonly ModEntry[];
  entryFacetMeta: ReadonlyMap<string, EntryFacetMeta>;
  sortMode: InstalledSortMode;
  includeEnabled: boolean;
  includeDisabled: boolean;
  disabledAlphabetical: boolean;
  disabledOrder: readonly string[];
  disabledFavorites: ReadonlySet<string>;
  visibleEnabled: ModEntry[];
  visibleDisabled: ModEntry[];
} | null = null;

export function getCachedUnfilteredVisibleEntries(params: {
  enabledEntries: ModEntry[];
  disabledEntries: ModEntry[];
  entryFacetMeta: ReadonlyMap<string, EntryFacetMeta>;
  taxonomyContext: InstalledTaxonomyContext;
  sortMode: InstalledSortMode;
  includeEnabled: boolean;
  includeDisabled: boolean;
  disabledAlphabetical: boolean;
  disabledOrder: readonly string[];
  disabledFavorites: ReadonlySet<string>;
}): { visibleEnabled: ModEntry[]; visibleDisabled: ModEntry[] } {
  if (
    cachedUnfilteredVisible &&
    cachedUnfilteredVisible.enabledEntries === params.enabledEntries &&
    cachedUnfilteredVisible.disabledEntries === params.disabledEntries &&
    cachedUnfilteredVisible.entryFacetMeta === params.entryFacetMeta &&
    cachedUnfilteredVisible.sortMode === params.sortMode &&
    cachedUnfilteredVisible.includeEnabled === params.includeEnabled &&
    cachedUnfilteredVisible.includeDisabled === params.includeDisabled &&
    cachedUnfilteredVisible.disabledAlphabetical === params.disabledAlphabetical &&
    cachedUnfilteredVisible.disabledOrder === params.disabledOrder &&
    cachedUnfilteredVisible.disabledFavorites === params.disabledFavorites
  ) {
    return {
      visibleEnabled: cachedUnfilteredVisible.visibleEnabled,
      visibleDisabled: cachedUnfilteredVisible.visibleDisabled,
    };
  }
  const sortActive = params.sortMode !== 'priority';
  const sortEntries = (entries: ModEntry[]) => sortInstalledEntries(
    entries,
    params.sortMode,
    (entry) => params.entryFacetMeta.get(entry.key)?.heroNames ?? [],
  );
  const visibleEnabled = params.includeEnabled
    ? (sortActive ? sortEntries(params.enabledEntries) : params.enabledEntries)
    : [];
  const defaultSortedDisabled = sortActive ? sortEntries(params.disabledEntries) : params.disabledEntries;
  const disabledDefaultIndex = new Map(
    defaultSortedDisabled.map((entry, index) => [entry.key, index]),
  );
  const visibleDisabled = params.includeDisabled
    ? [...defaultSortedDisabled].sort(createDisabledEntryComparator({
        favorites: params.disabledFavorites,
        manualOrder: sortActive || params.disabledAlphabetical ? [] : [...params.disabledOrder],
        keyOf: entryDisabledPreferenceKey,
        fallback: !sortActive && params.disabledAlphabetical
          ? (left, right) => entryName(left).localeCompare(entryName(right), undefined, { sensitivity: 'base' })
          : (left, right) => (disabledDefaultIndex.get(left.key) ?? 0) - (disabledDefaultIndex.get(right.key) ?? 0),
      }))
    : [];
  cachedUnfilteredVisible = {
    enabledEntries: params.enabledEntries,
    disabledEntries: params.disabledEntries,
    entryFacetMeta: params.entryFacetMeta,
    sortMode: params.sortMode,
    includeEnabled: params.includeEnabled,
    includeDisabled: params.includeDisabled,
    disabledAlphabetical: params.disabledAlphabetical,
    disabledOrder: params.disabledOrder,
    disabledFavorites: params.disabledFavorites,
    visibleEnabled,
    visibleDisabled,
  };
  return { visibleEnabled, visibleDisabled };
}

const entryKeysCache = new WeakMap<readonly ModEntry[], string[]>();

export function getCachedEntryKeys(entries: readonly ModEntry[]): string[] {
  const cached = entryKeysCache.get(entries);
  if (cached) return cached;
  const keys = entries.map((entry) => entry.key);
  entryKeysCache.set(entries, keys);
  return keys;
}
