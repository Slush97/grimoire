import { useEffect, useMemo } from 'react';
import type { GameBananaItemRef } from '../../types/gamebanana';
import type { Mod } from '../../types/mod';
import { modRequirementRefs, requirementKey } from '../../lib/modRequirements';
import { useRequirementsStore } from '../../stores/requirementsStore';
import { useRequirementOrderStore } from '../../stores/requirementOrderStore';
import { requirementOrderCandidates } from '../../lib/requirementLoadOrder';

const refsCache = new WeakMap<readonly Mod[], GameBananaItemRef[]>();

function collectRequirementTargets(mods: readonly Mod[]): GameBananaItemRef[] {
  const cached = refsCache.get(mods);
  if (cached) return cached;
  const unique = new Map<string, GameBananaItemRef>();
  for (const mod of mods) {
    for (const target of modRequirementRefs(mod)) {
      const k = requirementKey(target);
      if (!unique.has(k)) unique.set(k, target);
    }
  }
  const result = [...unique.values()];
  refsCache.set(mods, result);
  return result;
}

export function useInstalledRequirements(mods: readonly Mod[]) {
  const snapshots = useRequirementsStore(state => state.snapshots);
  const candidates = useMemo(() => requirementOrderCandidates(mods, snapshots), [mods, snapshots]);
  useEffect(() => {
    if (candidates.length > 0) void useRequirementOrderStore.getState().load(candidates);
  }, [candidates]);
  const targets = useMemo(() => collectRequirementTargets(mods), [mods]);
  useEffect(() => {
    if (targets.length > 0) void useRequirementsStore.getState().load(targets);
  }, [targets]);
}
