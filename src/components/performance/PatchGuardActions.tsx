import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { launchModded, previewPausedComplockModules } from '../../lib/api';
import { useComplockStore } from '../../stores/complockStore';
import { showToast } from '../../stores/toastStore';
import { Button } from '../common/ui';
import { componentName } from './complockMessages';
import type { useComplockReview } from './useComplockReview';

export default function PatchGuardActions({ onReview, review, ids, disabled, banner }: {
  onReview: () => void;
  review: ReturnType<typeof useComplockReview>;
  ids: string[];
  disabled?: boolean;
  banner?: boolean;
}) {
  const { t } = useTranslation();
  const { checking, catalog, setup } = useComplockStore();
  const [launching, setLaunching] = useState(false);
  const busy = disabled || checking || review.busy || launching;
  const play = async () => {
    setLaunching(true);
    try { await launchModded(); }
    catch { showToast(t('performance.patch.launchFailed'), { tone: 'error' }); }
    finally { setLaunching(false); }
  };
  return (
    <>
      <Button variant="secondary" size="sm" data-patch-play="" disabled={busy} isLoading={launching} onClick={() => void play()}>
        {t('performance.patch.play', { count: ids.length, name: componentName(t, ids[0], catalog, setup) })}
      </Button>
      <Button variant="secondary" size="sm" data-patch-enable="" disabled={busy}
        onClick={() => void review.prepare({ load: () => previewPausedComplockModules(ids) }, true)}>
        {t('performance.patch.enable')}
      </Button>
      <Button variant="ghost" size="sm" disabled={busy} isLoading={checking} onClick={() => void review.check()}>
        {t(banner ? 'performance.patch.checkCatalog' : 'performance.patch.check')}
      </Button>
      <Button variant="update" size="sm" disabled={busy} onClick={() => void review.updates(ids, true)}>
        {t('performance.patch.restore')}
      </Button>
      <Button variant="ghost" size="sm" disabled={busy} onClick={onReview}>
        {t(banner ? 'performance.patch.performance' : 'performance.patch.review')}
      </Button>
    </>
  );
}
