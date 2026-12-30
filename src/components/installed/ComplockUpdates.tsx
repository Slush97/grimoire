import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { componentUpdate, useComplockStore } from '../../stores/complockStore';
import type { Mod } from '../../types/mod';
import { Button, Tag } from '../common/ui';
import { selectedVariantName } from '../performance/complockMessages';
import { modalHeading, modalWell, valueBadge, valueTable } from '../performance/performanceStyles';
import { useComplockReview } from '../performance/useComplockReview';

export default function ComplockUpdates({ mods, disabled }: { mods: Mod[]; disabled: boolean }) {
  const { t } = useTranslation();
  const { updates, checking, checkUpdates, refreshSetup, catalog, setup } = useComplockStore();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const review = useComplockReview(() => setAttempt(i => i + 1));
  useEffect(() => {
    let stale = false;
    void Promise.all([checkUpdates(attempt > 0), refreshSetup()]).then(() => {
      if (!stale) setError(false);
    }).catch(() => { if (!stale) setError(true); });
    return () => { stale = true; };
  }, [attempt, checkUpdates, refreshSetup]);

  const busy = disabled || checking || review.busy;
  const available = mods.filter(mod => mod.complock?.pauseState !== 'paused-patch' &&
    componentUpdate(mod.complock, updates)?.state === 'available');
  return (
    <section className={`${modalWell} divide-y divide-border/60`} data-complock-updates="">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <h3 className={modalHeading}>{t('performance.collection.updates')}</h3>
        <Button variant="ghost" size="sm" disabled={busy} isLoading={checking} onClick={() => setAttempt(i => i + 1)}>
          {t('performance.patch.check')}
        </Button>
      </div>
      {error && <p role="alert" className="px-4 py-3 text-xs text-state-warning">{t('performance.catalog.failed')}</p>}
      <ul className={valueTable}>
        {mods.map(mod => {
          const meta = mod.complock!;
          const { componentId, variantId } = meta;
          const update = componentUpdate(meta, updates);
          const paused = meta.pauseState === 'paused-patch';
          const state = meta.customVariant ? 'custom' : meta.pinnedRevision ? 'pinned' : meta.externallyManaged ? 'external' : update?.state;
          const working = review.updating && (review.updating.length === 0 || review.updating.includes(componentId));
          const canReview = state === 'available' || (paused && state === 'current');
          const revision = [t('performance.collection.revision', { value: meta.catalogRevision }),
            update?.state === 'available' && t('performance.collection.newRevision', { value: update.revision }),
          ].filter(Boolean).join(t('performance.hub.separator'));
          return (
            <li key={mod.id} data-complock-update={componentId} className="flex flex-wrap items-center justify-between gap-4 px-3.5 py-2">
              <div className="min-w-0 flex-1 basis-52 space-y-0.5" title={revision}>
                <p className="flex flex-wrap items-center gap-2 text-text-primary">
                  <span className="font-mod-title wrap-anywhere">{mod.name}</span>
                  {paused && <Tag tone="warning">{t('performance.module.paused')}</Tag>}
                  {paused && state === 'current' && <span className="text-xs text-text-secondary">{t('performance.updateState.current')}</span>}
                  {state === 'available' && <Tag tone="update">{t('performance.module.update')}</Tag>}
                </p>
                {!meta.customVariant && variantId !== 'default' && <p className="text-xs">
                  {selectedVariantName(t, componentId, variantId, catalog, setup)}
                </p>}
                {state === 'available' && update && <p className="text-xs">
                  {t(update.artifactChanged && update.configChanged ? 'performance.collection.both'
                    : update.artifactChanged ? 'performance.collection.file' : 'performance.collection.config')}
                </p>}
              </div>
              {working ? <span role="status" className={valueBadge}>{t('performance.install.updating')}</span>
                : canReview ? <Button size="sm" variant="secondary" disabled={busy}
                  aria-label={t('performance.collection.reviewName', { name: mod.name })}
                  onClick={() => void review.updates([componentId], paused)}>
                  {t(paused ? 'performance.patch.restore' : 'performance.install.review')}
                </Button> : state && <span className={valueBadge}>{t(`performance.updateState.${state}`)}</span>}
            </li>
          );
        })}
      </ul>
      {available.length > 1 && <div className="flex justify-end px-4 py-3">
        <Button variant="update" size="sm" disabled={busy}
          onClick={() => void review.updates(available.map(m => m.complock!.componentId))}>
          {t('performance.collection.reviewAll', { count: available.length })}
        </Button>
      </div>}
      {review.dialog}
    </section>
  );
}
