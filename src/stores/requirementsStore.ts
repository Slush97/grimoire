import { create } from 'zustand';
import { hasRequirementIssues, installedModRequirements, requiredModClosure, requirementKey, type RequirementSource } from '../lib/modRequirements';
import { modRestoreKey } from '../lib/soloRestore';
import type { GameBananaItemRef, ModRequirementSnapshot, ModRequirementSource } from '../types/gamebanana';
import type { Mod } from '../types/mod';

type Review = { kind: 'inspect'; source: RequirementSource }
  | { kind: 'install'; source: ModRequirementSource; resolve: (accepted: boolean) => void };
export type RequirementToggleChoice = 'all' | 'only' | 'cancel' | 'skip';
/** Owned by one picker opening or one bulk action. Accepted enable choices are
 * reused; disable choices only within a bulk action, so a batch asks once. */
export interface RequirementToggleSession { enableChoice?: 'all' | 'only'; disableChoice?: 'all' | 'only'; bulk?: boolean }
export interface RequirementToggleReview {
  mod: Mod;
  key: string;
  mode: 'enable' | 'disable' | 'manage';
  mods: readonly Mod[];
  snapshots: Readonly<Record<string, ModRequirementSnapshot>>;
  resolve?: (choice: RequirementToggleChoice) => void;
}
interface RequirementsStore {
  snapshots: Record<string, ModRequirementSnapshot>;
  review: Review | null;
  targets: GameBananaItemRef[];
  toggleReview: RequirementToggleReview | null;
  remember: (target: GameBananaItemRef, snapshot: ModRequirementSnapshot) => void;
  load: (targets: GameBananaItemRef[], refresh?: boolean) => Promise<void>;
  inspect: (source: RequirementSource) => void;
  openTarget: (target: GameBananaItemRef) => void;
  back: () => void;
  finish: (accepted: boolean) => void;
  manage: (mod: Mod, mods: readonly Mod[]) => void;
  finishToggle: (choice?: RequirementToggleChoice) => void;
}
const pending = new Map<string, Promise<void>>();
// Tracks keys that returned empty/omitted from a successful backend batch call so
// repeated tab mounts do not re-send the same missing targets over IPC every time.
const omittedAt = new Map<string, number>();
const OMITTED_TTL_MS = 5 * 60 * 1000;

export const useRequirementsStore = create<RequirementsStore>((set, get) => ({
  snapshots: {}, review: null, targets: [], toggleReview: null,
  remember: (target, snapshot) => set(state => {
    const key = requirementKey(target);
    omittedAt.delete(key);
    if ((state.snapshots[key]?.checkedAt ?? -1) > snapshot.checkedAt) return state;
    return { snapshots: { ...state.snapshots, [key]: snapshot } };
  }),
  load: async (targets, refresh = false) => {
    const now = Date.now();
    const currentSnapshots = get().snapshots;
    const uniqueMissing: GameBananaItemRef[] = [];
    const seen = new Set<string>();
    for (const target of targets) {
      const k = requirementKey(target);
      if (seen.has(k)) continue;
      seen.add(k);
      const hit = currentSnapshots[k];
      if (hit) {
        if (refresh || now - hit.checkedAt > (hit.status === 'loaded' ? 24 * 60 * 60 * 1000 : 60 * 60 * 1000)) {
          uniqueMissing.push(target);
        }
        continue;
      }
      if (!refresh) {
        const lastOmitted = omittedAt.get(k);
        if (lastOmitted !== undefined && now - lastOmitted < OMITTED_TTL_MS) continue;
      }
      uniqueMissing.push(target);
    }
    if (!uniqueMissing.length) return;
    const key = uniqueMissing.map(requirementKey).sort().join('|') + String(refresh);
    let task = pending.get(key);
    if (!task) {
      task = window.electronAPI.getModRequirements(uniqueMissing, refresh).then(snapshots => {
        const checkedNow = Date.now();
        set(state => {
          let nextSnapshots: Record<string, ModRequirementSnapshot> | null = null;
          for (const target of uniqueMissing) {
            const k = requirementKey(target);
            const snapshot = snapshots?.[k];
            if (snapshot) {
              omittedAt.delete(k);
              if ((state.snapshots[k]?.checkedAt ?? -1) > snapshot.checkedAt) continue;
              if (!nextSnapshots) nextSnapshots = { ...state.snapshots };
              nextSnapshots[k] = snapshot;
            } else {
              omittedAt.set(k, checkedNow);
            }
          }
          return nextSnapshots ? { snapshots: nextSnapshots } : state;
        });
      }).catch(error => {
        console.warn('[requirements] Could not load requirements:', error);
        const failedNow = Date.now();
        set(state => {
          let nextSnapshots: Record<string, ModRequirementSnapshot> | null = null;
          for (const target of uniqueMissing) {
            const k = requirementKey(target);
            if ((state.snapshots[k]?.checkedAt ?? -1) > failedNow) continue;
            if (!nextSnapshots) nextSnapshots = { ...state.snapshots };
            nextSnapshots[k] = { status: 'unavailable', checkedAt: failedNow };
          }
          return nextSnapshots ? { snapshots: nextSnapshots } : state;
        });
      });
      pending.set(key, task);
    }
    try { await task; } finally { if (pending.get(key) === task) pending.delete(key); }
  },
  inspect: source => { get().finishToggle(); get().finish(false); set({ review: { kind: 'inspect', source }, targets: [] }); },
  manage: (mod, mods) => {
    get().finish(false);
    get().finishToggle();
    set({ toggleReview: { mod, key: modRestoreKey(mod), mode: 'manage', mods, snapshots: get().snapshots } });
  },
  finishToggle: (choice = 'cancel') => {
    const review = get().toggleReview;
    set({ toggleReview: null, targets: [] });
    review?.resolve?.(choice);
  },
  openTarget: target => set(state => {
    const index = state.targets.findIndex(t => requirementKey(t) === requirementKey(target));
    return { targets: index < 0 ? [...state.targets, target] : state.targets.slice(0, index + 1) };
  }),
  back: () => set(state => ({ targets: state.targets.slice(0, -1) })),
  finish: accepted => {
    const review = get().review;
    set({ review: null, targets: [] });
    if (review?.kind === 'install') review.resolve(accepted);
  },
}));

export function checkQuickInstallRequirements(source: ModRequirementSource, mods: readonly Mod[]): Promise<boolean> {
  if (!hasRequirementIssues(source.requirements, mods)) return Promise.resolve(true);
  const store = useRequirementsStore.getState();
  if (store.review || store.toggleReview || store.targets.length) return Promise.resolve(false);
  return new Promise(resolve => useRequirementsStore.setState({ review: { kind: 'install', source, resolve }, targets: [] }));
}

/** The dialog stays outside the mod mutation queue so its individual checkboxes
 * can apply changes while the original toggle waits for the user's choice. */
export function requestRequirementToggle(mod: Mod, enabled: boolean, mods: readonly Mod[], promptOptional = false, session?: RequirementToggleSession): Promise<RequirementToggleChoice> {
  const store = useRequirementsStore.getState();
  const needsReview = enabled
    ? installedModRequirements(mod, mods, store.snapshots).some(({ item }) => item.state !== 'off'
      && (item.importance === 'required' || (promptOptional && (item.importance === 'optional' || item.importance === 'recommended'))))
    : requiredModClosure(mod.id, mods, store.snapshots, 'dependents').length > 0;
  if (!needsReview) return Promise.resolve('skip');
  if (store.review || store.toggleReview || store.targets.length) return Promise.resolve('cancel');
  if (enabled && session?.enableChoice) return Promise.resolve(session.enableChoice);
  if (!enabled && session?.disableChoice) return Promise.resolve(session.disableChoice);
  return new Promise(resolve => useRequirementsStore.setState({ toggleReview: {
    mod, key: modRestoreKey(mod), mode: enabled ? 'enable' : 'disable', mods, snapshots: store.snapshots,
    resolve: choice => {
      if (session && (choice === 'all' || choice === 'only')) {
        if (enabled) session.enableChoice = choice;
        else if (session.bulk) session.disableChoice = choice;
      }
      resolve(choice);
    },
  } }));
}
