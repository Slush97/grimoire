import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { diagnosePerformanceSetup } from '../../lib/api';
import { useComplockStore } from '../../stores/complockStore';
import type { PerformanceDiagnostic } from '../../types/performance';
import { Button } from '../common/ui';
import { componentName } from './complockMessages';
import { Disclosure, PerformanceDialog } from './PerformanceUI';

export default function SetupDiagnosticsModal({ onReview, onClose }: {
  onReview: (item: PerformanceDiagnostic) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const catalog = useComplockStore(s => s.catalog);
  const setup = useComplockStore(s => s.setup);
  const [items, setItems] = useState<PerformanceDiagnostic[]>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let stale = false;
    void diagnosePerformanceSetup().then(result => {
      if (!stale) setItems(result);
    }).catch(() => { if (!stale) setError(true); });
    return () => { stale = true; };
  }, [attempt]);
  return (
    <PerformanceDialog name="diagnostics" title={t('performance.hub.diagnose')} onClose={onClose}
      footer={<Button variant="secondary" onClick={onClose}>{t('common.actions.done')}</Button>}>
      <p className="text-xs">{t('performance.check.description')}</p>
      {error ? (
        <div className="flex items-center justify-between gap-3">
          <p role="alert" className="text-state-danger">{t('performance.check.failed')}</p>
          <Button size="sm" variant="secondary" onClick={() => { setError(false); setAttempt(attempt + 1); }}>
            {t('common.actions.retry')}
          </Button>
        </div>
      ) : !items ? <p role="status">{t('performance.check.checking')}</p> :
        items.length === 0 ? <p role="status" className="text-text-primary">{t('performance.check.clear')}</p> : (
          <ul className="divide-y divide-border">
            {items.map((item, i) => (
              <li key={i} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0 flex-1 basis-72 space-y-2">
                  <p className="flex items-start gap-2 text-text-primary">
                    {item.severity === 'warning' && <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-state-warning" />}
                    {t(item.reasonKey)}
                  </p>
                  {item.componentId && <p className="text-xs">{t('performance.check.component', {
                    id: componentName(t, item.componentId, catalog, setup),
                  })}</p>}
                  <ul className="space-y-1 break-all text-xs">
                    {item.evidence.map(({ source, key, value }, index) => (
                      <li key={index} className="flex flex-wrap gap-x-2">
                        {source === 'autoexec.cfg' ? <code className="font-mono">{source}</code>
                          : <span>{t(`performance.check.${source.split('.')[0]}`)}</span>}
                        {key && <code className="font-mono">{key}</code>}
                        {value != null && <span className="tabular-nums">{value}</span>}
                      </li>
                    ))}
                  </ul>
                  {item.action === 'review-frame-cap' && (
                    <Disclosure title={t('performance.check.review-frame-cap')} initial={items.length <= 2}>
                      {[...new Set(item.evidence.map(e => e.source))].map(source => (
                        <p key={source}>{t(`performance.check.caps.${source.split('.')[0]}`)}</p>
                      ))}
                    </Disclosure>
                  )}
                </div>
                {item.action && item.action !== 'review-frame-cap' && <Button size="sm" variant="ghost" onClick={() => onReview(item)}>
                  {t(`performance.check.${item.action}`)}
                </Button>}
              </li>
            ))}
          </ul>
        )}
    </PerformanceDialog>
  );
}
