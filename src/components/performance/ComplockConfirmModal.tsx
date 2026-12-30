import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CompLockPreview, CompLockSafetyReview, ModCompatibilityFinding } from '../../types/complock';
import type { ModSafetyFinding } from '../../types/modSafety';
import { Button } from '../common/ui';
import PerformancePlanDetails from './PerformancePlanDetails';
import { Disclosure, PerformanceDialog, ValueRow } from './PerformanceUI';
import { checkbox, modalDescription, modalHeading, modalWell, valueTable } from './performanceStyles';
import { complockIssue } from './complockMessages';
import { approvedFiles, requiresConsent, reviewBlocked } from './performanceChoices';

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

function ScriptDetails({ item, name }: { item: CompLockSafetyReview; name: string }) {
  const { t } = useTranslation();
  const { report } = item;
  return (
    <div className="space-y-2" data-script-review={item.componentId}>
      <p className="wrap-anywhere text-text-primary">{t('performance.safety.component', { name, revision: item.revision })}</p>
      <p>{t(item.signed ? 'performance.safety.published' : 'performance.safety.imprinted')}</p>
      <p>{t(item.trusted ? 'modSafety.trusted' : `performance.safety.${report.verdict}`)}</p>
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
    </div>
  );
}

interface Props {
  preview: CompLockPreview;
  switching: ModCompatibilityFinding[];
  busy: boolean;
  onClose: () => void;
  onCommit: (fingerprints: string[]) => void;
  nameFor: (id: string) => string;
  variantFor: (id: string, variantId: string) => string;
  update: boolean;
}

export default function ComplockConfirmModal({ preview, switching, busy, onClose, onCommit, nameFor, variantFor, update }: Props) {
  const { t } = useTranslation();
  const [checked, setChecked] = useState<Set<CompLockSafetyReview>>(new Set());
  const approvals = preview.safety.filter(requiresConsent);
  const single = approvals.length === 1 ? approvals[0] : undefined;
  const blocked = reviewBlocked(preview);
  const names = [...new Set(switching.map(item => item.name || t('performance.hud.existing')))];
  const hud = names.join(', ');
  const switchHud = switching.length > 0;
  const multiple = approvals.length > 1;
  const needsApproval = approvals.length > 0;
  const details = preview.compatibility.filter(item => item.kind !== 'none' && item.kind !== 'identical' && item.kind !== 'coupled-hud');
  const title = switchHud ? t('performance.confirm.switchTitle', { hud }) : single
    ? t('performance.confirm.scriptTitle', { name: nameFor(single.componentId) })
    : t('performance.install.title');
  const action = needsApproval ? t(switchHud ? 'performance.confirm.trustSwitch' :
    single && preview.changes.length <= 1 && !preview.adoption && !update ? 'performance.confirm.trustEnable' : 'performance.confirm.trustApply')
    : t(switchHud ? 'performance.hud.switch' : update ? 'performance.install.applyUpdate' : 'performance.install.apply');
  const canCommit = !blocked && (!multiple || approvals.every(item => checked.has(item)));
  const confirm = () => {
    if (!canCommit || busy) return;
    // The primary button itself grants single-file consent. Multiple files
    // each require a checked row. Never carry these choices to a new token.
    const accepted = approvals.filter(item => single || checked.has(item));
    const ids = approvedFiles(preview, new Set(accepted.map(item => item.report.fingerprint)));
    if (ids) onCommit(ids);
  };
  const showChanges = preview.adoption || update || !needsApproval && !switchHud ||
    preview.changes.length > 1 || preview.changes.some(change => change.action === 'adopt' || change.action === 'replace');
  return (
    <PerformanceDialog name="complock-confirm" size="md" title={title} busy={busy} onClose={onClose}
      subtitle={t(switchHud ? 'performance.hud.conflict' : needsApproval ? 'performance.install.permissions'
        : update ? 'performance.install.updateReview' : 'performance.install.description')}
      footer={<>
        <Button variant="ghost" onClick={onClose} disabled={busy} data-complock-cancel="">
          {switchHud ? t('performance.confirm.keep', { hud }) : t('common.actions.cancel')}
        </Button>
        <Button data-complock-confirm="" isLoading={busy} disabled={!canCommit}
          variant={update && !needsApproval ? 'update' : 'primary'} onClick={confirm}>{action}</Button>
      </>}>
      <div className={modalWell}>
        <div className="space-y-2.5 px-3.5 py-3">
          {switchHud && <div className="space-y-0.5">
            <h3 className={modalHeading}>{t('performance.hud.switch')}</h3>
            <p className={modalDescription}>{t('performance.confirm.restore', { hud })}</p>
          </div>}
          {preview.adoption && <p className={modalDescription}>
            {preview.changes.some(change => change.action === 'update' || change.action === 'replace')
              ? t('performance.install.adoptUpdate', { revision: preview.adoption.revision })
              : t('performance.install.adoptFiles')}
          </p>}
          {approvals.map(item => {
            const name = nameFor(item.componentId);
            return <div key={item.componentId + item.report.fingerprint} className="space-y-1.5">
              <p className={modalDescription}>
                {item.componentId === 'hud' && item.signed ? t('performance.confirm.hudScripts') :
                  t('performance.confirm.scripts', { name, source: t(item.signed ? 'performance.safety.verified' : 'performance.safety.local') })}
              </p>
              {multiple && <label className="flex cursor-pointer items-center gap-2 text-sm text-text-primary">
                <input type="checkbox" className={checkbox} data-script-approval={item.componentId}
                  checked={checked.has(item)} disabled={blocked || busy} onChange={event => {
                    const next = new Set(checked);
                    if (event.target.checked) next.add(item);
                    else next.delete(item);
                    setChecked(next);
                  }} />
                {t('performance.safety.approve', { name })}
              </label>}
            </div>;
          })}
          {!preview.adoption && !needsApproval && !switchHud &&
            <p className={modalHeading}>{t(update ? 'performance.install.preserved' : 'performance.install.description')}</p>}
          {blocked && <div role="alert" className="space-y-1 text-xs text-state-danger">
            {preview.blockers.map((reason, i) => <p key={i}>{t(complockIssue(reason))}</p>)}
            {preview.performance?.blockers?.map(key => <p key={key}>{t(`performance.warning.${key}`)}</p>)}
            {preview.safety.some(item => ['blocked', 'incomplete'].includes(item.report.verdict)) &&
              <p>{t('performance.safety.cannotApprove')}</p>}
          </div>}
        </div>
        {showChanges && <dl className={valueTable}>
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
        </dl>}
        {(preview.safety.length > 0 || switchHud || details.length > 0) && (
          <div className="border-t border-border/60 px-3.5">
            <Disclosure title={t('performance.confirm.details')} quiet>
              {[...switching, ...details].map((finding, i) => (
                <div key={i} className="space-y-1">
                  <p className="font-medium wrap-anywhere text-text-primary">{t('performance.install.overlap', {
                    name: nameFor(finding.componentId), other: finding.name ?? t('performance.install.game'),
                  })}</p>
                  <p>{t(`performance.compatibility.${finding.kind}`)}
                    {finding.winner && ' ' + t(`performance.install.${finding.winner}`)}</p>
                  <ul className="space-y-1 break-all font-mono">{finding.paths.map(path => <li key={path}>{path}</li>)}</ul>
                </div>
              ))}
              {preview.safety.map(item => <ScriptDetails key={item.componentId + item.report.fingerprint} item={item} name={nameFor(item.componentId)} />)}
            </Disclosure>
          </div>
        )}
      </div>
      {preview.performance && <div className={`${modalWell} px-3.5`}>
        <Disclosure title={t('performance.install.engine')} quiet>
          <PerformancePlanDetails plan={preview.performance} engine />
        </Disclosure>
      </div>}
    </PerformanceDialog>
  );
}
