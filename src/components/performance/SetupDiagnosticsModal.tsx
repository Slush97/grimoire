import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { diagnosePerformanceSetup } from '../../lib/api';
import { useComplockStore } from '../../stores/complockStore';
import type { PerformanceDiagnostic } from '../../types/performance';
import { Button } from '../common/ui';
import { componentName } from './complockMessages';
import { Disclosure, PerformanceDialog, ValueRow } from './PerformanceUI';
import { modalDescription, modalHeading, modalWell, valueTable } from './performanceStyles';

function Finding({ item, moduleName, expanded, onReview, onOpenAutoexec }: {
  item: PerformanceDiagnostic;
  moduleName?: string;
  expanded: boolean;
  onReview: (item: PerformanceDiagnostic) => void;
  onOpenAutoexec: () => void;
}) {
  const { t } = useTranslation();
  const { reasonKey, action, evidence } = item;
  const hasAutoexec = evidence.some(entry => entry.source === 'autoexec.cfg');
  const review = action && action !== 'review-frame-cap' ? (
    <Button size="sm" variant="secondary" onClick={() => onReview(item)}>
      {action === 'review-setting' && evidence.length > 1
        ? t('performance.check.reviewSettings') : t(`performance.check.${action}`)}
    </Button>
  ) : null;
  const autoexec = hasAutoexec && (
    <Button size="sm" variant="secondary" data-open-autoexec="" onClick={onOpenAutoexec}>
      {t('performance.check.openAutoexec')}
    </Button>
  );
  const warning = item.severity === 'warning';
  const Icon = warning ? AlertTriangle : Info;
  const steps = reasonKey === 'performance.diagnostics.frameCaps'
    ? [...new Set(evidence.map(e => e.source))].map(source => t(`performance.check.caps.${source.split('.')[0]}`))
    : [t(`${reasonKey}.fix`), t(`${reasonKey}.verify`)];
  return (
    <li className={modalWell}>
      <div className="flex items-start gap-3 px-4 py-3">
        <span className={`grid size-7 shrink-0 place-items-center rounded-sm border ${warning
          ? 'border-state-warning/25 bg-state-warning/10 text-state-warning'
          : 'border-border bg-hl/5 text-text-secondary'}`}>
          <Icon aria-hidden className="size-4" />
        </span>
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className={`${modalHeading} mr-auto`}>{t(`${reasonKey}.title`)}</h3>
            {!(review && autoexec) && (review || autoexec)}
          </div>
          <p className={modalDescription}>{t(`${reasonKey}.description`)}</p>
          {review && autoexec && <div className="flex flex-wrap items-center gap-2 pt-2">{review}{autoexec}</div>}
        </div>
      </div>
      {(moduleName || evidence.length > 0) && (
        <dl className={`${valueTable} border-t border-border/60`}>
          {moduleName && <ValueRow label={t('performance.check.component')}>{moduleName}</ValueRow>}
          {evidence.map(({ source, key, value }, index) => {
            if (source === 'mods' && moduleName && !key && !value) return null;
            const label = source === 'autoexec.cfg' ? <code className="font-mono">{source}</code>
              : t(`performance.check.${source.split('.')[0]}`);
            const setting = [key, value].filter(Boolean).join(' ');
            return <ValueRow key={index} label={label} code={!!key}>{setting || t('performance.check.unavailable')}</ValueRow>;
          })}
        </dl>
      )}
      {steps.length > 0 && <div className="border-t border-border/60 px-4">
        <Disclosure title={t('performance.check.howToFix')} initial={expanded}>
          <ol className="space-y-2">
            {steps.map((step, index) => (
              <li key={index} className="flex items-start gap-2.5 leading-5">
                <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-sm bg-hl/5 text-2xs font-medium text-text-secondary tabular-nums">
                  {index + 1}
                </span>
                {step}
              </li>
            ))}
          </ol>
        </Disclosure>
      </div>}
    </li>
  );
}

export default function SetupDiagnosticsModal({ onReview, onClose }: {
  onReview: (item: PerformanceDiagnostic) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const openAutoexec = () => { onClose(); navigate('/autoexec'); };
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
    <PerformanceDialog name="diagnostics" title={t('performance.hub.diagnose')} subtitle={t('performance.check.description')}
      onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>{t('common.actions.done')}</Button>}>
      {error ? (
        <div className={`${modalWell} flex items-center justify-between gap-3 px-4 py-3`}>
          <p role="alert" className="text-xs text-state-danger">{t('performance.check.failed')}</p>
          <Button size="sm" variant="secondary" onClick={() => { setError(false); setAttempt(attempt + 1); }}>
            {t('common.actions.retry')}
          </Button>
        </div>
      ) : !items ? (
        <p role="status" className={`${modalWell} p-4 text-xs`}>{t('performance.check.checking')}</p>
      ) : items.length === 0 ? (
        <p role="status" className="flex items-center gap-3 rounded-sm border border-border bg-bg-primary/50 p-4 text-text-primary">
          <CheckCircle2 aria-hidden className="size-5 shrink-0 text-state-success" />
          {t('performance.check.clear')}
        </p>
      ) : (
        <ul className="space-y-3.5">
          {items.map((item, i) => (
            <Finding key={i} item={item} expanded={items.length <= 2} onReview={onReview} onOpenAutoexec={openAutoexec}
              moduleName={item.componentId && componentName(t, item.componentId, catalog, setup)} />
          ))}
        </ul>
      )}
    </PerformanceDialog>
  );
}
