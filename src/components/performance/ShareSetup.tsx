import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy } from 'lucide-react';
import { exportPerformanceSetupCode, previewPerformanceSetupImport } from '../../lib/api';
import type { PerformanceSetupImport } from '../../types/performance';
import { useComplockStore } from '../../stores/complockStore';
import { Button } from '../common/ui';
import { FormField, Textarea } from '../common/forms';
import { Disclosure, ValueRow } from './PerformanceUI';
import { modalDescription, modalHeading, modalWell, valueTable } from './performanceStyles';
import { HeldBackList } from './PerformancePlanDetails';
import { importedSetup } from './performanceChoices';
import { componentName, selectedVariantName } from './complockMessages';

function ImportSummary({ result, title }: { result: PerformanceSetupImport; title: string }) {
  const { t } = useTranslation();
  const { catalog, setup: installed } = useComplockStore();
  const { existingHud, hardwareMismatches, modules, localPinsKept, setup } = result;
  const downloads = modules.filter(m => m.state === 'available' || m.state === 'different-variant').length;
  return (
    <div className={`${modalWell} divide-y divide-border/60`}>
      <div className="space-y-0.5 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className={modalHeading}>{title}</h3>
          {result.revisionChanged && <span className="text-xs text-state-warning">{t('performance.share.revision')}</span>}
        </div>
        <p className={modalDescription}>{[
          t('performance.share.matching', { count: modules.filter(m => m.state === 'already-installed').length }),
          t('performance.share.downloads', { count: downloads }),
        ].join(t('performance.hub.separator'))}</p>
        {setup.presetId === 'complock-only' && <p className={modalDescription}>{t('performance.share.keepEngine')}</p>}
        {result.revisionChanged && <p className={modalDescription}>{t('performance.share.reviewRevision')}</p>}
      </div>
      {modules.length > 0 && <dl className={valueTable}>
        {modules.map(module => {
          const choice = setup.modules.find(m => m.componentId === module.componentId);
          const name = componentName(t, module.componentId, catalog, installed);
          const variant = choice && choice.variantId !== 'default' &&
            selectedVariantName(t, module.componentId, choice.variantId, catalog, installed);
          return (
            <ValueRow key={module.componentId} label={variant ? t('performance.share.variant', { name, variant }) : name}>
              {t(`performance.share.state.${module.state}`)}
              {module.revisionChanged && t('performance.share.changed')}
            </ValueRow>
          );
        })}
      </dl>}
      {hardwareMismatches.length > 0 && (
        <div className="px-4">
          <Disclosure title={t('performance.share.hardware')} meta={hardwareMismatches.length} initial>
            <HeldBackList entries={hardwareMismatches} />
          </Disclosure>
        </div>
      )}
      <div className={`${modalDescription} space-y-1 px-4 py-3`}>
        {localPinsKept.length > 0 && <p>{t('performance.share.pins')}
          {' '}<code className="break-all font-mono">{localPinsKept.join(', ')}</code></p>}
        {existingHud.length > 0 && <p className="wrap-anywhere">{t('performance.share.huds', { names: existingHud.map(h => h.name).join(', ') })}</p>}
        <p>{t('performance.share.localReview')}</p>
      </div>
    </div>
  );
}

export default function ShareSetup({ revision, onApply, label, disabled }: {
  revision: number;
  onApply: (result: PerformanceSetupImport) => void;
  label: (id: string) => string;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [code, setCode] = useState('');
  // A local pin, HUD or installed revision may have changed during review.
  // Keep the pasted code but require a new preview after a setup refresh.
  const [review, setReview] = useState<{ revision: number; result: PerformanceSetupImport }>();
  const result = review?.revision === revision ? review.result : undefined;
  const [busy, setBusy] = useState<'copy' | 'preview'>();
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    setBusy('copy');
    setError(undefined);
    setCopied(false);
    try {
      await navigator.clipboard.writeText(await exportPerformanceSetupCode());
      setCopied(true);
    } catch (e) {
      setError(String(e).includes('PERFORMANCE_NOT_CONFIGURED') ? 'performance.share.empty' : 'performance.share.copyFailed');
    } finally { setBusy(undefined); }
  };
  const preview = async () => {
    setBusy('preview');
    setError(undefined);
    try {
      setReview({ revision, result: await previewPerformanceSetupImport(code.trim()) });
    } catch (e) {
      setError(String(e).includes('PERFORMANCE_INVALID_CODE') ? 'performance.share.invalid' : 'performance.share.failed');
    } finally { setBusy(undefined); }
  };
  const imported = result && importedSetup(result);
  const canApply = !!imported && (!!imported.engine || imported.selections.length > 0);
  return (
    <section id="settings-performance-share" tabIndex={-1} className="space-y-3 border-t border-hl/5 px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-52 space-y-0.5">
          <h4 className={modalHeading}>{t('performance.hub.share')}</h4>
          <p className={modalDescription}>{t('performance.share.privacy')}</p>
        </div>
        <Button size="sm" variant="secondary" icon={Copy} onClick={() => void copy()} isLoading={busy === 'copy'} disabled={!!busy || disabled}>
          {t(copied ? 'performance.share.copied' : 'performance.share.copy')}
        </Button>
      </div>
      <FormField label={t('performance.share.input')}>
        <Textarea value={code} spellCheck={false} disabled={!!busy || disabled} maxLength={24576}
          className="block min-h-16 bg-bg-sunken! font-mono text-xs! break-all" placeholder={t('performance.share.placeholder')}
          onChange={e => { setCode(e.target.value); setReview(undefined); setError(undefined); setCopied(false); }} />
      </FormField>
      {error && <p role="alert" className="text-xs text-state-danger">{t(error)}</p>}
      {result && <ImportSummary result={result} title={label(result.setup.presetId)} />}
      {result && !canApply && <p role="status" className="text-xs text-text-secondary">{t('performance.share.nothing')}</p>}
      {!result ? (
        <Button variant="secondary" size="sm" disabled={!!busy || disabled || !code.trim()}
          isLoading={busy === 'preview'} onClick={() => void preview()}>
          {t('performance.share.preview')}
        </Button>
      ) : (
        <Button size="sm" data-performance-load-setup="" disabled={!canApply || !!busy || disabled || !!result.performance.blockers?.length}
          onClick={() => { onApply(result); setReview(undefined); }}>{t('performance.share.load')}</Button>
      )}
      {result?.performance.blockers?.map(key => (
        <p role="alert" key={key} className="text-xs text-state-warning">{t(`performance.warning.${key}`)}</p>
      ))}
    </section>
  );
}
