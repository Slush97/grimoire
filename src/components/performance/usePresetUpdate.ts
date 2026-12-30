import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { checkPerformanceLatest, getPerformanceLatestInfo, getPerformanceUpstreamDiff } from '../../lib/api';
import { hasPinnedVersion } from '../../lib/performanceSelection';
import { useAppStore } from '../../stores/appStore';
import type { EngineChoice } from './performanceDraft';
import { usePerformanceToast } from './usePerformanceToast';
import type { PerformanceConfigStatus, PerformanceLatestInfo, PerformancePresetSummary, PerformanceUpstreamDiff } from '../../types/electron';

export function usePresetUpdate(preset?: PerformancePresetSummary, status?: PerformanceConfigStatus) {
  const { t } = useTranslation();
  const { show: showToast } = usePerformanceToast();
  const settings = useAppStore(s => s.settings);
  const [latest, setLatest] = useState<PerformanceLatestInfo | null>(null);
  const [review, setReview] = useState<PerformanceUpstreamDiff | null>(null);
  const [busy, setBusy] = useState(false);
  const [explicit, setExplicit] = useState<string>();
  const id = preset?.id;
  const remote = preset?.tier !== 'clean';
  const tracking = settings?.performanceTrackLatest !== false;
  const active = status?.state === 'applied' && status.appliedPresetId === id;
  const bundled = active && preset?.versions.some(item => item.version === status.appliedVersion);
  const info = latest?.presetId === id && (tracking || explicit === id) ? latest : null;
  const candidate = info?.version && !info.matchesBundled ? info : null;
  const source = candidate ?? (bundled ? preset?.versions[0] : null);
  const changed = !!source && (status?.appliedVersion !== source.version ||
    (!!source.commit && !!status?.appliedRelease && source.commit !== status.appliedRelease.commit));
  const autoSuggest = preset && (!remote || tracking) && !hasPinnedVersion(settings, preset);
  const available = !!preset && ((active && changed && (explicit === id || autoSuggest))
    || (!active && explicit === id && !!candidate));

  useEffect(() => {
    if (!id || !tracking || !remote || !active) return;
    let stale = false;
    // Read the local cache. Only a requested check contacts the publisher.
    void getPerformanceLatestInfo(id).then(result => {
      if (!stale) setLatest(result);
    }).catch(() => { /* No cached revision yet. */ });
    return () => { stale = true; };
  }, [id, tracking, active, remote]);

  const check = async () => {
    if (!id || !remote) return;
    setBusy(true);
    try {
      const result = await checkPerformanceLatest(id, true);
      setLatest(result);
      setExplicit(id);
      if (result.error) showToast(t('performance.hub.checkFailed'), { tone: 'warning' });
      else if (!result.version || (result.matchesBundled && (!active || !changed)) ||
        (result.version === status?.appliedVersion && result.commit === status.appliedRelease?.commit)) {
        showToast(t('performance.hub.current'));
      }
    } catch { showToast(t('performance.hub.checkFailed'), { tone: 'error' }); }
    finally { setBusy(false); }
  };

  const open = async (draft?: EngineChoice) => {
    if (!id) return;
    setBusy(true);
    try {
      const diff = await getPerformanceUpstreamDiff(id, !candidate, draft);
      if (diff.hasUpdate && diff.preview) setReview(diff);
      else showToast(t('performance.hub.current'));
    } catch { showToast(t('performance.error.stale'), { tone: 'error' }); }
    finally { setBusy(false); }
  };
  const setTracking = async (enabled: boolean) => {
    if (!settings) return;
    setExplicit(undefined);
    await useAppStore.getState().saveSettings({ ...settings, performanceTrackLatest: enabled });
  };
  return { latest: info, available, busy, check, open, review, tracking, setTracking, close: () => setReview(null) };
}
