import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  adoptComplockInstall, archiveExternalComplockLedger, cancelComplockPlan, chooseComplockHud, commitComplockPlan,
  importComplockPackZip, previewComplockInstall, previewComplockUpdates, resolveHudOwnership, rollbackComplockUpdate,
  setComplockEnabled, updateAndRestorePatchPausedModules, updateComplockComponents,
} from '../../lib/api';
import { getInstallationScope } from '../../lib/appSettings';
import { performanceScope, queuePerformanceWrite } from '../../lib/performanceWrites';
import { showToast } from '../../stores/toastStore';
import { useAppStore } from '../../stores/appStore';
import { useComplockStore } from '../../stores/complockStore';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { useModUpdatesStore } from '../../stores/modUpdatesStore';
import type { CompLockPreview, CompLockSelection, CompLockSetup, ModCompatibilityFinding } from '../../types/complock';
import { approvedFiles, reviewBlocked } from './performanceChoices';
import { componentName, complockIssue, selectedVariantName } from './complockMessages';
import ComplockConfirmModal from './ComplockConfirmModal';
import { usePerformanceToast } from './usePerformanceToast';

interface CompLockJob {
  load: () => Promise<CompLockPreview | CompLockSetup | null>;
  after?: () => Promise<void>;
  kind?: 'update' | 'restore' | 'import';
  emptyMessage?: string;
  message?: string;
  componentId?: string;
  selection?: CompLockSelection | null;
}

interface Decision {
  preview: CompLockPreview;
  switching: ModCompatibilityFinding[];
  update: boolean;
  resolve: (fingerprints: string[] | null) => void;
}

async function discard(id: string) {
  await cancelComplockPlan(id).catch(() => { /* Already consumed or expired. */ });
}

export async function refreshAfterComplock(setup: CompLockSetup) {
  useComplockStore.getState().changed(setup);
  await Promise.allSettled([
    useAppStore.getState().loadMods({ silent: true, afterCurrent: true }),
    useGameinfoStore.getState().recheck(),
  ]);
  await useComplockStore.getState().refreshSetup();
}

export function useComplockReview(onChanged?: () => void | Promise<void>, onClothConflict?: () => void) {
  const { t } = useTranslation();
  const toast = usePerformanceToast();
  const [decision, setDecision] = useState<Decision>();
  const [publishing, setPublishing] = useState(false);
  const [pending, setPending] = useState<CompLockJob[]>([]);
  const [failedLedger, setFailedLedger] = useState<string>();
  const cancel = useRef<(() => void) | null>(null);
  const lifetime = useRef(0);
  const scope = useAppStore(state => getInstallationScope(state.settings));
  const updating = useModUpdatesStore(state => state.state.updatingComplockIds);
  const catalog = useComplockStore(s => s.catalog);
  const setup = useComplockStore(s => s.setup);
  const ledger = setup?.externalLedger;
  const recovery = ledger && (ledger.state === 'changed' || ledger.state === 'unrecognized' ||
    ledger.token === failedLedger) ? ledger : undefined;
  const busy = pending.length > 0 || updating !== undefined;
  const current = () => scope === performanceScope();

  useEffect(() => {
    const generation = lifetime;
    return () => {
      generation.current++;
      cancel.current?.();
      cancel.current = null;
    };
  }, [scope]);

  const rollback = (id: string) => prepare({
    load: () => rollbackComplockUpdate(id), message: t('performance.history.rolledBack'),
  }, true);

  // An approval belongs to exactly one preview. Re-preparing a stale plan
  // remounts the dialog and does not inherit any earlier decisions.
  const publish = async (initial: CompLockPreview, job: CompLockJob, direct: boolean, generation: number) => {
    let preview = initial;
    let consumed = false;
    const hud = (plan: CompLockPreview) => plan.compatibility.filter(item => item.kind === 'coupled-hud');
    let switching = hud(preview);
    try {
      if (!current()) return;
      if (preview.blockers.includes('COMPLOCK_HUD_CHOICE')) {
        if (generation !== lifetime.current) return;
        preview = await chooseComplockHud(preview.id, 'switch-to-complock');
        if (!current()) return;
        if (hud(preview).length) switching = hud(preview);
        if (!switching.length) throw new Error('COMPLOCK_STALE');
      }
      if (preview.performance?.blockers?.includes('clothConflict')) throw new Error('COMPLOCK_CLOTH_CONFLICT');
      useComplockStore.setState({ overlaps: preview.compatibility });
      const update = job.kind === 'restore' || job.kind === 'update';
      let approved = approvedFiles(preview, new Set());
      const adopting = preview.adoption || preview.changes.some(change => change.action === 'adopt' || change.action === 'replace');
      if (direct && reviewBlocked(preview)) {
        throw new Error(preview.blockers[0] ?? 'COMPLOCK_SAFETY_INCOMPLETE');
      }
      if (!direct || !approved || switching.length || adopting) {
        if (generation !== lifetime.current) return;
        approved = await new Promise<string[] | null>(resolve => {
          cancel.current = () => resolve(null);
          setDecision({ preview, switching, update, resolve });
        });
        cancel.current = null;
        if (!approved || generation !== lifetime.current || !current()) return;
        setPublishing(true);
      }
      if (!approved || reviewBlocked(preview)) return;
      const token = { planId: preview.id, approvedFingerprints: approved };
      const result = job.kind === 'restore' ? await updateAndRestorePatchPausedModules(token)
        : job.kind === 'update' ? await updateComplockComponents(token)
        : await commitComplockPlan(preview.id, approved);
      consumed = true;
      return result;
    } finally {
      if (!consumed) await discard(preview.id);
      setDecision(existing => existing?.preview.id === preview.id ? undefined : existing);
      setPublishing(false);
    }
  };

  const prepare = async (job: CompLockJob, direct = false) => {
    const generation = lifetime.current;
    setPending(jobs => [...jobs, job]);
    toast.dismiss();
    try {
      await queuePerformanceWrite(scope, async () => {
        const previous = useComplockStore.getState().setup?.rollbackId;
        try {
          let next: CompLockSetup | undefined;
          for (let attempt = 0; attempt < 2; attempt++) {
            if (!current() || (!direct && generation !== lifetime.current)) return;
            const result = await job.load();
            if (!result) {
              if (job.emptyMessage && current()) toast.show(job.emptyMessage);
              return;
            }
            try {
              next = 'installed' in result ? result : await publish(result, job, direct, generation);
              break;
            } catch (error) {
              if (attempt || job.kind === 'import' || !String(error).includes('COMPLOCK_STALE')) throw error;
            }
          }
          if (!next || !current()) return;
          await refreshAfterComplock(next);
          if (!current()) return;
          await onChanged?.();
          if (!current()) return;
          const id = next.rollbackId !== previous ? next.rollbackId : undefined;
          toast.show(job.message ?? t('performance.install.success'), { tone: 'success', duration: 8000,
            ...(id && { actionLabel: t('common.actions.undo'), onAction: () => void rollback(id) }) });
          await job.after?.().catch(() => showToast(t('performance.hub.saveFailed'), { tone: 'warning' }));
        } catch (error) {
          if (!current()) return;
          await useComplockStore.getState().refreshSetup();
          if (!current()) return;
          const reason = complockIssue(error);
          const token = useComplockStore.getState().setup?.externalLedger?.token;
          if (reason === 'performance.issue.externalChanged' && token) {
            setFailedLedger(token);
            return;
          }
          if (reason === 'performance.issue.cloth' && onClothConflict) onClothConflict();
          else toast.show(t(reason), { tone: 'error' });
        }
      });
    } finally { setPending(jobs => jobs.filter(item => item !== job)); }
  };

  const change = (componentId: string, selection: CompLockSelection | null, variant = false) => {
    const name = componentName(t, componentId, catalog, setup);
    const message = t(!selection ? 'performance.module.turnedOff' :
      variant ? 'performance.module.changed' : 'performance.module.turnedOn', { name });
    return prepare({ componentId, selection, message, load: async () => {
      const installed = useComplockStore.getState().setup?.installed.find(item =>
        item.componentId === componentId && !item.customVariant);
      if (installed?.externallyManaged || installed?.detected) throw new Error('COMPLOCK_EXTERNAL');
      if (!selection) return installed?.wantedEnabled ? setComplockEnabled(componentId, false) : null;
      if (installed && !variant) {
        if (installed.wantedEnabled) return null;
        if (componentId === 'hud' || installed.safetyProfile?.verdict === 'requires-trust') {
          return previewComplockInstall({ installedOnly: true, selections: [{ componentId }] });
        }
        return setComplockEnabled(componentId, true);
      }
      return previewComplockInstall({ selections: [selection] });
    } }, true);
  };

  const updates = (ids: string[], restore = false, direct = false) => prepare({
    kind: restore ? 'restore' : 'update',
    emptyMessage: restore ? t('performance.patch.notReady', {
      count: ids.length, name: componentName(t, ids[0], catalog, setup),
    }) : t('performance.install.current'),
    load: async () => {
      if (restore) {
        const checked = await useComplockStore.getState().checkUpdates(true);
        if (!current()) return null;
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
  }, direct && ids.length === 1);

  const dialog = decision && <ComplockConfirmModal key={decision.preview.id} preview={decision.preview}
    switching={decision.switching} update={decision.update} busy={publishing}
    variantFor={(id, variant) => selectedVariantName(t, id, variant, catalog, setup)}
    nameFor={id => componentName(t, id, catalog, setup)}
    onClose={() => decision.resolve(null)} onCommit={decision.resolve} />;
  const importPack = () => prepare({ kind: 'import', load: () => importComplockPackZip() });
  const archiveLedger = (token: string) => prepare({
    load: () => archiveExternalComplockLedger(token), message: t('performance.catalog.archived'),
  }, true);
  const adopt = (token?: string) => prepare({ load: token ? () => adoptComplockInstall(undefined, token) : adoptComplockInstall });
  const switchBack = () => prepare({ load: () => resolveHudOwnership('keep-existing'),
    message: t('performance.module.turnedOff', { name: t('performance.component.hud') }) }, true);
  return { busy, pending, updating, dialog, updates, prepare, change, rollback, archiveLedger, recovery,
    adopt, importPack, switchBack };
}
