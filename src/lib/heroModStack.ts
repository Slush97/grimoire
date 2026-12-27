import { useMemo, useState } from 'react';
import { useAppStore } from '../stores/appStore';
import { useCategoryStore } from '../stores/categoryStore';
import type { Mod } from '../types/mod';
import type { HeroPoseSkinSource } from '../types/portrait';
import { nameMentionsHero } from './heroFilter';
import { canonicalHeroName, getEffectiveGlobalType, modHeroNames, modLoadOrder } from './lockerUtils';
import { visibleInstalledMods } from './visibleMods';

/** Each physical file is a layer, even when several belong to one Locker card.
 * Show the winning layer first. A successful asset scan is stronger evidence
 * than tags: mixed packs can have a General destination and a hero model. */
export function heroVisualMods(mods: readonly Mod[], hero: string, categories?: ReadonlyMap<number, string>): Mod[] {
  const name = canonicalHeroName(hero);
  if (!name) return [];
  const matches = (value?: string) => canonicalHeroName(value).toLowerCase() === name.toLowerCase();
  const mentions = (value: string) => nameMentionsHero(value, name);
  return visibleInstalledMods(mods).filter(mod => {
    if (mod.movementFx || mod.soulImport || mod.urnImport) return false;
    if (mod.skinEdit) return matches(mod.skinEdit.hero);
    if (mod.bodyModelHeroes) return mod.bodyModelHeroes.some(matches);
    if (mod.sourceSection === 'Sound' || getEffectiveGlobalType(mod)
      || mod.tagOverrides?.base?.some(tag => tag.toLowerCase() === 'sounds')) return false;
    if (mod.tagOverrides?.heroes) return mod.tagOverrides.heroes.some(matches);
    if (mod.merged?.sources.some(source => source.section !== 'Sound' && mentions(source.modName))) return true;
    const heroes = modHeroNames(mod);
    if (heroes.length) return heroes.some(matches);
    if (mod.detectedTags?.heroes.some(matches)) return true;
    if ((mod.sourceSection ?? 'Mod') === 'Mod' && mod.categoryId !== undefined) {
      const category = categories?.get(mod.categoryId);
      if (category) return matches(category);
    }
    return matches(mod.categoryName) || mentions(mod.name) || mentions(mod.sourceFileName ?? mod.fileName);
  }).sort((a, b) => modLoadOrder(a) - modLoadOrder(b) || a.metaKey.localeCompare(b.metaKey));
}

/** vpkmerge resolves collisions in favour of the LAST input. Slot numbers
 * restart in each search path, so use Locker's folder-aware rank throughout. */
export function sortedSkinSources(sources: readonly HeroPoseSkinSource[]): HeroPoseSkinSource[] {
  return [...new Map(sources.map(({ metaKey, priority }) => [metaKey, { metaKey, priority }])).values()]
    .sort((a, b) => b.priority - a.priority || a.metaKey.localeCompare(b.metaKey));
}

export function skinSourcesFor(mods: readonly Mod[]): HeroPoseSkinSource[] {
  return sortedSkinSources(mods.map(mod => ({ metaKey: mod.metaKey, priority: modLoadOrder(mod) })));
}

export function fallbackSkinMetaKey(sources: readonly HeroPoseSkinSource[]) {
  return sources.length > 1 ? sources.at(-1)?.metaKey : undefined;
}

/** Locker may only know about the tagged subset of the active outfit.
 * An explicit link to a disabled skin still opens that selection alone. */
export function initialSkinStack(available: readonly Mod[], equipped: HeroPoseSkinSource[], linked?: HeroPoseSkinSource[]) {
  if (!linked?.length) return equipped;
  const keys = new Set(linked.map(source => source.metaKey));
  const layers = available.filter(mod => keys.has(mod.metaKey));
  if (layers.length === keys.size && layers.every(mod => mod.enabled)) return equipped;
  return sortedSkinSources([...linked, ...skinSourcesFor(layers)]);
}

/** Follow content through slot repacks. Identical copies in two slots are
 * still separate choices in the picker. */
export function skinChoiceId(mod: Mod, available: readonly Mod[]) {
  return mod.sha256 && !available.some(other => other.metaKey !== mod.metaKey && other.sha256 === mod.sha256)
    ? mod.sha256 : mod.metaKey;
}

export function useHeroVisualMods(hero: string) {
  const mods = useAppStore(state => state.mods);
  const categories = useCategoryStore(state => state.heroByCategoryId);
  return useMemo(() => heroVisualMods(mods, hero, categories), [mods, hero, categories]);
}

/** A Locker link can supply an explicit starting look. Once the user selects
 * Use equipped, follow the live inventory. Never carry a choice to another actor. */
export function useHeroModStack(hero: string, linked?: HeroPoseSkinSource[]) {
  const available = useHeroVisualMods(hero);
  const [choice, setChoice] = useState<{ hero: string; ids?: string[] }>();
  if (choice && choice.hero !== hero) setChoice(undefined);
  const equipped = useMemo(() => skinSourcesFor(available.filter(mod => mod.enabled)), [available]);
  const sources = useMemo(() => {
    if (choice?.hero === hero) {
      const ids = choice.ids;
      return ids ? skinSourcesFor(available.filter(mod => ids.includes(skinChoiceId(mod, available)))) : equipped;
    }
    return initialSkinStack(available, equipped, linked);
  }, [choice, hero, equipped, available, linked]);
  function change(next: HeroPoseSkinSource[] | undefined) {
    const keys = next && new Set(next.map(source => source.metaKey));
    const ids = keys && available.filter(mod => keys.has(mod.metaKey)).map(mod => skinChoiceId(mod, available));
    setChoice({ hero, ids });
  }
  return { available, sources, equipped, change };
}
