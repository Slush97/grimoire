import { useLayoutEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { usePerformanceDraftStore, type PerformanceApplyResult } from '../../stores/performanceDraftStore';
import { Button } from '../common/ui';
import { checkbox, link } from './performanceStyles';

export default function PendingChanges({ summary, busy, canApply, exact, offerExact, onExactChange, discard, submit }: {
  summary: string;
  busy: boolean;
  canApply: boolean;
  exact: boolean;
  offerExact: boolean;
  onExactChange: (value: boolean) => void;
  discard: () => void;
  submit: (action: 'review' | 'apply') => Promise<PerformanceApplyResult>;
}) {
  const { t } = useTranslation();
  const apply = () => submit('apply');
  useLayoutEffect(() => {
    usePerformanceDraftStore.setState({ pending: true, summary, busy, canApply, apply, discard });
  });
  useLayoutEffect(() => () => {
    usePerformanceDraftStore.setState({ pending: false }, true);
  }, []);
  return (
    <div data-performance-pending=""
      className="@container sticky bottom-0 z-30 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-sm border border-accent/45 bg-bg-secondary px-4 py-2 [anchor-name:--sticky-page-actions]">
      <div className="min-w-0 flex-1 basis-60">
        <p aria-live="polite" data-performance-summary="" className="truncate text-xs font-medium @min-[32rem]:text-sm" title={summary}>{summary}</p>
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-secondary">
          <button type="button" className={link} data-performance-review="" disabled={!canApply}
            onClick={() => submit('review')}>{t('performance.hub.review')}</button>
          {(offerExact || exact) && (
            <label className="inline-flex cursor-pointer items-center gap-2 hover:text-text-primary">
              <input type="checkbox" className={checkbox} data-performance-apply-exact="" checked={exact}
                disabled={!canApply} onChange={event => onExactChange(event.target.checked)} />
              {t('performance.shield.label')}
            </label>
          )}
        </div>
      </div>
      <div data-performance-actions="" className="ml-auto flex items-center gap-2">
        <Button data-performance-cancel="" variant="ghost" disabled={busy} onClick={discard}>{t('common.actions.cancel')}</Button>
        <Button data-performance-apply="" variant="primary" disabled={!canApply} onClick={apply}>{t('performance.plan.apply')}</Button>
      </div>
    </div>
  );
}
