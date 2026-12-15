import { describe, expect, it } from 'vitest';
import type { Mod } from '../../types/mod';
import { getInstalledLibraryIndex, matchesInstalledSourceFilter } from './installedLibraryIndex';
import { shouldHideQuickDelete } from './installedWindowing';

function makeMod(id: string, extra: Partial<Mod> = {}): Mod {
  return {
    id,
    name: id,
    fileName: `${id}.vpk`,
    path: `/addons/${id}.vpk`,
    metaKey: `${id}.vpk`,
    enabled: true,
    priority: 1,
    size: 1024,
    installedAt: '2026-06-01T00:00:00Z',
    ...extra,
  };
}

describe('installedLibraryIndex source filtering & quick-delete breakpoint', () => {
  const emptyTaxonomy = {
    heroByCategoryId: new Map<number, string>(),
    heroNames: [] as string[],
    pathsByModel: {},
  };

  it('includes imprinted local mods with retained GameBanana IDs under the local filter and matches localCount', () => {
    const mods: Mod[] = [
      makeMod('gb-mod', { gameBananaId: 1001, localImport: false }),
      makeMod('pure-local', { gameBananaId: undefined, localImport: true }),
      makeMod('imprinted-local', { gameBananaId: 2002, localImport: true, imprinted: true }),
      makeMod('grouped-local', { gameBananaId: 3003, localGroupId: 'grp-1' }),
    ];

    const index = getInstalledLibraryIndex(mods, emptyTaxonomy, []);
    expect(index.localCount).toBe(3);
    expect(index.gbCount).toBe(1);

    const localOnly = index.allEntries.filter((entry) => matchesInstalledSourceFilter(entry, ['local']));
    const gbOnly = index.allEntries.filter((entry) => matchesInstalledSourceFilter(entry, ['gamebanana']));
    const both = index.allEntries.filter((entry) => matchesInstalledSourceFilter(entry, ['gamebanana', 'local']));
    const none = index.allEntries.filter((entry) => matchesInstalledSourceFilter(entry, []));

    expect(localOnly).toHaveLength(index.localCount);
    expect(localOnly.map((e) => e.kind === 'single' ? e.mod.id : e.primary.id)).toEqual(
      expect.arrayContaining(['pure-local', 'imprinted-local', 'grouped-local']),
    );
    expect(gbOnly).toHaveLength(index.gbCount);
    expect(gbOnly.map((e) => e.kind === 'single' ? e.mod.id : e.primary.id)).toEqual(['gb-mod']);
    expect(both).toHaveLength(index.allEntries.length);
    expect(none).toHaveLength(0);
  });

  it('computes quick-delete visibility against card content width (cardWidth - 18 < 240)', () => {
    expect(shouldHideQuickDelete(0)).toBe(false);
    expect(shouldHideQuickDelete(240)).toBe(true);
    expect(shouldHideQuickDelete(257)).toBe(true);
    expect(shouldHideQuickDelete(258)).toBe(false);
    expect(shouldHideQuickDelete(300)).toBe(false);
  });
});
