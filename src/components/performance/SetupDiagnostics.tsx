import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useComplockStore } from '../../stores/complockStore';
import type { PerformanceDiagnostic } from '../../types/performance';
import { Button } from '../common/ui';
import { componentName } from './complockMessages';
import { ValueRow } from './PerformanceUI';
import { valueTable } from './performanceStyles';

function Finding({ item, onReview }: {
  item: PerformanceDiagnostic;
  onReview: (item: PerformanceDiagnostic) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { catalog, setup } = useComplockStore();
  const { reasonKey, action, evidence } = item;
  const moduleName = item.componentId && componentName(t, item.componentId, catalog, setup);
  const hasAutoexec = evidence.some(entry => entry.source === 'autoexec.cfg');
  const steps = reasonKey === 'performance.diagnostics.frameCaps'
    ? [...new Set(evidence.map(e => e.source))].map(source => t(`performance.check.caps.${source.split('.')[0]}`))
    : [t(`${reasonKey}.fix`), t(`${reasonKey}.verify`)];
  return (
    <div data-attention="diagnostic" className="border-b border-hl/5 px-5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-56">
          <h4 className="text-sm font-medium text-text-primary">{t(`${reasonKey}.title`)}</h4>
          <p className="mt-0.5 text-xs text-text-secondary">{t(`${reasonKey}.description`)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasAutoexec && <Button size="sm" variant="secondary" data-open-autoexec="" onClick={() => navigate('/autoexec')}>
            {t('performance.check.openAutoexec')}
          </Button>}
          {action && action !== 'review-frame-cap' &&
            <Button size="sm" variant="secondary" onClick={() => onReview(item)}>
              {action === 'review-setting' && evidence.length > 1
                ? t('performance.check.reviewSettings') : t(`performance.check.${action}`)}
            </Button>}
          <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
            {t('performance.check.howToFix')}<ChevronDown aria-hidden className={`size-3.5 ${open ? 'rotate-180' : ''}`} />
          </Button>
        </div>
      </div>
      {open && <div className="mt-3 space-y-3 text-xs text-text-secondary">
        <dl className={valueTable}>
          {moduleName && <ValueRow label={t('performance.check.component')}>{moduleName}</ValueRow>}
          {evidence.map(({ source, key, value }, index) => {
            if (source === 'mods' && moduleName && !key && !value) return null;
            const label = source === 'autoexec.cfg' ? <code className="font-mono">{source}</code>
              : t(`performance.check.${source.split('.')[0]}`);
            const setting = [key, value].filter(Boolean).join(' ');
            return <ValueRow key={index} label={label} code={!!key}>{setting || t('performance.check.unavailable')}</ValueRow>;
          })}
        </dl>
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
      </div>}
    </div>
  );
}

export default function SetupDiagnostics({ items, onReview, inspect, searching }: {
  items?: PerformanceDiagnostic[] | null;
  onReview: (item: PerformanceDiagnostic) => void;
  inspect: () => void;
  searching: boolean;
}) {
  const { t } = useTranslation();
  const visible = items?.filter(item => item.severity === 'warning' || searching);
  if (!searching && !visible?.length) return null;
  return (
    <div id="settings-performance-diagnostics" tabIndex={-1}>
      {visible?.map((item, i) => <Finding key={item.reasonKey + i} item={item} onReview={onReview} />)}
      {searching && <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hl/5 px-5 py-3 text-xs text-text-secondary">
        <p>{t(items === undefined ? 'performance.check.checking' : !items ? 'performance.check.failed' : items.length ? 'performance.check.description' : 'performance.check.clear')}</p>
        <Button size="sm" variant="secondary" disabled={items === undefined} onClick={inspect}>{t('performance.hub.diagnose')}</Button>
      </div>}
    </div>
  );
}
