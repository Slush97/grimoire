import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { launchModded, previewPausedComplockModules } from '../../lib/api';
import { waitForPendingPerformanceWrite } from '../../lib/performanceWrites';
import { useAppStore } from '../../stores/appStore';
import { useComplockStore } from '../../stores/complockStore';
import { useGameinfoStore } from '../../stores/gameinfoStore';
import { showToast } from '../../stores/toastStore';
import { Button } from '../common/ui';
import { componentName } from './complockMessages';
import type { useComplockReview } from './useComplockReview';

export function PatchGuardMessage({ ids, activeModules }: { ids: string[]; activeModules?: number }) {
  const { t } = useTranslation();
  const catalog = useComplockStore(s => s.catalog);
  const setup = useComplockStore(s => s.setup);
  const mods = useAppStore(s => s.mods);
  const configured = useGameinfoStore(s => s.gameinfo?.configured);
  const modules = activeModules ?? mods.filter(m => m.enabled && m.complock && !ids.includes(m.complock.componentId)).length;
  const active = configured === false ? 0 : modules + mods.filter(m => m.enabled && !m.complock).length;
  const name = componentName(t, ids[0], catalog, setup);
  return <>
    {t('performance.patch.paused', { count: ids.length, name })}
    {active > 0 && ' ' + t('performance.patch.active', { count: active })}
  </>;
}

export default function PatchGuardActions({ review, ids, disabled }: {
  review: ReturnType<typeof useComplockReview>;
  ids: string[];
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const { checking, catalog, setup } = useComplockStore();
  const [launching, setLaunching] = useState(false);
  const busy = disabled || checking || review.busy || launching;
  const play = async () => {
    setLaunching(true);
    try { if (await waitForPendingPerformanceWrite()) await launchModded(); }
    catch { showToast(t('performance.patch.launchFailed'), { tone: 'error' }); }
    finally { setLaunching(false); }
  };
  return (
    <div data-patch-actions="" className="flex flex-wrap items-center gap-2">
      <Button variant="update" size="sm" data-patch-restore="" disabled={busy} isLoading={checking}
        onClick={() => void review.updates(ids, true, true)}>
        {t('performance.patch.restore')}
      </Button>
      <Button variant="secondary" size="sm" data-patch-play="" disabled={busy} isLoading={launching} onClick={() => void play()}>
        {t('performance.patch.play', { count: ids.length, name: componentName(t, ids[0], catalog, setup) })}
      </Button>
      <Button variant="ghost" size="sm" data-patch-enable="" disabled={busy}
        onClick={() => void review.prepare({ load: () => previewPausedComplockModules(ids) }, true)}>
        {t('performance.patch.enable')}
      </Button>
    </div>
  );
}
