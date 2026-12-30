import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  cancelComplockPlan, chooseComplockHud, commitComplockPlan, previewComplockUpdates,
  updateAndRestorePatchPausedModules, updateComplockComponents,
} from '../../lib/api';
import { getInstallationScope } from '../../lib/appSettings';
import { useAppStore } from '../../stores/appStore';
import { useComplockStore } from '../../stores/complockStore';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { useModUpdatesStore } from '../../stores/modUpdatesStore';
import { showToast } from '../../stores/toastStore';
import type { CompLockPreview, CompLockSetup, HudOwnership } from '../../types/complock';
import { componentName, complockIssue } from './complockMessages';
import HudOwnershipModal from './HudOwnershipModal';
import ComplockReviewModal from './ComplockReviewModal';

type Load = () => Promise<CompLockPreview | null>;
interface Job {
  load: Load;
  after?: () => void;
  kind?: 'update' | 'restore';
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
 * release staged files. A replacement preview never inherits consent. */
export function useComplockReview(onChanged?: () => void) {
  const { t } = useTranslation();
  const [review, setReview] = useState<{ preview: CompLockPreview; job: Job }>();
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

  const prepare = async (job: Job, choice?: HudOwnership) => {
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
      setReview(preview ? { preview, job } : undefined);
      if (!preview) {
        if (job.kind) showToast(t(job.kind === 'restore' ? 'performance.patch.notReady' : 'performance.install.current'));
        return;
      }
      useComplockStore.setState({ overlaps: preview.compatibility });
    } catch (error) {
      if (sequence.current !== seq) return;
      close();
      showToast(t(complockIssue(error)), { tone: 'error' });
    } finally {
      if (sequence.current === seq) setRunning(false);
    }
  };

  const apply = async (approvedFingerprints: string[]) => {
    if (!review || !pendingId.current || busy) return;
    const { preview, job } = review;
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
      showToast(t('performance.install.success'), { tone: 'success' });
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
  const dialog = review && preview && (preview.blockers.includes('COMPLOCK_HUD_CHOICE') ? (
    <HudOwnershipModal findings={preview.compatibility} onChoose={choice => void prepare(review.job, choice)}
      onClose={close} busy={running} />
  ) : (
    <ComplockReviewModal key={preview.id} preview={preview} update={!!review.job.kind} busy={busy}
      variantFor={(id, variant) => catalog?.components.find(c => c.id === id)?.variants.find(v => v.id === variant)?.title ?? variant}
      nameFor={id => componentName(t, id, catalog, setup)} onClose={close} onCommit={ids => void apply(ids)} />
  ));
  return { busy, updating, dialog, check, updates, prepare };
}
