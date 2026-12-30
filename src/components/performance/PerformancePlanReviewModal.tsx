import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PerformancePlanPreview, PerformanceUpstreamDiff } from '../../types/performance';
import { Button, Toggle } from '../common/ui';
import PerformancePlanDetails, { HeldBackList } from './PerformancePlanDetails';
import type { EngineChoice } from './performanceDraft';
import { Disclosure, PerformanceDialog } from './PerformanceUI';
import { usePlanPreview } from './usePlanPreview';

interface ReviewProps {
  busy: boolean;
  onClose: () => void;
  onCommit: (plan: PerformancePlanPreview, choice: EngineChoice) => void;
}

export default function PerformancePlanReviewModal({ choice, label, busy, onClose, onCommit }: ReviewProps & {
  choice: EngineChoice; label: string;
}) {
  const { t } = useTranslation();
  const [request, setRequest] = useState(choice);
  const preview = usePlanPreview(request);
  const { plan } = preview;
  const disabled = busy || preview.busy;
  return (
    <PerformanceDialog title={t('performance.plan.title')} name="plan" busy={busy} onClose={onClose}
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={onClose}>{t('common.actions.cancel')}</Button>
        <Button isLoading={busy} disabled={disabled || !plan || !!plan.blockers?.length}
          onClick={() => plan && onCommit(plan, request)}>{t('performance.plan.apply')}</Button>
      </>}>
      <p className="font-medium text-text-primary">{t('performance.plan.release', { name: label, version: request.version })}</p>
      {preview.busy && <p role="status">{t('performance.plan.loading')}</p>}
      {preview.error && <p role="alert" className="text-state-danger">{t(preview.error)}</p>}
      {plan && <PerformancePlanDetails plan={plan} exceptions={{
        busy: disabled, allowed: request.allowedKeys ?? [],
        onChange: allowedKeys => setRequest({ ...request, allowedKeys }),
      }} />}
    </PerformanceDialog>
  );
}

export function SafetyShieldModal({ choice, onClose, onStage }: {
  choice: EngineChoice; onClose: () => void; onStage: (choice: EngineChoice) => void;
}) {
  const { t } = useTranslation();
  const [request, setRequest] = useState(choice);
  const { busy, error, plan } = usePlanPreview(request);
  return (
    <PerformanceDialog name="shield" title={t('performance.shield.title')} onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{t('common.actions.close')}</Button>
        {request !== choice && <Button disabled={busy || !plan} onClick={() => onStage(request)}>
          {t('performance.shield.stage')}
        </Button>}
      </>}>
      <Toggle label={t('performance.shield.label')} description={t('performance.shield.description')}
        checked={request.safetyShield !== false}
        onChange={safetyShield => setRequest({ ...request, safetyShield })} disabled={busy} />
      {!request.safetyShield && <p className="text-xs text-state-warning">{t('performance.warning.shieldOff')}</p>}
      {busy && <p role="status">{t('performance.plan.loading')}</p>}
      {error && <p role="alert" className="text-state-danger">{t(error)}</p>}
      {plan && <>
        <p className="text-xs">{t('performance.shield.scope')}</p>
        <h3 className="font-medium text-text-primary tabular-nums">{t('performance.shield.count', { count: plan.heldBack.length })}</h3>
        <HeldBackList entries={plan.heldBack} exceptions={{ busy, allowed: request.allowedKeys ?? [],
          onChange: allowedKeys => setRequest({ ...request, allowedKeys }) }} />
      </>}
    </PerformanceDialog>
  );
}

export function UpstreamDiffModal({ diff, busy, onClose, onCommit }: Omit<ReviewProps, 'onCommit'> & {
  diff: PerformanceUpstreamDiff; onCommit: (plan: PerformancePlanPreview) => void;
}) {
  const { t } = useTranslation();
  const plan = diff.preview;
  if (!plan) return null;
  return (
    <PerformanceDialog name="upstream" title={t('performance.review.title')} onClose={onClose} busy={busy}
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={onClose}>{t('performance.review.keep')}</Button>
        <Button isLoading={busy} disabled={!!plan.blockers?.length} onClick={() => onCommit(plan)}>
          {t('performance.review.apply')}
        </Button>
      </>}>
      <p className="font-medium text-text-primary tabular-nums">
        {t(diff.currentVersion === diff.latestVersion ? 'performance.review.revision' : 'performance.review.summary', {
          from: diff.currentVersion, to: diff.latestVersion, added: diff.addedCount,
          changed: diff.changedCount, removed: diff.removedCount,
        })}
      </p>
      {diff.riskHighlights.length > 0 && (
        <div className="rounded-sm border border-state-warning/30 px-3">
          <Disclosure title={t('performance.plan.risky')} meta={diff.riskHighlights.length} initial>
            <HeldBackList entries={diff.riskHighlights} />
          </Disclosure>
        </div>
      )}
      <PerformancePlanDetails plan={plan} />
    </PerformanceDialog>
  );
}
