import { describe, expect, it, vi } from 'vitest';
import type { Mod } from '../types/mod';
import type { ModRequirement, ModRequirementSnapshot } from '../types/gamebanana';
import { isTextureOverlay, moveRequirementAboveBase, requirementFileKey, requirementOrderCandidates, requirementOrderIssues } from './requirementLoadOrder';
import { skinRequirementSource } from './modRequirements';

const mod = (id: string, gameBananaId: number, priority: number, metaKey = `${id}.vpk`): Mod => ({
  id, gameBananaId, priority, metaKey, name: id, path: `/addons/${id}.vpk`, fileName: `${id}.vpk`, size: 100, installedAt: '', enabled: true,
});
const source = { id: 711434, section: 'Mod' };
const snapshot: ModRequirementSnapshot = { status: 'loaded', checkedAt: 1, items: [{ name: 'Original', url: 'https://gamebanana.com/mods/704252', importance: 'required', state: 'on' }] };
const texture = 'materials/skin_color.vtex_c';
const material = 'materials/skin.vmat_c';
const model = 'models/skin.vmdl_c';
const base = mod('base', 704252, 1);
const overlay = mod('recolor', source.id, 3);
const files = { [requirementFileKey(base)]: [texture, material, model], [requirementFileKey(overlay)]: [texture, material, 'addoninfo.txt', 'grimoire_meta.json'] };

it('checks and fixes load order for local skin sources using the existing requirement rules', () => {
  const localBase = { ...base, sha256: 'a'.repeat(64) };
  const localOverlay = { ...overlay, gameBananaId: undefined, skinEdit: { hero: 'Mina', sources: [localBase.sha256] } };
  const mods = [localBase, localOverlay];
  const source = skinRequirementSource(localOverlay, mods);
  if (!source) throw new Error('Expected source');
  const localFiles = { [requirementFileKey(localBase)]: [texture, material, model], [requirementFileKey(localOverlay)]: [texture, material] };
  expect(requirementOrderCandidates(mods, {})).toHaveLength(2);
  expect(requirementOrderIssues(source, source.requirements, mods, localFiles)).toMatchObject([{ overlay: { id: overlay.id }, base: { id: base.id }, fixable: true }]);
  expect(moveRequirementAboveBase(mods, overlay.id, base.id)).toEqual([overlay.id, base.id]);
});

describe('texture dependency order', () => {
  it.each<{ name: string; items: ModRequirement[] }>([
    { name: 'empty requirements', items: [] },
    { name: 'optional requirements', items: [{ ...snapshot.items[0], importance: 'optional' }] },
    { name: 'unknown importance', items: [{ ...snapshot.items[0], importance: 'unknown' }] },
    { name: 'disabled required items', items: [{ ...snapshot.items[0], state: 'off' }] },
    { name: 'mixed irrelevant requirements', items: [
      { ...snapshot.items[0], importance: 'optional' },
      { ...snapshot.items[0], state: 'off' },
    ] },
  ])('does not inspect any installed mods for $name', ({ items }) => {
    const inspectMod = vi.fn();
    const mods = [base, overlay].map(candidate => new Proxy(candidate, {
      get(target, key, receiver) {
        inspectMod();
        return Reflect.get(target, key, receiver);
      },
    }));
    expect(requirementOrderIssues(source, { ...snapshot, items }, mods, files)).toEqual([]);
    expect(inspectMod).not.toHaveBeenCalled();
  });
  it.each(['on', 'unknown'] as const)('still warns for a required dependency with state %s', state => {
    const requirements = { ...snapshot, items: [{ ...snapshot.items[0], state }] };
    expect(requirementOrderIssues(source, requirements, [base, overlay], files)).toEqual([
      { source, overlay, base, fixable: true },
    ]);
  });
  it('warns only for an enabled texture overlay below its author-listed base', () => {
    const mods = [base, overlay];
    expect(requirementOrderIssues(source, snapshot, mods, files)).toMatchObject([{ overlay: { id: 'recolor' }, base: { id: 'base' }, fixable: true }]);
    expect(requirementOrderIssues(source, snapshot, [{ ...base, priority: 4 }, overlay], files)).toEqual([]);
    expect(requirementOrderIssues(source, snapshot, [{ ...base, enabled: false }, overlay], files)).toEqual([]);
    expect(requirementOrderIssues(source, snapshot, [base, { ...overlay, enabled: false }], files)).toEqual([]);
    expect(requirementOrderIssues(source, undefined, mods, files)).toEqual([]);
    expect(requirementOrderIssues(source, { ...snapshot, items: [{ ...snapshot.items[0], importance: 'optional' }] }, mods, files)).toEqual([]);
    expect(requirementOrderIssues(source, { ...snapshot, items: [{ ...snapshot.items[0], state: 'off' }] }, mods, files)).toEqual([]);
    expect(requirementOrderIssues(source, snapshot, mods, {})).toEqual([]);
  });
  it('does not infer an order rule from unrelated, unreadable, or complete skin files', () => {
    expect(isTextureOverlay([texture], [texture, model])).toBe(true);
    expect(isTextureOverlay(['MATERIALS\\SKIN_COLOR.VTEX_C'], [texture, model])).toBe(true);
    expect(isTextureOverlay([texture, 'README.txt'], [texture, model])).toBe(true);
    expect(isTextureOverlay([texture, 'scripts/settings.txt'], [texture, model])).toBe(false);
    expect(isTextureOverlay([texture, model], [texture, model])).toBe(false);
    expect(isTextureOverlay([texture], ['materials/other.vtex_c', model])).toBe(false);
    expect(isTextureOverlay([], [texture, model])).toBe(false);
    expect(isTextureOverlay([material], [material, model])).toBe(false);
    expect(isTextureOverlay([texture], [texture])).toBe(false);
  });
  it('uses actual SearchPaths precedence, refuses normal-above-Global, and allows Global-above-Global', () => {
    const globalBase = { ...base, metaKey: 'grimoire/base.vpk', priorityMod: true, priority: 5 };
    const globalOverlay = { ...overlay, metaKey: 'grimoire/recolor.vpk', priorityMod: true, priority: 7 };
    const otherGlobal = { ...mod('other-g', 9, 6, 'grimoire/other.vpk'), priorityMod: true };
    const normalMod = mod('normal', 10, 1);
    expect(requirementOrderIssues(source, snapshot, [globalBase, overlay], files)[0]?.fixable).toBe(false);
    expect(moveRequirementAboveBase([globalBase, overlay], overlay.id, globalBase.id)).toBeNull();
    expect(requirementOrderIssues(source, snapshot, [globalBase, otherGlobal, globalOverlay, normalMod], files)[0]?.fixable).toBe(true);
    expect(moveRequirementAboveBase([globalBase, otherGlobal, globalOverlay, normalMod], globalOverlay.id, globalBase.id)).toEqual(['recolor', 'base', 'other-g']);
    expect(requirementOrderIssues(source, snapshot, [{ ...base, metaKey: 'addons1/base.vpk' }, overlay], files)).toEqual([]);
  });
  it('does not treat a dependency inside the same merged VPK as a separate order problem', () => {
    const merged = { ...overlay, merged: { id: 'merge', shareCode: '', createdAt: '', sources: [{ fileName: 'base.vpk', modName: 'Base', gameBananaId: 704252, enabledAtMergeTime: true, priorityAtMergeTime: 1 }] } } satisfies Mod;
    expect(requirementOrderIssues(source, snapshot, [base, merged], files)).toEqual([]);
  });
  it('only reads files for enabled required pairs', () => {
    expect(requirementOrderCandidates([base, overlay, mod('other', 2, 2)], { 'Mod:711434': snapshot }).map(mod => mod.id)).toEqual(['recolor', 'base']);
    expect(requirementOrderCandidates([{ ...base, enabled: false }, overlay], { 'Mod:711434': snapshot })).toEqual([]);
  });
});

describe('move overlay above base', () => {
  it('moves only the overlay and preserves other mods relative to each other', () => {
    const mods = [mod('first', 1, 1), { ...base, priority: 2 }, mod('middle', 2, 3), { ...overlay, priority: 5 }, mod('last', 3, 6), { ...mod('off', 4, 4), enabled: false }];
    expect(moveRequirementAboveBase(mods, overlay.id, base.id)).toEqual(['first', 'recolor', 'base', 'middle', 'last']);
    expect(moveRequirementAboveBase(mods, 'off', base.id)).toBeNull();
    expect(moveRequirementAboveBase(mods, overlay.id, 'missing')).toBeNull();
    expect(moveRequirementAboveBase(mods, base.id, base.id)).toBeNull();
  });
});
