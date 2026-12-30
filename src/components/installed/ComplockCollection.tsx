import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, RefreshCw } from 'lucide-react';
import { pinComplockRevision, previewComplockInstall, setComplockEnabled } from '../../lib/api';
import type { Mod } from '../../types/mod';
import { getInstallationScope } from '../../lib/appSettings';
import { useAppStore } from '../../stores/appStore';
import { componentUpdate, useComplockStore } from '../../stores/complockStore';
import { showToast } from '../../stores/toastStore';
import { Button, Tag, Toggle } from '../common/ui';
import { complockIssue, selectedVariantName } from '../performance/complockMessages';
import { refreshAfterComplock, useComplockReview } from '../performance/useComplockReview';
import { panel, quietFocus } from '../performance/performanceStyles';

export default function ComplockCollection({ mods, onUpdates, searching }: {
  mods: Mod[]; onUpdates: () => void; searching: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(searching);
  const [changing, setChanging] = useState(false);
  const regionId = useId();
  const updates = useComplockStore(s => s.updates);
  const catalog = useComplockStore(s => s.catalog);
  const setup = useComplockStore(s => s.setup);
  const scope = useAppStore(state => getInstallationScope(state.settings));
  const refreshSetup = useComplockStore(s => s.refreshSetup);
  useEffect(() => { void refreshSetup(); }, [scope, refreshSetup]);
  const review = useComplockReview();
  const busy = review.busy || changing;
  const paused = mods.filter(m => m.complock?.pauseState === 'paused-patch').length;
  const updateCount = mods.filter(m => componentUpdate(m.complock, updates)?.state === 'available').length;

  const change = async (mod: Mod, action: 'toggle' | 'pin') => {
    const meta = mod.complock;
    if (!meta || busy) return;
    setChanging(true);
    try {
      if (action === 'toggle' && meta.customVariant) {
        // A builder variant can share an ID with a stock component. Use the
        // exact installed mod for that case, including the usual safety check.
        await useAppStore.getState().toggleMod(mod.id);
        await useComplockStore.getState().refreshSetup();
        return;
      }
      const setup = action === 'pin' ? await pinComplockRevision(meta.componentId, !meta.pinnedRevision)
        : await setComplockEnabled(meta.componentId, !meta.wantedEnabled);
      await refreshAfterComplock(setup);
    } catch (error) {
      if (String(error).includes('COMPLOCK_HUD_CHOICE')) {
        await review.prepare({ load: () => previewComplockInstall({
          selections: [{ componentId: meta.componentId, variantId: meta.variantId }],
        }) });
      } else showToast(t(complockIssue(error)), { tone: 'error' });
    } finally { setChanging(false); }
  };
  return (
    <section className={`${panel} mb-4 text-sm text-text-primary`} data-complock-collection="">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <button type="button" className={`${quietFocus} flex min-w-0 flex-1 basis-52 cursor-pointer flex-wrap items-center gap-2 text-left`}
          onClick={() => setOpen(!open)} aria-expanded={open} aria-controls={regionId}>
          <ChevronDown aria-hidden className={`size-4 text-text-secondary ${open ? '' : '-rotate-90'}`} />
          <span className="font-mod-title text-base">{t('performance.hub.complock')}</span>
          <span className="text-xs text-text-secondary tabular-nums">{t('performance.collection.count', {
            count: mods.length, active: mods.filter(m => m.enabled).length,
          })}</span>
          {paused > 0 && <Tag tone="warning">{t('performance.collection.paused', { count: paused })}</Tag>}
          {updateCount > 0 && <Tag tone="update">{t('performance.install.available', { count: updateCount })}</Tag>}
        </button>
        <Button size="sm" data-complock-check-updates="" variant="secondary" icon={RefreshCw} disabled={busy} onClick={onUpdates}>
          {t('performance.patch.check')}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => navigate('/settings/performance?tab=complock')}>
          {t('performance.collection.manage')}
        </Button>
      </div>
      <ul id={regionId} hidden={!open} className="divide-y divide-border border-t border-border">
        {open && mods.map(mod => {
          const meta = mod.complock!;
          const stopped = meta.pauseState === 'paused-patch';
          const available = componentUpdate(meta, updates)?.state === 'available';
          const variant = meta.customVariant ? t('performance.module.customVariant') : meta.variantId !== 'default' &&
            selectedVariantName(t, meta.componentId, meta.variantId, catalog, setup);
          return (
            <li key={mod.id} data-installed-component={meta.componentId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0 flex-1 basis-48 space-y-1" title={t('performance.collection.revision', { value: meta.catalogRevision })}>
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-mod-title">{mod.name}</span>
                  {available && <Tag tone="update">{t('performance.module.update')}</Tag>}
                  {stopped && <Tag tone="warning">{t('performance.module.paused')}</Tag>}
                  {meta.pinnedRevision && <span className="text-xs text-text-secondary">{t('performance.module.pinned')}</span>}
                </p>
                {variant && <p className="text-xs text-text-secondary">{variant}</p>}
              </div>
              {stopped && <Button variant="ghost" size="sm" disabled={busy || !!meta.pinnedRevision}
                onClick={() => void review.updates([meta.componentId], true)}>{t('performance.patch.restore')}</Button>}
              {!meta.customVariant && <Button variant="ghost" size="sm" disabled={busy} aria-pressed={!!meta.pinnedRevision}
                aria-label={t(meta.pinnedRevision ? 'performance.collection.unpinName' : 'performance.collection.pinName', { name: mod.name })}
                onClick={() => void change(mod, 'pin')}>
                {t(meta.pinnedRevision ? 'performance.collection.unpin' : 'performance.collection.pin')}
              </Button>}
              <Toggle checked={meta.wantedEnabled} disabled={busy} onChange={() => void change(mod, 'toggle')}
                label={<span className="text-xs text-text-secondary"><span className="sr-only">{mod.name} </span>
                  {t(stopped ? 'performance.collection.restoreIntent' : mod.enabled ? 'performance.module.active' : 'performance.module.disabled')}
                </span>} />
            </li>
          );
        })}
      </ul>
      {review.dialog}
    </section>
  );
}
