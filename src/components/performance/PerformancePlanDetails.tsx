import { useTranslation } from 'react-i18next';
import type { HeldBackEntry, PerformanceLayer, PerformancePlanPreview } from '../../types/performance';
import { ChevronDown } from 'lucide-react';
import { Disclosure, ValueRow } from './PerformanceUI';
import { checkbox, modalDescription, modalDisclosures, modalHeading, modalWell, quietFocus, valueBadge, valueTable } from './performanceStyles';
import { canAllow } from '../../lib/performanceSelection';

type Exceptions = { allowed: string[]; onChange: (allowed: string[]) => void; busy?: boolean };

export function HeldBackList({ entries, exceptions, released = [], compact = true }: {
  entries: HeldBackEntry[]; exceptions?: Exceptions; released?: string[]; compact?: boolean;
}) {
  const { t } = useTranslation();
  const choice = (id: string) => {
    if (!exceptions) return null;
    const { allowed, busy, onChange } = exceptions;
    const checked = allowed.includes(id);
    return (
      <label className="flex shrink-0 cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-text-primary hover:bg-hl/5">
        <input type="checkbox" className={checkbox} disabled={busy} checked={checked}
          aria-label={t('performance.plan.allowKey', { key: id })}
          onChange={event => onChange(event.target.checked ? [...allowed, id] : allowed.filter(key => key !== id))} />
        {t(checked ? 'performance.plan.allowed' : 'performance.plan.allow')}
      </label>
    );
  };
  const row = `flex items-center justify-between gap-4 px-4 ${compact ? 'py-2' : 'py-3'}`;
  const setting = `${valueBadge} mt-1 block w-fit max-w-full font-mono break-all`;
  return (
    <ul className="divide-y divide-border/60 text-xs">
      {entries.map((item, index) => (
        <li key={item.id + index} className={row}>
          <div className="min-w-0">
            <p className={modalHeading}>{t(`performance.guardrail.${item.reason}`)}</p>
            <code className={setting}>
              {item.id} {item.remove ? t('performance.plan.remove') : t('performance.plan.value', { value: item.value })}
            </code>
          </div>
          {canAllow(item) && choice(item.id)}
        </li>
      ))}
      {released.map(id => (
        <li key={id} className={row}>
          <code className={`${valueBadge} min-w-0 font-mono break-all`}>{id}</code>
          {choice(id)}
        </li>
      ))}
    </ul>
  );
}

export function TuningList({ entries, exceptions, review = false }: {
  entries: HeldBackEntry[]; exceptions?: Exceptions; review?: boolean;
}) {
  const { t } = useTranslation();
  const actionable: HeldBackEntry[] = [];
  const otherPlatform: HeldBackEntry[] = [];
  const unchanged: HeldBackEntry[] = [];
  for (const item of entries) {
    if (canAllow(item)) actionable.push(item);
    else if (['platform', 'renderer', 'vendor'].includes(item.reason)) otherPlatform.push(item);
    else unchanged.push(item);
  }
  // A previous exception can become inapplicable after a GPU or renderer change.
  const skipped = new Set(entries.map(item => item.id.toLowerCase()));
  const released = exceptions?.allowed.filter(id => !skipped.has(id.toLowerCase())) ?? [];
  const choices = <HeldBackList entries={actionable} exceptions={exceptions} released={released} compact={review} />;
  const disclosure = (items: HeldBackEntry[], name: 'other' | 'unchanged') => items.length > 0 && (
    <details data-tuning-group={name} className={review ? 'group' : `group ${modalWell}`}>
      <summary className={`${quietFocus} flex cursor-pointer list-none items-center gap-2 py-3 text-xs text-text-secondary hover:text-text-primary focus-visible:ring-inset ${review ? '' : 'px-4'}`}>
        <ChevronDown aria-hidden className="size-4 shrink-0 -rotate-90 group-open:rotate-0" />
        {t(`performance.shield.${name}`, { count: items.length })}
      </summary>
      <div className="border-t border-border/60 bg-bg-sunken/50">
        <HeldBackList entries={items} />
      </div>
    </details>
  );
  return (
    <>
      {(actionable.length > 0 || released.length > 0) && (review ? (
        <Disclosure title={actionable.length ? t('performance.plan.held', { count: actionable.length }) : t('performance.shield.title')}>
          <div className="rounded-sm bg-bg-sunken/50">{choices}</div>
        </Disclosure>
      ) : (
        <div className={`${modalWell} divide-y divide-border/60`}>
          {actionable.length > 0 && <h3 className="px-4 py-3 text-xs text-text-secondary">
            {t('performance.shield.count', { count: actionable.length })}
          </h3>}
          {choices}
        </div>
      ))}
      {disclosure(unchanged, 'unchanged')}
      {disclosure(otherPlatform, 'other')}
    </>
  );
}

function ChangeGroups({ plan }: { plan: PerformancePlanPreview }) {
  const { t } = useTranslation();
  const groups = new Map<PerformanceLayer | 'other', { id: string; value?: string }[]>();
  const append = (id: string, value?: string) => {
    const layer = plan.operationLayers?.[id] ?? 'other';
    const list = groups.get(layer) ?? [];
    list.push({ id, value });
    groups.set(layer, list);
  };
  for (const op of plan.effectiveSectionOps) append([...op.path, op.key].join('/'), op.value);
  for (const [key, value] of plan.effectiveConvars) append('ConVars/' + key, value);
  for (const [key, value] of plan.effectiveVideo) append('video.txt/' + key, value);
  return (
    <div className="divide-y divide-border/60 rounded-sm bg-bg-sunken/50 px-3">
      {[...groups].map(([layer, rows]) => (
        <Disclosure key={layer} title={t(`performance.layers.${layer}`)} meta={rows.length}>
          <dl className={valueTable}>
            {rows.map(({ id, value }) => (
              <ValueRow key={id} label={<code className="font-mono">{id}</code>} code={value != null}>
                {value ?? t('performance.plan.remove')}
              </ValueRow>
            ))}
          </dl>
        </Disclosure>
      ))}
    </div>
  );
}

function SourceConflicts({ plan }: { plan: PerformancePlanPreview }) {
  const { t } = useTranslation();
  return (
    <ul className="space-y-2">
      {plan.conflicts.map(conflict => (
        <li key={conflict.id} className="space-y-1">
          <code className="break-all font-mono text-text-primary">{conflict.id}</code>
          <dl className={valueTable}>
            <ValueRow label={t('performance.plan.winner', { source: conflict.winningSourceId })} code={conflict.winningValue != null}>
              {conflict.winningValue ?? t('performance.plan.remove')}
            </ValueRow>
            {conflict.overridden.map((source, i) => (
              <ValueRow key={i} label={t('performance.plan.overridden', { source: source.sourceId })} code={source.value != null}>
                {source.value ?? t('performance.plan.remove')}
              </ValueRow>
            ))}
          </dl>
        </li>
      ))}
    </ul>
  );
}

export default function PerformancePlanDetails({ plan, exceptions, engine = false, riskHighlights }: {
  plan: PerformancePlanPreview;
  exceptions?: Exceptions;
  engine?: boolean;
  riskHighlights?: HeldBackEntry[];
}) {
  const { t } = useTranslation();
  const { counts, conflicts, warnings, heldBack, skipped } = plan;
  const settings = counts.sectionOps + counts.convars;
  const applied = settings + counts.video;
  return (
    <div className="flex flex-col gap-3.5" data-plan-preview="">
      <div className={`${modalWell} space-y-0.5 px-4 py-3`}>
        {engine && <h3 className={modalHeading}>{t('performance.install.engine')}</h3>}
        <p className={engine ? 'text-xs text-text-primary' : modalHeading}>{[
          (settings > 0 || !counts.video) && t('performance.plan.settings', { count: settings }),
          counts.video > 0 && t('performance.plan.video', { count: counts.video }),
        ].filter(Boolean).join(t('performance.hub.separator'))}</p>
        <p className={modalDescription}>{t(plan.allowDisplayOverrides ? 'performance.plan.displayAllowed'
          : engine ? 'performance.install.display' : 'performance.plan.preserved')}</p>
      </div>
      <div className={`${modalDisclosures} empty:hidden`}>
        {!!riskHighlights?.length && (
          <Disclosure title={t('performance.plan.risky')} meta={riskHighlights.length} initial>
            <HeldBackList entries={riskHighlights} />
          </Disclosure>
        )}
        {applied > 0 && (
          <Disclosure title={t('performance.plan.changes', { count: applied })}>
            <p className="tabular-nums">{[
              t('performance.plan.variables', { count: counts.convars }),
              t('performance.plan.sections', { count: counts.sectionOps }),
              t('performance.plan.video', { count: counts.video }),
            ].join(t('performance.hub.separator'))}</p>
            <ChangeGroups plan={plan} />
          </Disclosure>
        )}
        <TuningList entries={heldBack} exceptions={exceptions} review />
        {conflicts.length > 0 && (
          <Disclosure title={t('performance.plan.conflicts')} meta={conflicts.length}>
            <SourceConflicts plan={plan} />
          </Disclosure>
        )}
        {skipped.length > 0 && (
          <Disclosure title={t('performance.plan.skipped')} meta={skipped.length}>
            <dl className={valueTable}>
              {skipped.map((item, i) => (
                <ValueRow key={i} label={t(`performance.warning.${item.reason}`)} code>{item.id}</ValueRow>
              ))}
            </dl>
          </Disclosure>
        )}
        {(warnings.length > 0 || !!plan.blockers?.length) && (
          <Disclosure title={t('performance.plan.warnings')} initial>
            {warnings.map(key => <p key={key} className={modalDescription}>{t(`performance.warning.${key}`)}</p>)}
            {plan.blockers?.map(key => <p key={key} role="alert" className="text-state-danger">{t(`performance.warning.${key}`)}</p>)}
          </Disclosure>
        )}
      </div>
    </div>
  );
}
