import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  adoptComplockInstall, archiveExternalComplockLedger, cancelComplockPlan, chooseComplockHud, commitComplockPlan, previewComplockUpdates,
  importComplockPackZip, rollbackComplockUpdate,
  updateAndRestorePatchPausedModules, updateComplockComponents,
} from '../../lib/api';
import { getInstallationScope } from '../../lib/appSettings';
import { useAppStore } from '../../stores/appStore';
import { useComplockStore } from '../../stores/complockStore';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { useModUpdatesStore } from '../../stores/modUpdatesStore';
import type { PerformanceApplyResult } from '../../stores/performanceDraftStore';
import type { CompLockPreview, CompLockSetup, HudOwnership } from '../../types/complock';
import type { PerformancePlanPreview } from '../../types/performance';
import { approvedFiles } from './performanceDraft';
import { componentName, complockIssue, selectedVariantName } from './complockMessages';
import HudOwnershipModal from './HudOwnershipModal';
import ComplockReviewModal from './ComplockReviewModal';
import { usePerformanceToast } from './usePerformanceToast';

type Load = () => Promise<CompLockPreview | null>;
export interface CompLockJob {
  load: Load;
  after?: () => void;
  kind?: 'update' | 'restore';
  emptyMessage?: string;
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
export function useComplockReview(onChanged?: () => void, onRecovery?: () => void) {
  const { t } = useTranslation();
  const toast = usePerformanceToast();
  const [review, setReview] = useState<Review>();
  const [running, setRunning] = useState(false);
  const [failedLedger, setFailedLedger] = useState<string>();
  const sequence = useRef(0);
  const pendingId = useRef<string | null>(null);
  const scope = useAppStore(state => getInstallationScope(state.settings));
  const [reviewScope, setReviewScope] = useState(scope);
  const updating = useModUpdatesStore(state => state.state.updatingComplockIds);
  const catalog = useComplockStore(s => s.catalog);
  const setup = useComplockStore(s => s.setup);
  const ledger = setup?.externalLedger;
  const recovery = ledger && (ledger.state !== 'ready' || ledger.token === failedLedger) ? ledger : undefined;
  const busy = running || updating !== undefined;

  // The Installed page and patch banner can survive an installation switch.
  // Remove the old dialog immediately, then release its token in cleanup.
  if (scope !== reviewScope) {
    setReviewScope(scope);
    setRunning(false);
    setReview(undefined);
    setFailedLedger(undefined);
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

  const prepare = async (job: CompLockJob, direct = false, choice?: HudOwnership,
    approved: string[] = []): Promise<PerformanceApplyResult> => {
    const seq = ++sequence.current;
    const previous = pendingId.current;
    toast.dismiss();
    setRunning(true);
    try {
      const preview = choice && previous ? await chooseComplockHud(previous, choice) : await job.load();
      if (sequence.current !== seq) {
        if (preview) discard(preview.id);
        return 'failed';
      }
      if (previous && !choice) discard(previous);
      pendingId.current = preview?.id ?? null;
      if (!preview) {
        setReview(undefined);
        if (job.emptyMessage) toast.show(job.emptyMessage);
        return 'failed';
      }
      if (direct && preview.blockers.some(reason => complockIssue(reason) === 'performance.issue.external')) {
        return prepare({ load: adoptComplockInstall });
      }
      useComplockStore.setState({ overlaps: preview.compatibility });
      const next = { preview, job, direct, hud: choice };
      const fingerprints = approvedFiles(preview, new Set(approved));
      if (direct && fingerprints && !preview.adoption && !preview.changes.some(change => change.action === 'adopt')) {
        return apply(next, fingerprints);
      }
      setReview(next);
      return 'dialog';
    } catch (error) {
      if (sequence.current !== seq) return 'failed';
      close();
      if (complockIssue(error) === 'performance.issue.external' && job.load !== adoptComplockInstall) {
        // The preview discovered a ledger after the draft was started. Leave
        // the draft intact while the user decides whether to adopt those files.
        return prepare({ load: adoptComplockInstall });
      }
      if (onRecovery && complockIssue(error) === 'performance.issue.externalChanged') {
        const revision = sequence.current;
        await useComplockStore.getState().refreshSetup();
        if (revision !== sequence.current) return 'failed';
        const ledger = useComplockStore.getState().setup?.externalLedger;
        if (ledger) {
          setFailedLedger(ledger.token);
          onRecovery();
          return 'failed';
        }
      }
      toast.show(t(complockIssue(error)), { tone: 'error' });
      return 'failed';
    } finally {
      if (sequence.current === seq) setRunning(false);
    }
  };

  const archiveLedger = async (token: string) => {
    if (scope !== getInstallationScope(useAppStore.getState().settings)) return;
    setRunning(true);
    toast.dismiss();
    try {
      const next = await archiveExternalComplockLedger(token);
      if (scope !== getInstallationScope(useAppStore.getState().settings)) return;
      useComplockStore.getState().changed(next);
      setFailedLedger(undefined);
      await useComplockStore.getState().refreshSetup();
      toast.show(t('performance.catalog.archived'), { tone: 'success' });
    } catch (error) {
      await useComplockStore.getState().refreshSetup();
      toast.show(t(complockIssue(error)), { tone: 'error' });
    } finally { setRunning(false); }
  };

  const rollback = async (id: string) => {
    if (scope !== getInstallationScope(useAppStore.getState().settings)) return;
    setRunning(true);
    try {
      const previous = await rollbackComplockUpdate(id);
      if (scope !== getInstallationScope(useAppStore.getState().settings)) return;
      await refreshAfterComplock(previous);
      onChanged?.();
      toast.show(t('performance.history.rolledBack'), { tone: 'success' });
    } catch (error) {
      toast.show(t(complockIssue(error)), { tone: 'error' });
    } finally { setRunning(false); }
  };

  const apply = async ({ preview, job }: Review, approvedFingerprints: string[]): Promise<PerformanceApplyResult> => {
    if (pendingId.current !== preview.id) return 'failed';
    const token = { planId: preview.id, approvedFingerprints };
    const seq = ++sequence.current;
    pendingId.current = null;
    setRunning(true);
    try {
      const next = job.kind === 'restore' ? await updateAndRestorePatchPausedModules(token)
        : job.kind === 'update' ? await updateComplockComponents(token)
        : await commitComplockPlan(preview.id, approvedFingerprints);
      if (scope !== getInstallationScope(useAppStore.getState().settings)) return 'failed';
      await refreshAfterComplock(next);
      if (seq !== sequence.current) return 'failed';
      setReview(undefined);
      job.after?.();
      onChanged?.();
      const id = next.rollbackId !== setup?.rollbackId ? next.rollbackId : undefined;
      toast.show(t('performance.install.success'), { tone: 'success', duration: 8000,
        ...(id && { actionLabel: t('common.actions.undo'), onAction: () => void rollback(id) }) });
      return 'applied';
    } catch (error) {
      discard(preview.id);
      if (seq !== sequence.current) return 'failed';
      setReview(undefined);
      if (String(error).includes('COMPLOCK_STALE')) return prepare(job);
      toast.show(t(complockIssue(error)), { tone: 'error' });
      return 'failed';
    } finally {
      if (seq === sequence.current) setRunning(false);
    }
  };

  const updates = (ids: string[], restore = false) => prepare({
    kind: restore ? 'restore' : 'update',
    emptyMessage: restore ? t('performance.patch.notReady', {
      count: ids.length, name: componentName(t, ids[0], catalog, setup),
    }) : t('performance.install.current'),
    load: async () => {
      if (restore) {
        const seq = sequence.current;
        const checked = await useComplockStore.getState().checkUpdates(true);
        if (seq !== sequence.current || scope !== getInstallationScope(useAppStore.getState().settings)) return null;
        // A publisher can validate the same files for a new game build.
        // The main process checks the actual variant and build again in preview.
        const selected = checked.filter(item => ids.includes(item.componentId));
        if (!selected.some(item => item.state === 'available' || item.state === 'current')) {
          if (selected.length && selected.every(item => item.state === 'pinned')) throw new Error('COMPLOCK_PINNED');
          if (selected.length && selected.every(item => item.state === 'modified' || item.state === 'custom')) {
            throw new Error('COMPLOCK_LOCALLY_MODIFIED');
          }
          return null;
        }
      }
      return previewComplockUpdates(ids, restore);
    },
  });
  const preview = review?.preview;
  const exact = review?.job.exact;
  const performance = preview?.performance;
  const dialog = review && preview && (preview.blockers.includes('COMPLOCK_HUD_CHOICE') ? (
    <HudOwnershipModal findings={preview.compatibility} onChoose={choice => void prepare(review.job, review.direct, choice)}
      onClose={close} busy={running} />
  ) : (
    <ComplockReviewModal key={preview.id} preview={preview} update={!!review.job.kind} busy={busy}
      variantFor={(id, variant) => selectedVariantName(t, id, variant, catalog, setup)}
      nameFor={id => componentName(t, id, catalog, setup)} onClose={close} onCommit={ids => void apply(review, ids)}
      onExact={exact && performance
        ? ids => void prepare(exact(performance, review.hud), true, undefined, ids) : undefined} />
  ));
  const importPack = () => prepare({ load: () => importComplockPackZip() });
  return { busy, updating, dialog, updates, prepare, rollback, archiveLedger, recovery, importPack };
}
