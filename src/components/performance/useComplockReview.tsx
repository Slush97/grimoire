import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  adoptComplockInstall, cancelComplockPlan, chooseComplockHud, commitComplockPlan, previewComplockUpdates,
  rollbackComplockUpdate,
  updateAndRestorePatchPausedModules, updateComplockComponents,
} from '../../lib/api';
import { getInstallationScope } from '../../lib/appSettings';
import { useAppStore } from '../../stores/appStore';
import { useComplockStore } from '../../stores/complockStore';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { useModUpdatesStore } from '../../stores/modUpdatesStore';
import { showToast } from '../../stores/toastStore';
import type { CompLockPreview, CompLockSetup, HudOwnership } from '../../types/complock';
import type { PerformancePlanPreview } from '../../types/performance';
import { approvedFiles } from './performanceDraft';
import { componentName, complockIssue } from './complockMessages';
import HudOwnershipModal from './HudOwnershipModal';
import ComplockReviewModal from './ComplockReviewModal';

type Load = () => Promise<CompLockPreview | null>;
export interface CompLockJob {
  load: Load;
  after?: () => void;
  kind?: 'update' | 'restore';
  exact?: (plan: PerformancePlanPreview, hud?: HudOwnership) => CompLockJob;
}

interface Review {
  preview: CompLockPreview;
  job: CompLockJob;
  direct: boolean;
  hud?: HudOwnership;
}

function discard(id: string) {
  void cancelComplockPlan(id).catch(() => { /* A consumed or expired token is already gone. */ });
}

export async function refreshAfterComplock(setup: CompLockSetup) {
  useComplockStore.getState().changed(setup);
  await Promise.allSettled([
    useAppStore.getState().loadMods({ silent: true, afterCurrent: true }),
    useGameinfoStore.getState().recheck(),
  ]);
  await useComplockStore.getState().refreshSetup();
}

/** One owner per pending token. Close, navigation and late async results all
 * release staged files. Only an exact-config retry can reuse explicitly
 * approved fingerprints, and only if the files still match. */
export function useComplockReview(onChanged?: () => void) {
  const { t } = useTranslation();
  const [review, setReview] = useState<Review>();
  const [running, setRunning] = useState(false);
  const sequence = useRef(0);
  const pendingId = useRef<string | null>(null);
  const scope = useAppStore(state => getInstallationScope(state.settings));
  const [reviewScope, setReviewScope] = useState(scope);
  const updating = useModUpdatesStore(state => state.state.updatingComplockIds);
  const catalog = useComplockStore(s => s.catalog);
  const setup = useComplockStore(s => s.setup);
  const busy = running || updating !== undefined;

  // The Installed page and patch banner can survive an installation switch.
  // Remove the old dialog immediately, then release its token in cleanup.
  if (scope !== reviewScope) {
    setReviewScope(scope);
    setRunning(false);
    setReview(undefined);
  }

  useEffect(() => {
    const pending = sequence;
    return () => {
      pending.current++;
      if (pendingId.current) discard(pendingId.current);
      pendingId.current = null;
    };
  }, [scope]);

  const close = () => {
    sequence.current++;
    if (pendingId.current) discard(pendingId.current);
    pendingId.current = null;
    setReview(undefined);
    setRunning(false);
  };

  const prepare = async (job: CompLockJob, direct = false, choice?: HudOwnership, approved: string[] = []) => {
    const seq = ++sequence.current;
    const previous = pendingId.current;
    setRunning(true);
    try {
      const preview = choice && previous ? await chooseComplockHud(previous, choice) : await job.load();
      if (sequence.current !== seq) {
        if (preview) discard(preview.id);
        return;
      }
      if (previous && !choice) discard(previous);
      pendingId.current = preview?.id ?? null;
      if (!preview) {
        setReview(undefined);
        if (job.kind) showToast(t(job.kind === 'restore' ? 'performance.patch.notReady' : 'performance.install.current'));
        return;
      }
      if (direct && preview.blockers.some(reason => complockIssue(reason) === 'performance.issue.external')) {
        await prepare({ load: adoptComplockInstall });
        return;
      }
      useComplockStore.setState({ overlaps: preview.compatibility });
      const next = { preview, job, direct, hud: choice };
      const fingerprints = approvedFiles(preview, new Set(approved));
      if (direct && fingerprints && !preview.changes.some(change => change.action === 'adopt')) {
        await apply(next, fingerprints);
      } else setReview(next);
    } catch (error) {
      if (sequence.current !== seq) return;
      close();
      if (complockIssue(error) === 'performance.issue.external' && job.load !== adoptComplockInstall) {
        // The preview discovered a ledger after the draft was started. Leave
        // the draft intact while the user decides whether to adopt those files.
        await prepare({ load: adoptComplockInstall });
        return;
      }
      showToast(t(complockIssue(error)), { tone: 'error' });
    } finally {
      if (sequence.current === seq) setRunning(false);
    }
  };

  const rollback = async (id: string) => {
    if (scope !== getInstallationScope(useAppStore.getState().settings)) return;
    setRunning(true);
    try {
      const previous = await rollbackComplockUpdate(id);
      if (scope !== getInstallationScope(useAppStore.getState().settings)) return;
      await refreshAfterComplock(previous);
      onChanged?.();
      showToast(t('performance.history.rolledBack'), { tone: 'success' });
    } catch (error) {
      showToast(t(complockIssue(error)), { tone: 'error' });
    } finally { setRunning(false); }
  };

  const apply = async ({ preview, job }: Review, approvedFingerprints: string[]) => {
    if (pendingId.current !== preview.id) return;
    const token = { planId: preview.id, approvedFingerprints };
    const seq = ++sequence.current;
    pendingId.current = null;
    setRunning(true);
    try {
      const next = job.kind === 'restore' ? await updateAndRestorePatchPausedModules(token)
        : job.kind === 'update' ? await updateComplockComponents(token)
        : await commitComplockPlan(preview.id, approvedFingerprints);
      if (scope !== getInstallationScope(useAppStore.getState().settings)) return;
      await refreshAfterComplock(next);
      if (seq !== sequence.current) return;
      setReview(undefined);
      job.after?.();
      onChanged?.();
      const id = next.rollbackId !== setup?.rollbackId ? next.rollbackId : undefined;
      showToast(t('performance.install.success'), { tone: 'success', duration: 8000,
        ...(id && { actionLabel: t('common.actions.undo'), onAction: () => void rollback(id) }) });
    } catch (error) {
      discard(preview.id);
      if (seq !== sequence.current) return;
      setReview(undefined);
      showToast(t(complockIssue(error)), { tone: 'error' });
      if (String(error).includes('COMPLOCK_STALE')) await prepare(job);
    } finally {
      if (seq === sequence.current) setRunning(false);
    }
  };

  const check = async () => {
    try {
      const result = await useComplockStore.getState().checkUpdates(true);
      const count = result.filter(item => item.state === 'available').length;
      showToast(t(count ? 'performance.install.available' : 'performance.install.current', { count }));
      await useComplockStore.getState().refreshSetup();
    } catch (e) { showToast(t(complockIssue(e)), { tone: 'error' }); }
  };

  const updates = (ids?: string[], restore = false) => prepare({
    load: () => previewComplockUpdates(ids, restore), kind: restore ? 'restore' : 'update',
  });
  const preview = review?.preview;
  const exact = review?.job.exact;
  const performance = preview?.performance;
  const dialog = review && preview && (preview.blockers.includes('COMPLOCK_HUD_CHOICE') ? (
    <HudOwnershipModal findings={preview.compatibility} onChoose={choice => void prepare(review.job, review.direct, choice)}
      onClose={close} busy={running} />
  ) : (
    <ComplockReviewModal key={preview.id} preview={preview} update={!!review.job.kind} busy={busy}
      variantFor={(id, variant) => catalog?.components.find(c => c.id === id)?.variants.find(v => v.id === variant)?.title ?? variant}
      nameFor={id => componentName(t, id, catalog, setup)} onClose={close} onCommit={ids => void apply(review, ids)}
      onExact={exact && performance
        ? ids => void prepare(exact(performance, review.hud), true, undefined, ids) : undefined} />
  ));
  return { busy, updating, dialog, check, updates, prepare, rollback };
}
