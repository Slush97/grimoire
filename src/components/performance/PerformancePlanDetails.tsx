import { useTranslation } from 'react-i18next';
import type { HeldBackEntry, PerformanceLayer, PerformancePlanPreview } from '../../types/performance';
import { Disclosure } from './PerformanceUI';
import { checkbox, quietFocus } from './performanceStyles';
import { canAllow } from '../../lib/performanceSelection';

type Exceptions = { allowed: string[]; onChange: (allowed: string[]) => void; busy?: boolean };

export function HeldBackList({ entries, exceptions, released = [] }: {
  entries: HeldBackEntry[]; exceptions?: Exceptions; released?: string[];
}) {
  const { t } = useTranslation();
  const allowed = exceptions?.allowed ?? [];
  return (
    <ul className="divide-y divide-border text-xs">
      {entries.map((item, index) => (
        <li key={item.id + index} className="flex flex-wrap items-center gap-3 py-2">
          <div className="min-w-0 flex-1 basis-60">
            <p className="text-sm font-semibold text-text-primary">{t(`performance.guardrail.${item.reason}`)}</p>
            <code className="mt-1 block break-all font-mono text-xs text-text-secondary">
              {item.id} {item.remove ? t('performance.plan.remove') : t('performance.plan.value', { value: item.value })}
            </code>
          </div>
          {exceptions && canAllow(item) && (
            <label className="flex items-center gap-2 text-text-primary">
              <input type="checkbox" className={checkbox} disabled={exceptions.busy}
                aria-label={t('performance.plan.allowKey', { key: item.id })} checked={allowed.includes(item.id)}
                onChange={event => exceptions.onChange(event.target.checked
                  ? [...allowed, item.id] : allowed.filter(key => key !== item.id))} />
              {t('performance.plan.allow')}
            </label>
          )}
        </li>
      ))}
      {exceptions && released.map(id => (
        <li key={id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <code className="min-w-0 break-all font-mono text-text-primary">{id}</code>
          <label className="flex items-center gap-2">
            <input type="checkbox" className={checkbox} checked aria-label={t('performance.plan.allowKey', { key: id })}
              disabled={exceptions.busy} onChange={() => exceptions.onChange(allowed.filter(key => key !== id))} />
            {t('performance.plan.allowed')}
          </label>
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
  const choices = <HeldBackList entries={actionable} exceptions={exceptions} released={released} />;
  const disclosure = (items: HeldBackEntry[], name: 'other' | 'unchanged') => items.length > 0 && (
    <details data-tuning-group={name} className="border-t border-border">
      <summary className={`${quietFocus} cursor-pointer py-3 text-xs text-text-secondary tabular-nums hover:text-text-primary`}>
        {t(`performance.shield.${name}`, { count: items.length })}
      </summary>
      <HeldBackList entries={items} />
    </details>
  );
  return (
    <>
      {(actionable.length > 0 || released.length > 0) && (review ? (
        <Disclosure title={t(actionable.length ? 'performance.plan.held' : 'performance.shield.title')}
          meta={actionable.length || undefined}>
          {choices}
        </Disclosure>
      ) : (
        <div>
          {actionable.length > 0 && <h3 className="mb-2 font-medium text-text-primary tabular-nums">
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
    <div className="divide-y divide-border rounded-sm bg-bg-sunken px-3">
      {[...groups].map(([layer, rows]) => (
        <Disclosure key={layer} title={t(`performance.layers.${layer}`)} meta={rows.length}>
          <dl className="space-y-1 font-mono">
            {rows.map(({ id, value }) => (
              <div key={id} className="flex items-baseline justify-between gap-4 break-all">
                <dt>{id}</dt>
                <dd className="text-right text-text-primary">{value ?? t('performance.plan.remove')}</dd>
              </div>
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
    <ul className="space-y-3">
      {plan.conflicts.map(conflict => (
        <li key={conflict.id} className="space-y-1">
          <code className="break-all font-mono text-text-primary">{conflict.id}</code>
          <p>{t('performance.plan.winner', { source: conflict.winningSourceId,
            value: conflict.winningValue ?? t('performance.plan.remove') })}</p>
          {conflict.overridden.map((source, i) => (
            <p key={i}>{t('performance.plan.overridden', {
              source: source.sourceId, value: source.value ?? t('performance.plan.remove'),
            })}</p>
          ))}
        </li>
      ))}
    </ul>
  );
}

export default function PerformancePlanDetails({ plan, exceptions, showPreserved = true }: {
  plan: PerformancePlanPreview;
  exceptions?: Exceptions;
  showPreserved?: boolean;
}) {
  const { t } = useTranslation();
  const { counts, conflicts, warnings, heldBack, skipped } = plan;
  const settings = counts.sectionOps + counts.convars;
  const applied = settings + counts.video;
  return (
    <div className="space-y-3" data-plan-preview="">
      <div className="space-y-1">
        <p className="text-sm text-text-primary tabular-nums">{[
          (settings > 0 || !counts.video) && t('performance.plan.settings', { count: settings }),
          counts.video > 0 && t('performance.plan.video', { count: counts.video }),
        ].filter(Boolean).join(t('performance.hub.separator'))}</p>
        {showPreserved && <p className="text-xs">{t(plan.allowDisplayOverrides
          ? 'performance.plan.displayAllowed' : 'performance.plan.preserved')}</p>}
      </div>
      <div className="divide-y divide-border border-y border-border">
        {applied > 0 && (
          <Disclosure title={t('performance.plan.changes')} meta={applied}>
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
            <ul className="space-y-1">
              {skipped.map((item, i) => (
                <li key={i} className="break-words">
                  <code className="break-all font-mono">{item.id}</code> {t(`performance.warning.${item.reason}`)}
                </li>
              ))}
            </ul>
          </Disclosure>
        )}
        {(warnings.length > 0 || !!plan.blockers?.length) && (
          <Disclosure title={t('performance.plan.warnings')} initial>
            {warnings.map(key => <p key={key} className="text-text-primary">{t(`performance.warning.${key}`)}</p>)}
            {plan.blockers?.map(key => <p key={key} role="alert" className="text-state-danger">{t(`performance.warning.${key}`)}</p>)}
          </Disclosure>
        )}
      </div>
    </div>
  );
}
