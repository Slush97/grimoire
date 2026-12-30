import { useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CompLockPreview, CompLockSafetyReview } from '../../types/complock';
import type { ModSafetyFinding } from '../../types/modSafety';
import { Button } from '../common/ui';
import PerformancePlanDetails from './PerformancePlanDetails';
import { Disclosure, PerformanceDialog, ValueRow } from './PerformanceUI';
import { checkbox, modalDescription, modalDisclosures, modalHeading, modalWell, valueTable } from './performanceStyles';
import { complockIssue } from './complockMessages';
import { canAllow } from '../../lib/performanceSelection';
import { approvedFiles, requiresConsent, reviewBlocked } from './performanceDraft';

function Findings({ items }: { items: ModSafetyFinding[] }) {
  const { t } = useTranslation();
  if (!items.length) return <p>{t('performance.safety.none')}</p>;
  return (
    <ul className="space-y-2">
      {items.map(({ reason, entry }, i) => {
        const key = reason.replace(/-(.)/g, (_, letter: string) => letter.toUpperCase());
        return <li key={i}>
          <p className="text-text-primary">{t(`modSafety.reasons.${key}`)}</p>
          <code className="break-all font-mono">{entry}</code>
        </li>;
      })}
    </ul>
  );
}

function isBlocked({ report }: CompLockSafetyReview) {
  return report.verdict === 'blocked' || report.verdict === 'incomplete';
}

function SafetyReview({ item, name, checked, onCheck, busy }: {
  item: CompLockSafetyReview; name: string; checked: boolean; onCheck: (value: boolean) => void; busy?: boolean;
}) {
  const { t } = useTranslation();
  const { report } = item;
  const needsConsent = requiresConsent(item);
  const blocked = isBlocked(item);
  return (
    <div data-script-review={item.componentId} className="overflow-hidden rounded-sm border border-border/80 bg-bg-primary/60">
      {needsConsent ? (
        <div className="space-y-2.5 px-4 py-3">
          <div className="space-y-0.5">
            <h3 className={`${modalHeading} wrap-anywhere`}>{t('performance.safety.scripts', { name })}</h3>
            <p className={modalDescription}>{t(item.signed ? 'performance.safety.verified' : 'performance.safety.local')}</p>
          </div>
          <label className={`flex cursor-pointer items-center gap-2.5 rounded-sm border px-3 py-2 wrap-anywhere text-text-primary ${checked
            ? 'border-accent/40 bg-accent/5' : 'border-hl/10 bg-bg-secondary hover:bg-hl/5'}`}>
            <input type="checkbox" data-script-approval={item.componentId} className={checkbox} checked={checked} disabled={busy}
              onChange={event => onCheck(event.target.checked)} />
            {t('performance.safety.approve', { name })}
          </label>
        </div>
      ) : (
        <dl className={valueTable}>
          <ValueRow label={<span className={modalHeading}>{name}</span>}>
            {t(item.trusted && !blocked ? 'modSafety.trusted' : `performance.safety.${report.verdict}`)}
          </ValueRow>
        </dl>
      )}
      {blocked && <p role="alert" className="px-4 pb-3 text-xs text-state-danger">{t('performance.safety.cannotApprove')}</p>}
      <div className="border-t border-border/60 px-4">
        <Disclosure title={t('performance.safety.details')} initial={blocked} quiet>
          <p className="wrap-anywhere text-text-primary">{t('performance.safety.component', { name, revision: item.revision })}</p>
          <p>{t(item.signed ? 'performance.safety.published' : 'performance.safety.imprinted')}</p>
          {item.unchangedProfile && <p>{t('performance.safety.unchanged')}</p>}
          <dl className={valueTable}>
            <ValueRow label={t('performance.safety.publisher')} code>{item.publishedArtifactSha256}</ValueRow>
            <ValueRow label={t('performance.safety.installed')} code>{item.installedByteSha256}</ValueRow>
            <ValueRow label={t('performance.safety.fingerprint')} code>{report.fingerprint}</ValueRow>
          </dl>
          <h4 className="font-medium text-text-primary">{t('performance.safety.ast')}</h4>
          <Findings items={report.findings} />
          <div className="grid gap-3 border-t border-border/60 pt-2 sm:grid-cols-2">
            <div><p className="mb-1 text-text-primary">{t('performance.safety.added')}</p><Findings items={item.added} /></div>
            <div><p className="mb-1 text-text-primary">{t('performance.safety.removed')}</p><Findings items={item.removed} /></div>
          </div>
        </Disclosure>
      </div>
    </div>
  );
}

export default function ComplockReviewModal({ preview, busy, onClose, onCommit, onExact, nameFor, variantFor, update = false }: {
  preview: CompLockPreview;
  busy?: boolean;
  onClose: () => void;
  onCommit: (fingerprints: string[]) => void;
  onExact?: (fingerprints: string[]) => void;
  nameFor: (id: string) => string;
  variantFor: (id: string, variantId: string) => string;
  update?: boolean;
}) {
  const { t } = useTranslation();
  const [approved, setApproved] = useState<Set<string>>(new Set());
  const fingerprints = approvedFiles(preview, approved);
  const approvals = preview.safety.filter(requiresConsent);
  const blocked = preview.safety.filter(isBlocked);
  const reports = preview.safety.filter(item => !requiresConsent(item) && !isBlocked(item));
  const overlaps = preview.compatibility.filter(({ kind }) => kind !== 'none' && kind !== 'identical');
  const offerExact = onExact && preview.performance?.heldBack.some(canAllow);
  const subtitle = approvals.length ? t('performance.install.permissions')
    : update ? t('performance.install.updateReview') : t('performance.install.description');
  const renderReport = (item: CompLockSafetyReview) => {
    const key = item.report.fingerprint;
    return <SafetyReview key={item.componentId} item={item} name={nameFor(item.componentId)}
      checked={approved.has(key)} busy={busy} onCheck={value => {
        const next = new Set(approved);
        if (value) next.add(key);
        else next.delete(key);
        setApproved(next);
      }} />;
  };
  return (
    <PerformanceDialog name="complock-review" title={t('performance.install.title')} subtitle={subtitle}
      size={offerExact && approvals.length ? 'lg' : 'md'} onClose={onClose} busy={busy}
      footer={<>
        {!fingerprints && !reviewBlocked(preview) && (
          <p role="status" className="mr-auto min-w-0 flex-1 basis-32 text-xs text-text-secondary">{t('performance.safety.hint')}</p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>{t('common.actions.cancel')}</Button>
          {offerExact && (
            <Button variant="secondary" data-apply-exact="" disabled={busy || !fingerprints}
              onClick={() => fingerprints && onExact(fingerprints)}>{t('performance.plan.applyExact')}</Button>
          )}
          <Button isLoading={busy} disabled={!fingerprints} variant={update ? 'update' : 'primary'}
            onClick={() => fingerprints && onCommit(fingerprints)}>
            {t(update ? 'performance.install.applyUpdate' : offerExact ? 'performance.plan.applyTuned' : 'performance.install.apply')}
          </Button>
        </div>
      </>}>
      {preview.adoption && <p className={modalDescription}>
        {preview.changes.some(change => change.action === 'update' || change.action === 'replace')
          ? t('performance.install.adoptUpdate', { revision: preview.adoption.revision })
          : t('performance.install.adoptFiles')}
      </p>}
      {approvals.map(renderReport)}
      {blocked.map(renderReport)}
      {preview.changes.length > 0 && (
        <div className={modalWell}>
          <dl className={valueTable}>
            {preview.changes.map(({ componentId, action, fileName }) => {
              const selection = preview.selections.find(s => s.componentId === componentId);
              return (
                <ValueRow key={componentId} label={<>
                  <span className={modalHeading}>{nameFor(componentId)}</span>
                  {selection?.variantId && selection.variantId !== 'default' &&
                    <span className="ml-2">{variantFor(componentId, selection.variantId)}</span>}
                  {selection?.fov != null && <span className="ml-2">
                    {selection.fov === '0' ? t('performance.module.stock') : t('performance.module.fovValue', { value: selection.fov })}
                  </span>}
                  {fileName && <code className="mt-1 block font-mono">{fileName}</code>}
                </>}>
                  {t(`performance.install.action.${action}`)}
                </ValueRow>
              );
            })}
          </dl>
          {update && <p className={`${modalDescription} border-t border-border/60 px-4 py-3`}>{t('performance.install.preserved')}</p>}
        </div>
      )}
      {preview.blockers.length > 0 && (
        <div role="alert" className="space-y-1 rounded-sm border border-state-danger/30 bg-bg-primary/55 px-4 py-3">
          <h3 className={modalHeading}>{t('performance.install.blockers')}</h3>
          {preview.blockers.map((reason, i) => {
            const id = reason.split(':')[1];
            return <p key={i} className="text-xs leading-relaxed wrap-anywhere text-state-danger">
              {id && <span className="font-medium">{nameFor(id)} </span>}{t(complockIssue(reason))}
            </p>;
          })}
        </div>
      )}
      {preview.compatibility.length > 0 && (overlaps.length === 0 ? (
        <p className="flex items-center gap-2 text-xs text-text-secondary">
          <CheckCircle2 aria-hidden className="size-4" />
          {t('performance.install.clean')}
        </p>
      ) : (
        <div className={`${modalWell} divide-y divide-border/60`}>
          <h3 className={`${modalHeading} px-4 py-3`}>{t('performance.install.compatibility')}</h3>
          {overlaps.map((finding, i) => (
            <div key={i} className="px-4">
              <div className="space-y-0.5 py-3">
                <p className={`${modalHeading} wrap-anywhere`}>{t('performance.install.overlap', {
                  name: nameFor(finding.componentId), other: finding.name ?? t('performance.install.game'),
                })}</p>
                <p className={modalDescription}>{t(`performance.compatibility.${finding.kind}`)}
                  {finding.winner && ' ' + t(`performance.install.${finding.winner}`)}</p>
              </div>
              {finding.paths.length > 0 && (
                <div className="border-t border-border/60">
                  <Disclosure title={t('performance.hud.files')} meta={finding.paths.length} quiet>
                    <ul className="space-y-1 break-all font-mono">{finding.paths.map(path => <li key={path}>{path}</li>)}</ul>
                  </Disclosure>
                </div>
              )}
            </div>
          ))}
        </div>
      ))}
      {preview.performance && <PerformancePlanDetails plan={preview.performance} engine />}
      {reports.length > 0 && (
        <div className={modalDisclosures}>
          <Disclosure title={t('performance.safety.title')} quiet>
            {reports.map(renderReport)}
          </Disclosure>
        </div>
      )}
    </PerformanceDialog>
  );
}
