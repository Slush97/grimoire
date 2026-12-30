import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  diagnosePerformanceSetup, getHardwareProfile, getPerformanceConfigStatus, getPerformanceHistory, launchWithoutPerformance, listPerformancePresets,
} from '../../lib/api';
import { performanceScope, queuePerformanceWrite, waitForPendingPerformanceWrite } from '../../lib/performanceWrites';
import { sortPresetsByTier } from '../../lib/performanceSelection';
import { useAppStore } from '../../stores/appStore';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { useComplockStore } from '../../stores/complockStore';
import type { EngineEdit } from './performanceChoices';
import { usePerformanceToast } from './usePerformanceToast';
import type {
  PerformanceConfigStatus, PerformanceDiagnostic, PerformanceHardwareProfile, PerformanceHistoryEntry, PerformancePresetSummary,
} from '../../types/electron';

export function usePerformanceSetup() {
  const { t } = useTranslation();
  const { show: showToast } = usePerformanceToast();
  const [status, setStatus] = useState<PerformanceConfigStatus>();
  const [hardware, setHardware] = useState<PerformanceHardwareProfile | null>(null);
  const [presets, setPresets] = useState<PerformancePresetSummary[]>();
  const [history, setHistory] = useState<PerformanceHistoryEntry[]>([]);
  const [diagnostics, setDiagnostics] = useState<PerformanceDiagnostic[] | null>();
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState<{ key: string; project?: EngineEdit }[]>([]);
  const scope = performanceScope();
  const readId = useRef(0);
  const refreshSetup = useComplockStore(state => state.refreshSetup);
  const refresh = useCallback(async () => {
    const id = ++readId.current;
    // The summary in Advanced can arrive after the controls are ready.
    void getHardwareProfile().catch(() => null).then(profile => {
      if (id === readId.current) setHardware(profile);
    });
    const [current, entries, list] = await Promise.allSettled([
      getPerformanceConfigStatus(), getPerformanceHistory(), listPerformancePresets(),
    ]);
    if (id !== readId.current) return;
    setRevision(value => value + 1);
    setStatus(current.status === 'fulfilled' ? current.value : {
      state: 'error', message: '', appliedVersion: null, bundledVersion: '',
    });
    setHistory(entries.status === 'fulfilled' ? entries.value : []);
    setPresets(list.status === 'fulfilled'
      ? sortPresetsByTier(list.value.filter(preset => preset.id !== 'complock-only')) : []);
  }, []);
  useEffect(() => {
    let disposed = false;
    const read = async () => {
      if (await waitForPendingPerformanceWrite(scope) && !disposed) {
        void refresh();
        void refreshSetup();
      }
    };
    read();
    window.addEventListener('focus', read);
    const pending = readId;
    return () => { disposed = true; pending.current++; window.removeEventListener('focus', read); };
  }, [refresh, refreshSetup, scope]);

  // Diagnostics inspect local files only. Slow reads never hold the write
  // queue, and an older check cannot overwrite a newer result.
  useEffect(() => {
    if (!status) return;
    let stale = false;
    void diagnosePerformanceSetup().then(items => {
      if (!stale) setDiagnostics(items);
    }).catch(() => { if (!stale) setDiagnostics(null); });
    return () => { stale = true; };
  }, [status, revision]);

  const run = async (action: () => Promise<PerformanceConfigStatus | undefined>, key = 'recovery',
    success?: (result: PerformanceConfigStatus) => void, project?: EngineEdit) => {
    const job = { key, project };
    setPending(items => [...items, job]);
    try {
      await queuePerformanceWrite(scope, async () => {
        try {
          const result = await action();
          if (!result || scope !== performanceScope()) return;
          if (result.state === 'error') {
            showToast(t(result.message.includes('COMPLOCK_ROLLBACK_REQUIRED') ? 'performance.history.useRollback' :
              result.errorKey ? `performance.error.${result.errorKey}` : 'performance.error.write'), { tone: 'error' });
          } else success?.(result);
        } catch (error) {
          if (scope === performanceScope()) showToast(t(error instanceof Error && error.message.startsWith('performance.')
            ? error.message : 'performance.error.write'), { tone: 'error' });
        } finally {
          if (scope === performanceScope()) {
            const gameinfo = useGameinfoStore.getState();
            await Promise.allSettled([refresh(), gameinfo.recheck()]);
            // A gameinfo recheck can pause modules through Patch Guard.
            if (scope === performanceScope() && gameinfo.gameinfo) await refreshSetup();
          }
        }
      });
    } finally {
      setPending(items => items.filter(item => item !== job));
    }
  };

  const launch = () => run(async () => {
    try {
      await launchWithoutPerformance();
      showToast(t('performance.hub.launched'));
    } catch { showToast(t('performance.hub.launchFailed'), { tone: 'error' }); }
    return undefined;
  });
  return { status, hardware, presets, history, refresh, run, pending, busy: pending.length > 0, launch,
    diagnostics, revision, inspect: () => { setDiagnostics(undefined); setRevision(value => value + 1); } };
}

export async function rememberChoice(preset: PerformancePresetSummary, version: string, optIns: string[], videoVariant?: string | null) {
  const { settings, saveSettings } = useAppStore.getState();
  if (!settings) return;
  const versions = { ...settings.performanceConfigVersions };
  const variants = { ...settings.performanceVideoVariants };
  if (preset.versions.slice(1).some(v => v.version === version)) versions[preset.id] = version;
  else delete versions[preset.id];
  if (videoVariant) variants[preset.id] = videoVariant;
  await saveSettings({
    ...settings,
    performanceConfigPresetId: preset.id,
    performanceConfigOptIns: { ...settings.performanceConfigOptIns, [preset.id]: optIns },
    performanceConfigVersions: versions,
    performanceVideoVariants: variants,
  });
}
