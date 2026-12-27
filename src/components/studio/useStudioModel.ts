import { useEffect, useMemo, useState } from 'react';
import { useHeroModStack } from '../../lib/heroModStack';
import type { HeroPoseSkinSource } from '../../types/portrait';
import { loadStudioModel, type StudioModel } from './studioModel';

interface Load {
  key: { hero: string; sources: string };
  model?: StudioModel;
  failed?: boolean;
}

export function useStudioModel(hero: string, linked?: HeroPoseSkinSource[]) {
  const stack = useHeroModStack(hero, linked);
  const sources = JSON.stringify(stack.sources);
  // Removing and re-adding the same partner creates a fresh ownership token.
  // A previously disposed model must never be mounted while the new one loads.
  const key = useMemo(() => ({ hero, sources }), [hero, sources]);
  const [load, setLoad] = useState<Load>();
  useEffect(() => {
    if (!hero) return;
    let canceled = false;
    let owned: StudioModel | undefined;
    void Promise.resolve().then(() => canceled ? undefined : loadStudioModel(hero, JSON.parse(sources))).then(model => {
      if (!model) return;
      if (canceled) { model.materials.release(); return; }
      owned = model;
      setLoad({ key, model });
    }).catch((error: unknown) => {
      if (!canceled) {
        console.warn('[studio] model unavailable', hero, error);
        setLoad({ key, failed: true });
      }
    });
    return () => { canceled = true; owned?.materials.release(); };
  }, [key, hero, sources]);
  return { ...(load?.key === key ? load : {}), stack };
}
