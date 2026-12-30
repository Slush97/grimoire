import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import { adoptComplockInstall, importComplockPackZip, resolveHudOwnership } from '../../lib/api';
import { componentUpdate, useComplockStore } from '../../stores/complockStore';
import { useAppStore } from '../../stores/appStore';
import { useConflictsStore } from '../../stores/conflictsStore';
import type { CompLockInstalled } from '../../types/complock';
import { Button } from '../common/ui';
import { Attention } from './PerformanceUI';
import { link, panel } from './performanceStyles';
import { BuilderLinks } from './ModuleInspector';
import ComplockModuleRow from './ComplockModuleRow';
import { complockIssue } from './complockMessages';
import { editModule, type ModuleEdits } from './performanceDraft';
import { refreshAfterComplock, type useComplockReview } from './useComplockReview';
import { usePerformanceToast } from './usePerformanceToast';

interface Props {
  review: ReturnType<typeof useComplockReview>;
  edits: ModuleEdits;
  setEdits: (edits: ModuleEdits) => void;
  disabled: boolean;
  vram?: number | null;
  focused?: string;
  onChanged: () => void;
}

function canManage(item: CompLockInstalled) {
  return !item.customVariant && !item.locallyModified && item.detected !== 'embedded' &&
    (item.detected === 'published' || item.detected === 'external' || !!item.externallyManaged);
}

export default function ComplockTab({ review, edits, setEdits, disabled, vram, focused, onChanged }: Props) {
  const { t, i18n } = useTranslation();
  const { show: showToast } = usePerformanceToast();
  const { setup, catalog, updates, loading, error, checking, loadCatalog, setupFailed } = useComplockStore();
  const [expanded, setExpanded] = useState<string | undefined>(focused);
  const [restoring, setRestoring] = useState(false);
  const mods = useAppStore(state => state.mods);
  const ignored = useAppStore(state => state.settings?.ignoreConflictsByDefault);
  const busy = disabled || review.busy || restoring || checking;
  const managed = setup?.installed ?? [];
  const { recovery } = review;
  const canAdopt = setup?.externallyManaged || managed.some(canManage);
  const adopt = () => void review.prepare({ load: adoptComplockInstall });
  const authors = [...new Set(['HoppCX', 'jcStani', ...catalog?.credits ?? []])];
  const unknown = managed.some(m => m.detected === 'embedded' || m.locallyModified);
  const available = managed.filter(m => m.pauseState !== 'paused-patch' && !m.detected && !m.locallyModified &&
    componentUpdate(m, updates)?.state === 'available');

  useEffect(() => { void loadCatalog(); }, [loadCatalog]);
  useEffect(() => {
    if (mods.length) void useConflictsStore.getState().ensureForMods(mods, { ignoreByDefault: ignored });
  }, [mods, ignored]);
  useEffect(() => {
    if (!focused || !catalog) return;
    const row = Array.from(document.querySelectorAll<HTMLElement>('[data-complock-module]'))
      .find(item => item.dataset.complockModule === focused);
    row?.querySelector('button')?.focus({ preventScroll: true });
  }, [focused, catalog]);

  const switchBack = async () => {
    setRestoring(true);
    try {
      await refreshAfterComplock(await resolveHudOwnership('keep-existing'));
      onChanged();
    } catch (e) { showToast(t(complockIssue(e)), { tone: 'error' }); }
    finally { setRestoring(false); }
  };

  return (
    <div className="space-y-4" data-performance-view="complock">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3 className="text-base font-medium text-text-primary">{t('performance.hub.complock')}</h3>
            {catalog && <span className="text-xs text-text-secondary tabular-nums"
              title={t('performance.collection.revision', { value: catalog.revision })}>
              {t(catalog.offline ? 'performance.catalog.offline' : 'performance.catalog.checked', {
                date: new Date(catalog.checkedAt).toLocaleString(i18n.resolvedLanguage, { dateStyle: 'medium', timeStyle: 'short' }),
              })}
            </span>}
          </div>
          <p className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-text-secondary">
            {t('performance.catalog.credits', { names: new Intl.ListFormat(i18n.resolvedLanguage).format(authors) })}
            <a href="https://deadlockconfig.com/" target="_blank" rel="noreferrer noopener" className={link}>
              {t('performance.catalog.site')}
            </a>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" size="sm" icon={RefreshCw} disabled={busy || loading} isLoading={loading}
            onClick={() => void loadCatalog(true)}>{t('performance.catalog.refresh')}</Button>
          <Button variant="secondary" size="sm" title={t('performance.catalog.formats')} disabled={busy || !!setup?.externallyManaged}
            onClick={() => void review.prepare({ load: () => importComplockPackZip() })}>
            {t('performance.catalog.import')}
          </Button>
        </div>
      </div>
      {recovery ? <Attention name="ledger" className="light:border-hl/20 light:bg-bg-tertiary" actions={<>
        {recovery.state === 'changed' && <Button variant="ghost" size="sm" disabled={busy}
          onClick={() => void review.prepare({ load: () => adoptComplockInstall(undefined, recovery.token) })}>
          {t('performance.catalog.reviewReplacement')}
        </Button>}
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void review.archiveLedger(recovery.token)}>
          {t(recovery.state === 'empty' ? 'performance.catalog.archive' : 'performance.catalog.reset')}
        </Button>
      </>}>
        <p className="font-medium">{t(recovery.state === 'empty' ? 'performance.catalog.empty' : 'performance.catalog.changed')}</p>
        <p className="mt-1 text-xs leading-relaxed text-text-secondary">
          {t(recovery.state === 'empty' ? 'performance.catalog.emptyHint' : 'performance.catalog.archiveHint')}
        </p>
      </Attention> : canAdopt && <Attention name="adopt" className="light:border-hl/20 light:bg-bg-tertiary" actions={
        <Button variant="secondary" size="sm" disabled={busy} onClick={adopt}>{t('performance.catalog.adopt')}</Button>
      }>{t('performance.catalog.files')}</Attention>}
      {unknown && !recovery && <Attention name="modified" warning>{t('performance.catalog.modified')}</Attention>}
      {setup?.canRestoreHud && <Attention name="hud-backup" actions={
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void switchBack()}>{t('performance.hud.switchBack')}</Button>
      }>{t('performance.hud.saved')}</Attention>}
      {available.length > 0 && <Attention name="module-updates" actions={
        <Button variant="update" size="sm" disabled={busy} onClick={() => void review.updates(available.map(m => m.componentId))}>
          {t('performance.install.review')}
        </Button>
      }>{t('performance.install.available', { count: available.length })}</Attention>}
      {(error || setupFailed) && <p role="alert" className="text-sm text-state-warning">
        {t(setupFailed ? 'performance.catalog.setupFailed' : 'performance.catalog.failed')}
      </p>}
      {loading && !catalog && <p role="status" className="text-sm text-text-secondary">{t('performance.catalog.loading')}</p>}
      {catalog && <>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-secondary">
          <p>{t('performance.catalog.help')}</p>
          {setup?.builderLink && <a href={setup.builderLink} className={link} target="_blank" rel="noreferrer noopener">
            {t('performance.catalog.builder')}
          </a>}
        </div>
        <ul aria-label={t('performance.catalog.modules')} className="@container space-y-2.5">
          {catalog.components.map(item => {
            const installed = managed.find(m => m.componentId === item.id && !m.customVariant) ??
              managed.find(m => m.componentId === item.id);
            const onAdopt = !recovery && installed && canManage(installed) ? adopt : undefined;
            return <ComplockModuleRow key={item.id} item={item} installed={installed}
              edit={edits[item.id]} update={componentUpdate(installed, updates)}
              vram={vram} busy={busy || setupFailed || (!!setup?.externallyManaged && !onAdopt)} onAdopt={onAdopt}
              expanded={expanded === item.id} onExpand={() => setExpanded(expanded === item.id ? undefined : item.id)}
              onEdit={value => setEdits(editModule(edits, item.id, value, installed))}
              onUpdate={restore => void review.updates([item.id], restore)} />;
          })}
        </ul>
      </>}
      <div className={`${panel} space-y-2 p-4`}>
        <h3 className="text-sm font-medium text-text-primary">{t('performance.module.builders')}</h3>
        <p className="text-xs text-text-secondary">{t('performance.module.custom')}</p>
        <BuilderLinks />
        {managed.filter(m => m.customVariant).map(m =>
          <p key={m.modId ?? m.componentId} className="text-xs text-text-secondary">
            {t('performance.module.customStatus', { name: m.name,
              status: t(m.enabled ? 'performance.module.active' : 'performance.module.disabled') })}
          </p>)}
      </div>
    </div>
  );
}
