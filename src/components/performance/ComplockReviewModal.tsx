import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CompLockPreview, CompLockSafetyReview } from '../../types/complock';
import type { ModSafetyFinding } from '../../types/modSafety';
import { Button } from '../common/ui';
import PerformancePlanDetails from './PerformancePlanDetails';
import { Disclosure, PerformanceDialog } from './PerformanceUI';
import { checkbox } from './performanceStyles';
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

function SafetyReview({ item, name, checked, onCheck, busy }: {
  item: CompLockSafetyReview; name: string; checked: boolean; onCheck: (value: boolean) => void; busy?: boolean;
}) {
  const { t } = useTranslation();
  const { report } = item;
  const needsConsent = requiresConsent(item);
  const blocked = report.verdict === 'blocked' || report.verdict === 'incomplete';
  return (
    <div data-script-review={item.componentId} className="pt-2">
      {needsConsent ? (
        <>
          <p>{t(item.signed ? 'performance.safety.verified' : 'performance.safety.local', { name })}</p>
          <label className="mt-2 flex cursor-pointer items-center gap-2 font-medium text-text-primary">
            <input type="checkbox" data-script-approval={item.componentId} className={checkbox} checked={checked} disabled={busy}
              onChange={event => onCheck(event.target.checked)} />
            {t('performance.safety.approve', { name })}
          </label>
        </>
      ) : (
        <p className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
          <span className="text-text-primary">{name}</span>
          {t(item.trusted ? 'modSafety.trusted' : `performance.safety.${report.verdict}`)}
        </p>
      )}
      {blocked && <p role="alert" className="mt-1 text-xs text-state-danger">{t('performance.safety.cannotApprove')}</p>}
      <Disclosure title={t('performance.safety.details')} initial={blocked}>
        <p className="text-text-primary">{t('performance.safety.component', { name, revision: item.revision })}</p>
        <p>{t(item.signed ? 'performance.safety.published' : 'performance.safety.imprinted')}</p>
        {item.unchangedProfile && <p>{t('performance.safety.unchanged')}</p>}
        <dl className="space-y-2">
          {[
            [t('performance.safety.publisher'), item.publishedArtifactSha256],
            [t('performance.safety.installed'), item.installedByteSha256],
            [t('performance.safety.fingerprint'), report.fingerprint],
          ].map(([label, hash]) => <div key={label}>
            <dt>{label}</dt><dd className="break-all font-mono text-text-primary">{hash}</dd>
          </div>)}
        </dl>
        <h4 className="font-medium text-text-primary">{t('performance.safety.ast')}</h4>
        <Findings items={report.findings} />
        <div className="grid gap-3 sm:grid-cols-2">
          <div><p className="mb-1 text-text-primary">{t('performance.safety.added')}</p><Findings items={item.added} /></div>
          <div><p className="mb-1 text-text-primary">{t('performance.safety.removed')}</p><Findings items={item.removed} /></div>
        </div>
      </Disclosure>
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
  const reports = preview.safety.filter(item => !requiresConsent(item));
  const clean = preview.compatibility.every(({ kind }) => kind === 'none' || kind === 'identical');
  const offerExact = onExact && preview.performance?.heldBack.some(canAllow);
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
    <PerformanceDialog name="complock-review" title={t('performance.install.title')} onClose={onClose} busy={busy}
      footer={<>
        {!fingerprints && !reviewBlocked(preview) && (
          <p role="status" className="mr-auto min-w-0 flex-1 basis-40 text-xs text-text-secondary">{t('performance.safety.hint')}</p>
        )}
        <Button variant="ghost" onClick={onClose} disabled={busy}>{t('common.actions.cancel')}</Button>
        {offerExact && (
          <Button variant="secondary" data-apply-exact="" disabled={busy || !fingerprints}
            onClick={() => fingerprints && onExact(fingerprints)}>{t('performance.plan.applyExact')}</Button>
        )}
        <Button isLoading={busy} disabled={!fingerprints} variant={update ? 'update' : 'primary'}
          onClick={() => fingerprints && onCommit(fingerprints)}>
          {t(update ? 'performance.install.applyUpdate' : offerExact ? 'performance.plan.applyTuned' : 'performance.install.apply')}
        </Button>
      </>}>
      {approvals.length > 0 && <div className="divide-y divide-border">{approvals.map(renderReport)}</div>}
      {update && <p className="text-xs">{t('performance.install.preserved')}</p>}
      <ul className="divide-y divide-border rounded-sm bg-bg-sunken px-3">
        {preview.changes.map(({ componentId, action }) => {
          const selection = preview.selections.find(s => s.componentId === componentId);
          return (
            <li key={componentId} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
              <span className="min-w-0 break-words text-text-primary">{nameFor(componentId)}
                {selection?.variantId && selection.variantId !== 'default' &&
                  <span className="ml-2 text-xs text-text-secondary">{variantFor(componentId, selection.variantId)}</span>}
                {selection?.fov != null && <span className="ml-2 text-xs tabular-nums">
                  {selection.fov === '0' ? t('performance.module.stock') : t('performance.module.fovValue', { value: selection.fov })}
                </span>}
              </span>
              <span className="text-xs">{t(`performance.install.action.${action}`)}</span>
            </li>
          );
        })}
      </ul>
      {preview.blockers.length > 0 && (
        <div role="alert" className="space-y-1 rounded-sm border border-state-danger/30 p-3 text-state-danger">
          <h3 className="font-medium">{t('performance.install.blockers')}</h3>
          {preview.blockers.map((reason, i) => {
            const id = reason.split(':')[1];
            return <p key={i} className="text-xs">{id && <strong>{nameFor(id)} </strong>}{t(complockIssue(reason))}</p>;
          })}
        </div>
      )}
      {preview.compatibility.length > 0 && (clean ? (
        <p className="text-xs">{t('performance.install.clean')}</p>
      ) : (
        <div className="space-y-2">
          <h3 className="font-medium text-text-primary">{t('performance.install.compatibility')}</h3>
          {preview.compatibility.map((finding, i) => (
            <div key={i} className="text-xs">
              <p className="text-text-primary">{t('performance.install.overlap', {
                name: nameFor(finding.componentId), other: finding.name ?? t('performance.install.game'),
              })}</p>
              <p>{t(`performance.compatibility.${finding.kind}`)}
                {finding.winner && ' ' + t(`performance.install.${finding.winner}`)}</p>
              {finding.paths.length > 0 && (
                <Disclosure title={t('performance.hud.files')} meta={finding.paths.length}>
                  <ul className="space-y-1 break-all font-mono">{finding.paths.map(path => <li key={path}>{path}</li>)}</ul>
                </Disclosure>
              )}
            </div>
          ))}
        </div>
      ))}
      {preview.performance && <>
        <h3 className="font-medium text-text-primary">{t('performance.install.engine')}</h3>
        <PerformancePlanDetails plan={preview.performance} showPreserved={false} />
        <p className="text-xs">{t(preview.performance.allowDisplayOverrides
          ? 'performance.plan.displayAllowed' : 'performance.install.display')}</p>
      </>}
      {reports.length > 0 && (
        <div>
          <h3 className="font-medium text-text-primary">{t('performance.safety.title')}</h3>
          <div className="divide-y divide-border">{reports.map(renderReport)}</div>
        </div>
      )}
    </PerformanceDialog>
  );
}
