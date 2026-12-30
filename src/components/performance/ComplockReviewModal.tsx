import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CompLockPreview, CompLockSafetyReview } from '../../types/complock';
import type { ModSafetyFinding } from '../../types/modSafety';
import { Button } from '../common/ui';
import PerformancePlanDetails from './PerformancePlanDetails';
import { Disclosure, PerformanceDialog } from './PerformanceUI';
import { checkbox } from './performanceStyles';
import { complockIssue } from './complockMessages';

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

function requiresConsent(item: CompLockSafetyReview) {
  return !item.trusted && item.report.verdict === 'requires-trust';
}

function SafetyReview({ item, name, checked, onCheck, busy }: {
  item: CompLockSafetyReview; name: string; checked: boolean; onCheck: (value: boolean) => void; busy?: boolean;
}) {
  const { t } = useTranslation();
  const { report, unchangedProfile } = item;
  const needsConsent = requiresConsent(item);
  const blocked = report.verdict === 'blocked' || report.verdict === 'incomplete';
  return (
    <div className="pb-2">
      <Disclosure title={t('performance.safety.component', { name, revision: item.revision })}
        meta={t(item.trusted ? 'modSafety.trusted' : `performance.safety.${report.verdict}`)}
        initial={blocked || (needsConsent && !unchangedProfile)}>
        <p>{t(item.signed ? 'performance.safety.published' : 'performance.safety.imprinted')}</p>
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
      {needsConsent && (
        <label className="flex cursor-pointer items-start gap-2 text-sm text-text-primary">
          <input type="checkbox" className={checkbox} checked={checked} disabled={busy}
            onChange={event => onCheck(event.target.checked)} />
          <span>{t(unchangedProfile ? 'performance.safety.reapprove' : 'performance.safety.approve', { name })}</span>
        </label>
      )}
      {blocked && <p role="alert" className="text-xs text-state-danger">{t('performance.safety.cannotApprove')}</p>}
    </div>
  );
}

export default function ComplockReviewModal({ preview, busy, onClose, onCommit, nameFor, variantFor, update = false }: {
  preview: CompLockPreview;
  busy?: boolean;
  onClose: () => void;
  onCommit: (fingerprints: string[]) => void;
  nameFor: (id: string) => string;
  variantFor: (id: string, variantId: string) => string;
  update?: boolean;
}) {
  const { t } = useTranslation();
  const [approved, setApproved] = useState<Set<string>>(new Set());
  const required = preview.safety.filter(requiresConsent);
  const blocked = preview.blockers.length > 0 || !!preview.performance?.blockers?.length ||
    preview.safety.some(({ report }) => ['blocked', 'incomplete'].includes(report.verdict));
  const ready = !blocked && required.every(item => approved.has(item.report.fingerprint));
  const accept = () => {
    if (!ready || busy) return;
    onCommit([...new Set(required.map(item => item.report.fingerprint))]);
  };
  return (
    <PerformanceDialog name="complock-review" title={t('performance.install.title')} onClose={onClose} busy={busy}
      footer={<>
        <Button variant="ghost" onClick={onClose} disabled={busy}>{t('common.actions.cancel')}</Button>
        <Button isLoading={busy} disabled={!ready} variant={update ? 'update' : 'primary'} onClick={accept}>
          {t(update ? 'performance.install.applyUpdate' : 'performance.install.apply')}
        </Button>
      </>}>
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
      {preview.compatibility.length > 0 && (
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
      )}
      {preview.performance && <>
        <h3 className="font-medium text-text-primary">{t('performance.install.engine')}</h3>
        <PerformancePlanDetails plan={preview.performance} showPreserved={false} />
        <p className="text-xs">{t(preview.performance.allowDisplayOverrides
          ? 'performance.plan.displayAllowed' : 'performance.install.display')}</p>
      </>}
      {preview.safety.length > 0 && (
        <div>
          <h3 className="font-medium text-text-primary">{t('performance.safety.title')}</h3>
          <div className="divide-y divide-border">
            {preview.safety.map(item => {
              const key = item.report.fingerprint;
              return <SafetyReview key={item.componentId} item={item} name={nameFor(item.componentId)}
                checked={approved.has(key)} busy={busy} onCheck={value => {
                  const next = new Set(approved);
                  if (value) next.add(key);
                  else next.delete(key);
                  setApproved(next);
                }} />;
            })}
          </div>
        </div>
      )}
    </PerformanceDialog>
  );
}
