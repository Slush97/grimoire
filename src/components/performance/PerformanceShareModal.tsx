import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy } from 'lucide-react';
import { exportPerformanceSetupCode, previewPerformanceSetupImport } from '../../lib/api';
import type { PerformanceSetupImport } from '../../types/performance';
import { useComplockStore } from '../../stores/complockStore';
import { Button } from '../common/ui';
import { FormField, Textarea } from '../common/forms';
import { Disclosure, PerformanceDialog } from './PerformanceUI';
import { HeldBackList } from './PerformancePlanDetails';
import { importedDraft } from './performanceDraft';
import { componentName, selectedVariantName } from './complockMessages';

function ImportSummary({ result, title }: { result: PerformanceSetupImport; title: string }) {
  const { t } = useTranslation();
  const { catalog, setup: installed } = useComplockStore();
  const { existingHud, hardwareMismatches, modules, localPinsKept, setup } = result;
  const downloads = modules.filter(m => m.state === 'available' || m.state === 'different-variant').length;
  return (
    <div className="space-y-3 border-t border-border pt-3">
      <p className="text-text-primary tabular-nums">{[
        title,
        t('performance.share.matching', { count: modules.filter(m => m.state === 'already-installed').length }),
        t('performance.share.downloads', { count: downloads }),
      ].join(t('performance.hub.separator'))}</p>
      {setup.presetId === 'complock-only' && <p className="text-xs">{t('performance.share.keepEngine')}</p>}
      {result.revisionChanged && <p className="text-state-warning">{t('performance.share.revision')}</p>}
      {modules.length > 0 && <ul className="space-y-1 text-xs">
        {modules.map(module => {
          const choice = setup.modules.find(m => m.componentId === module.componentId);
          const name = componentName(t, module.componentId, catalog, installed);
          const variant = choice && choice.variantId !== 'default' &&
            selectedVariantName(t, module.componentId, choice.variantId, catalog, installed);
          return (
            <li key={module.componentId} className="flex flex-wrap justify-between gap-x-3">
              <span>{variant ? t('performance.share.variant', { name, variant }) : name}</span>
              <span>{t(`performance.share.state.${module.state}`)}
                {module.revisionChanged && t('performance.share.changed')}</span>
            </li>
          );
        })}
      </ul>}
      {localPinsKept.length > 0 && <p className="text-xs">{t('performance.share.pins')}
        {' '}<code className="break-all font-mono">{localPinsKept.join(', ')}</code></p>}
      {existingHud.length > 0 && <p>{t('performance.share.huds', { names: existingHud.map(h => h.name).join(', ') })}</p>}
      {hardwareMismatches.length > 0 && (
        <Disclosure title={t('performance.share.hardware')} meta={hardwareMismatches.length} initial>
          <HeldBackList entries={hardwareMismatches} />
        </Disclosure>
      )}
      <p className="text-xs">{t('performance.share.localReview')}</p>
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
    <PerformanceDialog name="share" title={t('performance.share.title')} onClose={onClose}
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
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 basis-60 text-xs">{t('performance.share.privacy')}</p>
        <Button size="sm" variant="secondary" icon={Copy} onClick={() => void copy()} isLoading={busy === 'copy'} disabled={!!busy}>
          {t(copied ? 'performance.share.copied' : 'performance.share.copy')}
        </Button>
      </div>
      <FormField label={t('performance.share.input')}>
        <Textarea value={code} spellCheck={false} disabled={!!busy} maxLength={24576}
          className="min-h-20 break-all" placeholder={t('performance.share.placeholder')}
          onChange={e => { setCode(e.target.value); setResult(undefined); setError(undefined); }} />
      </FormField>
      {error && <p role="alert" className="text-state-danger">{t(error)}</p>}
      {result && <ImportSummary result={result} title={label(result.setup.presetId)} />}
      {canLoad && pending && <p className="text-xs text-state-warning">{t('performance.share.replaceDraft')}</p>}
      {result && !canLoad && <p role="status">{t('performance.share.nothing')}</p>}
    </PerformanceDialog>
  );
}
