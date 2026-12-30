import { useTranslation } from 'react-i18next';
import { useComplockStore } from '../../stores/complockStore';
import { Button } from '../common/ui';
import type { useComplockReview } from './useComplockReview';

export default function PatchGuardActions({ onReview, review, ids, disabled, banner }: {
  onReview: () => void;
  review: ReturnType<typeof useComplockReview>;
  ids: string[];
  disabled?: boolean;
  banner?: boolean;
}) {
  const { t } = useTranslation();
  const checking = useComplockStore(state => state.checking);
  const busy = disabled || checking || review.busy;
  return (
    <>
      <Button variant="ghost" size="sm" disabled={busy} isLoading={checking} onClick={() => void review.check()}>
        {t(banner ? 'performance.patch.checkCatalog' : 'performance.patch.check')}
      </Button>
      <Button variant="update" size="sm" disabled={busy} onClick={() => void review.updates(ids, true)}>
        {t('performance.patch.restore')}
      </Button>
      <Button variant="secondary" size="sm" disabled={review.busy} onClick={onReview}>
        {t(banner ? 'performance.patch.performance' : 'performance.patch.review')}
      </Button>
    </>
  );
}
