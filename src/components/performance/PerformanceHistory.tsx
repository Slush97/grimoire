import { useState } from 'react';
import { Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  restoreLastWorkingPerformanceSetup, restorePerformanceHistoryEntry, rollbackComplockUpdate,
  runPatchGuard, setPatchGuardPolicy,
} from '../../lib/api';
import type { PatchGuardResult, PatchPolicy, PerformanceConfigStatus, PerformanceHistoryEntry } from '../../types/electron';
import { useComplockStore } from '../../stores/complockStore';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { useAppStore } from '../../stores/appStore';
import { Button, SegmentedControl } from '../common/ui';
import { Disclosure } from './PerformanceUI';
import { joined, panel } from './performanceStyles';
import { complockIssue, componentName } from './complockMessages';
import { refreshAfterComplock } from './useComplockReview';
import { usePerformanceToast } from './usePerformanceToast';

const recoveryButton = 'disabled:border-border disabled:bg-bg-sunken disabled:text-text-tertiary disabled:opacity-60! disabled:hover:bg-bg-sunken';

export default function PerformanceHistory({ entries, disabled, undo, onRun, onLaunch, label, onRefresh }: {
  entries: PerformanceHistoryEntry[];
  disabled: boolean;
  undo?: () => void;
  onRun: (action: () => Promise<PerformanceConfigStatus>) => void;
  onLaunch: () => void;
  label: (id: string) => string;
  onRefresh: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { show: showToast } = usePerformanceToast();
  const { setup, catalog, refreshSetup } = useComplockStore();
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<PatchGuardResult>();
  const guard = useGameinfoStore(state => state.gameinfo?.patchGuard);
  const locked = busy || disabled;
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); }
    catch (e) { showToast(t(complockIssue(e)), { tone: 'error' }); }
    finally { setBusy(false); }
  };
  const changePolicy = (policy: PatchPolicy) => run(async () => {
    await setPatchGuardPolicy(policy);
    setReport(undefined);
    await refreshSetup();
  });
  const check = () => run(async () => {
    const result = await runPatchGuard();
    setReport(result);
    if (result.deferred) return;
    await Promise.allSettled([
      refreshSetup(), useGameinfoStore.getState().recheck(),
      useAppStore.getState().loadMods({ silent: true, afterCurrent: true }),
    ]);
    onRefresh();
  });
  const rollback = () => run(async () => {
    await refreshAfterComplock(await rollbackComplockUpdate(setup?.rollbackId));
    onRefresh();
    showToast(t('performance.history.rolledBack'), { tone: 'success' });
  });
  const policy = setup?.policy ?? guard?.policy ?? 'protective';
  const findings = report?.findings ?? guard?.findings ?? [];
  return (
    <div className="space-y-4">
      <section id="settings-performance-recovery" tabIndex={-1} aria-labelledby="performance-recovery-title" className={`${panel} space-y-3 p-4`}>
        <h3 id="performance-recovery-title" className="text-base font-medium text-text-primary">{t('performance.history.recovery')}</h3>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" className={recoveryButton} disabled={locked || !undo}
            onClick={undo}>{t('performance.history.undo')}</Button>
          <Button variant="secondary" size="sm" className={recoveryButton}
            disabled={locked || !entries.some((e, i) => e.approvedDigest && (e.working || i > 0))}
            onClick={() => onRun(restoreLastWorkingPerformanceSetup)}>{t('performance.history.working')}</Button>
          {setup?.canRollback && <Button variant="secondary" size="sm" disabled={locked}
            onClick={() => void rollback()}>{t('performance.history.rollback')}</Button>}
          <Button variant="secondary" size="sm" icon={Play} onClick={onLaunch} disabled={locked}>{t('performance.hub.launch')}</Button>
        </div>
        <p className="text-xs text-text-secondary">{t('performance.history.scope')}</p>
      </section>
      <section id="settings-performance-guard" tabIndex={-1} aria-labelledby="performance-guard-title" className={`${panel} space-y-3 p-4`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id="performance-guard-title" className="text-base font-medium text-text-primary">{t('performance.patch.title')}</h3>
          <SegmentedControl<PatchPolicy> value={policy} variant="joined" className={joined} size="sm" disabled={locked || !setup}
            label={t('performance.patch.policy')} onChange={value => void changePolicy(value)}
            options={(['protective', 'warn-only', 'strict'] as const).map(value =>
              ({ value, label: t(`performance.patch.policyName.${value}`) }))} />
        </div>
        <p className="text-sm text-text-secondary">{t(`performance.patch.description.${policy}`)}</p>
        <p className="text-xs text-text-secondary">{t('performance.patch.limits')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" size="sm" disabled={locked} onClick={() => void check()}>{t('performance.patch.run')}</Button>
          {report && <p role="status" className="text-xs text-text-secondary tabular-nums">
            {report.deferred ? t(`performance.patch.${report.deferred}`) :
              t('performance.patch.result', { count: report.findings.length, paused: report.findings.filter(f => f.paused).length })}
          </p>}
        </div>
        {findings.map(item => (
          <div key={item.componentId} className="border-t border-border pt-2 text-xs text-text-secondary">
            <span className="font-medium text-text-primary">{componentName(t, item.componentId, catalog, setup)}</span>
            {' '}{t(`performance.patch.${item.reason}`)}
            {item.paths.length > 0 && <Disclosure title={t('performance.hud.files')} meta={item.paths.length}>
              <ul className="space-y-1 break-all font-mono">{item.paths.map(path => <li key={path}>{path}</li>)}</ul>
            </Disclosure>}
          </div>
        ))}
      </section>
      <section id="settings-performance-history" tabIndex={-1} aria-labelledby="performance-history-title" className={`${panel} space-y-3 p-4`}>
        <h3 id="performance-history-title" className="text-base font-medium text-text-primary">{t('performance.history.title')}</h3>
        {!entries.length && <p className="text-sm text-text-secondary">{t('performance.history.empty')}</p>}
        <ol className="ml-1.5 space-y-3 border-l border-border pl-4">
          {entries.map((entry, index) => {
            const name = entry.presetId ? label(entry.presetId) : t('performance.history.stock');
            const date = new Date(entry.createdAt).toLocaleString(i18n.resolvedLanguage);
            return (
              <li key={entry.id} className="relative flex flex-wrap items-center justify-between gap-3" data-history-entry={entry.id}>
                <span aria-hidden className="absolute top-1.5 -left-4 -translate-x-1/2 rounded-sm bg-bg-secondary ring-4 ring-bg-secondary">
                  <span className={`block size-2 rounded-sm ${index === 0 ? 'bg-accent' : 'bg-hl/25'}`} />
                </span>
                <div className="min-w-0 space-y-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm text-text-primary tabular-nums">
                    <span className="font-medium">{t(`performance.history.action.${entry.action}`, { name })}</span>
                    {entry.version && <span className="rounded-sm bg-hl/5 px-1.5 py-0.5 text-2xs text-text-secondary">{entry.version}</span>}
                    {entry.working && <span className="text-xs text-text-secondary">{t('performance.history.confirmed')}</span>}
                  </p>
                  <time className="block text-xs text-text-tertiary tabular-nums" dateTime={entry.createdAt} title={entry.revision}>{date}</time>
                </div>
                {entry.approvedDigest && index > 0 && <Button size="sm" variant="ghost" disabled={locked}
                  aria-label={t('performance.history.restoreEntry', { name, date })}
                  onClick={() => onRun(() => restorePerformanceHistoryEntry(entry.id))}>{t('performance.restore')}</Button>}
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
