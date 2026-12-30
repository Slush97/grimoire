import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PerformancePlanPreview } from '../../types/performance';
import { Button } from '../common/ui';
import PerformancePlanDetails from './PerformancePlanDetails';
import type { usePresetUpdate } from './usePresetUpdate';

export default function UpstreamNotice({ upstream, onReview, onUpdate, disabled }: {
  upstream: ReturnType<typeof usePresetUpdate>;
  onReview: () => void;
  onUpdate: (plan?: PerformancePlanPreview | null) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const { review, available, busy, close } = upstream;
  const plan = review?.preview;
  if (!available && !plan) return null;
  return (
    <div data-attention="upstream" className="space-y-3 border-b border-hl/5 px-5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-text-primary">{t('performance.notice.update')}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" aria-expanded={!!plan} disabled={disabled || busy} onClick={plan ? close : onReview}>
            {t('performance.review.title')}<ChevronDown aria-hidden className={`size-3.5 ${plan ? 'rotate-180' : ''}`} />
          </Button>
          <Button size="sm" variant="update" disabled={disabled || busy || !!plan?.blockers?.length}
            onClick={() => onUpdate(plan)}>{t('performance.update')}</Button>
        </div>
      </div>
      {plan && <div data-performance-diff="" className="space-y-2 text-xs text-text-secondary">
        <p>{t(review.currentVersion === review.latestVersion ? 'performance.review.revision' : 'performance.review.summary', {
          from: review.currentVersion, to: review.latestVersion, added: review.addedCount,
          changed: review.changedCount, removed: review.removedCount,
        })}</p>
        <PerformancePlanDetails plan={plan} riskHighlights={review.riskHighlights} />
      </div>}
    </div>
  );
}
