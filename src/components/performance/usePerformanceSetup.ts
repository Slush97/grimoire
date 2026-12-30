import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  getHardwareProfile, getPerformanceConfigStatus, getPerformanceHistory, launchWithoutPerformance, listPerformancePresets,
} from '../../lib/api';
import { sortPresetsByTier } from '../../lib/performanceSelection';
import { useAppStore } from '../../stores/appStore';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { useComplockStore } from '../../stores/complockStore';
import { usePerformanceToast } from './usePerformanceToast';
import type {
  PerformanceConfigStatus, PerformanceHardwareProfile, PerformanceHistoryEntry, PerformancePresetSummary,
} from '../../types/electron';

export function usePerformanceSetup() {
  const { t } = useTranslation();
  const { show: showToast } = usePerformanceToast();
  const [status, setStatus] = useState<PerformanceConfigStatus>();
  const [hardware, setHardware] = useState<PerformanceHardwareProfile | null>(null);
  const [presets, setPresets] = useState<PerformancePresetSummary[]>();
  const [history, setHistory] = useState<PerformanceHistoryEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const refreshSetup = useComplockStore(state => state.refreshSetup);
  const refresh = useCallback(async () => {
    const id = ++revision.current;
    const [current, profile, entries, list] = await Promise.allSettled([
      getPerformanceConfigStatus(), getHardwareProfile(), getPerformanceHistory(), listPerformancePresets(),
    ]);
    if (id !== revision.current) return;
    setStatus(current.status === 'fulfilled' ? current.value : {
      state: 'error', message: '', appliedVersion: null, bundledVersion: '',
    });
    setHardware(profile.status === 'fulfilled' ? profile.value : null);
    setHistory(entries.status === 'fulfilled' ? entries.value : []);
    setPresets(list.status === 'fulfilled'
      ? sortPresetsByTier(list.value.filter(preset => preset.id !== 'complock-only')) : []);
  }, []);
  useEffect(() => {
    const read = () => { void refresh(); void refreshSetup(); };
    read();
    window.addEventListener('focus', read);
    const pending = revision;
    return () => { pending.current++; window.removeEventListener('focus', read); };
  }, [refresh, refreshSetup]);

  const run = async (action: () => Promise<PerformanceConfigStatus>) => {
    setBusy(true);
    try {
      const result = await action();
      if (result.state === 'error') {
        showToast(t(result.message.includes('COMPLOCK_ROLLBACK_REQUIRED') ? 'performance.history.useRollback' :
          result.errorKey ? `performance.error.${result.errorKey}` : 'performance.error.write'), { tone: 'error' });
        return false;
      }
      return result;
    } catch {
      showToast(t('performance.error.write'), { tone: 'error' });
      return false;
    } finally {
      await Promise.allSettled([refresh(), useGameinfoStore.getState().recheck()]);
      setBusy(false);
    }
  };

  const launch = async () => {
    setBusy(true);
    try {
      await launchWithoutPerformance();
      showToast(t('performance.hub.launched'));
    } catch {
      showToast(t('performance.hub.launchFailed'), { tone: 'error' });
    } finally { setBusy(false); }
  };
  return { status, hardware, presets, history, refresh, run, busy, launch };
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
