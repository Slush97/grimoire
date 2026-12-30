import { useTranslation } from 'react-i18next';
import type { PerformancePlanPreview, PerformanceUpstreamDiff } from '../../types/performance';
import { Button } from '../common/ui';
import PerformancePlanDetails, { TuningList } from './PerformancePlanDetails';
import { canAllow } from '../../lib/performanceSelection';
import type { EngineChoice } from './performanceDraft';
import { ExactConfigToggle, PerformanceDialog } from './PerformanceUI';
import { modalWell } from './performanceStyles';
import type { EngineReview, usePlanPreview } from './usePlanPreview';

interface ReviewProps {
  busy: boolean;
  onClose: () => void;
  onCommit: (plan: PerformancePlanPreview, choice: EngineChoice) => void;
  onExact: (plan: PerformancePlanPreview, choice: EngineChoice) => void;
}

export default function PerformancePlanReviewModal({ preview, label, loading, busy, onClose, onCommit, onPreview, onExact }: ReviewProps & {
  preview: EngineReview; label: string; loading: boolean;
  onPreview: (choice: EngineChoice) => void;
}) {
  const { t } = useTranslation();
  const { plan, request } = preview;
  const disabled = busy || loading;
  const blocked = disabled || !plan || !!plan.blockers?.length;
  const offerExact = request.safetyShield !== false && plan?.heldBack.some(canAllow);
  return (
    <PerformanceDialog title={t('performance.plan.title')} name="plan" size="lg" busy={busy} onClose={onClose}
      subtitle={t('performance.plan.release', { name: label, version: request.version })}
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={onClose}>{t('common.actions.cancel')}</Button>
        {offerExact && plan && (
          <Button variant="secondary" data-apply-exact="" disabled={blocked}
            onClick={() => onExact(plan, request)}>{t('performance.plan.applyExact')}</Button>
        )}
        <Button isLoading={busy} disabled={blocked}
          onClick={() => plan && onCommit(plan, request)}>{t(offerExact ? 'performance.plan.applyTuned' : 'performance.plan.apply')}</Button>
      </>}>
      {loading && <p role="status" className={`${modalWell} px-4 py-3 text-xs`}>{t('performance.plan.loading')}</p>}
      {preview.error && <p role="alert" className={`${modalWell} px-4 py-3 text-xs text-state-danger`}>{t(preview.error)}</p>}
      {plan && <PerformancePlanDetails plan={plan} exceptions={{
        busy: disabled, allowed: request.allowedKeys ?? [],
        onChange: allowedKeys => onPreview({ ...request, allowedKeys }),
      }} />}
    </PerformanceDialog>
  );
}

export function TuningFilterModal({ choice, preview, onClose, onStage, onExactChange, repair }: {
  choice: EngineChoice; preview: ReturnType<typeof usePlanPreview>;
  onClose: () => void; onStage: (choice: EngineChoice) => void; onExactChange: (exact: boolean) => void;
  repair?: () => void;
}) {
  const { t } = useTranslation();
  const { busy, error, current: plan } = preview;
  return (
    <PerformanceDialog name="shield" size="lg" title={t('performance.shield.title')} subtitle={t('performance.shield.scope')} onClose={onClose}
      footer={<Button variant="secondary" onClick={onClose}>{t('common.actions.done')}</Button>}>
      <div className={`${modalWell} px-4 py-3`}>
        <ExactConfigToggle checked={choice.safetyShield === false} onChange={onExactChange} disabled={busy} />
        {repair && <div className="mt-3 border-t border-border/60 pt-3">
          <Button variant="secondary" size="sm" disabled={busy} onClick={repair}>{t('performance.review.repair')}</Button>
        </div>}
      </div>
      {busy && <p role="status" className={`${modalWell} px-4 py-3 text-xs`}>{t('performance.plan.loading')}</p>}
      {error && <p role="alert" className={`${modalWell} px-4 py-3 text-xs text-state-danger`}>{t(error)}</p>}
      {plan && <TuningList entries={plan.heldBack} exceptions={{ busy, allowed: choice.allowedKeys ?? [],
        onChange: allowedKeys => onStage({ ...choice, allowedKeys }) }} />}
    </PerformanceDialog>
  );
}

export function UpstreamDiffModal({ diff, busy, onClose, onCommit, onExact }: Omit<ReviewProps, 'onCommit' | 'onExact'> & {
  diff: PerformanceUpstreamDiff; onCommit: (plan: PerformancePlanPreview) => void;
  onExact: (plan: PerformancePlanPreview) => void;
}) {
  const { t } = useTranslation();
  const plan = diff.preview;
  if (!plan) return null;
  return (
    <PerformanceDialog name="upstream" size="lg" title={t('performance.review.title')} onClose={onClose} busy={busy}
      subtitle={t(diff.currentVersion === diff.latestVersion ? 'performance.review.revision' : 'performance.review.summary', {
        from: diff.currentVersion, to: diff.latestVersion, added: diff.addedCount,
        changed: diff.changedCount, removed: diff.removedCount,
      })}
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={onClose}>{t('performance.review.keep')}</Button>
        {plan.heldBack.some(canAllow) && (
          <Button variant="secondary" data-apply-exact="" disabled={busy || !!plan.blockers?.length}
            onClick={() => onExact(plan)}>{t('performance.plan.applyExact')}</Button>
        )}
        <Button isLoading={busy} disabled={!!plan.blockers?.length} onClick={() => onCommit(plan)}>
          {t('performance.review.apply')}
        </Button>
      </>}>
      <PerformancePlanDetails plan={plan} riskHighlights={diff.riskHighlights} />
    </PerformanceDialog>
  );
}
