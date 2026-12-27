// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { Mod } from '../types/mod';
import { fallbackSkinMetaKey, heroVisualMods, initialSkinStack, skinChoiceId, skinSourcesFor, sortedSkinSources } from './heroModStack';

function layer(metaKey: string, fields: Partial<Mod> = {}): Mod {
  return { id: metaKey, name: metaKey, fileName: metaKey, path: metaKey, metaKey, enabled: true,
    priority: 1, installedAt: '2026-11-01', size: 1234, ...fields };
}

describe('hero visual layers', () => {
  it('uses the actual model and material footprint for untagged, mixed and incorrectly tagged installs', () => {
    const green = layer('50', { name: 'Green Abrams', bodyModelHeroes: ['Abrams'], globalType: 'sounds' });
    const hat = layer('63', { name: 'Propeller Hat', bodyModelHeroes: ['Lash'], lockerHero: 'Ivy' });
    const general = layer('69', { bodyModelHeroes: ['Abrams', 'Lash'], enabled: false });
    const mods = [hat, general, green, layer('Lash voice', { bodyModelHeroes: [], lockerHero: 'Lash' })];
    expect(heroVisualMods(mods, 'Abrams')).toEqual([green, general]);
    expect(heroVisualMods(mods, 'lash')).toEqual([hat, general]);
    expect(heroVisualMods(mods, 'Ivy')).toEqual([]);
    expect(heroVisualMods(mods, '')).toEqual([]);
  });

  it('accepts canonical multi-hero tags, ancestors and legacy aliases, with exact title boundaries', () => {
    const mods = [
      layer('a', { lockerHeroes: ['Lash', '  THE DOORMAN '] }),
      layer('b', { categoryId: 3 }),
      layer('c', { categoryName: 'LASH' }),
      layer('d', { sourceFileName: 'albanian_lash-v3.vpk' }),
      layer('e', { detectedTags: { heroes: ['Lash'] } }),
      layer('f', { lockerHero: 'ratking' }),
      layer('g', { tagOverrides: { heroes: ['Lash'] }, lockerHeroes: ['Ivy'] }),
      layer('Flash'), layer('Slasher'), layer('Lash voice', { sourceSection: 'Sound' }),
      layer('Lash UI', { tagOverrides: { heroes: [] } }), layer('Lash', { lockerHeroes: ['Ivy'] }),
    ];
    expect(heroVisualMods(mods, 'Lash', new Map([[3, 'Lash']])).map(m => m.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'g']);
    expect(heroVisualMods(mods, 'Doorman')).toEqual([mods[0]]);
    expect(heroVisualMods(mods, 'Rat King')).toEqual([mods[5]]);
  });

  it('represents a merged pack once, including legacy manifests without a model scan', () => {
    const disabled = layer('hat.vpk', { name: 'Lash hat', enabled: false });
    const pack = layer('pack', { merged: { id: 'pack', createdAt: '', shareCode: '', sources: [
      { fileName: 'hat.vpk', modName: 'Lash hat', enabledAtMergeTime: true, priorityAtMergeTime: 8 },
      { fileName: 'voice.vpk', modName: 'Ivy', section: 'Sound', enabledAtMergeTime: false, priorityAtMergeTime: 9 },
    ] } });
    expect(heroVisualMods([disabled, pack], 'Lash')).toEqual([pack]);
    expect(heroVisualMods([disabled, pack], 'Ivy')).toEqual([]);
  });

  it('adds untagged equipped layers to Locker links and keeps deliberate disabled previews separate', () => {
    const body = layer('body', { priority: 69 });
    const hat = layer('hat', { priority: 63 });
    const extra = layer('extra', { priority: 17, enabled: false });
    const mods = [body, hat, extra];
    const equipped = skinSourcesFor([body, hat]);
    expect(initialSkinStack(mods, equipped, skinSourcesFor([body]))).toEqual(equipped);
    expect(initialSkinStack(mods, equipped, [{ metaKey: 'extra', priority: 2 }])).toEqual(skinSourcesFor([extra]));
    const unresolved = [{ metaKey: 'old', priority: 32 }];
    expect(initialSkinStack(mods, equipped, unresolved)).toEqual(unresolved);
  });

  it('identifies duplicate copies by slot, and unique installs by content', () => {
    const a = layer('a', { sha256: 'same' }), b = layer('b', { sha256: 'same' });
    const c = layer('c', { sha256: 'unique' });
    const mods = [a, b, c];
    expect(mods.map(mod => skinChoiceId(mod, mods))).toEqual(['a', 'b', 'unique']);
  });

  it('displays strongest first but sends weakest first, preserving folder rank, ties and the winning fallback', () => {
    const files = [
      layer('addons2/pak01', { priority: 1 }), layer('grimoire/pak05', { priority: 5 }),
      layer('pak63', { priority: 63 }), layer('pak69', { priority: 69 }), layer('archived', { priority: 69 }),
    ].map(mod => ({ ...mod, bodyModelHeroes: ['Lash'] }));
    const mods = heroVisualMods(files, 'Lash');
    expect(mods.map(m => m.id)).toEqual(['grimoire/pak05', 'pak63', 'archived', 'pak69', 'addons2/pak01']);
    const stack = skinSourcesFor(mods);
    expect(stack).toEqual([
      { metaKey: 'addons2/pak01', priority: 201 }, { metaKey: 'archived', priority: 69 },
      { metaKey: 'pak69', priority: 69 }, { metaKey: 'pak63', priority: 63 }, { metaKey: 'grimoire/pak05', priority: -95 },
    ]);
    expect(sortedSkinSources([{ ...stack[3], priority: 4 }, ...stack])).toEqual(stack);
    expect(fallbackSkinMetaKey(stack)).toBe('grimoire/pak05');
    expect(fallbackSkinMetaKey(stack.slice(1, 4))).toBe('pak63');
    expect(fallbackSkinMetaKey([stack[0]])).toBeUndefined();
    expect(fallbackSkinMetaKey([])).toBeUndefined();
  });
});
