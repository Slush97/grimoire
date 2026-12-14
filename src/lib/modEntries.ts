import type { GameBananaRemoval } from '../types/gamebanana';
import type { Mod } from '../types/mod';
import { canonicalHeroName, modLoadOrder } from './lockerUtils';
import { installedVariantGroupKey, isLocalMod } from './localVariantEligibility';
import { modPreferenceKey } from './disabledModPrefs';
import { getInstalledCardTaxonomy, installedTaxonomyTags, type InstalledTaxonomyContext } from './installedCardTaxonomy';

/**
 * Rows on the Installed page are either standalone mods or grouped files that
 * are variants of one mod (e.g. five preset VPKs from one skin pack, whether
 * they came from a GameBanana submission or a locally imported archive).
 * Grouped entries collapse to a single card; the picker modal handles
 * per-file enable, rename, and delete actions.
 */
export type ModEntry =
  | { kind: 'single'; mod: Mod; key: string }
  | {
      kind: 'group';
      /** Shared grouping key from variantGroupKey ("gb:123" / "local:<uuid>").
       *  The stable identity of the group across reconciles. */
      groupKey: string;
      /** Set only for GameBanana groups. Absent on local groups, which have no
       *  mod page to open and nothing to check for updates. */
      gameBananaId?: number;
      variants: Mod[];
      /** Enabled files in this group. Empty when the whole group is disabled. */
      enabledVariants: Mod[];
      /** First enabled variant in priority order, or null when every variant is disabled. */
      active: Mod | null;
      /** Mod we render visuals from (thumbnail, name, category). The first
       *  enabled file when any are enabled, else the first variant by priority. */
      primary: Mod;
      /** Sum of variant sizes — shown as the card's "size" field. */
      totalSize: number;
      key: string;
    };

function modEntryKey(mod: Mod): string {
  if (typeof mod.gameBananaId === 'number' && typeof mod.gameBananaFileId === 'number') {
    return `single:gb:${mod.gameBananaId}:${mod.gameBananaFileId}`;
  }
  if (mod.sha256) {
    return `single:sha:${mod.sha256}`;
  }
  return `single:local:${mod.name}:${mod.size}`;
}

export function buildModEntries(mods: Mod[]): ModEntry[] {
  const byGroup = new Map<string, Mod[]>();
  const singles: Mod[] = [];
  for (const m of mods) {
    const groupKey = installedVariantGroupKey(m);
    if (groupKey) {
      const arr = byGroup.get(groupKey) ?? [];
      arr.push(m);
      byGroup.set(groupKey, arr);
    } else {
      singles.push(m);
    }
  }
  // Singletons (only one mod for a given group key) collapse back to single
  // entries, except when its picker still owns a shared image gallery.
  for (const [groupKey, variants] of Array.from(byGroup.entries())) {
    if (variants.length === 1 && !variants[0].hasLocalGallery) {
      singles.push(variants[0]);
      byGroup.delete(groupKey);
    }
  }

  const entries: ModEntry[] = [];
  // The base key is content-derived (sha/gb) so a card keeps its React + dnd
  // identity across reconciles that churn a mod's id (file renames, overflow
  // moves). But two physically distinct installs can share the same content
  // (same VPK installed twice => same sha), which collides the key. Detect
  // those groups up front and disambiguate every member with its unique id, so
  // the suffix is deterministic regardless of array order while single-install
  // mods keep the bare content key.
  const baseKeyCounts = new Map<string, number>();
  for (const m of singles) {
    const base = modEntryKey(m);
    baseKeyCounts.set(base, (baseKeyCounts.get(base) ?? 0) + 1);
  }
  for (const m of singles) {
    const base = modEntryKey(m);
    const key = (baseKeyCounts.get(base) ?? 0) > 1 ? `${base}#${m.id}` : base;
    entries.push({ kind: 'single', mod: m, key });
  }
  for (const [groupKey, variants] of byGroup) {
    // Strict total ordering: enabled variants first in true load order (priority
    // root ahead of addons, base addons ahead of overflow), then disabled
    // variants by priority.
    const enabledOrder = (mod: Mod) => (mod.metaKey ? modLoadOrder(mod) : (mod.priorityMod ? -100 + mod.priority : mod.priority));
    variants.sort((a, b) => {
      const aKey = a.enabled ? enabledOrder(a) : Number.MAX_SAFE_INTEGER;
      const bKey = b.enabled ? enabledOrder(b) : Number.MAX_SAFE_INTEGER;
      if (aKey !== bKey) return aKey - bKey;
      return a.priority - b.priority;
    });
    const enabledVariants = variants.filter((v) => v.enabled);
    const active = enabledVariants[0] ?? null;
    const remoteOwner = enabledVariants.find(variant => !isLocalMod(variant))
      ?? variants.find(variant => !isLocalMod(variant));
    const primary = remoteOwner ?? enabledVariants[0] ?? variants[0];
    const totalSize = variants.reduce((sum, v) => sum + v.size, 0);
    // Keep downloaded provenance for mod-page affordances, even when an
    // imported attachment is the only enabled member.
    const gameBananaId =
      typeof primary.gameBananaId === 'number' && primary.gameBananaId > 0
        ? primary.gameBananaId
        : undefined;
    entries.push({
      kind: 'group',
      groupKey,
      gameBananaId,
      variants,
      enabledVariants,
      active,
      primary,
      totalSize,
      key: `group:${groupKey}`,
    });
  }
  return entries;
}

/** A group is considered "enabled" when at least one file is enabled. */
export function isEntryEnabled(entry: ModEntry): boolean {
  return entry.kind === 'single' ? entry.mod.enabled : entry.enabledVariants.length > 0;
}

/** Groups follow their first enabled file even when another file owns the artwork. */
export function entrySortPriority(entry: ModEntry): number {
  return modLoadOrder(entry.kind === 'single' ? entry.mod : entry.active ?? entry.primary);
}

/** Searchable display name for an entry (the visible card title). */
export function entryName(entry: ModEntry): string {
  return entry.kind === 'single' ? entry.mod.name : entry.primary.name;
}

/** Every string a search query may match this entry on. A group collapses many
 *  files under one card that shows only the primary's name, so searching a
 *  non-primary variant's name (e.g. "Bunny Ivy" when the card title is "Coat
 *  Ivy") must still surface the card. Match against every variant's name plus
 *  its user label / file header / original filename. */
export function entrySearchText(entry: ModEntry): string {
  if (entry.kind === 'single') return entry.mod.name;
  return entry.variants
    .flatMap((v) => [v.name, v.variantLabel, v.fileDescription, v.sourceFileName])
    .filter((s): s is string => !!s)
    .join('\n');
}

/** The mod we read metadata from for filtering (matches the visual primary). */
export function entryPrimaryMod(entry: ModEntry): Mod {
  return entry.kind === 'single' ? entry.mod : entry.primary;
}

/** The file a details view opens on. For a group that is a variant flagged
 *  for update when there is one, so its update state and actions are what the
 *  view shows (the primary may be current while a sibling is stale). */
export function entryDetailsAnchor(entry: ModEntry, isFlagged: (modId: string) => boolean): Mod {
  if (entry.kind === 'single') return entry.mod;
  return entry.variants.find((variant) => isFlagged(variant.id)) ?? entry.primary;
}

/** Most recent install time across an entry's files (ISO string, so it sorts
 *  lexically = chronologically). Groups use their newest variant so a freshly
 *  downloaded file pulls the whole card to the top of "Recently added". */
export function entryInstalledAt(entry: ModEntry): string {
  if (entry.kind === 'single') return entry.mod.installedAt;
  return entry.variants.reduce(
    (latest, v) => (v.installedAt > latest ? v.installedAt : latest),
    entry.variants[0]?.installedAt ?? ''
  );
}

/** Bytes on disk across every file the card stands for (the size it shows). */
export function entrySize(entry: ModEntry): number {
  return entry.kind === 'single' ? entry.mod.size : entry.totalSize;
}

/** A group exposes local-only controls only when every file is locally imported. */
export function entryIsLocal(entry: ModEntry): boolean {
  return entry.kind === 'single' ? isLocalMod(entry.mod) : entry.variants.every(isLocalMod);
}

/** Why an entry's GameBanana page is gone, if the update check found it so.
 *  A group's variants share one page, so the first hit speaks for all. */
export function entryRemoval(
  entry: ModEntry,
  removedById: ReadonlyMap<string, GameBananaRemoval>,
): GameBananaRemoval | undefined {
  if (entry.kind === 'single') return removedById.get(entry.mod.id);
  for (const variant of entry.variants) {
    const removal = removedById.get(variant.id);
    if (removal) return removal;
  }
  return undefined;
}

export function entryHeroNames(entry: ModEntry, context?: InstalledTaxonomyContext): string[] {
  const mods = entry.kind === 'single' ? [entry.mod] : entry.variants;
  return Array.from(new Set(
    mods.flatMap((mod) => getInstalledCardTaxonomy(mod, context).heroNames)
  ));
}

export interface EntrySwapTarget { key: string; name: string; heroNames: string[] }

/** Match disabled cards to enabled cards using the same resolved hero tags.
 * Disabled variants cannot make an enabled group eligible for another hero. */
export function buildEntrySwapTargets(entries: readonly ModEntry[], context?: InstalledTaxonomyContext): Map<string, EntrySwapTarget[]> {
  const byHero = new Map<string, EntrySwapTarget[]>();
  for (const entry of entries) {
    const enabled = entry.kind === 'single' ? [entry.mod].filter(mod => mod.enabled) : entry.enabledVariants;
    const heroes = new Map(enabled.flatMap(mod => getInstalledCardTaxonomy(mod, context).heroNames)
      .map(hero => { const name = canonicalHeroName(hero); return [name.toLowerCase(), name]; }));
    const target = { key: entry.key, name: entryName(entry), heroNames: [...heroes.values()] };
    for (const hero of heroes.keys()) {
      const matches = byHero.get(hero) ?? [];
      matches.push(target);
      byHero.set(hero, matches);
    }
  }
  const targets = new Map<string, EntrySwapTarget[]>();
  for (const entry of entries) {
    if (isEntryEnabled(entry)) continue;
    const matches = new Map<string, EntrySwapTarget>();
    for (const hero of entryHeroNames(entry, context)) {
      for (const candidate of byHero.get(canonicalHeroName(hero).toLowerCase()) ?? []) {
        matches.set(candidate.key, candidate);
      }
    }
    if (matches.size) targets.set(entry.key, [...matches.values()]);
  }
  return targets;
}

export interface InstalledTag {
  key: string;
  label: string;
}

function modTags(mod: Mod, context?: InstalledTaxonomyContext): InstalledTag[] {
  const taxonomy = getInstalledCardTaxonomy(mod, context);
  return installedTaxonomyTags(taxonomy, mod.sourceSection).map(label => ({ key: `tag:${label.toLowerCase()}`, label }));
}

export function entryTags(entry: ModEntry, context?: InstalledTaxonomyContext): InstalledTag[] {
  const mods = entry.kind === 'single' ? [entry.mod] : entry.variants;
  return [...new Map(mods.flatMap(mod => modTags(mod, context)).map(tag => [tag.key, tag])).values()];
}

export function isEntryPriority(entry: ModEntry): boolean {
  if (entry.kind === 'single') {
    return !!entry.mod.priorityMod || !!entry.mod.metaKey?.startsWith('grimoire/');
  }
  // For enabled groups, follow the active representative so priority classification
  // always agrees with entrySortPriority and load-order numbering even for legacy
  // mixed-placement submissions.
  if (entry.active) {
    return !!entry.active.priorityMod || !!entry.active.metaKey?.startsWith('grimoire/');
  }
  return entry.variants.some((variant) => !!variant.priorityMod || !!variant.metaKey?.startsWith('grimoire/'));
}

/**
 * Reorder one dragged group within a physical list of enabled mods without
 * disturbing the relative order of untouched mods (including interleaved
 * multi-variant groups). Moves only the dragged group's enabled files before
 * the target group's first enabled file (moving earlier) or after its last
 * enabled file (moving later).
 */
export function spliceDraggedGroupOrder(
  physicalOrder: readonly Mod[],
  movedIds: ReadonlySet<string>,
  targetIds: ReadonlySet<string>,
  placeAfter: boolean
): Mod[] {
  const moved = physicalOrder.filter((mod) => movedIds.has(mod.id));
  if (moved.length === 0) return [...physicalOrder];
  const remaining = physicalOrder.filter((mod) => !movedIds.has(mod.id));
  let insertIndex = -1;
  if (placeAfter) {
    for (let i = remaining.length - 1; i >= 0; i--) {
      if (targetIds.has(remaining[i].id)) {
        insertIndex = i + 1;
        break;
      }
    }
  } else {
    for (let i = 0; i < remaining.length; i++) {
      if (targetIds.has(remaining[i].id)) {
        insertIndex = i;
        break;
      }
    }
  }
  if (insertIndex === -1) return [...physicalOrder];
  const next = remaining.slice();
  next.splice(insertIndex, 0, ...moved);
  return next;
}

/**
 * Clamp a drag destination within the enabled section to the dragged entry's
 * own precedence band (Global priority-root vs ordinary addon roots). Global
 * mods always load before addons because citadel/grimoire sits ahead of
 * citadel/addons in gameinfo.gi, so dragging across the boundary pins the drop
 * to the band edge rather than attempting an impossible cross-root reorder.
 */
export function clampPriorityBandIndex(
  entries: readonly ModEntry[],
  oldIndex: number,
  newIndex: number
): number {
  if (oldIndex < 0 || oldIndex >= entries.length || newIndex < 0 || newIndex >= entries.length) {
    return newIndex;
  }
  const sourcePriority = isEntryPriority(entries[oldIndex]);
  let min = -1;
  let max = -1;
  for (let i = 0; i < entries.length; i++) {
    if (isEntryPriority(entries[i]) === sourcePriority) {
      if (min === -1) min = i;
      max = i;
    }
  }
  if (min === -1) return newIndex;
  return Math.min(Math.max(newIndex, min), max);
}

export function flattenEntries(entries: ModEntry[]): Mod[] {
  return entries.flatMap((entry) => (entry.kind === 'single' ? [entry.mod] : entry.variants));
}

export function entryRepresentativeId(entry: ModEntry): string {
  return entry.kind === 'single' ? entry.mod.id : (entry.active ?? entry.primary).id;
}

export function entryDisabledPreferenceKey(entry: ModEntry): string {
  return modPreferenceKey(entry.kind === 'single' ? entry.mod : entry.primary);
}

function entryFilesByEnabledState(entry: ModEntry, enabled: boolean): Mod[] {
  if (entry.kind === 'single') {
    return entry.mod.enabled === enabled ? [entry.mod] : [];
  }
  return entry.variants.filter((variant) => variant.enabled === enabled);
}

// Only enabled mods hold pakNN load-order slots; disabled mods live in
// .disabled/ with free-form names and aren't loaded by the game. Compacting
// covers the enabled mods alone (reorderMods ignores disabled ids anyway) and
// orders them by global load order so overflow-folder mods stay after base ones.
export function buildCompactPriorityOrder(entries: ModEntry[]): Mod[] {
  return entries
    .map((entry) => {
      const files = entryFilesByEnabledState(entry, true);
      const priority = files.length > 0
        ? Math.min(...files.map(modLoadOrder))
        : Number.POSITIVE_INFINITY;
      return { files, priority };
    })
    .filter(({ files }) => files.length > 0)
    .sort((a, b) => a.priority - b.priority)
    .flatMap(({ files }) => files);
}
