import { type ModEntry } from '../../lib/modEntries';
import type { Mod } from '../../types/mod';

export function isComplockEntry(entry: ModEntry) {
  return entry.kind === 'single' ? !!entry.mod.complock : entry.variants.every(mod => mod.complock);
}

/** Group after filtering, leaving the library index and physical load order
 * intact. Multi-select still gets individual file targets. */
export function collectComplockEntries(entries: { visibleEnabled: ModEntry[]; visibleDisabled: ModEntry[] }, selectMode: boolean) {
  const components: Mod[] = [];
  const partition = (rows: ModEntry[]) => {
    if (selectMode || !rows.some(isComplockEntry)) return rows;
    return rows.filter(entry => {
      if (!isComplockEntry(entry)) return true;
      if (entry.kind === 'single') components.push(entry.mod);
      else components.push(...entry.variants);
      return false;
    });
  };
  return { visibleEnabled: partition(entries.visibleEnabled), visibleDisabled: partition(entries.visibleDisabled), components };
}
