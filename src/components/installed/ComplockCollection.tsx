import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { ChevronRight, Lock, RefreshCw, Unlock } from 'lucide-react';
import { pinComplockRevision, previewComplockInstall, setComplockEnabled } from '../../lib/api';
import type { Mod } from '../../types/mod';
import { getInstallationScope } from '../../lib/appSettings';
import { useAppStore } from '../../stores/appStore';
import { componentUpdate, useComplockStore } from '../../stores/complockStore';
import { showToast } from '../../stores/toastStore';
import { Button, IconButton, Tag, Toggle } from '../common/ui';
import { complockIssue, selectedVariantName } from '../performance/complockMessages';
import { tuningSwitch } from '../performance/performanceStyles';
import { refreshAfterComplock, useComplockReview } from '../performance/useComplockReview';
import { InstalledSection } from './InstalledSection';

export default function ComplockCollection({ mods, onUpdates, searching }: {
  mods: Mod[]; onUpdates: () => void; searching: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [changing, setChanging] = useState(false);
  const updates = useComplockStore(s => s.updates);
  const catalog = useComplockStore(s => s.catalog);
  const setup = useComplockStore(s => s.setup);
  const scope = useAppStore(state => getInstallationScope(state.settings));
  const refreshSetup = useComplockStore(s => s.refreshSetup);
  useEffect(() => { void refreshSetup(); }, [scope, refreshSetup]);
  const review = useComplockReview();
  const busy = review.busy || changing;
  const paused = mods.filter(m => m.complock?.pauseState === 'paused-patch').length;
  const [open, setOpen] = useState(searching || paused > 0);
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
    <div data-complock-collection="">
      <InstalledSection title={t('performance.hub.complock')} count={mods.length}
        collapsed={!open} onToggle={() => setOpen(!open)}
        meta={<>
          <span className="font-normal text-text-tertiary tabular-nums">
            {t('performance.collection.count', { count: mods.filter(m => m.enabled).length })}
          </span>
          {paused > 0 && <Tag tone="warning">{t('performance.collection.paused', { count: paused })}</Tag>}
          {updateCount > 0 && <Tag tone="update">{t('performance.collection.available', { count: updateCount })}</Tag>}
        </>}
        actions={
          <div className="ml-auto flex flex-wrap items-center gap-1">
            <Button size="sm" data-complock-check-updates="" variant="ghost" icon={RefreshCw} disabled={busy} onClick={onUpdates}>
              {t('performance.patch.check')}
            </Button>
            <Button size="sm" variant="ghost" aria-label={t('performance.collection.manage')}
              onClick={() => navigate('/settings/performance?tab=complock')}>
              <span className="text-trim-cap">{t('performance.title')}</span><ChevronRight className="size-3.5" aria-hidden />
            </Button>
          </div>
        }>
        {() => (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {mods.map(mod => {
              const meta = mod.complock!;
              const stopped = meta.pauseState === 'paused-patch';
              const available = componentUpdate(meta, updates)?.state === 'available';
              const pinned = !!meta.pinnedRevision;
              const variant = meta.customVariant ? t('performance.module.customVariant') : meta.variantId !== 'default' &&
                selectedVariantName(t, meta.componentId, meta.variantId, catalog, setup);
              return (
                <li key={mod.id} data-installed-component={meta.componentId}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-sm border border-border bg-bg-secondary px-3.5 py-2.5">
                  <div className="min-w-0 flex-1 basis-28 space-y-1 break-words" title={t('performance.collection.revision', { value: meta.catalogRevision })}>
                    <p className="font-mod-title text-sm text-text-primary">{mod.name}</p>
                    {variant && <p className="text-xs text-text-secondary">{variant}</p>}
                    {(stopped || available) && <div className="flex flex-wrap gap-1">
                      {stopped && <Tag tone="warning">{t('performance.module.paused')}</Tag>}
                      {available && <Tag tone="update">{t('performance.module.update')}</Tag>}
                    </div>}
                  </div>
                  <div className="ml-auto flex items-center gap-2">
                    {stopped && <Button variant="ghost" size="sm" disabled={busy || pinned}
                      onClick={() => void review.updates([meta.componentId], true)}>{t('performance.restore')}</Button>}
                    {!meta.customVariant && <IconButton icon={pinned ? Lock : Unlock} size="sm" tone="ghost" disabled={busy}
                      className="aria-pressed:bg-hl/5 aria-pressed:text-text-primary"
                      aria-pressed={pinned} title={t(pinned ? 'performance.collection.unpin' : 'performance.collection.pin')}
                      label={t(pinned ? 'performance.collection.unpinName' : 'performance.collection.pinName', { name: mod.name })}
                      onClick={() => void change(mod, 'pin')} />}
                    <Toggle checked={meta.wantedEnabled} className={tuningSwitch} disabled={busy} onChange={() => void change(mod, 'toggle')}
                      aria-label={stopped ? t('performance.collection.restoreIntent', { name: mod.name }) : mod.name} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </InstalledSection>
      {review.dialog}
    </div>
  );
}
