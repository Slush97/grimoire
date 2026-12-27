import { create } from 'zustand';
import { getModFileList } from '../lib/api';
import { getActiveDeadlockPath } from '../lib/appSettings';
import { computeUpdateFlags, removedMods, type UpdateFlags } from '../lib/updateCheck';
import { updateCheckCache } from '../lib/updateCheckCache';
import { visibleInstalledMods } from '../lib/visibleMods';
import type { GameBananaRemoval } from '../types/gamebanana';
import { useAppStore } from './appStore';

interface ModUpdateCheckState extends UpdateFlags {
  /** Local mod ids whose submission was trashed, withheld or made private. */
  removed: ReadonlyMap<string, GameBananaRemoval>;
}

export const useModUpdateCheckStore = create<ModUpdateCheckState>(() => ({
  updatesAvailable: new Set(),
  staleMergeSources: new Map(),
  updatableMergeSources: new Map(),
  removed: new Map(),
}));

export interface ModUpdateCheckOptions {
  /** Defer the initial background check pass so startup rendering and IPCs finish first. */
  startupDelayMs?: number;
  /** Pause dispatching new batches while user navigation/scrolling is active. */
  idleDeferMs?: number;
  /** Maximum time continuous user activity can postpone a background pass before it proceeds. */
  maxIdleDeferMs?: number;
  /** Number of items to check before yielding briefly between batches. */
  batchSize?: number;
  /** Delay between background batches so large libraries do not saturate IPC. */
  batchDelayMs?: number;
  /** Publish discovered updates incrementally every N completed checks during large passes. */
  publishBatchSize?: number;
}

function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) {
    if (!b.has(value)) return false;
  }
  return true;
}

function sameStringSetMap(
  a: ReadonlyMap<string, ReadonlySet<string>>,
  b: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [key, setA] of a) {
    const setB = b.get(key);
    if (!setB || !sameStringSet(setA, setB)) return false;
  }
  return true;
}

function sameRemovalMap(
  a: ReadonlyMap<string, GameBananaRemoval>,
  b: ReadonlyMap<string, GameBananaRemoval>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [key, valA] of a) {
    if (b.get(key) !== valA) return false;
  }
  return true;
}

function sameUpdateCheckState(a: ModUpdateCheckState, b: ModUpdateCheckState): boolean {
  return (
    sameStringSet(a.updatesAvailable, b.updatesAvailable) &&
    sameStringSetMap(a.staleMergeSources, b.staleMergeSources) &&
    sameStringSetMap(a.updatableMergeSources, b.updatableMergeSources) &&
    sameRemovalMap(a.removed, b.removed)
  );
}

/** One app-wide checker; page subscriptions only read its results. */
export function listenForModUpdateChecks(options: ModUpdateCheckOptions = {}): () => void {
  const {
    startupDelayMs = 0,
    idleDeferMs = 0,
    maxIdleDeferMs = idleDeferMs > 0 ? Math.max(idleDeferMs * 4, 10000) : 0,
    batchSize = 0,
    batchDelayMs = 0,
    publishBatchSize = batchSize > 0 ? batchSize : 20,
  } = options;
  let stopped = false;
  let checking = false;
  let revision = 0;
  let immediateRevision = 0;
  let startupReady = startupDelayMs <= 0;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let lastActivityAt = 0;
  const sleepers = new Set<() => void>();

  const wakeSleepers = () => {
    for (const wake of [...sleepers]) wake();
    sleepers.clear();
  };

  const markActivity = () => {
    lastActivityAt = Date.now();
  };
  let removeActivityListeners: (() => void) | null = null;
  if (idleDeferMs > 0 && typeof window !== 'undefined') {
    const targetWindow = window;
    const opts: AddEventListenerOptions = { capture: true, passive: true };
    const events = ['pointerdown', 'click', 'keydown', 'wheel', 'scroll', 'hashchange'] as const;
    for (const event of events) targetWindow.addEventListener(event, markActivity, opts);
    removeActivityListeners = () => {
      for (const event of events) targetWindow.removeEventListener(event, markActivity, opts);
    };
  }

  const sleep = (ms: number): Promise<void> => new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sleepers.delete(finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    sleepers.add(finish);
  });

  const waitUntilIdle = async (currentRevision: number, idleDeadline: number | null): Promise<void> => {
    if (idleDeferMs <= 0 || currentRevision <= immediateRevision) return;
    while (!stopped && revision === currentRevision && currentRevision > immediateRevision) {
      const now = Date.now();
      if (idleDeadline !== null && now >= idleDeadline) return;
      const remaining = idleDeferMs - (now - lastActivityAt);
      if (remaining <= 0) return;
      const maxWait = idleDeadline !== null ? Math.min(remaining, idleDeadline - now) : remaining;
      await sleep(Math.max(1, Math.min(maxWait, idleDeferMs)));
    }
  };

  const refresh = (immediate = false) => {
    revision += 1;
    if (immediate) {
      immediateRevision = revision;
      if (!startupReady) {
        startupReady = true;
        if (startupTimer !== null) {
          clearTimeout(startupTimer);
          startupTimer = null;
        }
      }
      wakeSleepers();
    }
    if (!startupReady) return;
    if (!checking) void check().catch(error => console.error('[ModUpdateCheck] Check failed:', error));
  };

  async function check() {
    checking = true;
    try {
      while (!stopped) {
        const currentRevision = revision;
        const isImmediate = currentRevision <= immediateRevision;
        const idleDeadline = !isImmediate && idleDeferMs > 0 && maxIdleDeferMs > 0
          ? Date.now() + maxIdleDeferMs
          : null;
        const state = useAppStore.getState();
        const mods = getActiveDeadlockPath(state.settings) ? visibleInstalledMods(state.mods) : [];
        const autoMatch = state.settings?.autoMatchRemainingFiles ?? true;

        // Variants and merge ingredients share one file-list request. Absorbed
        // sources are represented by their merge, never updated independently.
        const targets = new Map<number, string>();
        for (const mod of mods) {
          if (mod.ignoreUpdates) continue;
          if (mod.gameBananaId && typeof mod.gameBananaFileId === 'number' &&
            mod.gameBananaFileId > 0 && !targets.has(mod.gameBananaId)) {
            targets.set(mod.gameBananaId, mod.sourceSection ?? 'Mod');
          }
        }
        for (const mod of mods) {
          if (mod.ignoreUpdates) continue;
          for (const source of mod.merged?.sources ?? []) {
            if (typeof source.gameBananaId === 'number' && !targets.has(source.gameBananaId)) {
              targets.set(source.gameBananaId, source.section ?? 'Mod');
            }
          }
        }

        // Skip targets with fresh cached rows so preference toggles or single-mod
        // invalidations finish immediately without burning idle/batch delays.
        const queue = [...targets].filter(([modId]) => !updateCheckCache.isFresh(modId));
        let cursor = 0;
        let dispatchedSinceYield = 0;
        let completedCount = 0;
        let publishedIncremental = false;

        const publishSnapshot = (forcePublish: boolean) => {
          const nextState: ModUpdateCheckState = {
            ...computeUpdateFlags(mods, updateCheckCache.rows, autoMatch),
            removed: removedMods(mods, updateCheckCache.removals),
          };
          if (forcePublish || !sameUpdateCheckState(useModUpdateCheckStore.getState(), nextState)) {
            useModUpdateCheckStore.setState(nextState);
          }
        };

        const worker = async () => {
          while (!stopped && revision === currentRevision) {
            if (!isImmediate && idleDeferMs > 0) {
              await waitUntilIdle(currentRevision, idleDeadline);
              if (stopped || revision !== currentRevision) return;
            }
            const target = queue[cursor++];
            if (!target) return;
            const [modId, section] = target;
            try {
              await updateCheckCache.load(modId, () => getModFileList(modId, section));
            } catch {
              // Keep last known rows; refocusing or a library change retries.
            }
            completedCount += 1;
            if (
              !stopped &&
              revision === currentRevision &&
              publishBatchSize > 0 &&
              completedCount < queue.length &&
              completedCount % publishBatchSize === 0
            ) {
              publishSnapshot(false);
              publishedIncremental = true;
            }
            if (!isImmediate && batchSize > 0 && batchDelayMs > 0) {
              dispatchedSinceYield += 1;
              if (dispatchedSinceYield >= batchSize) {
                dispatchedSinceYield = 0;
                await sleep(batchDelayMs);
              }
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(5, queue.length) }, worker));

        if (stopped) return;
        if (revision !== currentRevision) continue;
        publishSnapshot(!publishedIncremental);
        if (revision === currentRevision) return;
      }
    } finally {
      checking = false;
    }
  }

  const unsubscribeMods = useAppStore.subscribe((state, previous) => {
    if (state.mods !== previous.mods) {
      // A restored load-order slot can reuse the predecessor's local ID. Drop
      // its old flag before the scan releases the download's finishing state.
      const currentById = new Map(state.mods.map(mod => [mod.id, mod]));
      const previousById = new Map(previous.mods.map(mod => [mod.id, mod]));
      const { updatesAvailable } = useModUpdateCheckStore.getState();
      const retained = [...updatesAvailable].filter(id => {
        const before = previousById.get(id);
        const after = currentById.get(id);
        return before && after && !after.ignoreUpdates && before.gameBananaId === after.gameBananaId &&
          before.gameBananaFileId === after.gameBananaFileId && (before.sourceSection ?? 'Mod') === (after.sourceSection ?? 'Mod');
      });
      if (retained.length !== updatesAvailable.size) {
        useModUpdateCheckStore.setState({ updatesAvailable: new Set(retained) });
      }
    }
    if (state.mods !== previous.mods ||
      getActiveDeadlockPath(state.settings) !== getActiveDeadlockPath(previous.settings) ||
      state.settings?.devMode !== previous.settings?.devMode ||
      state.settings?.autoMatchRemainingFiles !== previous.settings?.autoMatchRemainingFiles) refresh();
  });
  const unsubscribeCache = updateCheckCache.subscribe(() => refresh(true));
  if (startupReady) {
    refresh();
  } else {
    startupTimer = setTimeout(() => {
      startupTimer = null;
      if (stopped) return;
      startupReady = true;
      refresh();
    }, startupDelayMs);
  }
  return () => {
    stopped = true;
    wakeSleepers();
    if (startupTimer !== null) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    removeActivityListeners?.();
    unsubscribeMods();
    unsubscribeCache();
  };
}
