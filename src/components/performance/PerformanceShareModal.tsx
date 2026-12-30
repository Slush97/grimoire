import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy } from 'lucide-react';
import { exportPerformanceSetupCode, previewPerformanceSetupImport } from '../../lib/api';
import type { PerformanceSetupImport } from '../../types/performance';
import { useComplockStore } from '../../stores/complockStore';
import { Button } from '../common/ui';
import { FormField, Textarea } from '../common/forms';
import { Disclosure, PerformanceDialog, ValueRow } from './PerformanceUI';
import { modalDescription, modalHeading, modalWell, valueTable } from './performanceStyles';
import { HeldBackList } from './PerformancePlanDetails';
import { importedDraft } from './performanceDraft';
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

export default function PerformanceShareModal({ onClose, onLoad, label, pending }: {
  onClose: () => void;
  onLoad: (result: PerformanceSetupImport) => void;
  label: (id: string) => string;
  pending: boolean;
}) {
  const { t } = useTranslation();
  const [code, setCode] = useState('');
  const [result, setResult] = useState<PerformanceSetupImport>();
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
      setResult(await previewPerformanceSetupImport(code.trim()));
    } catch (e) {
      setError(String(e).includes('PERFORMANCE_INVALID_CODE') ? 'performance.share.invalid' : 'performance.share.failed');
    } finally { setBusy(undefined); }
  };
  const draft = result && importedDraft(result);
  const canLoad = draft && (draft.engine || Object.keys(draft.edits).length > 0);
  return (
    <PerformanceDialog name="share" title={t('performance.share.title')} subtitle={t('performance.share.privacy')} onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{t('common.actions.close')}</Button>
        {!result ? (
          <Button disabled={!!busy || !code.trim()} isLoading={busy === 'preview'} onClick={() => void preview()}>
            {t('performance.share.preview')}
          </Button>
        ) : (
          <Button data-performance-load-setup="" disabled={!canLoad || !!busy} onClick={() => onLoad(result)}>{t('performance.share.load')}</Button>
        )}
      </>}>
      <div className={`${modalWell} flex flex-wrap items-center justify-between gap-3 px-4 py-3`}>
        <div className="min-w-0 flex-1 basis-52 space-y-0.5">
          <h3 className={modalHeading}>{t('performance.share.current')}</h3>
          <p className={modalDescription}>{t('performance.share.export')}</p>
        </div>
        <Button size="sm" variant="secondary" icon={Copy} onClick={() => void copy()} isLoading={busy === 'copy'} disabled={!!busy}>
          {t(copied ? 'performance.share.copied' : 'performance.share.copy')}
        </Button>
      </div>
      <FormField label={t('performance.share.input')}>
        <Textarea value={code} spellCheck={false} disabled={!!busy} maxLength={24576}
          className="block min-h-20 bg-bg-sunken! font-mono text-xs! break-all" placeholder={t('performance.share.placeholder')}
          onChange={e => { setCode(e.target.value); setResult(undefined); setError(undefined); }} />
      </FormField>
      {error && <p role="alert" className={`${modalWell} px-4 py-3 text-xs text-state-danger`}>{t(error)}</p>}
      {result && <ImportSummary result={result} title={label(result.setup.presetId)} />}
      {canLoad && pending && <p className={`${modalWell} px-4 py-3 text-xs text-state-warning`}>{t('performance.share.replaceDraft')}</p>}
      {result && !canLoad && <p role="status" className={`${modalWell} px-4 py-3 text-xs`}>{t('performance.share.nothing')}</p>}
    </PerformanceDialog>
  );
}
